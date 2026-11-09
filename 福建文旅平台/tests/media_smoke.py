"""T11管理员图片HTTP验收；保留时间戳报告，只使用专用账号与原创像素夹具。"""
import datetime as dt
import hashlib
import hmac
import json
from pathlib import Path
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zlib
from password_smoke import CONFIG, ROOT, OLD, FIXTURE_HASH, sql

BASE = "http://127.0.0.1:8081"
FIXTURES = Path(__file__).parent / "fixtures/media"
NAMES = ("media_a_smoke", "media_b_smoke")
checks = []
PREFLIGHT = "--preflight" in sys.argv


def call(method, path, body=None, token=None, content_type=None):
    headers = {}
    if token:
        headers["Authorization"] = "Bearer " + token
    if body is not None and not isinstance(body, bytes):
        body = json.dumps(body, ensure_ascii=False).encode()
        content_type = "application/json"
    if content_type:
        headers["Content-Type"] = content_type
    request = urllib.request.Request(BASE + path, data=body, headers=headers, method=method)
    try:
        response = urllib.request.urlopen(request, timeout=30)
    except urllib.error.HTTPError as error:
        response = error
    data = response.read()
    if "application/json" in response.headers.get("Content-Type", ""):
        data = json.loads(data)
    return response.status, data, response.headers


def check(name, valid, **metadata):
    checks.append({"name": name, "pass": bool(valid), **metadata})
    if not valid and not PREFLIGHT:
        raise AssertionError(name)


def expect(name, status, method, path, body=None, token=None, content_type=None, code=None):
    actual, result, headers = call(method, path, body, token, content_type)
    check(name, actual == status and (code is None or isinstance(result, dict) and result.get("code") == code), status=actual, requestId=result.get("requestId") if isinstance(result, dict) else None)
    return result.get("data") if isinstance(result, dict) else result


def upload(name, payload, token, expected=201, filename="fixture.png", mime="image/png", purpose="RESOURCE_IMAGE"):
    boundary = "media" + uuid.uuid4().hex
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\n{purpose}\r\n--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\nContent-Type: {mime}\r\n\r\n').encode() + payload + f"\r\n--{boundary}--\r\n".encode()
    return expect(name, expected, "POST", "/api/v1/assets", body, token, "multipart/form-data; boundary=" + boundary)


def png(width=16, height=12, header_only=False):
    def chunk(kind, value):
        return struct.pack(">I", len(value)) + kind + value + struct.pack(">I", zlib.crc32(kind + value) & 0xFFFFFFFF)
    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
    if not header_only:
        data += chunk(b"IDAT", zlib.compress((b"\x00" + b"\x80\xa0\x90" * width) * height)) + chunk(b"IEND", b"")
    return data


def signed(asset_id, scope, subject, ref, expiry):
    message = f"{asset_id}:{scope}:{subject}:{ref}:{expiry}".encode()
    signature = hmac.new(CONFIG["mediaSecret"].encode(), message, hashlib.sha256).hexdigest()
    return f"/api/v1/media/{asset_id}?scope={scope}&subject={subject}&ref={ref}&exp={expiry}&signature={signature}"


def prepare():
    for name in NAMES:
        sql(f"INSERT INTO admin_user(username,password_hash,display_name,status,created_at,updated_at) VALUES ('{name}','{FIXTURE_HASH}','图片验收专用','ENABLED',NOW(),NOW()) ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash),status='ENABLED',failed_attempts=0,locked_until=NULL;")
        sql(f"UPDATE auth_session s JOIN admin_user a ON a.id=s.admin_id SET s.revoked_at=NOW() WHERE a.username='{name}' AND s.revoked_at IS NULL;")


def run():
    prepare()
    tokens = [expect("独立管理员" + str(i + 1) + "登录", 200, "POST", "/api/v1/admin/auth/login", {"username": name, "password": OLD})["token"] for i, name in enumerate(NAMES)]
    a, b = tokens
    a_id = sql("SELECT id FROM admin_user WHERE username='media_a_smoke';")
    b_id = sql("SELECT id FROM admin_user WHERE username='media_b_smoke';")
    image = png()
    first = upload("管理员上传合法PNG", image, a)
    if PREFLIGHT:
        upload("仅有IHDR的截断PNG应拒绝", png(header_only=True), a, 415)
        expect("另一管理员按C02可申请私有预览", 200, "GET", f"/api/v1/assets/{first['id']}/access", token=b)
        return
    check("PNG尺寸和类型由服务端提取", first["width"] == 16 and first["height"] == 12 and first["mimeType"] == "image/png")
    upload("匿名不能上传", image, None, 401)
    before = sql(f"SELECT COUNT(*) FROM file_asset WHERE owner_admin_id={a_id};")
    upload("空文件返回参数错误", b"", a, 400)
    upload("文本伪装PNG拒绝", b"not-an-image", a, 415)
    upload("仅有IHDR的截断PNG拒绝", png(header_only=True), a, 415)
    upload("截断WebP拒绝", (FIXTURES / "valid.webp").read_bytes()[:25], a, 415, "fake.webp", "image/webp")
    upload("超过5MiB一字节拒绝", image + bytes(5 * 1024 * 1024 + 1 - len(image)), a, 413)
    upload("超出8000像素边长拒绝", png(8001, 1), a, 400)
    upload("管理员不能上传头像用途", image, a, 400, purpose="AVATAR")
    upload("未知用途拒绝", image, a, 400, purpose="UNKNOWN")
    upload("SVG伪装图片拒绝", b'<svg xmlns="http://www.w3.org/2000/svg"></svg>', a, 415)
    upload("动画WebP拒绝", (FIXTURES / "animated.webp").read_bytes(), a, 415, "animation.webp", "image/webp")
    check("失败上传不插入文件元数据", sql(f"SELECT COUNT(*) FROM file_asset WHERE owner_admin_id={a_id};") == before)
    exact = upload("正好5MiB合法图片允许", image + bytes(5 * 1024 * 1024 - len(image)), a)
    check("5MiB元数据大小准确", exact["sizeBytes"] == 5 * 1024 * 1024)
    edge = upload("8000像素边长允许", png(8000, 1), a)
    check("边长上限元数据准确", edge["width"] == 8000 and edge["height"] == 1)
    jpeg = upload("真实JPEG上传", (FIXTURES / "valid.jpg").read_bytes(), a, filename="valid.jpg", mime="image/jpeg")
    check("JPEG真实类型正确", jpeg["mimeType"] == "image/jpeg")
    webp = upload("真实静态WebP上传", (FIXTURES / "valid.webp").read_bytes(), a, filename="valid.webp", mime="image/webp")
    check("WebP尺寸和类型正确", webp["width"] == 16 and webp["height"] == 12 and webp["mimeType"] == "image/webp")
    named = upload("原始文件名路径被清理", image, a, filename="../../path-fixture.png")
    check("原始文件名只保留basename", sql(f"SELECT original_name FROM file_asset WHERE id={named['id']};") == "path-fixture.png")
    check("存储键由服务端生成", sql(f"SELECT storage_key FROM file_asset WHERE id={named['id']};").endswith(".png") and "path-fixture" not in sql(f"SELECT storage_key FROM file_asset WHERE id={named['id']};"))
    second = upload("管理员乙上传自己的图片", image, b)
    expect("未公开图片匿名申请链接为404", 404, "GET", f"/api/v1/assets/{first['id']}/access", code="NOT_FOUND")
    expect("上传者私有签名可读", 200, "GET", first["previewUrl"])
    private_b = expect("另一管理员按C02可申请私有预览", 200, "GET", f"/api/v1/assets/{first['id']}/access", token=b)
    check("私有链接绑定申请管理员", urllib.parse.parse_qs(urllib.parse.urlsplit(private_b["url"]).query)["subject"] == [b_id])
    expect("另一管理员获得的签名可读", 200, "GET", private_b["url"])
    expect("不存在资产404", 404, "GET", "/api/v1/assets/9223372036854775806/access", token=a, code="NOT_FOUND")
    expect("媒体签名篡改拒绝", 403, "GET", first["previewUrl"] + "0", code="FORBIDDEN")
    expect("媒体主体篡改拒绝", 403, "GET", first["previewUrl"].replace("subject=" + a_id, "subject=" + b_id), code="FORBIDDEN")
    expired = signed(first["id"], "PRIVATE", a_id, 0, int(time.time()) - 1)
    expect("签名到期返回独立错误码", 401, "GET", expired, code="MEDIA_LINK_EXPIRED")
    expect("图片签名到期不撤销业务会话", 200, "GET", "/api/v1/admin/me", token=a)
    expect("未知签名范围拒绝", 403, "GET", signed(first["id"], "UNKNOWN", a_id, 0, int(time.time()) + 60), code="FORBIDDEN")

    category = expect("读取合法景点分类", 200, "GET", "/api/v1/categories")[0]["id"]
    stamp = dt.datetime.now().strftime("%m%d%H%M%S")
    write = {"categoryId": category, "name": "图片验收虚构资源" + stamp, "city": "福州", "address": "图片验收夹具，不用于真实出行", "latitude": 26, "longitude": 119, "summary": "测试图片归属与公开引用，不是真实景点", "description": "原创像素测试夹具", "openHours": "测试数据", "foodIntro": "", "coverAssetId": first["id"], "galleryAssetIds": [webp["id"]], "tagIds": []}
    expect("乙不能绑定甲上传的图片", 400, "POST", "/api/v1/admin/spots", write, b, code="INVALID_ARGUMENT")
    expect("甲不能绑定乙上传的图片", 400, "POST", "/api/v1/admin/spots", dict(write, coverAssetId=second["id"]), a, code="INVALID_ARGUMENT")
    sql(f"UPDATE file_asset SET purpose='AUDIO' WHERE id={first['id']};")
    expect("错误purpose不能绑定景点", 400, "POST", "/api/v1/admin/spots", write, a, code="INVALID_ARGUMENT")
    sql(f"UPDATE file_asset SET purpose='RESOURCE_IMAGE',mime_type='audio/mpeg' WHERE id={first['id']};")
    expect("错误真实类型不能绑定景点", 400, "POST", "/api/v1/admin/spots", write, a, code="INVALID_ARGUMENT")
    sql(f"UPDATE file_asset SET mime_type='image/png' WHERE id={first['id']};")
    spot1 = expect("本人PNG和WebP可绑定草稿", 201, "POST", "/api/v1/admin/spots", write, a)
    viewed_b = expect("管理员乙可维护景点的私有预览", 200, "GET", f"/api/v1/admin/spots/{spot1['id']}", token=b)
    check("后台详情签名绑定当前查看者", urllib.parse.parse_qs(urllib.parse.urlsplit(viewed_b["coverUrl"]).query)["subject"] == [b_id])
    check("绑定后图片变ACTIVE", sql(f"SELECT status FROM file_asset WHERE id={first['id']};") == "ACTIVE")
    expect("草稿详情匿名不可见", 404, "GET", f"/api/v1/spots/{spot1['id']}", code="NOT_FOUND")
    expect("草稿图片仍不公开", 404, "GET", f"/api/v1/assets/{first['id']}/access", code="NOT_FOUND")
    published1 = expect("发布景点一", 200, "PATCH", f"/api/v1/admin/spots/{spot1['id']}/status", {"status": "PUBLISHED", "version": spot1["version"]}, a)
    spot2 = expect("同一图片可在本人另一景点引用", 201, "POST", "/api/v1/admin/spots", dict(write, name=write["name"] + "二"), a)
    published2 = expect("发布景点二", 200, "PATCH", f"/api/v1/admin/spots/{spot2['id']}/status", {"status": "PUBLISHED", "version": spot2["version"]}, a)
    public1 = expect("景点一公开详情", 200, "GET", f"/api/v1/spots/{spot1['id']}")
    public2 = expect("景点二公开详情", 200, "GET", f"/api/v1/spots/{spot2['id']}")
    actual, original_bytes, headers = call("GET", public1["coverUrl"])
    check("公开图片字节类型与缓存策略正确", actual == 200 and original_bytes == image and headers.get("Content-Type", "").startswith("image/png") and "no-store" in headers.get("Cache-Control", "") and headers.get("X-Content-Type-Options") == "nosniff")
    expect("公开相册WebP可读", 200, "GET", public1["galleryUrls"][0])
    expect("下架景点一", 200, "PATCH", f"/api/v1/admin/spots/{spot1['id']}/status", {"status": "HIDDEN", "version": published1["version"], "reason": "图片可见性验收"}, a)
    expect("下架引用的旧链接失效", 404, "GET", public1["coverUrl"], code="NOT_FOUND")
    expect("其他公开引用的旧链接仍有效", 200, "GET", public2["coverUrl"])
    other_public = expect("C02仍能从其他公开引用取链接", 200, "GET", f"/api/v1/assets/{first['id']}/access")
    expect("其他引用新签名可读", 200, "GET", other_public["url"])
    updated2 = expect("已发布景点替换原图片引用", 200, "PUT", f"/api/v1/admin/spots/{spot2['id']}", dict(write, name=write["name"] + "二", coverAssetId=jpeg["id"], galleryAssetIds=[], version=published2["version"]), a)
    expect("图片引用被替换后旧链接失效", 404, "GET", public2["coverUrl"], code="NOT_FOUND")
    expect("原图片没有公开引用后不能匿名申请", 404, "GET", f"/api/v1/assets/{first['id']}/access", code="NOT_FOUND")
    expect("原图片所有者私有预览仍可读", 200, "GET", first["previewUrl"])
    expect("测试景点二下架留存", 200, "PATCH", f"/api/v1/admin/spots/{spot2['id']}/status", {"status": "HIDDEN", "version": updated2["version"], "reason": "图片验收结束，保留记录"}, a)
    sql(f"UPDATE admin_user SET status='DISABLED' WHERE id={a_id};")
    expect("私有签名主体停用后拒绝", 404, "GET", first["previewUrl"], code="NOT_FOUND")
    expect("另一启用管理员的独立签名仍有效", 200, "GET", private_b["url"])
    expect("后台详情预览不受上传者停用影响", 200, "GET", viewed_b["coverUrl"])


if __name__ == "__main__":
    execution_error = None
    try:
        run()
    except Exception as error:
        execution_error = type(error).__name__
        raise
    finally:
        try:
            for name in NAMES:
                sql(f"UPDATE admin_user SET status='DISABLED' WHERE username='{name}'; UPDATE auth_session s JOIN admin_user a ON a.id=s.admin_id SET s.revoked_at=NOW() WHERE a.username='{name}' AND s.revoked_at IS NULL;")
        finally:
            passed = sum(row["pass"] for row in checks)
            report = {"executedAt": dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(), "scope": "管理员RESOURCE_IMAGE图片验收" + ("修复前探针" if PREFLIGHT else "；不是完整T11或普通用户验收"), "checks": checks, "passed": passed, "failed": len(checks) - passed, "executionError": execution_error}
            target = ROOT / "验收记录" / ("图片权限_" + ("修复前_" if PREFLIGHT else "") + dt.datetime.now().strftime("%Y%m%d_%H%M%S") + ".json")
            target.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"checks={len(checks)}, passed={passed}, failed={len(checks)-passed}")
    if any(not row["pass"] for row in checks):
        raise SystemExit(1)

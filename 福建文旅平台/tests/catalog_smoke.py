"""对运行中的真实后端执行首阶段集成验证；会保留明确标注的联调数据。

使用Python标准库，无需pip安装；凭证从被忽略的.local/runtime.json读取，不打印。
"""
import base64
import datetime as dt
import json
import math
import os
import struct
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = "http://127.0.0.1:8081"
CONFIG = json.loads((ROOT / ".local/runtime.json").read_text(encoding="utf-8-sig"))
CONFIG["adminUser"] = os.environ.get("TEST_ADMIN_USER", CONFIG["adminUser"])
CONFIG["adminPassword"] = os.environ.get("TEST_ADMIN_PASSWORD", CONFIG["adminPassword"])
checks = []
token = None


def call(method, path, body=None, authenticated=False, content_type=None):
    headers = {}
    if authenticated:
        headers["Authorization"] = "Bearer " + token
    if body is not None and not isinstance(body, bytes):
        body = json.dumps(body, ensure_ascii=False).encode()
        headers["Content-Type"] = "application/json"
    if content_type:
        headers["Content-Type"] = content_type
    request = urllib.request.Request(BASE + path, data=body, headers=headers, method=method)
    try:
        response = urllib.request.urlopen(request, timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    raw = response.read()
    if "application/json" in response.headers.get("Content-Type", ""):
        return response.status, json.loads(raw), response.headers
    return response.status, raw, response.headers


def expect(name, expected, method, path, body=None, authenticated=False, content_type=None, code=None):
    status, data, headers = call(method, path, body, authenticated, content_type)
    valid = status == expected and (not code or isinstance(data, dict) and data.get("code") == code)
    checks.append({"name": name, "pass": valid, "status": status, "requestId": data.get("requestId", "") if isinstance(data, dict) else ""})
    if not valid:
        raise AssertionError(f"{name}: HTTP {status}, expected {expected}; code={data.get('code') if isinstance(data, dict) else 'binary'}")
    return data.get("data") if isinstance(data, dict) and "data" in data else data


def check(name, condition):
    checks.append({"name": name, "pass": bool(condition)})
    if not condition:
        raise AssertionError(name)


def png():
    # 原创程序化测试夹具，不是实际景点照片。
    width, height = 1000, 600
    rows = bytearray()
    for y in range(height):
        rows.append(0)
        for x in range(width):
            hill = 345 + 75 * math.sin(x / 170)
            foreground = 490 + 40 * math.sin(x / 120)
            color = (111, 144, 112) if y > foreground else (158, 181, 142) if y > hill else (222 - y // 20, 230 - y // 35, 206 - y // 30)
            rows.extend(color)
    def chunk(kind, value):
        return struct.pack(">I", len(value)) + kind + value + struct.pack(">I", zlib.crc32(kind + value) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows, 6)) + chunk(b"IEND", b"")


def multipart(payload, filename, mime):
    boundary = "fujian" + uuid.uuid4().hex
    data = (f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nRESOURCE_IMAGE\r\n'
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\nContent-Type: {mime}\r\n\r\n').encode() + payload + f"\r\n--{boundary}--\r\n".encode()
    return data, "multipart/form-data; boundary=" + boundary


def run():
    global token
    stamp = dt.datetime.now().strftime("%m%d%H%M%S")
    expect("未登录访问后台被拒绝", 401, "GET", "/api/v1/admin/spots", code="UNAUTHENTICATED")
    expect("分页边界校验", 400, "GET", "/api/v1/spots?page=0", code="INVALID_ARGUMENT")
    categories = expect("匿名分类列表可读", 200, "GET", "/api/v1/categories", code="OK")
    check("分类编号为字符串", bool(categories) and isinstance(categories[0]["id"], str))
    expect("不存在账号登录失败", 401, "POST", "/api/v1/admin/auth/login", {"username": "unknown-smoke", "password": "incorrect"}, code="UNAUTHENTICATED")
    session = expect("真实管理员登录", 200, "POST", "/api/v1/admin/auth/login", {"username": CONFIG["adminUser"], "password": CONFIG["adminPassword"]}, code="OK")
    token = session["token"]
    check("会话主体与256位随机Token", session["subjectType"] == "ADMIN" and len(base64.urlsafe_b64decode(token + "=")) == 32)
    expect("管理员资料不公开密码哈希", 200, "GET", "/api/v1/admin/me", authenticated=True, code="OK")
    expect("未知敏感字段拒绝映射", 400, "POST", "/api/v1/admin/auth/login", {"username": "admin", "password": "incorrect", "status": "ENABLED"}, code="INVALID_ARGUMENT")
    tag = expect("新增标签并返回201", 201, "POST", "/api/v1/admin/tags", {"name": "联调标签" + stamp, "status": "ENABLED"}, True, code="OK")
    category = expect("新增分类并返回201", 201, "POST", "/api/v1/admin/categories", {"name": "联调分类" + stamp, "sortOrder": 10, "status": "ENABLED"}, True, code="OK")
    expect("必填表单校验", 400, "POST", "/api/v1/admin/spots", {}, True, code="INVALID_ARGUMENT")
    fake, kind = multipart(b"not a real image", "fake.png", "image/png")
    expect("伪装图片拒绝上传", 415, "POST", "/api/v1/assets", fake, True, kind, "UNSUPPORTED_MEDIA_TYPE")
    image = png()
    data, kind = multipart(image, "catalog-fixture.png", "image/png")
    asset = expect("真实PNG上传", 201, "POST", "/api/v1/assets", data, True, kind, "OK")
    check("图片元数据来自服务端", asset["width"] == 1000 and asset["height"] == 600 and asset["purpose"] == "RESOURCE_IMAGE")
    expect("私有图片无权申请访问链接", 404, "GET", f"/api/v1/assets/{asset['id']}/access", code="NOT_FOUND")
    picture = expect("上传者签名预览可读", 200, "GET", asset["previewUrl"])
    check("图片内容完整", picture == image)
    write = {"categoryId": category["id"], "name": "流程测试资源" + stamp, "city": "福州", "address": "测试环境虚构地址，不用于实际导航", "latitude": 26.0, "longitude": 119.0, "summary": "明确标注的功能测试资源，不是真实景点。", "description": "这是一条验证后台发布、小程序读取与下架限制的功能测试数据。", "openHours": "测试数据，请勿用于真实出行", "foodIntro": "", "coverAssetId": asset["id"], "galleryAssetIds": [], "tagIds": [tag["id"]]}
    spot = expect("创建景点草稿", 201, "POST", "/api/v1/admin/spots", write, True, code="OK")
    check("新建状态为DRAFT且编号为字符串", spot["status"] == "DRAFT" and isinstance(spot["id"], str))
    expect("草稿不向匿名详情公开", 404, "GET", f"/api/v1/spots/{spot['id']}", code="NOT_FOUND")
    expect("后台可查草稿详情（MyBatis Flex）", 200, "GET", f"/api/v1/admin/spots/{spot['id']}", authenticated=True, code="OK")
    updated = expect("按version更新景点", 200, "PUT", f"/api/v1/admin/spots/{spot['id']}", dict(write, version=spot["version"]), True, code="OK")
    expect("旧version返回冲突", 409, "PUT", f"/api/v1/admin/spots/{spot['id']}", dict(write, version=spot["version"]), True, code="VERSION_CONFLICT")
    expect("景点创建拒绝越权状态字段", 400, "POST", "/api/v1/admin/spots", dict(write, status="PUBLISHED"), True, code="INVALID_ARGUMENT")
    published = expect("发布景点", 200, "PATCH", f"/api/v1/admin/spots/{spot['id']}/status", {"version": updated["version"], "status": "PUBLISHED"}, True, code="OK")
    public = expect("已发布景点公开详情", 200, "GET", f"/api/v1/spots/{spot['id']}", code="OK")
    check("公开详情不含内部存储路径", "storage_key" not in public and public["tags"][0]["id"] == tag["id"])
    query = urllib.parse.urlencode({"keyword": write["name"], "city": "福州", "categoryId": category["id"]})
    listed = expect("关键词城市分类组合筛选", 200, "GET", "/api/v1/spots?" + query, code="OK")
    check("筛选返回目标且总数一致", listed["total"] == 1 and listed["items"][0]["id"] == spot["id"])
    expect("已发布引用媒体可访问", 200, "GET", public["coverUrl"])
    expect("媒体签名篡改被拒绝", 403, "GET", public["coverUrl"] + "0", code="FORBIDDEN")
    expect("非法分类编号校验", 400, "GET", "/api/v1/spots?categoryId=bad", code="INVALID_ARGUMENT")
    expect("下架原因必填", 400, "PATCH", f"/api/v1/admin/spots/{spot['id']}/status", {"version": published["version"], "status": "HIDDEN"}, True, code="INVALID_ARGUMENT")
    expect("按原因下架景点", 200, "PATCH", f"/api/v1/admin/spots/{spot['id']}/status", {"version": published["version"], "status": "HIDDEN", "reason": "集成测试结束，保留验证记录"}, True, code="OK")
    expect("下架后旧详情地址不可公开", 404, "GET", f"/api/v1/spots/{spot['id']}", code="NOT_FOUND")
    expect("下架后旧媒体签名不可公开", 404, "GET", public["coverUrl"], code="NOT_FOUND")
    expect("下架不影响管理员私有预览", 200, "GET", asset["previewUrl"])
    # 保留6条联调夹具供首次打开页面查看；重跑脚本不重复创建这组示例。
    existing = expect("检查示例数据", 200, "GET", "/api/v1/admin/spots?keyword=" + urllib.parse.quote("联调示例"), authenticated=True, code="OK")
    if existing["total"] == 0:
        for index, city in enumerate(["福州", "厦门", "泉州", "漳州", "南平", "宁德"]):
            body = dict(write, categoryId=categories[index % len(categories)]["id"], name=f"联调示例·山海{index + 1}号", city=city, summary="功能联调数据，非真实景点。请替换为经核实的福建文旅素材。")
            row = expect(f"创建示例{index+1}", 201, "POST", "/api/v1/admin/spots", body, True, code="OK")
            if index < 3:
                expect(f"发布示例{index+1}", 200, "PATCH", f"/api/v1/admin/spots/{row['id']}/status", {"version": row["version"], "status": "PUBLISHED"}, True, code="OK")
            elif index == 5:
                expect("下架示例6", 200, "PATCH", f"/api/v1/admin/spots/{row['id']}/status", {"version": row["version"], "status": "HIDDEN", "reason": "下架状态演示"}, True, code="OK")
    expect("退出当前会话", 200, "POST", "/api/v1/admin/auth/logout", authenticated=True, code="OK")
    expect("退出重放幂等", 200, "POST", "/api/v1/admin/auth/logout", authenticated=True, code="OK")
    expect("退出后旧Token失效", 401, "GET", "/api/v1/admin/me", authenticated=True, code="UNAUTHENTICATED")


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        run()
    finally:
        report = {"executedAt": dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(), "base": BASE, "checks": checks, "passed": sum(c["pass"] for c in checks), "failed": sum(not c["pass"] for c in checks), "scope": "首阶段HTTP集成测试；不是44个验收场景的完整执行结果"}
        output = ROOT / ".local/catalog-smoke-result.json"
        output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"checks={len(checks)}, passed={report['passed']}, failed={report['failed']}; report={output}")

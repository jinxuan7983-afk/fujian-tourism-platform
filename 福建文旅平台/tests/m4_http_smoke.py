"""M4地图与音频真实HTTP验收：运行包上的公开标注、路线适配、讲解列表、媒体Range与签名过期。

只使用本机合成身份与明确标注的演示数据；不替代真机与真实地图账号配额验收。
"""
import datetime as dt
import hashlib
import hmac
import json
import urllib.error
import urllib.request
import uuid

from password_smoke import CONFIG, ROOT, request

BASE = "http://127.0.0.1:8081"
checks = []
LABEL = "M4验收临时讲解（每次复用同一条，不删除景点讲解）"


def check(name, passed, detail=None):
    checks.append(dict(name=name, passed=bool(passed), **({"detail": detail} if detail is not None else {})))
    if not passed:
        raise AssertionError(name)


def api(method, path, body=None, token=None, expected=200, code="OK"):
    status, result = request(method, path, body, token)
    check(method + " " + path.split("?")[0], status == expected and result["code"] == code,
          dict(status=status, code=result["code"], requestId=result.get("requestId")))
    return result.get("data")


def media(url, headers=None):
    req = urllib.request.Request(BASE + url, headers=headers or {})
    try:
        response = urllib.request.urlopen(req, timeout=10)
        return response.status, dict(response.headers), response.read()
    except urllib.error.HTTPError as error:
        return error.code, dict(error.headers), error.read()


def upload_audio(token, path):
    boundary = "m4" + uuid.uuid4().hex
    content = path.read_bytes()
    payload = "".join([
        f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nAUDIO\r\n',
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{path.name}"\r\nContent-Type: audio/mpeg\r\n\r\n',
    ]).encode() + content + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(BASE + "/api/v1/assets", data=payload, method="POST", headers={
        "Authorization": "Bearer " + token, "Content-Type": "multipart/form-data; boundary=" + boundary})
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            return json.loads(response.read())["data"]
    except urllib.error.HTTPError as error:
        raise AssertionError("音频上传失败 " + str(error.code))


def sign(value):
    return hmac.new(CONFIG["mediaSecret"].encode(), value.encode(), hashlib.sha256).hexdigest()


def run():
    fixture = json.loads((ROOT / ".local/m4-fixture.json").read_text(encoding="utf-8"))
    spots = fixture["spots"]
    admin = api("POST", "/admin/auth/login", {"username": CONFIG["adminUser"], "password": CONFIG["adminPassword"]})["token"]
    try:
        # U12 地图标注
        data = api("GET", "/map/spots")
        check("默认视野返回福建范围内已发布景点", isinstance(data["items"], list) and data["bounds"]["south"] < data["bounds"]["north"])
        check("默认视野包含真实景点（三坊七巷）", any(item["id"] == spots["sanfang"] for item in data["items"]))
        check("标注字段为编号/名称/坐标/分类", set(data["items"][0]) == {"id", "name", "latitude", "longitude", "categoryName"})
        fuzhou = api("GET", "/map/spots?city=" + urllib.request.quote("福州"))
        ids = [item["id"] for item in fuzhou["items"]]
        check("城市筛选只返回该城市景点", spots["sanfang"] in ids and spots["gulangyu"] not in ids)
        api("GET", "/map/spots?south=26.0", expected=400, code="INVALID_ARGUMENT")
        api("GET", "/map/spots?south=27&north=26&west=118&east=120", expected=400, code="INVALID_ARGUMENT")
        api("GET", "/map/spots?south=26&north=26.1&west=120&east=119", expected=400, code="INVALID_ARGUMENT")
        api("GET", "/map/spots?south=91&north=92&west=118&east=120", expected=400, code="INVALID_ARGUMENT")
        box = api("GET", "/map/spots?south=26.07&north=26.10&west=119.28&east=119.31")
        check("边界内只返回范围内景点", all(26.07 <= float(i["latitude"]) <= 26.10 for i in box["items"]) and len(box["items"]) >= 2)

        # U13 路线适配
        api("GET", "/routes?fromLongitude=119.29&toSpotId=" + spots["xihu"], expected=400, code="INVALID_ARGUMENT")
        api("GET", "/routes?fromLatitude=26.08&fromLongitude=119.29&toSpotId=" + spots["xihu"] + "&mode=FLYING", expected=400, code="INVALID_ARGUMENT")
        api("GET", "/routes?fromLatitude=91&fromLongitude=119.29&toSpotId=" + spots["xihu"], expected=400, code="INVALID_ARGUMENT")
        api("GET", "/routes?fromLatitude=26.08&fromLongitude=119.29&toSpotId=999999999", expected=404, code="NOT_FOUND")
        api("GET", "/routes?fromLatitude=26.08&fromLongitude=119.29&toSpotId=999999998", expected=404, code="NOT_FOUND")
        status, result = request("GET", "/routes?fromLatitude=26.0806&fromLongitude=119.2965&toSpotId=" + spots["xihu"] + "&mode=WALKING")
        upstream_ok = status == 200 and result["code"] == "OK"
        upstream_blocked = status == 503 and result["code"] == "UPSTREAM_UNAVAILABLE"
        check("合法起终点要么返回路线要么明确上游不可用，不回显密钥", upstream_ok or upstream_blocked,
              dict(status=status, code=result["code"]))
        provider = None
        if upstream_ok:
            route = result["data"]
            provider = route.get("provider")
            check("路线距离为米、耗时为秒且折线已解压",
                  route["distanceMeters"] > 0 and route["durationSeconds"] > 0
                  and all({"latitude", "longitude"} == set(p) for p in route["points"]) and len(route["steps"]) > 0,
                  dict(distanceMeters=route["distanceMeters"], durationSeconds=route["durationSeconds"], points=len(route["points"])))
            check("路线字段与设计一致（含路线来源），不含第三方密钥或原始报文",
                  set(route) == {"provider", "mode", "distanceMeters", "durationSeconds", "points", "steps", "target"}
                  and route["provider"] in {"TENCENT", "OSRM"}, sorted(route))
        else:
            check("上游不可用时不返回折线，也不泄露密钥", "key=" not in json.dumps(result) and "GTRBZ" not in json.dumps(result))

        # U14 公开讲解
        audios = api("GET", "/spots/" + spots["sanfang"] + "/audios")
        demo = [row for row in audios if row["title"].startswith("三坊七巷")]
        check("已发布景点返回启用讲解且按排序输出",
              len(demo) == 2 and audios[0]["title"] == "三坊七巷·坊巷格局" and audios[1]["title"] == "三坊七巷·南后街",
              [row["title"] for row in audios])
        item = audios[0]
        check("讲解包含标题、文字稿、时长与受控地址",
              item["transcript"].strip() and item["durationSeconds"] > 0 and item["url"].startswith("/api/v1/media/")
              and "scope=PUBLIC_AUDIO" in item["url"])
        api("GET", "/spots/999999999/audios", expected=404, code="NOT_FOUND")

        # C03 媒体读取与签名
        status, headers, content = media(item["url"])
        total = len(content)
        check("音频完整读取为audio/mpeg", status == 200 and headers.get("Content-Type") == "audio/mpeg" and int(headers["Content-Length"]) == total)
        status, headers, chunk = media(item["url"], {"Range": "bytes=100-1099"})
        check("音频Range返回206与正确区间",
              status == 206 and headers.get("Content-Range") == f"bytes 100-1099/{total}" and len(chunk) == 1000,
              dict(status=status, range=headers.get("Content-Range")))
        status, _, _ = media(item["url"], {"Range": "bytes=99999999-"})
        check("越界Range返回416", status == 416)
        asset_id = item["url"].split("/media/")[1].split("?")[0]
        past = int(dt.datetime.now().timestamp()) - 5
        signature = sign(f"{asset_id}:PUBLIC_AUDIO:0:{item['id']}:{past}")
        expired = f"/api/v1/media/{asset_id}?scope=PUBLIC_AUDIO&subject=0&ref={item['id']}&exp={past}&signature={signature}"
        status, _, body = media(expired)
        check("签名有效但已过期返回MEDIA_LINK_EXPIRED", status == 401 and b"MEDIA_LINK_EXPIRED" in body)
        tampered = item["url"].replace("signature=", "signature=0")
        status, _, _ = media(tampered)
        check("篡改签名返回403", status == 403)

        # A16 至 A18 管理端
        status, result = request("GET", "/admin/spots/" + spots["sanfang"] + "/audios")
        check("未登录不可读取管理端讲解", status == 401)
        listing = api("GET", "/admin/spots/" + spots["sanfang"] + "/audios?page=1&size=10", token=admin)
        check("管理端分页返回total与items", listing["total"] >= 2 and len(listing["items"]) <= 10)
        api("GET", "/admin/spots/" + spots["sanfang"] + "/audios?status=BAD", token=admin, expected=400, code="INVALID_ARGUMENT")
        api("POST", "/admin/spots/" + spots["sanfang"] + "/audios", {"assetId": "1", "title": "x", "transcript": "y", "status": "ENABLED"},
            admin, 400, "INVALID_ARGUMENT")
        api("POST", "/admin/spots/" + spots["sanfang"] + "/audios", {"assetId": str(1), "title": "", "transcript": "y", "status": "ENABLED"},
            admin, 400, "INVALID_ARGUMENT")

        existing = next((row for row in listing["items"] if row["title"] == LABEL), None)
        if existing is None:
            asset = upload_audio(admin, ROOT / ".local/m4-audio/sanfang-2.mp3")
            created = api("POST", "/admin/spots/" + spots["sanfang"] + "/audios",
                          {"assetId": asset["id"], "title": LABEL, "transcript": "M4验收文字稿，与音频一致。", "sortOrder": 9, "status": "ENABLED"},
                          admin, 201)
            check("上传音频后自动读取时长，客户端不能覆盖", created["durationSeconds"] > 0 and created["mimeType"] == "audio/mpeg",
                  dict(durationSeconds=created["durationSeconds"]))
            existing = created
        temp_id = existing["id"]
        updated = api("PUT", "/admin/audios/" + temp_id,
                      {"assetId": existing["assetId"], "title": LABEL, "transcript": "M4验收文字稿，与音频一致。", "sortOrder": 9,
                       "status": "DISABLED", "version": existing["version"]}, admin)
        check("停用讲解后管理端状态正确", updated["status"] == "DISABLED")
        public_after = api("GET", "/spots/" + spots["sanfang"] + "/audios")
        check("停用讲解不出现在公开列表", all(row["id"] != temp_id for row in public_after))
        api("PUT", "/admin/audios/" + temp_id,
            {"assetId": existing["assetId"], "title": LABEL, "transcript": "M4验收文字稿，与音频一致。", "sortOrder": 9,
             "status": "ENABLED", "version": existing["version"]}, admin, 409, "VERSION_CONFLICT")
        restored = api("PUT", "/admin/audios/" + temp_id,
                       {"assetId": existing["assetId"], "title": LABEL, "transcript": "M4验收文字稿，与音频一致。", "sortOrder": 9,
                        "status": "ENABLED", "version": updated["version"]}, admin)
        check("使用最新版本恢复启用", restored["status"] == "ENABLED")
        public_again = api("GET", "/spots/" + spots["sanfang"] + "/audios")
        check("恢复启用后重新公开", any(row["id"] == temp_id for row in public_again))
        return dict(spots=spots, route_verified=upstream_ok, route_provider=provider, temp_audio=temp_id)
    finally:
        request("POST", "/admin/auth/logout", token=admin)


if __name__ == "__main__":
    report = dict(at=dt.datetime.now(dt.timezone.utc).isoformat(), scope="real HTTP on local packaged service; synthetic identity; demo spots and TTS narration",
                  checks=checks)
    try:
        report["result"] = run()
        report["complete"] = True
    except Exception as error:
        report["failure"] = str(error)[:300]
    name = "M4_真实HTTP验收_" + dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ") + ".json"
    (ROOT / "验收记录" / name).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(dict(checks=len(checks), passed=sum(c["passed"] for c in checks), failure=report.get("failure"), report=name), ensure_ascii=False))
    raise SystemExit(0 if report.get("complete") else 1)

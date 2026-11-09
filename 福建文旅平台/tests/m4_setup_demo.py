"""【历史脚本】M4最初的四条演示景点与讲解音频夹具。

已由 tests/m4_real_data.py 的11个真实景点替代；真实数据存在时本脚本拒绝运行，避免重新造出“M4演示”条目。

只通过公开接口与管理员接口写入，明确标注“M4演示”，不伪造真实经营信息。
运行：python tests/m4_setup_demo.py --force（仅在完全重置演示环境时使用）
输出：.local/m4-fixture.json（仅编号与名称，不含令牌或密钥）
"""
import json
import mimetypes
import os
import sys
import urllib.error
import urllib.request
import uuid

BASE = "http://127.0.0.1:8081/api/v1"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCAL = os.path.join(ROOT, ".local")
ADMIN_USER = "admin"
ADMIN_PASSWORD = "123456"


def call(path, method="GET", body=None, token=None, raw=False):
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = "Bearer " + token
    request = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            payload = response.read()
            return payload if raw else json.loads(payload.decode("utf-8"))
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", "replace")
        raise SystemExit(f"{method} {path} -> {error.code} {detail}")


def upload(path, purpose, token):
    boundary = "----m4" + uuid.uuid4().hex
    filename = os.path.basename(path)
    mime = mimetypes.guess_type(filename)[0] or "application/octet-stream"
    with open(path, "rb") as handle:
        content = handle.read()
    parts = []
    parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\n{purpose}\r\n".encode())
    parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: {mime}\r\n\r\n".encode())
    parts.append(content)
    parts.append(f"\r\n--{boundary}--\r\n".encode())
    data = b"".join(parts)
    request = urllib.request.Request(BASE + "/assets", data=data, method="POST", headers={
        "Authorization": "Bearer " + token,
        "Content-Type": f"multipart/form-data; boundary={boundary}",
        "Accept": "application/json",
    })
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read().decode("utf-8"))["data"]
    except urllib.error.HTTPError as error:
        raise SystemExit(f"上传 {filename} 失败：{error.code} {error.read().decode('utf-8', 'replace')}")


def login():
    result = call("/admin/auth/login", "POST", {"username": ADMIN_USER, "password": ADMIN_PASSWORD})
    return result["data"]["token"]


SPOTS = [
    {
        "key": "sanfang", "name": "M4演示·三坊七巷", "city": "福州", "categoryId": "2",
        "lat": 26.080600, "lng": 119.296500, "address": "福州市鼓楼区南后街（演示坐标）",
        "summary": "由三条坊、七条巷组成的明清古建筑街区，白墙黛瓦与马鞍墙是福州民居的典型轮廓。",
        "description": "三坊七巷位于福州老城中轴，保存两百余座明清古建筑。坊巷之间分布着脱胎漆器、油纸伞、寿山石雕等传统手工艺店铺，也曾居住过林则徐、严复、林觉民、冰心等人物。本条目为课程演示数据，坐标取街区中心位置。",
        "openHours": "演示数据：街区全天开放，部分展馆另行收费",
        "foodIntro": "演示数据：鱼丸、肉燕、锅边糊等福州小吃。",
    },
    {
        "key": "xihu", "name": "M4演示·福州西湖公园", "city": "福州", "categoryId": "1",
        "lat": 26.090800, "lng": 119.291000, "address": "福州市鼓楼区湖滨路（演示坐标）",
        "summary": "福州保留最完整的古典园林，由开化屿、谢坪屿、窑角屿三座岛屿组成。",
        "description": "西湖公园位于福州城西北，有一千七百多年历史。园内以桥堤连接三座岛屿，柳堤与荷亭是常见取景处。本条目为课程演示数据，用于测试两点步行路线。",
        "openHours": "演示数据：园区日间开放",
        "foodIntro": "演示数据：湖滨路一带的福州传统早点。",
    },
    {
        "key": "gulangyu", "name": "M4演示·鼓浪屿", "city": "厦门", "categoryId": "2",
        "lat": 24.447800, "lng": 118.067300, "address": "厦门市思明区鼓浪屿（演示坐标）",
        "summary": "岛上禁行机动车，多国风格建筑沿山势分布，日光岩为全岛最高点。",
        "description": "鼓浪屿与厦门本岛隔海相望。十九世纪末至二十世纪初，多国在岛上设立领事馆、教堂与别墅，形成万国建筑群。本条目为课程演示数据，用于测试海岛场景下的路线规划与失败提示。",
        "openHours": "演示数据：全天开放，轮渡班次以航运信息为准",
        "foodIntro": "演示数据：馅饼、肉松、海蛎煎等岛上常见点心。",
    },
    {
        "key": "xmu", "name": "M4演示·厦门大学", "city": "厦门", "categoryId": "2",
        "lat": 24.438600, "lng": 118.095400, "address": "厦门市思明区思明南路（演示坐标）",
        "summary": "依山面海的校园，嘉庚建筑群以红砖白石与燕尾脊为特征。",
        "description": "厦门大学由陈嘉庚创办，校园建筑融合闽南红砖与西式柱廊。本条目为课程演示数据，用于与鼓浪屿组成跨海路线测试。",
        "openHours": "演示数据：校园参观以学校公告为准",
        "foodIntro": "演示数据：沙茶面、土笋冻等厦门小吃。",
    },
]

AUDIO = [
    ("sanfang", "三坊七巷·坊巷格局", "sanfang-1.mp3",
     "三坊七巷位于福州市鼓楼区，由衣锦坊、文儒坊、光禄坊三条坊，以及杨桥巷、郎官巷、塔巷、黄巷、安民巷、宫巷、吉庇巷七条巷组成。这里保存着两百余座明清古建筑，被称为明清建筑博物馆。白墙黛瓦与马鞍墙头，是福州传统民居最鲜明的轮廓。", 1),
    ("sanfang", "三坊七巷·南后街", "sanfang-2.mp3",
     "南后街是三坊七巷的中轴，北接杨桥路，南抵澳门路。街上聚集了脱胎漆器、油纸伞、寿山石雕等福州传统手工艺。坊巷深处曾居住过林则徐、严复、林觉民、冰心等人物，因此有“一片三坊七巷，半部中国近现代史”的说法。", 2),
    ("gulangyu", "鼓浪屿·万国建筑", "gulangyu-1.mp3",
     "鼓浪屿位于厦门岛西南隅，与厦门本岛隔海相望。岛上禁止机动车通行，街巷依山而建。十九世纪末至二十世纪初，多国在此设立领事馆、教堂与别墅，形成风格各异的万国建筑群。日光岩是岛上最高点，登临可以俯瞰鹭江两岸。", 1),
    ("xihu", "长音频专项·西湖十景（12分钟）", "long-10min.mp3",
     "本段为媒体签名过期恢复专项使用的长音频，文字稿与音频内容一致，重复朗读西湖十景介绍。它只用于验证十分钟链接到期后的重新取链与进度恢复，不作为正式讲解内容。", 3),
]


def main():
    if not os.path.exists(os.path.join(LOCAL, "runtime.json")):
        raise SystemExit("未找到 .local/runtime.json，请先启动项目。")
    if os.path.exists(os.path.join(LOCAL, "m4-real-fixture.json")) and "--force" not in sys.argv:
        raise SystemExit("检测到真实景点数据，已跳过历史演示数据写入；确需重建请加 --force。")
    token = login()
    cover = upload(os.path.join(LOCAL, "m1-placeholder.png"), "RESOURCE_IMAGE", token)["id"]
    existing = {item["name"]: item for item in call("/admin/spots?size=50", token=token)["data"]["items"]}
    spots = {}
    for spec in SPOTS:
        current = existing.get(spec["name"])
        if current:
            call(f"/admin/spots/{current['id']}/status", "PATCH", {"status": "PUBLISHED", "version": current["version"]}, token)
            spots[spec["key"]] = current["id"]
            print("复用景点", spec["name"], current["id"])
            continue
        body = {
            "categoryId": spec["categoryId"], "name": spec["name"], "city": spec["city"], "address": spec["address"],
            "latitude": spec["lat"], "longitude": spec["lng"], "summary": spec["summary"], "description": spec["description"],
            "openHours": spec["openHours"], "foodIntro": spec["foodIntro"],
            "coverAssetId": cover, "galleryAssetIds": [], "tagIds": [],
        }
        created = call("/admin/spots", "POST", body, token)["data"]
        call(f"/admin/spots/{created['id']}/status", "PATCH", {"status": "PUBLISHED", "version": created["version"]}, token)
        spots[spec["key"]] = created["id"]
        print("新建景点", spec["name"], created["id"])

    audio_records = []
    for key, title, filename, transcript, order in AUDIO:
        path = os.path.join(LOCAL, "m4-audio", filename)
        asset = upload(path, "AUDIO", token)
        body = {"assetId": asset["id"], "title": title, "transcript": transcript, "sortOrder": order, "status": "ENABLED"}
        record = call(f"/admin/spots/{spots[key]}/audios", "POST", body, token)["data"]
        audio_records.append({"spot": key, "id": record["id"], "title": title, "assetId": asset["id"], "durationSeconds": record["durationSeconds"]})
        print("新增讲解", title, record["id"], record["durationSeconds"], "秒")

    fixture = {
        "generatedAt": __import__("datetime").datetime.now().astimezone().isoformat(),
        "note": "M4演示数据：坐标与讲解均为课程演示素材，不代表真实经营信息。",
        "spots": spots, "audios": audio_records,
    }
    with open(os.path.join(LOCAL, "m4-fixture.json"), "w", encoding="utf-8") as handle:
        json.dump(fixture, handle, ensure_ascii=False, indent=2)
    print(json.dumps({k: v for k, v in fixture.items() if k != "note"}, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())

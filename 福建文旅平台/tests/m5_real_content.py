"""把酒店、资讯、活动的演示条目替换为真实信息（房价与房量仍为演示配置，页面明确标注）。

只通过管理员接口写入；按编号更新，保留历史订单与快照。运行：python tests/m5_real_content.py
"""
import json
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8081/api/v1"

HOTELS = [
    dict(id="103", name="福州聚春园大酒店", city="福州", scenic="493", address="福州市鼓楼区东街2号",
         lat=26.081700, lng=119.302800,
         description="位于东街口，步行可达三坊七巷与南后街。平台展示的房型、价格与房量为演示配置，不构成真实报价或预订。",
         rooms={"95": ("标准双床房", "两张1.2米单人床", 2, "免费Wi-Fi、空调、独立卫浴"),
                "96": ("豪华大床房", "一张1.8米大床", 2, "免费Wi-Fi、空调、独立卫浴、办公桌")}),
    dict(id="104", name="福州西湖大酒店", city="福州", scenic="494", address="福州市鼓楼区湖滨路158号",
         lat=26.092400, lng=119.286800,
         description="临西湖公园，部分客房可望湖景。平台展示的房型、价格与房量为演示配置，不构成真实报价或预订。",
         rooms={"97": ("湖景双床房", "两张1.35米单人床", 2, "免费Wi-Fi、空调、独立卫浴、湖景"),
                "98": ("湖景大床房", "一张1.8米大床", 2, "免费Wi-Fi、空调、独立卫浴、湖景")}),
    dict(id="105", name="厦门鹭江宾馆", city="厦门", scenic="495", address="厦门市思明区鹭江道54号",
         lat=24.454500, lng=118.077800,
         description="面向鹭江，与鼓浪屿隔海相望。平台展示的房型、价格与房量为演示配置，不构成真实报价或预订。",
         rooms={"99": ("海景双床房", "两张1.35米单人床", 2, "免费Wi-Fi、空调、独立卫浴、海景"),
                "100": ("海景大床房", "一张1.8米大床", 2, "免费Wi-Fi、空调、独立卫浴、海景")}),
]

ARTICLES = [
    dict(id="44", title="福建的世界遗产：武夷山、土楼、鼓浪屿与泉州", category="NEWS",
         summary="福建现有四处世界遗产，从双遗产武夷山到宋元海洋商贸中心泉州，串起山地、土楼、海岛与港城。",
         content=("<h2>武夷山</h2><p>1999年列入世界文化与自然双重遗产，以丹霞地貌、九曲溪与岩茶文化著称。</p>"
                  "<h2>福建土楼</h2><p>2008年列入世界文化遗产，主要分布在永定、南靖、华安等地。生土夯筑的圆楼与方楼兼具居住和防御功能。</p>"
                  "<h2>鼓浪屿</h2><p>2017年以“历史国际社区”列入世界文化遗产，岛上多国风格建筑与街巷格局保存完整。</p>"
                  "<h2>泉州</h2><p>2021年“泉州：宋元中国的世界海洋商贸中心”列入世界文化遗产，包含九日山祈风石刻、清净寺、开元寺等遗产点。</p>"
                  "<p><em>本文由平台根据公开资料整理，仅用于行程参考。</em></p>")),
    dict(id="45", title="五日闽地行程：坊巷、海岛与土楼", category="GUIDE",
         summary="以福州为起点，经泉州、厦门到漳州土楼，把坊巷、海港、海岛与客家土楼串成一条五日线路。",
         content=("<h2>第一天 福州</h2><p>上午三坊七巷，下午福州西湖公园，晚间可到南后街一带品尝鱼丸与肉燕。</p>"
                  "<h2>第二天 泉州</h2><p>上午清源山老君岩，下午泉州古城（开元寺、西街），晚间面线糊。</p>"
                  "<h2>第三天 厦门</h2><p>上午鼓浪屿，下午厦门大学周边；上岛需提前预约轮渡。</p>"
                  "<h2>第四天 漳州</h2><p>前往南靖田螺坑土楼群，傍晚可住书洋镇。</p>"
                  "<h2>第五天 返程</h2><p>上午永定洪坑土楼群，下午返回。</p>"
                  "<p><em>行程为平台整理的建议，不含票价与营业时间承诺，出行前请以景区公告为准。</em></p>")),
]

ACTIVITIES = [
    dict(id="12", title="福建博物院·福建古代文明之光（常设陈列）", city="福州", scenic=None,
         location="福建博物院（福州市鼓楼区湖头街96号）",
         start="2026-01-01T09:00:00+08:00", end="2026-12-31T17:00:00+08:00",
         content="<p>常设陈列以福建考古发现与海上丝绸之路文物为主线。开放时间与预约方式以馆方公告为准。</p>"),
    dict(id="13", title="三坊七巷·非遗展示（常设）", city="福州", scenic="493",
         location="三坊七巷历史文化街区",
         start="2026-01-01T09:00:00+08:00", end="2026-12-31T18:00:00+08:00",
         content="<p>街区内的非遗展示与手作体验为常设项目，具体场次与参与方式以现场安排为准。</p>"),
]


def call(path, method="GET", body=None, token=None):
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    request = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.loads(response.read())["data"]
    except urllib.error.HTTPError as error:
        raise SystemExit(f"{method} {path} -> {error.code} {error.read().decode('utf-8', 'replace')}")


def main():
    token = call("/admin/auth/login", "POST", {"username": "admin", "password": "123456"})["token"]
    try:
        for spec in HOTELS:
            hotel = call("/admin/hotels/" + spec["id"], token=token)
            body = {
                "name": spec["name"], "city": spec["city"], "scenicId": spec["scenic"], "address": spec["address"],
                "latitude": spec["lat"], "longitude": spec["lng"], "description": spec["description"],
                "coverAssetId": hotel["coverAssetId"], "galleryAssetIds": hotel.get("galleryAssetIds", []),
                "version": hotel["version"],
            }
            updated = call("/admin/hotels/" + spec["id"], "PUT", body, token)
            print("酒店", updated["name"], spec["id"])
            rooms = {row["id"]: row for row in call(f"/admin/hotels/{spec['id']}", token=token).get("roomTypes", [])}
            detail_rooms = {row["id"]: row for row in call("/admin/room-types?size=50&hotelId=" + spec["id"], token=token)["items"]}
            for room_id, (name, bed, guests, facilities) in spec["rooms"].items():
                current = detail_rooms.get(room_id)
                if not current:
                    print("  缺少房型", room_id); continue
                call("/admin/room-types/" + room_id, "PUT", {
                    "hotelId": spec["id"], "name": name, "bedDescription": bed, "maxGuests": guests,
                    "facilities": facilities, "coverAssetId": current.get("coverAssetId"),
                    "status": "ENABLED", "version": current["version"],
                }, token)
                print("  房型", name, room_id)

        for spec in ARTICLES:
            article = call("/admin/articles/" + spec["id"], token=token)
            call("/admin/articles/" + spec["id"], "PUT", {
                "title": spec["title"], "category": spec["category"], "summary": spec["summary"],
                "coverAssetId": article["coverAssetId"], "content": spec["content"], "version": article["version"],
            }, token)
            print("资讯", spec["title"])

        for spec in ACTIVITIES:
            activity = call("/admin/activities/" + spec["id"], token=token)
            call("/admin/activities/" + spec["id"], "PUT", {
                "title": spec["title"], "scenicId": spec["scenic"], "city": spec["city"],
                "location": spec["location"], "startAt": spec["start"], "endAt": spec["end"],
                "coverAssetId": activity["coverAssetId"], "content": spec["content"], "version": activity["version"],
            }, token)
            print("活动", spec["title"])
    finally:
        call("/admin/auth/logout", "POST", token=token)


if __name__ == "__main__":
    main()

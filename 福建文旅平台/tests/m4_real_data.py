"""把演示景点替换为真实景点数据：真实名称、地址、GCJ02坐标、介绍与开放说明。

- 只通过管理员接口写入，不直接改库；
- 幂等：按名称复用，重复运行只更新；
- 下线其余已发布测试景点（HIDDEN，保留历史订单与审计）；
- 封面为平台自制示意图（tests/make_demo_covers.py），不使用外部图片。
运行：python tests/m4_real_data.py
"""
import json
import os
import urllib.error
import urllib.request
import uuid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = "http://127.0.0.1:8081/api/v1"
LOCAL = os.path.join(ROOT, ".local")
COVERS = os.path.join(LOCAL, "m4-covers")
FIXTURE = os.path.join(LOCAL, "m4-real-fixture.json")

# 分类：1 自然风光 / 2 历史人文 / 3 非遗文化；标签：1 山海风光 / 2 闽都文化 / 3 世遗探访 / 4 亲子出游
SPOTS = [
    dict(slug="sanfang", old="M4演示·三坊七巷", name="三坊七巷", city="福州", category="2", tags=["2", "3"],
         address="福州市鼓楼区南后街", lat=26.080600, lng=119.296500,
         summary="由三条坊、七条巷组成的明清古建筑街区，被誉为“里坊制度活化石”和“明清建筑博物馆”。",
         description="三坊七巷位于福州老城中轴，南后街贯穿其间。街区保存两百余座明清古建筑，白墙黛瓦与马鞍墙是福州民居的典型特征。坊巷内分布脱胎漆器、油纸伞、寿山石雕等传统手工艺店铺，也曾居住林则徐、严复、林觉民、冰心等人物。",
         hours="街区全天开放，部分展馆约 8:30–17:00，以现场公告为准",
         food="鱼丸、肉燕、锅边糊、芋泥等福州传统小吃。"),
    dict(slug="xihu", old="M4演示·福州西湖公园", name="福州西湖公园", city="福州", category="1", tags=["1", "4"],
         address="福州市鼓楼区湖滨路70号", lat=26.090800, lng=119.291000,
         summary="福州保留最完整的古典园林，开化、谢坪、窑角三座岛屿以桥堤相连。",
         description="西湖公园位于福州城西北，有千余年历史。园内柳堤卧波、荷亭唱晚，三座岛屿由步云桥、飞虹桥等连接，是市民晨练与赏荷的常去处。",
         hours="日间开放，闭园时间随季节调整，以公园公告为准",
         food="湖滨路一带的福州传统早点与甜品。"),
    dict(slug="gulangyu", old="M4演示·鼓浪屿", name="鼓浪屿", city="厦门", category="2", tags=["3", "1"],
         address="厦门市思明区鼓浪屿街道", lat=24.447800, lng=118.067300,
         summary="岛上禁行机动车，多国风格建筑沿山势分布，2017年列入世界文化遗产。",
         description="鼓浪屿与厦门本岛隔海相望，街巷依山而建。十九世纪末至二十世纪初，多国在岛上设立领事馆、教堂与别墅，形成风格各异的建筑群。日光岩为全岛最高点，可俯瞰鹭江两岸；钢琴博物馆与风琴博物馆记录着“琴岛”的由来。",
         hours="全天开放，轮渡班次与上岛预约以航运及景区公告为准",
         food="馅饼、肉松、海蛎煎、沙茶面等闽南风味。"),
    dict(slug="xmu", old="M4演示·厦门大学", name="厦门大学", city="厦门", category="2", tags=["4"],
         address="厦门市思明区思明南路422号", lat=24.438600, lng=118.095400,
         summary="依山面海的校园，嘉庚建筑群以红砖白石、燕尾脊与西式柱廊相融。",
         description="厦门大学由陈嘉庚于1921年创办。思明校区背靠五老峰、面朝大海，群贤楼群、建南楼群等嘉庚式建筑以“穿西装、戴斗笠”著称。校园参观通常需提前预约，具体以学校公告为准。",
         hours="校园参观需预约，开放时段以学校公告为准",
         food="沙茶面、土笋冻、花生汤等厦门小吃。"),
    dict(slug="qingyuan", old=None, name="清源山", city="泉州", category="1", tags=["1", "3"],
         address="泉州市丰泽区清源山风景名胜区", lat=24.941000, lng=118.578000,
         summary="泉州城北的道教名山，老君岩石造像为全国重点文物保护单位。",
         description="清源山主峰海拔约498米，山间有老君岩、弥陀岩、碧霄岩等石刻造像，其中宋代老君岩石像是我国现存最大的道教石雕。山中摩崖石刻与宗教遗迹密集，是泉州世界遗产的组成部分。",
         hours="约 8:00–17:30，以景区公告为准",
         food="面线糊、牛肉羹、润饼菜等泉州风味。"),
    dict(slug="tianluokeng", old=None, name="田螺坑土楼群", city="漳州", category="2", tags=["3"],
         address="漳州市南靖县书洋镇上坂村", lat=24.577400, lng=117.062100,
         summary="由一座方楼、三座圆楼和一座椭圆楼组成的土楼群，俗称“四菜一汤”。",
         description="田螺坑土楼群位于南靖县书洋镇，五座土楼依山就势、错落排列，被形象地称为“四菜一汤”。土楼以生土夯筑，兼具居住与防御功能，是福建土楼世界文化遗产的重要组成。",
         hours="约 8:00–18:00，以景区公告为准",
         food="客家酿豆腐、梅菜扣肉、竹筒饭。"),
    dict(slug="meizhou", old=None, name="湄洲岛妈祖祖庙", city="莆田", category="3", tags=["3"],
         address="莆田市秀屿区湄洲岛宫下村", lat=25.089700, lng=119.110800,
         summary="妈祖信仰祖庭，依山面海，妈祖祭典列入国家级非物质文化遗产。",
         description="湄洲岛是妈祖的故乡，祖庙始建于宋代，沿中轴线依山而建，由牌坊、正殿、寝殿等组成。每年妈祖诞辰与升天日，海内外信众来此进香；妈祖祭典与“妈祖信俗”已被列入非物质文化遗产名录。",
         hours="约 7:00–18:00，以祖庙公告为准",
         food="妈祖面、炝肉、荔枝肉等莆田菜。"),
    dict(slug="dajinhu", old=None, name="泰宁大金湖", city="三明", category="1", tags=["1"],
         address="三明市泰宁县大金湖景区", lat=26.895000, lng=117.118000,
         summary="丹霞地貌与湖泊相映，以水上丹霞、峡谷与岩穴文化为特色。",
         description="大金湖位于泰宁世界地质公园内，湖面开阔，两岸丹霞赤壁与深切峡谷相间。乘船可览甘露岩寺、水上一线天等景点；泰宁还是“汉唐古镇、两宋名城”，人文遗存丰富。",
         hours="游船班次约 8:00–16:00，以景区公告为准",
         food="泰宁擂茶、暖菇包、状元糍。"),
    dict(slug="wuyishan", old=None, name="武夷山天游峰", city="南平", category="1", tags=["1", "3"],
         address="南平市武夷山市武夷山风景名胜区", lat=27.724000, lng=117.679000,
         summary="武夷山九曲溪畔的观景高点，登顶可俯瞰群峰与九曲溪。",
         description="天游峰位于武夷山风景区中部，海拔约408米，石阶沿岩壁而上，是俯瞰九曲溪与丹霞峰林的传统观景点。武夷山以丹霞地貌、九曲溪竹筏与岩茶文化闻名，1999年列入世界文化与自然双重遗产。",
         hours="约 6:30–18:00，随季节调整，以景区公告为准",
         food="岚谷熏鹅、文公菜、武夷岩茶。"),
    dict(slug="hongkeng", old=None, name="永定洪坑土楼群", city="龙岩", category="2", tags=["3"],
         address="龙岩市永定区湖坑镇洪坑村", lat=24.658000, lng=116.978000,
         summary="客家土楼聚落，振成楼、福裕楼、奎聚楼等沿溪而建。",
         description="洪坑村保存三十余座土楼，形式涵盖圆楼、方楼与五凤楼。振成楼按八卦布局，内部以中西合璧的装饰著称；福裕楼、奎聚楼等同为全国重点文物保护单位，是了解客家宗族与夯土营造的窗口。",
         hours="约 8:00–17:30，以景区公告为准",
         food="客家酿豆腐、盐焗鸡、芋子包。"),
    dict(slug="taimushan", old=None, name="太姥山", city="宁德", category="1", tags=["1"],
         address="宁德市福鼎市太姥山镇", lat=27.074000, lng=120.190000,
         summary="花岗岩峰林地貌，以“峰险、石奇、洞幽、雾幻”著称。",
         description="太姥山位于福鼎市东南，三面临海。景区内花岗岩石峰、石蛋与洞穴密集，一线天、夫妻峰、九鲤湖等为常见游线；山中寺庙与摩崖石刻众多，兼具山海景观与人文遗迹。",
         hours="约 7:00–17:30，以景区公告为准",
         food="福鼎肉片、槟榔芋、白茶。"),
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


def upload_cover(path, token):
    boundary = "cover" + uuid.uuid4().hex
    content = open(path, "rb").read()
    payload = "".join([
        f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nRESOURCE_IMAGE\r\n',
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{os.path.basename(path)}"\r\nContent-Type: image/png\r\n\r\n',
    ]).encode() + content + f"\r\n--{boundary}--\r\n".encode()
    request = urllib.request.Request(BASE + "/assets", data=payload, method="POST", headers={
        "Authorization": "Bearer " + token, "Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(request, timeout=40) as response:
        return json.loads(response.read())["data"]["id"]


def main():
    token = call("/admin/auth/login", "POST", {"username": "admin", "password": "123456"})["token"]
    fixture = {"covers": {}, "spots": {}}
    if os.path.exists(FIXTURE):
        fixture = json.load(open(FIXTURE, encoding="utf-8"))
    try:
        existing = {item["name"]: item for item in call("/admin/spots?size=50", token=token)["items"]}
        for spec in SPOTS:
            current = existing.get(spec["name"])
            if current is None and spec["old"]:
                current = existing.get(spec["old"])
            cover_id = fixture["covers"].get(spec["slug"])
            cover_path = os.path.join(COVERS, spec["slug"] + ".png")
            if not cover_id and os.path.exists(cover_path):
                cover_id = upload_cover(cover_path, token)
                fixture["covers"][spec["slug"]] = cover_id
            if current is None and not cover_id:
                raise SystemExit(f"缺少封面：{spec['slug']}")
            body = {
                "categoryId": spec["category"], "name": spec["name"], "city": spec["city"], "address": spec["address"],
                "latitude": spec["lat"], "longitude": spec["lng"], "summary": spec["summary"],
                "description": spec["description"], "openHours": spec["hours"], "foodIntro": spec["food"],
                "coverAssetId": cover_id or current.get("coverAssetId"), "galleryAssetIds": [], "tagIds": spec["tags"],
            }
            if current is None:
                created = call("/admin/spots", "POST", body, token)
                call(f"/admin/spots/{created['id']}/status", "PATCH", {"status": "PUBLISHED", "version": created["version"]}, token)
                fixture["spots"][spec["slug"]] = created["id"]
                print("新增真实景点", spec["name"], created["id"])
            else:
                body["version"] = current["version"]
                updated = call(f"/admin/spots/{current['id']}", "PUT", body, token)
                if updated["status"] != "PUBLISHED":
                    call(f"/admin/spots/{current['id']}/status", "PATCH", {"status": "PUBLISHED", "version": updated["version"]}, token)
                fixture["spots"][spec["slug"]] = current["id"]
                print("更新真实景点", spec["name"], current["id"], "原名" if current["name"] != spec["name"] else "")

        keep = {str(v) for v in fixture["spots"].values()}
        for item in call("/admin/spots?size=50&status=PUBLISHED", token=token)["items"]:
            if item["id"] not in keep:
                call(f"/admin/spots/{item['id']}/status", "PATCH",
                     {"status": "HIDDEN", "version": item["version"], "reason": "测试数据下线，替换为真实景点信息"}, token)
                print("下线测试景点", item["name"], item["id"])

        json.dump(fixture, open(FIXTURE, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
        print(json.dumps(fixture["spots"], ensure_ascii=False))
    finally:
        call("/admin/auth/logout", "POST", token=token)


if __name__ == "__main__":
    main()

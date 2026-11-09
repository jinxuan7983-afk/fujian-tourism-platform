"""在空库上写入唯一的真实数据：1个管理员、3个分类、4个标签、11个景点、3段讲解、
3家酒店与房型/90天房量、2篇资讯、2个常设活动。不含任何测试夹具。

前置：独立备份已完成，目标为新的空库，后端已完成迁移。禁止对有业务数据的库重跑。
运行：python tests/seed_real.py
"""
import json
import os
import sys

import subprocess
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from m4_real_data import SPOTS  # noqa: E402
from m4_setup_demo import AUDIO  # noqa: E402
from m5_real_content import ACTIVITIES, ARTICLES, HOTELS  # noqa: E402
from seed_support import call, upload  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCAL = os.path.join(ROOT, ".local")
COVERS = os.path.join(LOCAL, "m4-covers")
AUDIO_DIR = os.path.join(LOCAL, "m4-audio")
CONFIG = json.load(open(os.path.join(LOCAL, "runtime.json"), encoding="utf-8-sig"))

CATEGORIES = ["自然风光", "历史人文", "非遗文化"]
TAGS = ["山海风光", "闽都文化", "世遗探访", "亲子出游"]

ROOMS = {
    "103": [("标准双床房", "两张1.2米单人床", 2, "免费Wi-Fi、空调、独立卫浴", 48000),
            ("豪华大床房", "一张1.8米大床", 2, "免费Wi-Fi、空调、独立卫浴、办公桌", 62000)],
    "104": [("湖景双床房", "两张1.35米单人床", 2, "免费Wi-Fi、空调、独立卫浴、湖景", 56000),
            ("湖景大床房", "一张1.8米大床", 2, "免费Wi-Fi、空调、独立卫浴、湖景", 72000)],
    "105": [("海景双床房", "两张1.35米单人床", 2, "免费Wi-Fi、空调、独立卫浴、海景", 58000),
            ("海景大床房", "一张1.8米大床", 2, "免费Wi-Fi、空调、独立卫浴、海景", 76000)],
}


def admin_hash():
    dumps = sorted(name for name in os.listdir(os.path.join(LOCAL, "backup")) if name.startswith("db-"))
    if not dumps:
        raise SystemExit("未找到数据库备份，无法复用管理员口令哈希")
    data = json.load(open(os.path.join(LOCAL, "backup", dumps[-1]), encoding="utf-8"))
    row = next(item for item in data["admin_user"] if item["username"] == "admin")
    return row["password_hash"]


def seed_sql():
    # 标准库调用本机mysql客户端；兼容新库首次启动已经初始化的三类/四标签。
    port = int(os.environ.get('TOURISM_SEED_DB_PORT', CONFIG['dbPort']))
    command = [str(Path(CONFIG['mysqlHome']) / 'bin/mysql.exe'), '--no-defaults', '--protocol=TCP', '-h127.0.0.1',
               f'--port={port}', '-ufujian_app', '--default-character-set=utf8mb4', '--batch', '--raw', '--skip-column-names', 'fujian_tourism']
    env = os.environ.copy(); env['MYSQL_PWD'] = CONFIG['dbPassword']
    def sql(statement):
        result = subprocess.run(command, input=statement, encoding='utf-8', env=env, capture_output=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
        if result.returncode:
            raise SystemExit('真实数据初始化SQL失败；未输出口令或SQL正文')
        return result.stdout.strip()
    occupied = sql('SELECT (SELECT COUNT(*) FROM scenic_spot)+(SELECT COUNT(*) FROM app_user)+(SELECT COUNT(*) FROM booking_order)+(SELECT COUNT(*) FROM hotel)+(SELECT COUNT(*) FROM article)+(SELECT COUNT(*) FROM activity)+(SELECT COUNT(*) FROM travel_note)+(SELECT COUNT(*) FROM file_asset);')
    if occupied != '0':
        raise SystemExit('目标库已有资源、用户或订单，拒绝覆盖；请使用新的空库或事先完成独立备份与审核。')
    if int(sql('SELECT COUNT(*) FROM admin_user;')) > 1:
        raise SystemExit('目标库有多个管理员，拒绝覆盖。')
    existing_admin = sql('SELECT id,username FROM admin_user ORDER BY id;')
    if existing_admin not in ('', '1\tadmin'):
        raise SystemExit('管理员身份与基线不同，拒绝继续。')
    text = lambda value: "CONVERT(0x" + value.encode('utf-8').hex() + " USING utf8mb4)"
    statements = ["INSERT INTO admin_user(id,username,password_hash,display_name,status,failed_attempts,created_at,updated_at,version) VALUES (1,'admin'," + text(admin_hash()) + ",'文旅管理员','ENABLED',0,NOW(),NOW(),1) ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash);"]
    for table, names in [('scenic_category', CATEGORIES), ('resource_tag', TAGS)]:
        existing = sql(f'SELECT id,name FROM {table} ORDER BY id;').splitlines()
        if existing and existing != [str(index) + '\t' + name for index, name in enumerate(names, 1)]:
            raise SystemExit('目标库字典与真实数据基线不同，拒绝继续。')
        if not existing:
            for index, name in enumerate(names, 1):
                extra_columns, extra_values = (',sort_order', ',' + str(index)) if table == 'scenic_category' else ('', '')
                statements.append(f"INSERT INTO {table}(id,name,status,created_at,updated_at{extra_columns}) VALUES ({index},{text(name)},'ENABLED',NOW(),NOW(){extra_values});")
    sql('START TRANSACTION;\n' + '\n'.join(statements) + '\nCOMMIT;')


def main():
    seed_sql()
    token = call("/admin/auth/login", "POST", {"username": "admin", "password": "123456"})["token"]
    covers, spot_ids = {}, {}
    try:
        for spec in SPOTS:
            cover = upload(os.path.join(COVERS, spec["slug"] + ".png"), "RESOURCE_IMAGE", token)
            covers[spec["slug"]] = cover
            body = {
                "categoryId": spec["category"], "name": spec["name"], "city": spec["city"], "address": spec["address"],
                "latitude": spec["lat"], "longitude": spec["lng"], "summary": spec["summary"],
                "description": spec["description"], "openHours": spec["hours"], "foodIntro": spec["food"],
                "coverAssetId": cover, "galleryAssetIds": [], "tagIds": spec["tags"],
            }
            created = call("/admin/spots", "POST", body, token)
            call(f"/admin/spots/{created['id']}/status", "PATCH", {"status": "PUBLISHED", "version": created["version"]}, token)
            spot_ids[spec["slug"]] = created["id"]
            print("景点", spec["name"], created["id"])

        for key, title, filename, transcript, order in AUDIO:
            if key == "xihu":
                continue  # 长音频专项不再随种子写入，避免公开列表出现重复朗读
            asset = upload(os.path.join(AUDIO_DIR, filename), "AUDIO", token)
            call(f"/admin/spots/{spot_ids[key]}/audios", "POST",
                 {"assetId": asset, "title": title, "transcript": transcript, "sortOrder": order, "status": "ENABLED"}, token)
            print("讲解", title)

        hotel_ids = {}
        for spec in HOTELS:
            scenic = spot_ids[{"493": "sanfang", "494": "xihu", "495": "gulangyu"}[spec["scenic"]]]
            cover = covers[{"103": "sanfang", "104": "xihu", "105": "gulangyu"}[spec["id"]]]
            hotel = call("/admin/hotels", "POST", {
                "name": spec["name"], "city": spec["city"], "scenicId": scenic, "address": spec["address"],
                "latitude": spec["lat"], "longitude": spec["lng"], "description": spec["description"],
                "coverAssetId": cover, "galleryAssetIds": [],
            }, token)
            call(f"/admin/hotels/{hotel['id']}/status", "PATCH", {"status": "PUBLISHED", "version": hotel["version"]}, token)
            hotel_ids[spec["name"]] = hotel["id"]
            for name, bed, guests, facilities, price in ROOMS[spec["id"]]:
                room = call("/admin/room-types", "POST", {
                    "hotelId": hotel["id"], "name": name, "bedDescription": bed, "maxGuests": guests,
                    "facilities": facilities, "status": "ENABLED",
                }, token)
                days = []
                for offset in range(90):
                    day = (__import__("datetime").date.today() + __import__("datetime").timedelta(days=offset)).isoformat()
                    days.append({"date": day, "priceCents": price, "totalCount": 20, "saleStatus": "OPEN"})
                for start in range(0, 90, 30):
                    call(f"/admin/room-types/{room['id']}/calendar", "PUT", {"days": days[start:start + 30]}, token)
            print("酒店", spec["name"], hotel["id"])

        for spec in ARTICLES:
            cover = covers["gulangyu" if spec["id"] == "44" else "sanfang"]
            article = call("/admin/articles", "POST", {
                "title": spec["title"], "category": spec["category"], "summary": spec["summary"],
                "coverAssetId": cover, "content": spec["content"],
            }, token)
            call(f"/admin/articles/{article['id']}/status", "PATCH", {"version": article["version"], "status": "PUBLISHED"}, token)
            print("资讯", spec["title"], article["id"])

        for spec in ACTIVITIES:
            cover = covers["xihu" if spec["id"] == "12" else "sanfang"]
            activity = call("/admin/activities", "POST", {
                "title": spec["title"], "scenicId": None if spec["id"] == "12" else spot_ids.get("sanfang"),
                "city": spec["city"], "location": spec["location"], "startAt": spec["start"], "endAt": spec["end"],
                "coverAssetId": cover, "content": spec["content"],
            }, token)
            call(f"/admin/activities/{activity['id']}/status", "PATCH", {"version": activity["version"], "status": "PUBLISHED"}, token)
            print("活动", spec["title"], activity["id"])

        fixture = {"spots": spot_ids, "hotels": hotel_ids, "covers": covers}
        json.dump(fixture, open(os.path.join(LOCAL, "real-data-fixture.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)
        compat = {"generatedAt": __import__("datetime").datetime.now().astimezone().isoformat(),
                  "note": "真实数据种子；编号用于回归脚本。", "spots": spot_ids, "audios": []}
        json.dump(compat, open(os.path.join(LOCAL, "m4-fixture.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=2)
        print(json.dumps(fixture["spots"], ensure_ascii=False))
    finally:
        call("/admin/auth/logout", "POST", token=token)


if __name__ == "__main__":
    main()

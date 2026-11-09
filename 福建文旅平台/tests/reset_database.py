"""清空业务表（保留 flyway_schema_history），用于把测试数据整体移除。

必须显式传 --yes；执行前请确认已备份（见 .local/backup）。
运行：python tests/reset_database.py --yes
"""
import json
import os
import sys

import pymysql

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG = json.load(open(os.path.join(ROOT, ".local", "runtime.json"), encoding="utf-8"))
KEEP = {"flyway_schema_history"}


def main():
    if "--yes" not in sys.argv:
        raise SystemExit("未执行：该操作会清空所有业务表。确认后加 --yes")
    conn = pymysql.connect(host="127.0.0.1", port=CONFIG["dbPort"], user="fujian_app",
                           password=CONFIG["dbPassword"], database="fujian_tourism", charset="utf8mb4", autocommit=True)
    cur = conn.cursor()
    cur.execute("SELECT table_name FROM information_schema.tables WHERE table_schema='fujian_tourism'")
    tables = [row[0] for row in cur.fetchall() if row[0] not in KEEP]
    cur.execute("SET FOREIGN_KEY_CHECKS=0")
    cleared = {}
    for table in tables:
        cur.execute(f"SELECT COUNT(*) FROM `{table}`")
        cleared[table] = cur.fetchone()[0]
        cur.execute(f"TRUNCATE TABLE `{table}`")
    cur.execute("SET FOREIGN_KEY_CHECKS=1")
    print(json.dumps({"tables": len(tables), "rowsRemoved": sum(cleared.values()), "cleared": cleared}, ensure_ascii=False))
    conn.close()


if __name__ == "__main__":
    main()

"""锁定回归测试：仅重置本项目3307数据库中的专用lock_smoke账号。"""
import datetime as dt
import json
import os
import subprocess

import catalog_smoke as suite
from password_smoke import OLD as FIXTURE_PASSWORD, FIXTURE_HASH


def fixture(sql):
    config = suite.CONFIG
    environment = os.environ.copy()
    environment["MYSQL_PWD"] = config["dbPassword"]
    client = str(__import__("pathlib").Path(config["mysqlHome"]) / "bin/mysql.exe")
    result = subprocess.run([client, "--no-defaults", "--protocol=TCP", "-h", "127.0.0.1", "--port=" + str(config["dbPort"]), "-u", "fujian_app", "--default-character-set=utf8mb4", "fujian_tourism"], input=sql, text=True, encoding="utf-8", env=environment, capture_output=True)
    if result.returncode:
        raise RuntimeError("专用测试账号准备失败，请核对项目数据库配置")


def run():
    fixture(f"""INSERT INTO admin_user(username,password_hash,display_name,status,created_at,updated_at)
      VALUES ('lock_smoke','{FIXTURE_HASH}','锁定测试专用','ENABLED',NOW(),NOW())
      ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash),failed_attempts=0,locked_until=NULL,status='ENABLED';""")
    path = "/api/v1/admin/auth/login"
    for index in range(1, 6):
        suite.expect(f"专用账号错误密码第{index}次", 429 if index == 5 else 401, "POST", path, {"username": "lock_smoke", "password": "incorrect-smoke"}, code="RATE_LIMITED" if index == 5 else "UNAUTHENTICATED")
    suite.expect("锁定期内正确密码仍被拒绝", 429, "POST", path, {"username": "lock_smoke", "password": FIXTURE_PASSWORD}, code="RATE_LIMITED")
    fixture("UPDATE admin_user SET locked_until=DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE username='lock_smoke';")
    result = suite.expect("已过锁定期正确密码恢复登录", 200, "POST", path, {"username": "lock_smoke", "password": FIXTURE_PASSWORD}, code="OK")
    suite.token = result["token"]
    suite.expect("专用测试账号退出", 200, "POST", "/api/v1/admin/auth/logout", authenticated=True, code="OK")
    suite.expect("不存在接口返回统一404", 404, "GET", "/api/v1/no-such-smoke-endpoint", code="NOT_FOUND")


if __name__ == "__main__":
    try:
        run()
    finally:
        try:
            fixture("UPDATE admin_user SET status='DISABLED' WHERE username='lock_smoke'; UPDATE auth_session s JOIN admin_user a ON a.id=s.admin_id SET s.revoked_at=NOW() WHERE a.username='lock_smoke' AND s.revoked_at IS NULL;")
        finally:
            report = {"executedAt": dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(), "scope": "真实数据库锁定与404回归；使用独立lock_smoke账号，未锁定主账号", "checks": suite.checks, "passed": sum(c["pass"] for c in suite.checks), "failed": sum(not c["pass"] for c in suite.checks), "completed": len(suite.checks) == 9 and all(c["pass"] for c in suite.checks)}
            output = suite.ROOT / ("验收记录/登录锁定回归_" + dt.datetime.now().strftime("%Y%m%d_%H%M%S") + ".json")
            output.parent.mkdir(exist_ok=True)
            output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"checks={len(suite.checks)}, passed={report['passed']}, failed={report['failed']}")

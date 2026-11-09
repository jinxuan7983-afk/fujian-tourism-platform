"""真实HTTP与数据库回归；只重置专用测试账号，最后禁用并撤销其会话。标准库运行。"""
import concurrent.futures
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import subprocess
import threading
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
CONFIG = json.loads((ROOT / ".local/runtime.json").read_text(encoding="utf-8-sig"))
BASE = "http://127.0.0.1:8081/api/v1"
ACCOUNT = "password_smoke"
OTHER = "password_other_smoke"
# 仅用于本地夹具；由项目BCrypt生成，不是任何真实管理员的密码或哈希。
OLD = "FixtureOnly_12345678"
FIXTURE_HASH = "$2a$10$e4UxSRzZ2khMnupa8Tcez.LdNPunaKOcbpL48v2nZF5x0rKTk/oDS"
NEW = "景" * 22 + "Aa12xx"  # 72个UTF-8字节，验证BCrypt边界。
checks = []
PASSWORD_PATH = "/admin/me/password"


def sql(statement):
    environment = os.environ.copy()
    environment["MYSQL_PWD"] = CONFIG["dbPassword"]
    command = [str(Path(CONFIG["mysqlHome"]) / "bin/mysql.exe"), "--no-defaults", "--protocol=TCP", "-h", "127.0.0.1", "--port=" + str(CONFIG["dbPort"]), "-u", "fujian_app", "--default-character-set=utf8mb4", "--batch", "--raw", "--skip-column-names", "fujian_tourism"]
    result = subprocess.run(command, input=statement, text=True, encoding="utf-8", env=environment, capture_output=True)
    if result.returncode:
        raise RuntimeError("专用测试数据库操作失败；未输出SQL或凭证")
    return result.stdout.strip()


def prepare():
    for username in (ACCOUNT, OTHER):
        sql(f"""INSERT INTO admin_user(username,password_hash,display_name,status,created_at,updated_at)
          VALUES ('{username}','{FIXTURE_HASH}','改密回归专用','ENABLED',NOW(),NOW())
          ON DUPLICATE KEY UPDATE password_hash=VALUES(password_hash),failed_attempts=0,locked_until=NULL,status='ENABLED';
          UPDATE auth_session s JOIN admin_user a ON a.id=s.admin_id SET s.revoked_at=NOW() WHERE a.username='{username}' AND s.revoked_at IS NULL;""")


def request(method, path, body=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    outgoing = None if body is None else json.dumps(body, ensure_ascii=False).encode()
    req = urllib.request.Request(BASE + path, data=outgoing, headers=headers, method=method)
    try:
        response = urllib.request.urlopen(req, timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    return response.status, json.loads(response.read())


def check(name, condition, status=None, request_id=None, details=None):
    row = {"name": name, "pass": bool(condition)}
    if status is not None:
        row["status"] = status
    if request_id:
        row["requestId"] = request_id
    if details is not None:
        row["details"] = details
    checks.append(row)
    if not condition:
        raise AssertionError(name)


def expect(name, expected, method, path, body=None, token=None, code="OK"):
    status, result = request(method, path, body, token)
    check(name, status == expected and result.get("code") == code, status, result.get("requestId"))
    return result


def login(name, username=ACCOUNT, password=OLD):
    return expect(name, 200, "POST", "/admin/auth/login", {"username": username, "password": password})["data"]["token"]


def change(old=OLD, new=NEW):
    return {"oldPassword": old, "newPassword": new}


def run():
    prepare()
    expect("无会话不能改密", 401, "POST", PASSWORD_PATH, change(), code="UNAUTHENTICATED")
    expect("登录过长UTF8密码返回400而非500", 400, "POST", "/admin/auth/login", {"username": ACCOUNT, "password": "景" * 25}, code="INVALID_ARGUMENT")
    first = login("专用管理员第一次登录")
    second = login("专用管理员第二个会话")
    other = login("另一个专用管理员登录", OTHER)
    expect("原密码错误返回400", 400, "POST", PASSWORD_PATH, change(old="incorrect"), first, "INVALID_ARGUMENT")
    expect("输入原密码错误不会退出当前会话", 200, "GET", "/admin/me", token=first)
    for name, body in [
        ("新密码过短拒绝", change(new="Abc1234")),
        ("新密码无数字拒绝", change(new="OnlyLetters")),
        ("新密码无字母拒绝", change(new="1234567890")),
        ("新密码与原密码相同拒绝", change(new=OLD)),
        ("新密码超过72字节拒绝", change(new=NEW + "x")),
        ("原密码超过72字节拒绝", change(old="景" * 25)),
        ("新密码控制字符拒绝", change(new="Valid123\n")),
        ("不允许指定其他管理员", dict(change(), adminId="1")),
        ("必填字段缺失拒绝", {"oldPassword": OLD}),
    ]:
        expect(name, 400, "POST", PASSWORD_PATH, body, first, "INVALID_ARGUMENT")
    result = expect("合法72字节新密码修改成功", 200, "POST", PASSWORD_PATH, change(), first)
    check("改密返回Ack且无密码字段", result["data"] == {"acknowledged": True})
    expect("当前旧会话被撤销", 401, "GET", "/admin/me", token=first, code="UNAUTHENTICATED")
    expect("其他终端旧会话被撤销", 401, "GET", "/admin/me", token=second, code="UNAUTHENTICATED")
    expect("旧会话不能再次改密", 401, "POST", PASSWORD_PATH, change(), first, "UNAUTHENTICATED")
    expect("其他管理员会话不受影响", 200, "GET", "/admin/me", token=other)
    expect("旧密码无法重新登录", 401, "POST", "/admin/auth/login", {"username": ACCOUNT, "password": OLD}, code="UNAUTHENTICATED")
    fresh = login("新密码可以重新登录", password=NEW)
    expect("新会话退出", 200, "POST", "/admin/auth/logout", token=fresh)
    expect("退出后会话失效", 401, "GET", "/admin/me", token=fresh, code="UNAUTHENTICATED")
    stored_hash = sql(f"SELECT password_hash FROM admin_user WHERE username='{ACCOUNT}';")
    check("数据库存BCrypt哈希而非明文", stored_hash.startswith("$2a$") and stored_hash not in (OLD, NEW, FIXTURE_HASH))
    audit = sql(f"SELECT CONCAT_WS('|',action,target_type,target_id,COALESCE(before_summary,''),COALESCE(after_summary,'')) FROM operation_log WHERE request_id='{result['requestId']}';")
    check("改密审计存在且不含密码哈希或Token", "CHANGE_PASSWORD|ADMIN_USER|" in audit and all(value not in audit for value in (OLD, NEW, stored_hash, first, second)))

    prepare()
    token = login("准备原密码错误次数测试")
    for index in range(1, 6):
        expect(f"改密原密码连续失败第{index}次", 429 if index == 5 else 400, "POST", PASSWORD_PATH, change(old="incorrect"), token, "RATE_LIMITED" if index == 5 else "INVALID_ARGUMENT")
    expect("认证锁定期间正确原密码仍拒绝", 429, "POST", PASSWORD_PATH, change(), token, "RATE_LIMITED")
    sql(f"UPDATE admin_user SET locked_until=DATE_SUB(NOW(),INTERVAL 1 MINUTE) WHERE username='{ACCOUNT}';")
    expect("锁定到期后恢复改密", 200, "POST", PASSWORD_PATH, change(), token)

    prepare()
    left = login("并发改密会话一")
    right = login("并发改密会话二")
    barrier = threading.Barrier(2)
    def simultaneous(session, new):
        barrier.wait()
        return request("POST", PASSWORD_PATH, change(new=new), session)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(simultaneous, left, "ConcurrentA123"), pool.submit(simultaneous, right, "ConcurrentB123")]
        answers = [future.result() for future in futures]
    check("并发改密恰好一份提交一份会话失效", sorted(answer[0] for answer in answers) == [200, 401], details={"responses": [{"status": answer[0], "code": answer[1].get("code"), "requestId": answer[1].get("requestId")} for answer in answers]})
    winner = next(index for index, answer in enumerate(answers) if answer[0] == 200)
    login("并发获胜密码可登录", password=("ConcurrentA123", "ConcurrentB123")[winner])
    expect("并发旧会话一失效", 401, "GET", "/admin/me", token=left, code="UNAUTHENTICATED")
    expect("并发旧会话二失效", 401, "GET", "/admin/me", token=right, code="UNAUTHENTICATED")
    request_ids = [answer[1]["requestId"] for answer in answers]
    check("并发操作只有一条改密成功审计", sql(f"SELECT COUNT(*) FROM operation_log WHERE action='CHANGE_PASSWORD' AND request_id IN ('{request_ids[0]}','{request_ids[1]}');") == "1")

    prepare()
    token = login("准备登录与改密并发")
    barrier = threading.Barrier(2)
    def race(path, body, session=None):
        barrier.wait()
        return request("POST", path, body, session)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(race, PASSWORD_PATH, change(), token), pool.submit(race, "/admin/auth/login", {"username": ACCOUNT, "password": OLD})]
        changed, signed_in = [job.result() for job in jobs]
    check("并发登录不阻止改密提交", changed[0] == 200)
    old_session_invalid = signed_in[0] == 401
    if signed_in[0] == 200:
        old_session_invalid = request("GET", "/admin/me", token=signed_in[1]["data"]["token"])[0] == 401
    check("旧密码并发登录不会留下有效会话", old_session_invalid)

    prepare()
    token = login("准备会话到期测试")
    hashed = hashlib.sha256(token.encode()).hexdigest()
    sql(f"UPDATE auth_session SET expires_at=DATE_SUB(NOW(),INTERVAL 1 MINUTE) WHERE token_hash='{hashed}';")
    expect("过期会话不能改密", 401, "POST", PASSWORD_PATH, change(), token, "UNAUTHENTICATED")
    token = login("准备停用账号测试")
    sql(f"UPDATE admin_user SET status='DISABLED' WHERE username='{ACCOUNT}';")
    expect("停用账号不能改密", 403, "POST", PASSWORD_PATH, change(), token, "ACCOUNT_DISABLED")


if __name__ == "__main__":
    try:
        run()
    finally:
        try:
            sql(f"""UPDATE admin_user SET status='DISABLED' WHERE username IN ('{ACCOUNT}','{OTHER}');
            UPDATE auth_session s JOIN admin_user a ON a.id=s.admin_id SET s.revoked_at=NOW() WHERE a.username IN ('{ACCOUNT}','{OTHER}') AND s.revoked_at IS NULL;""")
        except Exception:
            check("测试账号禁用清理成功", False)
        finally:
            report = {"executedAt": dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(), "scope": "A04管理员改密真实HTTP、数据库及并发回归；专用夹具账号，不修改主管理员密码", "checks": checks, "passed": sum(c["pass"] for c in checks), "failed": sum(not c["pass"] for c in checks)}
            destination = ROOT / "验收记录" / ("管理员改密_" + dt.datetime.now().strftime("%Y%m%d_%H%M%S") + ".json")
            destination.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"checks={len(checks)}, passed={report['passed']}, failed={report['failed']}")

"""T10真实HTTP验收；仅操作本次创建的虚拟夹具，不调用或模拟生产微信凭证交换。"""
import datetime as dt
import hashlib
import json
import secrets
import uuid
from urllib.parse import urlencode
from password_smoke import ROOT, FIXTURE_HASH, OLD, request, sql


def main():
    prefix = "um_http_" + uuid.uuid4().hex[:10]
    admin = None
    checks = []
    user_ids = []

    def check(name, condition):
        checks.append({"name": name, "pass": bool(condition)})
        if not condition:
            raise AssertionError(name)

    def call(method, path, body=None, token=None, expected=200):
        status, response = request(method, path, body, token)
        check(f"{method} {path.split('?')[0]} → {expected}", status == expected)
        return response

    try:
        sql(f"INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES ('{prefix}','{FIXTURE_HASH}','用户管理HTTP夹具',NOW(),NOW());")
        admin = call("POST", "/admin/auth/login", {"username": prefix, "password": OLD})["data"]["token"]
        sessions = []
        for name in ("甲", "乙"):
            sql(f"INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES ('{prefix}_{name}','虚拟验收{prefix[-6:]}{name}',NOW(),NOW());")
            user_id = sql(f"SELECT id FROM app_user WHERE openid='{prefix}_{name}';")
            user_ids.append(user_id)
            tokens = []
            for _ in range(2):
                token = secrets.token_urlsafe(32)
                digest = hashlib.sha256(token.encode()).hexdigest()
                sql(f"INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('{digest}','USER',{user_id},NOW()+INTERVAL 7 DAY,NOW(),NOW());")
                tokens.append(token)
            sessions.append(tokens)
        user_id = user_ids[0]
        keyword = "虚拟验收" + prefix[-6:]
        path = f"/admin/users/{user_id}"
        listing = call("GET", "/admin/users?" + urlencode({"keyword": keyword}), token=admin)["data"]
        check("按昵称筛选本次两个虚拟用户", listing["total"] == 2)
        check("编号字符串、列表不含openid", all(isinstance(row["id"], str) and "openid" not in row for row in listing["items"]))
        detail = call("GET", path, token=admin)["data"]
        check("用户详情字段完整、无凭证", set(detail) == {"id", "nickname", "avatarUrl", "status", "createdAt", "lastLoginAt", "version", "orderCount", "noteCount"})
        call("GET", "/admin/users", expected=401)
        call("GET", path, token=sessions[0][0], expected=403)
        call("GET", "/admin/users?status=DELETED", token=admin, expected=400)
        call("PATCH", path + "/status", {"version": detail["version"], "status": "DISABLED", "reason": " "}, admin, 400)
        disabled = call("PATCH", path + "/status", {"version": detail["version"], "status": "DISABLED", "reason": "HTTP虚拟夹具禁用验收"}, admin)["data"]
        check("状态禁用且版本递增", disabled["status"] == "DISABLED" and disabled["version"] == detail["version"] + 1)
        for token in sessions[0]:
            response = call("GET", "/me", token=token, expected=403)
            check("旧会话明确返回ACCOUNT_DISABLED", response["code"] == "ACCOUNT_DISABLED")
        call("GET", "/me", token=sessions[1][0])
        check("全部用户会话撤销且历史保留", sql(f"SELECT CONCAT(COUNT(*),':',SUM(revoked_at IS NULL)) FROM auth_session WHERE user_id={user_id};") == "2:0")
        call("PATCH", path + "/status", {"version": detail["version"], "status": "ENABLED", "reason": "旧版验收"}, admin, 409)
        enabled = call("PATCH", path + "/status", {"version": disabled["version"], "status": "ENABLED", "reason": "HTTP虚拟夹具恢复验收"}, admin)["data"]
        check("重新启用成功", enabled["status"] == "ENABLED")
        call("GET", "/me", token=sessions[0][0], expected=401)
        check("两个操作均已记录带追踪编号的审计", sql(f"SELECT COUNT(*) FROM operation_log WHERE admin_id=(SELECT id FROM admin_user WHERE username='{prefix}') AND action='USER_STATUS' AND target_id='{user_id}' AND request_id IS NOT NULL;") == "2")
        call("GET", "/categories")
    finally:
        for user_id in user_ids:
            sql(f"UPDATE app_user SET status='DISABLED' WHERE id={user_id}; UPDATE auth_session SET revoked_at=COALESCE(revoked_at,NOW()) WHERE user_id={user_id};")
        sql(f"UPDATE admin_user SET status='DISABLED' WHERE username='{prefix}'; UPDATE auth_session s JOIN admin_user a ON a.id=s.admin_id SET s.revoked_at=COALESCE(s.revoked_at,NOW()) WHERE a.username='{prefix}';")
        report = {"time": dt.datetime.now(dt.timezone.utc).isoformat(), "scope": "T10 HTTP，微信身份为专用数据库夹具", "passed": sum(row["pass"] for row in checks), "total": len(checks), "checks": checks, "fixtures": "本次虚拟用户及管理员均已禁用，会话已撤销；历史记录保留"}
        stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        output = ROOT / "验收记录" / f"用户管理_HTTP_{stamp}.json"
        output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps({"passed": report["passed"], "total": report["total"], "report": str(output)}, ensure_ascii=False))


if __name__ == "__main__":
    main()

"""仅为已有M3合成身份更新本机验收会话，不建立真实微信登录或修改真实用户。"""
import datetime as dt
import hashlib
import json
import secrets
from password_smoke import ROOT, sql


def refresh():
    path = ROOT / '.local/m3-fixture.json'
    fixture = json.loads(path.read_text(encoding='utf-8'))
    user = str(fixture['userId'])
    if not user.isdecimal() or fixture.get('identityMode') != 'synthetic database fixture, not WeChat login':
        raise RuntimeError('拒绝更新非专用M3夹具身份')
    if sql(f"SELECT COUNT(*) FROM app_user WHERE id={user} AND openid LIKE 'm3_local_fixture_%' AND status='ENABLED';") != '1':
        raise RuntimeError('专用M3身份不存在或不可用')
    digest = hashlib.sha256(fixture['session']['token'].encode()).hexdigest()
    if sql(f"SELECT COUNT(*) FROM auth_session WHERE token_hash='{digest}' AND user_id={user} AND revoked_at IS NULL AND expires_at>NOW();") == '1':
        return False
    token = secrets.token_urlsafe(32)
    new_digest = hashlib.sha256(token.encode()).hexdigest()
    sql(f"INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('{new_digest}','USER',{user},DATE_ADD(NOW(),INTERVAL 1 DAY),NOW(),NOW());")
    fixture['session'].update(token=token, expiresAt=(dt.datetime.now(dt.timezone(dt.timedelta(hours=8))) + dt.timedelta(hours=23)).isoformat())
    path.write_text(json.dumps(fixture, ensure_ascii=False, indent=2), encoding='utf-8')
    return True


if __name__ == '__main__':
    print(json.dumps(dict(refreshed=refresh(), credentials='仅保存在原机.local，不输出'), ensure_ascii=False))

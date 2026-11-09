"""建立或复用本机M1虚拟角色；不重置已修改的测试密码，不触碰主管理员。"""
import datetime as dt
import json
import urllib.request
from password_smoke import ROOT, FIXTURE_HASH, sql


def main():
    with urllib.request.urlopen('http://127.0.0.1:8081/actuator/health', timeout=5) as response:
        if json.load(response).get('status') != 'UP':
            raise RuntimeError('请先启动本项目并等待后端就绪')
    admins, users = [], []
    for suffix in ('a', 'b'):
        name = 'm1_fixture_admin_' + suffix
        sql(f"INSERT IGNORE INTO admin_user(username,password_hash,display_name,status,created_at,updated_at) VALUES ('{name}','{FIXTURE_HASH}','M1虚拟验收管理员{suffix}','ENABLED',NOW(),NOW())")
        admins.append({'username': name, 'id': sql(f"SELECT id FROM admin_user WHERE username='{name}'")})
        openid = 'm1_fixture_user_' + suffix
        sql(f"INSERT IGNORE INTO app_user(openid,nickname,status,created_at,updated_at) VALUES ('{openid}','M1虚拟游客{suffix}','ENABLED',NOW(),NOW())")
        users.append({'id': sql(f"SELECT id FROM app_user WHERE openid='{openid}'"), 'nickname': 'M1虚拟游客' + suffix, 'identity': '数据库演示夹具，不是真实微信账号'})
    result = {'time': dt.datetime.now(dt.timezone.utc).isoformat(), 'admins': admins, 'users': users, 'scope': '仅本机M1演示；不包含密码、Token或真实openid'}
    (ROOT / '.local/m1-role-fixtures.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print('M1两位管理员和两位虚拟游客已准备；已存在的密码与状态保持原样。')


if __name__ == '__main__':
    main()

"""只读核对主项目真实资源；--restart 用正常BAT停止/冷启/重复启动。

不创建用户、订单、游记或浏览事件；仅管理员登录/退出产生正常会话与审计记录。
"""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / '.local'
CONFIG = json.loads((LOCAL / 'runtime.json').read_text(encoding='utf-8-sig'))
STAMP = dt.datetime.now().strftime('%Y%m%d-%H%M%S')
REPORT = dict(at=dt.datetime.now().astimezone().isoformat(), scope='main local instance, real resources only', checks=[])
TABLES = ['admin_user', 'scenic_category', 'resource_tag', 'scenic_spot', 'scenic_tag', 'scenic_audio',
          'hotel', 'room_type', 'room_inventory', 'article', 'activity', 'file_asset', 'flyway_schema_history']


def check(name, ok, evidence=None):
    REPORT['checks'].append(dict(name=name, passed=bool(ok), **({'evidence': evidence} if evidence is not None else {})))
    if not ok:
        raise RuntimeError(name)


def sql(statement):
    env = os.environ.copy(); env['MYSQL_PWD'] = CONFIG['dbPassword']
    result = subprocess.run([str(Path(CONFIG['mysqlHome']) / 'bin/mysql.exe'), '--no-defaults', '--protocol=TCP',
        '-h127.0.0.1', '--port=3307', '-ufujian_app', '--default-character-set=utf8mb4', '--batch', '--raw',
        '--skip-column-names', 'fujian_tourism'], input=statement, env=env, encoding='utf-8', capture_output=True,
        timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
    if result.returncode:
        raise RuntimeError('主项目数据库核对失败，未输出SQL或口令')
    return result.stdout.strip()


def api(path, token=None, method='GET', body=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    request = urllib.request.Request('http://127.0.0.1:8081/api/v1' + path, headers=headers, method=method,
        data=json.dumps(body).encode() if body is not None else None)
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.loads(response.read())['data']


def fingerprint():
    return {table: hashlib.sha256('\n'.join(sorted(sql('SELECT * FROM `' + table + '`;').splitlines())).encode()).hexdigest() for table in TABLES}


def bat(name):
    env = os.environ.copy(); env['FUJIAN_NO_PAUSE'] = '1'
    args = [os.environ.get('COMSPEC', 'cmd.exe'), '/d', '/c', str(ROOT / name)]
    if name == '启动项目.bat':
        args.append('-NoBrowser')
    log = LOCAL / 'logs' / ('m6-' + name.removesuffix('.bat') + '-' + STAMP + '.log')
    with log.open('ab') as output:
        result = subprocess.run(args, env=env, cwd=ROOT, stdout=output, stderr=subprocess.STDOUT,
            timeout=180, creationflags=subprocess.CREATE_NO_WINDOW)
    check(name + '返回成功', result.returncode == 0)


def main(restart):
    identity = sql('SELECT @@port,@@datadir;').split('\t')
    check('数据库实际端口和目录与当前运行配置一致', identity[0] == '3307' and Path(identity[1]).samefile(CONFIG['mysqlDataRoot']))
    before = fingerprint()
    keys = {name: hashlib.sha256((LOCAL / name).read_bytes()).hexdigest() for name in ['runtime.json','order-keys.json','wechat.json','map.json']}
    if restart:
        bat('停止项目.bat')
        for port in [3307, 8081, 5173]:
            with socket.socket() as probe:
                probe.bind(('127.0.0.1', port))
        check('停止脚本正常释放本项目全部端口', True)
        bat('启动项目.bat')
        check('冷启动后真实资源与库存等13张表摘要不变', before == fingerprint())
        registry = json.loads((LOCAL / 'project-processes.json').read_text(encoding='utf-8-sig'))
        bat('启动项目.bat')
        check('再次启动复用既有后端和后台进程', registry == json.loads((LOCAL / 'project-processes.json').read_text(encoding='utf-8-sig')))
        check('重启保留运行配置与全部私有密钥', keys == {name:hashlib.sha256((LOCAL / name).read_bytes()).hexdigest() for name in keys})
    check('完整迁移历史V1至V13成功', sql('SELECT GROUP_CONCAT(version ORDER BY installed_rank) FROM flyway_schema_history WHERE success=1;') == '1,2,3,4,5,6,7,8,9,10,11,12,13')
    from m4_real_data import SPOTS
    spots = api('/spots?size=50')
    check('公开景点只有11个真实资源', spots['total'] == 11 and {r['name'] for r in spots['items']} == {r['name'] for r in SPOTS})
    check('3家酒店和4篇资讯活动可公开查询', api('/hotels')['total'] == 3 and api('/articles')['total'] == 2 and api('/activities')['total'] == 2)
    check('社区公开列表无测试内容', api('/notes')['total'] == 0)
    recommendations = api('/recommendations?limit=20')
    check('主库冷启动推荐有11条且理由准确', len(recommendations) == 11 and all(r['reasonCode'] == 'DISCOVERY' for r in recommendations))
    for row in spots['items']:
        detail = api('/spots/' + row['id'])
        check('景点详情和标题可读 ' + row['id'], detail['name'] == row['name'])
    check('三坊七巷与鼓浪屿公开音频共3条', len(api('/spots/1/audios')) == 2 and len(api('/spots/3/audios')) == 1)
    for row in sql('SELECT id,storage_key,sha256 FROM file_asset ORDER BY id;').splitlines():
        ident, key, sha = row.split('\t')
        path = (LOCAL / 'media' / key).resolve()
        check('主媒体文件摘要正确 ' + ident, path.is_relative_to((LOCAL / 'media').resolve()) and hashlib.sha256(path.read_bytes()).hexdigest() == sha)
    check('主库没有合成身份、订单、游记、评论、收藏与浏览夹具', sql('SELECT (SELECT COUNT(*) FROM app_user)+(SELECT COUNT(*) FROM booking_order)+(SELECT COUNT(*) FROM travel_note)+(SELECT COUNT(*) FROM note_comment)+(SELECT COUNT(*) FROM scenic_favorite)+(SELECT COUNT(*) FROM user_behavior);') == '0')
    admin = api('/admin/auth/login', method='POST', body=dict(username='admin',password='123456'))['token']
    try:
        day = dt.date.today().isoformat(); query = '?startDate=' + day + '&endDate=' + day
        stats = api('/admin/stats/overview' + query, admin)
        check('主库管理员统计可用，演示金额为0', stats['confirmedAmountCents'] == 0 and stats['paymentMode'] == 'DEMO')
        check('主库两组逐日统计可用', len(api('/admin/stats/orders' + query, admin)) == 1 and len(api('/admin/stats/users' + query, admin)) == 1)
        check('主库操作日志分页可用', api('/admin/operation-logs?size=5', admin)['total'] > 0)
    finally:
        api('/admin/auth/logout', admin, method='POST')
    # 空库保护应在任何写操作之前触发；退出码1是这项检查的预期。
    before_seed = fingerprint()
    seed = subprocess.run([sys.executable, '-X', 'utf8', str(ROOT / 'tests/seed_real.py')], cwd=ROOT,
        capture_output=True, encoding='utf-8', timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
    check('真实数据种子对已有主库拒绝重跑且13表无变化', seed.returncode != 0 and '拒绝覆盖' in seed.stderr and before_seed == fingerprint())
    REPORT.update(complete=True, restarted=restart, resourceHashes=before, dataDirectory=str(Path(CONFIG['mysqlDataRoot'])))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--restart', action='store_true'); args = parser.parse_args()
    try:
        main(args.restart)
    except Exception as error:
        REPORT['failure'] = str(error)[:300]
    target = ROOT / '验收记录' / ('M6_主项目运行审计_' + STAMP + '.json')
    target.write_text(json.dumps(REPORT,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(dict(complete=REPORT.get('complete',False),checks=len(REPORT['checks']),passed=sum(r['passed'] for r in REPORT['checks']),failure=REPORT.get('failure'),report=target.name),ensure_ascii=False))
    raise SystemExit(0 if REPORT.get('complete') else 1)

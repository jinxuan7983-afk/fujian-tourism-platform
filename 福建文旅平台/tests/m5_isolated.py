"""M5与全量回归：全新MySQL目录/端口，绝不连接项目3307或系统3306。

运行 python -X utf8 tests/m5_isolated.py [--serve] [--only-m5]。
--serve通过后暂留隔离后端18085/后台15173，写.local/m5-verification-stop结束；
私有会话仅供自动化，进程结束正常关闭自己的MySQL，保留目录与日志供排查。
"""
import argparse
import base64
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import time
import urllib.error
import urllib.request
import uuid
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / '.local'
JAVA_HOME = Path('D:/Program Files/Java/jdk-21.0.12')
MAVEN = 'D:/Program Files/IntelliJ IDEA 2026.1.4/plugins/maven/lib/maven3/bin/mvn.cmd'
NODE_HOME = Path('D:/Program Files/nodejs')
MYSQL_HOME = Path('D:/Program Files/MySQL/MySQL Server 26.7')
STAMP = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
IDENT = uuid.uuid4().hex[:8]
RUNTIME = Path(os.environ['TEMP']) / 'FujianTourismDev' / ('m5-isolated-' + STAMP + '-' + IDENT)
PASSWORD = secrets.token_hex(24)
ADMIN_PASSWORD = 'IsolatedAa12_' + secrets.token_hex(12)
processes, streams = [], []
REPORT = dict(at=dt.datetime.now(dt.timezone.utc).isoformat(), scope='fresh independent MySQL instance, no connection to 3306/3307; synthetic identities only', checks=[])
DBPORT = 0


def check(name, ok, evidence=None):
    REPORT['checks'].append(dict(name=name, passed=bool(ok), **({'evidence': evidence} if evidence is not None else {})))
    if not ok:
        raise AssertionError(name)


def launch(args, label, env=None, cwd=ROOT):
    stream = (RUNTIME / (label + '.log')).open('wb'); streams.append(stream)
    child = subprocess.Popen(args, cwd=cwd, env=env, stdout=stream, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
    processes.append(child); return child


def sql(statement, schema=None, password=PASSWORD):
    env = os.environ.copy(); env['MYSQL_PWD'] = password
    args = [str(MYSQL_HOME / 'bin/mysql.exe'), '--no-defaults', '--protocol=TCP', '-h127.0.0.1', f'--port={DBPORT}', '-uroot', '--default-character-set=utf8mb4', '--batch', '--skip-column-names'] + ([schema] if schema else [])
    done = subprocess.run(args, input=statement, encoding='utf-8', capture_output=True, env=env, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
    if done.returncode:
        raise RuntimeError('隔离SQL失败（未输出SQL或凭证）')
    return done.stdout.strip()


def api(route, method='GET', body=None, token=None, expected=200):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    request = urllib.request.Request('http://127.0.0.1:18085/api/v1' + route, method=method, headers=headers, data=None if body is None else json.dumps(body).encode())
    try:
        response = urllib.request.urlopen(request, timeout=10)
    except urllib.error.HTTPError as error:
        response = error
    result = json.loads(response.read())
    check(f'{method} {route.split("?")[0]} HTTP {expected}', response.status == expected, dict(status=response.status, code=result.get('code')))
    return result.get('data')


def wait_http(url, child):
    end = time.monotonic() + 50
    while time.monotonic() < end:
        if child.poll() is not None:
            raise RuntimeError('隔离进程提前退出，见隔离目录日志')
        try:
            with urllib.request.urlopen(url, timeout=1) as response:
                if response.status == 200:
                    return
        except OSError:
            pass
        time.sleep(.25)
    raise RuntimeError('隔离服务启动超时')


def main(options):
    global DBPORT
    LOCAL.mkdir(exist_ok=True); RUNTIME.mkdir(parents=True)
    for port in [18085, 15173]:
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', port))
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0)); DBPORT = probe.getsockname()[1]
    check('独立MySQL端口不使用3306与3307', DBPORT not in (3306, 3307), {'port': DBPORT})
    datadir = RUNTIME / 'data'; datadir.mkdir()
    result = subprocess.run([str(MYSQL_HOME / 'bin/mysqld.exe'), '--no-defaults', '--initialize-insecure', '--basedir=' + str(MYSQL_HOME), '--datadir=' + str(datadir)], capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
    check('全新隔离数据目录初始化', result.returncode == 0)
    mysql = launch([str(MYSQL_HOME / 'bin/mysqld.exe'), '--no-defaults', '--basedir=' + str(MYSQL_HOME), '--datadir=' + str(datadir), f'--port={DBPORT}', '--bind-address=127.0.0.1', '--mysqlx=0', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_unicode_ci'], 'mysql')
    for _ in range(100):
        if mysql.poll() is not None:
            raise RuntimeError('隔离MySQL提前退出')
        try:
            sql('SELECT 1', password=''); break
        except RuntimeError:
            time.sleep(.2)
    sql(f"ALTER USER 'root'@'localhost' IDENTIFIED BY '{PASSWORD}'; CREATE DATABASE m5_suite CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; CREATE DATABASE m5_ui CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;", password='')
    env = os.environ.copy(); env.update(JAVA_HOME=str(JAVA_HOME), PATH=str(JAVA_HOME / 'bin') + os.pathsep + str(NODE_HOME) + os.pathsep + env.get('PATH', ''), DB_URL=f'jdbc:mysql://127.0.0.1:{DBPORT}/m5_suite?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8', DB_USER='root', DB_PASSWORD=PASSWORD, MEDIA_SECRET=secrets.token_hex(32), MEDIA_DIR=str(RUNTIME / 'media'), ORDER_PHONE_KEY=base64.b64encode(secrets.token_bytes(32)).decode(), BOOTSTRAP_ADMIN='admin', BOOTSTRAP_PASSWORD=ADMIN_PASSWORD, MEDIA_CLEANUP_ENABLED='false', ORDER_EXPIRY_ENABLED='false', DEMO_PAYMENT_ENABLED='true')
    test_args = [MAVEN, '-B', '-Ddatabase.tests=true', '-Dcontract.report=../验收记录/M5_回归接口矩阵_' + STAMP + '.json', '-Dm2.contract.report=../验收记录/M5_回归中的M2角色矩阵_' + STAMP + '.json']
    if options.only_m5:
        test_args.append('-Dtest=M5CommunityTest,M5AnalyticsTest')
    test_args.append('test')
    build = launch(test_args, 'backend-tests', env, ROOT / 'backend'); build.wait()
    reports = list((ROOT / 'backend/target/surefire-reports').glob('TEST-*.xml'))
    totals = {key: 0 for key in ['tests', 'failures', 'errors', 'skipped']}
    for report in reports:
        tree = ET.parse(report).getroot()
        # 仅汇总本轮生成的报告。
        if report.stat().st_mtime < time.time() - 900:
            continue
        if options.only_m5 and 'M5' not in tree.attrib['name']:
            continue
        for key in totals:
            totals[key] += int(tree.attrib.get(key, 0))
    REPORT['backend'] = totals
    REPORT['testClasses'] = [dict(name=ET.parse(p).getroot().attrib['name'], **{k:int(ET.parse(p).getroot().attrib.get(k,0)) for k in totals}) for p in reports if p.stat().st_mtime >= time.time()-900 and (not options.only_m5 or 'M5' in p.name)]
    check('后端真实数据库测试通过且无跳过', build.returncode == 0 and totals['tests'] > 0 and totals['failures'] == totals['errors'] == totals['skipped'] == 0, totals)
    package = launch([MAVEN, '-B', '-DskipTests', 'package'], 'backend-package', env, ROOT / 'backend'); package.wait()
    check('后端运行包构建', package.returncode == 0)
    REPORT['jarSha256'] = hashlib.sha256((ROOT / 'backend/target/tourism-0.1.0.jar').read_bytes()).hexdigest()
    env['DB_URL'] = env['DB_URL'].replace('/m5_suite?', '/m5_ui?'); env['SERVER_PORT'] = '18085'; env['SERVER_ADDRESS'] = '127.0.0.1'
    backend = launch([str(JAVA_HOME / 'bin/java.exe'), '-jar', str(ROOT / 'backend/target/tourism-0.1.0.jar')], 'backend-http', env)
    wait_http('http://127.0.0.1:18085/actuator/health', backend)
    check('真实JAR在全新UI库执行V1至V13迁移', sql('SELECT COUNT(*) FROM flyway_schema_history WHERE success=1', 'm5_ui') == '13')
    http_smoke()
    env['TOURISM_API_PROXY'] = 'http://127.0.0.1:18085'
    vite = launch([str(NODE_HOME / 'node.exe'), str(ROOT / 'admin/node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '15173', '--strictPort'], 'admin-ui', env, ROOT / 'admin')
    wait_http('http://127.0.0.1:15173/', vite)
    private = dict(runtime=str(RUNTIME), dbPort=DBPORT, backendPort=18085, adminPort=15173, adminUser='admin', adminPassword=ADMIN_PASSWORD, userToken=USER_TOKEN, userId='1', spotId=SPOT_ID, noteId=NOTE_ID, mysqlPassword=PASSWORD, schema='m5_ui', processes=[dict(pid=p.pid) for p in processes if p.poll() is None])
    (LOCAL / 'm5-verification.json').write_text(json.dumps(private), encoding='utf-8')
    REPORT['ready'] = True
    (ROOT / '验收记录' / ('M5_隔离全量与HTTP_' + STAMP + '.json')).write_text(json.dumps(REPORT, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(dict(ready=True, backend=totals, httpChecks=len(REPORT['checks']), runtime=str(RUNTIME), ui='http://127.0.0.1:15173/'), ensure_ascii=False), flush=True)
    if options.serve:
        stop = LOCAL / 'm5-verification-stop'
        if stop.exists():
            stop.unlink()
        while not stop.exists():
            if any(p.poll() is not None for p in [mysql, backend, vite]):
                raise RuntimeError('等待界面验证时隔离服务退出')
            time.sleep(1)


def http_smoke():
    global USER_TOKEN, SPOT_ID, NOTE_ID
    admin = api('/admin/auth/login', 'POST', dict(username='admin', password=ADMIN_PASSWORD))['token']
    sql("INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES ('m5-isolated-ui','隔离验收游客',NOW(),NOW());", 'm5_ui')
    USER_TOKEN = secrets.token_urlsafe(32)
    sql(f"INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('{hashlib.sha256(USER_TOKEN.encode()).hexdigest()}','USER',1,DATE_ADD(NOW(),INTERVAL 1 DAY),NOW(),NOW());", 'm5_ui')
    sql("INSERT INTO file_asset(owner_type,owner_admin_id,purpose,storage_key,original_name,mime_type,size_bytes,sha256,status,created_at,updated_at) SELECT 'ADMIN',id,'RESOURCE_IMAGE','isolated.png','isolated.png','image/png',1,REPEAT('0',64),'ACTIVE',NOW(),NOW() FROM admin_user LIMIT 1;", 'm5_ui')
    (RUNTIME / 'media').mkdir(exist_ok=True)
    import shutil
    shutil.copyfile(ROOT / 'tests/fixtures/media/valid.png', RUNTIME / 'media/isolated.png')
    # 实际名称，图片为隔离测试示意图；整个实例不会进入主项目公开列表。
    spot = api('/admin/spots', 'POST', dict(categoryId='1', name='三坊七巷', city='福州', address='福州市鼓楼区南后街', latitude=26.081, longitude=119.297, summary='福州历史文化街区', description='福建历史文化街区；本隔离实例仅用于界面与接口验收。', openHours='以景区公告为准', coverAssetId='1', galleryAssetIds=[], tagIds=[]), admin, 201)
    SPOT_ID = spot['id']; api('/admin/spots/' + SPOT_ID + '/status', 'PATCH', dict(status='PUBLISHED', version=spot['version']), admin)
    note = api('/me/notes', 'POST', dict(title='隔离验收·坊巷漫步', content='这是仅存在于独立验收实例中的游记，用于核对草稿、提交与后台审核流程，不写入项目公开列表。', scenicId=SPOT_ID, imageAssetIds=[]), USER_TOKEN, 201)
    NOTE_ID = note['id']; note = api('/me/notes/' + NOTE_ID + '/submit', 'POST', dict(version=note['version']), USER_TOKEN)
    api('/notes/' + NOTE_ID, expected=404)
    api('/admin/notes/' + NOTE_ID + '/review', 'POST', dict(version=note['version'], decision='APPROVE'), admin)
    api('/notes/' + NOTE_ID)
    for _ in range(2):
        api('/notes/' + NOTE_ID + '/like', 'PUT', dict(liked=True), USER_TOKEN)
    check('真实HTTP重复点赞不重复计数', api('/notes/' + NOTE_ID)['likeCount'] == 1)
    comment = api('/notes/' + NOTE_ID + '/comments', 'POST', dict(content='隔离评论验收，不写入主项目。'), USER_TOKEN, 201)
    check('评论待审时不公开', api('/notes/' + NOTE_ID + '/comments')['total'] == 0)
    api('/admin/comments/' + comment['id'] + '/review', 'POST', dict(version=comment['version'], decision='APPROVE'), admin)
    check('审核通过后公开评论', api('/notes/' + NOTE_ID + '/comments')['total'] == 1)
    api('/me/favorites/' + SPOT_ID, 'PUT', dict(favorite=True), USER_TOKEN)
    check('景点详情真实收藏状态', api('/spots/' + SPOT_ID, token=USER_TOKEN)['favorite'] is True)
    event = str(uuid.uuid4()); body = dict(eventId=event, targetType='NOTE', targetId=NOTE_ID, eventType='VIEW', visitorKey=str(uuid.uuid4()))
    check('游记浏览首次记录', api('/behaviors', 'POST', body, USER_TOKEN)['recorded'] is True)
    check('游记浏览同事件重试不计数', api('/behaviors', 'POST', body, USER_TOKEN)['recorded'] is False)
    check('无标签收藏不产生偏好，按自身热度返回HOT', api('/recommendations?limit=4', token=USER_TOKEN)[0]['reasonCode'] == 'HOT')
    api('/admin/stats/hot-spots', token=admin)
    day = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date().isoformat()
    query = f'?startDate={day}&endDate={day}'
    overview = api('/admin/stats/overview' + query, token=admin); check('空订单统计金额为0且带演示标识', overview['confirmedAmountCents'] == 0 and overview['paymentMode'] == 'DEMO')
    check('游记计数浏览计入登录用户活跃', api('/admin/stats/users' + query, token=admin)[0]['activeUserCount'] == 1)
    api('/admin/stats/orders' + query, token=admin); api('/admin/operation-logs?size=1', token=admin)
    api('/admin/stats/hot-spots', token=USER_TOKEN, expected=403)
    api('/admin/auth/logout', 'POST', token=admin)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--serve', action='store_true'); parser.add_argument('--only-m5', action='store_true'); args = parser.parse_args()
    try:
        main(args); REPORT['complete'] = True
    except Exception as error:
        REPORT['failure'] = str(error)[:300]
        print(json.dumps(dict(failure=REPORT['failure'], runtime=str(RUNTIME)), ensure_ascii=False), flush=True)
    finally:
        # 只关闭本脚本持有的子进程；不通过端口/PID猜测任何既有进程。
        for child in reversed(processes[1:]):
            if child.poll() is None:
                child.terminate(); child.wait(timeout=15)
        if processes and processes[0].poll() is None:
            env = os.environ.copy(); env['MYSQL_PWD'] = PASSWORD
            subprocess.run([str(MYSQL_HOME / 'bin/mysqladmin.exe'), '--no-defaults', '--protocol=TCP', '-h127.0.0.1', f'--port={DBPORT}', '-uroot', 'shutdown'], env=env, capture_output=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
            processes[0].wait(timeout=20)
        for stream in streams:
            stream.close()
        REPORT['cleanup'] = dict(ownedProcessesStopped=all(p.poll() is not None for p in processes), dataPreserved=True)
        folder = ROOT / '验收记录'; folder.mkdir(exist_ok=True)
        path = folder / ('M5_隔离全量与HTTP_' + STAMP + '.json'); path.write_text(json.dumps(REPORT, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(dict(report=str(path), checks=len(REPORT['checks']), passed=sum(row['passed'] for row in REPORT['checks']), complete=REPORT.get('complete', False)), ensure_ascii=False), flush=True)
    raise SystemExit(0 if REPORT.get('complete') else 1)

"""在新目录重建交接中已确认的真实资源基线；不等于无损恢复故障主库。

默认只验证新实例。--activate 在全部验证通过后切换 mysqlDataRoot，
原目录、原配置、订单/微信密钥与旧库逻辑导出全部保留。仅适用于本项目本机。
"""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / '.local'
CONFIG_PATH = LOCAL / 'runtime.json'
CONFIG_BYTES = CONFIG_PATH.read_bytes()
CONFIG = json.loads(CONFIG_BYTES.decode('utf-8-sig'))
STAMP = dt.datetime.now().strftime('%Y%m%d-%H%M%S')
MYSQL = Path(CONFIG['mysqlHome']) / 'bin'
RUNTIME = Path(CONFIG['mysqlRuntime']).resolve()
DATA = RUNTIME / ('mysql-data-baseline-' + STAMP)
BACKUP = LOCAL / 'backup' / ('baseline-' + STAMP)
MEDIA = LOCAL / ('media-baseline-' + STAMP)
PORT = 13308
API_PORT = 18088
PROCESSES = []
STREAMS = []
REPORT = dict(at=dt.datetime.now().astimezone().isoformat(),
              scope='new real-resource baseline reconstruction, not lossless recovery; original data preserved', checks=[])


def check(name, ok, evidence=None):
    REPORT['checks'].append(dict(name=name, passed=bool(ok), **({'evidence': evidence} if evidence is not None else {})))
    if not ok:
        raise RuntimeError(name)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def manifest(folder):
    return {p.relative_to(folder).as_posix(): digest(p) for p in folder.rglob('*') if p.is_file()}


def free_ports(ports):
    for port in ports:
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', port))


def sql(statement, schema=None, password=None):
    env = os.environ.copy()
    env['MYSQL_PWD'] = CONFIG['rootPassword'] if password is None else password
    args = [str(MYSQL / 'mysql.exe'), '--no-defaults', '--protocol=TCP', '-h127.0.0.1',
            f'--port={PORT}', '-uroot', '--default-character-set=utf8mb4', '--batch', '--raw', '--skip-column-names']
    if schema:
        args.append(schema)
    done = subprocess.run(args, input=statement, encoding='utf-8', capture_output=True, env=env,
                          timeout=45, creationflags=subprocess.CREATE_NO_WINDOW)
    if done.returncode:
        raise RuntimeError('新实例SQL失败，凭证与SQL正文仅在内存中使用')
    return done.stdout.strip()


def launch(args, label, env=None):
    stream = (BACKUP / (label + '.log')).open('wb'); STREAMS.append(stream)
    process = subprocess.Popen(args, cwd=ROOT, env=env, stdout=stream, stderr=subprocess.STDOUT,
                               creationflags=subprocess.CREATE_NO_WINDOW)
    PROCESSES.append(process)
    return process


def api(route, token=None, method='GET', body=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    request = urllib.request.Request(f'http://127.0.0.1:{API_PORT}/api/v1' + route,
        headers=headers, method=method, data=json.dumps(body).encode() if body is not None else None)
    with urllib.request.urlopen(request, timeout=25) as response:
        return json.loads(response.read())['data']


def stop_owned():
    for child in reversed(PROCESSES[1:]):
        if child.poll() is None:
            child.terminate(); child.wait(timeout=20)
    if PROCESSES and PROCESSES[0].poll() is None:
        env = os.environ.copy(); env['MYSQL_PWD'] = CONFIG['rootPassword']
        done = subprocess.run([str(MYSQL / 'mysqladmin.exe'), '--no-defaults', '--protocol=TCP', '-h127.0.0.1',
            f'--port={PORT}', '-uroot', 'shutdown'], env=env, capture_output=True, timeout=30,
            creationflags=subprocess.CREATE_NO_WINDOW)
        if done.returncode:
            raise RuntimeError('新实例未能正常关闭，禁止激活')
        PROCESSES[0].wait(timeout=30)
    for stream in STREAMS:
        stream.close()


def main(activate):
    expected_runtime = (Path(os.environ['LOCALAPPDATA']) / 'FujianTourismDev' /
                        hashlib.sha256(str(ROOT).encode()).hexdigest()[:12]).resolve()
    source = Path(CONFIG['mysqlDataRoot']).resolve()
    check('严格限定项目独立目录与3307配置', RUNTIME == expected_runtime and source.parent == RUNTIME and CONFIG['dbPort'] == 3307)
    check('只适用于本次故障旧目录，禁止对已恢复主库重复重建', source.name == 'mysql-data-rebuilt-20261019')
    free_ports([3307, 8081, 5173, PORT, API_PORT])
    check('主项目离线且验证端口可用，未操作3306', True)
    before = manifest(source)
    BACKUP.mkdir(parents=True)
    for name in ['runtime.json', 'wechat.json', 'order-keys.json', 'map.json', 'real-data-fixture.json', 'm4-fixture.json']:
        if (LOCAL / name).exists():
            shutil.copy2(LOCAL / name, BACKUP / name)
    check('已有订单与微信密钥独立备份', all((BACKUP / name).exists() for name in ['runtime.json', 'wechat.json', 'order-keys.json']))
    (BACKUP / 'original-manifest.json').write_text(json.dumps(before, indent=2), encoding='utf-8')
    check('候选数据与媒体均为新目录', not DATA.exists() and not MEDIA.exists())
    DATA.mkdir(); MEDIA.mkdir()
    done = subprocess.run([str(MYSQL / 'mysqld.exe'), '--no-defaults', '--initialize-insecure',
        '--basedir=' + CONFIG['mysqlHome'], '--datadir=' + str(DATA)], capture_output=True,
        creationflags=subprocess.CREATE_NO_WINDOW, timeout=90)
    check('新数据目录初始化成功', done.returncode == 0)
    mysql = launch([str(MYSQL / 'mysqld.exe'), '--no-defaults', '--basedir=' + CONFIG['mysqlHome'],
        '--datadir=' + str(DATA), f'--port={PORT}', '--bind-address=127.0.0.1', '--mysqlx=0',
        '--character-set-server=utf8mb4', '--collation-server=utf8mb4_unicode_ci',
        '--log-error=' + str(DATA / 'baseline.err'), '--pid-file=' + str(DATA / 'baseline.pid')], 'mysql')
    for _ in range(100):
        if mysql.poll() is not None:
            raise RuntimeError('新实例启动失败，详见候选目录baseline.err')
        try:
            sql('SELECT 1;', password=''); break
        except RuntimeError:
            time.sleep(.25)
    else:
        raise RuntimeError('新实例连接超时')
    # 仅新实例中的账户设置；口令不进入命令行或日志。
    def literal(value):
        return "'" + value.replace('\\', '\\\\').replace("'", "''") + "'"
    sql("ALTER USER 'root'@'localhost' IDENTIFIED BY " + literal(CONFIG['rootPassword']) + ";"
        "CREATE DATABASE fujian_tourism CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
        "CREATE USER 'fujian_app'@'127.0.0.1' IDENTIFIED BY " + literal(CONFIG['dbPassword']) + ";"
        "GRANT ALL ON fujian_tourism.* TO 'fujian_app'@'127.0.0.1';", password='')
    identity = sql('SELECT @@port,@@datadir;').split('\t')
    check('SQL确认实际连接新候选目录', identity[0] == str(PORT) and Path(identity[1]).samefile(DATA))
    order_keys = json.loads((LOCAL / 'order-keys.json').read_text(encoding='utf-8-sig'))
    env = os.environ.copy()
    env.update(DB_URL=f'jdbc:mysql://127.0.0.1:{PORT}/fujian_tourism?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8',
        DB_USER='fujian_app', DB_PASSWORD=CONFIG['dbPassword'], MEDIA_SECRET=CONFIG['mediaSecret'], MEDIA_DIR=str(MEDIA),
        ORDER_PHONE_KEY=order_keys['phoneKey'], BOOTSTRAP_ADMIN='admin', BOOTSTRAP_PASSWORD=secrets.token_urlsafe(24),
        SERVER_ADDRESS='127.0.0.1', SERVER_PORT=str(API_PORT), MEDIA_CLEANUP_ENABLED='false', ORDER_EXPIRY_ENABLED='false', DEMO_PAYMENT_ENABLED='true')
    jar = ROOT / 'backend/target/tourism-0.1.0.jar'
    REPORT['jarSha256'] = digest(jar)
    backend = launch(['D:/Program Files/Java/jdk-21.0.12/bin/java.exe', '-jar', str(jar)], 'backend', env)
    for _ in range(200):
        if backend.poll() is not None:
            raise RuntimeError('候选后端提前退出，见私有备份日志')
        try:
            with urllib.request.urlopen(f'http://127.0.0.1:{API_PORT}/actuator/health', timeout=1) as response:
                if json.loads(response.read())['status'] == 'UP':
                    break
        except OSError:
            pass
        time.sleep(.25)
    else:
        raise RuntimeError('候选后端启动超时')
    check('V1至V13全迁移成功', sql('SELECT COUNT(*) FROM flyway_schema_history WHERE success=1;', 'fujian_tourism') == '13')
    env.update(TOURISM_SEED_DB_PORT=str(PORT), TOURISM_SEED_API_BASE=f'http://127.0.0.1:{API_PORT}/api/v1')
    seed = launch([sys.executable, '-X', 'utf8', str(ROOT / 'tests/seed_real.py')], 'seed', env)
    seed.wait(timeout=240)
    check('真实基线通过正常资源与上传接口写入', seed.returncode == 0)
    tables = sql("SELECT table_name FROM information_schema.tables WHERE table_schema='fujian_tourism' ORDER BY table_name;").splitlines()
    counts = {table: int(sql('SELECT COUNT(*) FROM `' + table + '`;', 'fujian_tourism')) for table in tables}
    REPORT['counts'] = counts
    expected = dict(scenic_spot=11, scenic_category=3, resource_tag=4, hotel=3, room_type=6, room_inventory=540,
                    article=2, activity=2, scenic_audio=3, file_asset=14, admin_user=1, app_user=0, booking_order=0,
                    travel_note=0, note_comment=0, note_like=0, scenic_favorite=0, user_behavior=0, ticket_product=0)
    check('27张表与交接真实资源基线逐项一致，无测试用户订单社区数据', len(tables) == 27 and all(counts.get(k) == v for k, v in expected.items()), expected)
    check('新库存无占用与销售且涵盖90天', sql('SELECT SUM(held_count),SUM(sold_count),COUNT(DISTINCT stay_date) FROM room_inventory;', 'fujian_tourism') == '0\t0\t90')
    from m4_real_data import SPOTS
    names = api('/spots?size=50')['items']
    check('游客公开列表恰好为11个已确认真实景点', {r['name'] for r in names} == {r['name'] for r in SPOTS})
    recommendations = api('/recommendations?limit=20')
    check('空行为的推荐可用且来源为DISCOVERY', len(recommendations) == 11 and all(r['reasonCode'] == 'DISCOVERY' for r in recommendations))
    check('社区公开列表为空', api('/notes')['total'] == 0)
    media_rows = sql('SELECT id,storage_key,sha256,size_bytes,purpose FROM file_asset ORDER BY id;', 'fujian_tourism').splitlines()
    media_bytes = 0
    for row in media_rows:
        asset_id, key, sha, size, purpose = row.split('\t')
        path = (MEDIA / key).resolve()
        check('媒体文件与元数据一致 ' + asset_id, path.is_relative_to(MEDIA.resolve()) and path.is_file() and digest(path) == sha and path.stat().st_size == int(size))
        access = api('/assets/' + asset_id + '/access')
        url = access['url']
        if url.startswith('/'):
            url = f'http://127.0.0.1:{API_PORT}' + url
        # 链接只允许回到本次候选服务。
        check('公开媒体链接属于本机候选服务 ' + asset_id, url.startswith(f'http://127.0.0.1:{API_PORT}/'))
        request = urllib.request.Request(url, headers={'Range': 'bytes=0-99'} if purpose == 'AUDIO' else {})
        with urllib.request.urlopen(request, timeout=10) as response:
            content = response.read()
            check('签名媒体可读取 ' + asset_id, (response.status == 206 and len(content) == 100) if purpose == 'AUDIO' else response.status == 200 and hashlib.sha256(content).hexdigest() == sha)
        media_bytes += int(size)
    REPORT['media'] = dict(files=len(media_rows), bytes=media_bytes)
    admin = api('/admin/auth/login', method='POST', body=dict(username='admin', password='123456'))['token']
    today = dt.date.today().isoformat()
    overview = api(f'/admin/stats/overview?startDate={today}&endDate={today}', admin)
    check('原管理员口令可登录，统计为空订单且标记DEMO', overview['confirmedAmountCents'] == 0 and overview['paymentMode'] == 'DEMO')
    check('审计日志可分页查询', api('/admin/operation-logs?size=5', admin)['total'] > 0)
    api('/admin/auth/logout', admin, method='POST')
    # 静止应用后备份，保证比较同一时点的数据。
    backend.terminate(); backend.wait(timeout=20)
    rows = sql('CHECK TABLE ' + ','.join('`' + t + '`' for t in tables) + ';', 'fujian_tourism').splitlines()
    check('27张表CHECK TABLE均OK', len(rows) == 27 and all(row.endswith('\tstatus\tOK') for row in rows))
    dump = BACKUP / 'fujian_tourism-baseline.sql'
    dump_env = os.environ.copy(); dump_env['MYSQL_PWD'] = CONFIG['rootPassword']
    with dump.open('wb') as stream:
        done = subprocess.run([str(MYSQL / 'mysqldump.exe'), '--no-defaults', '--protocol=TCP', '-h127.0.0.1', f'--port={PORT}',
            '-uroot', '--default-character-set=utf8mb4', '--single-transaction', '--hex-blob', '--set-gtid-purged=OFF',
            '--routines', '--triggers', '--events', 'fujian_tourism'], env=dump_env, stdout=stream, stderr=subprocess.PIPE,
            timeout=60, creationflags=subprocess.CREATE_NO_WINDOW)
    check('新库逻辑备份成功', done.returncode == 0 and dump.stat().st_size > 10000)
    REPORT['backupSha256'] = digest(dump)
    sql('CREATE DATABASE baseline_restore_check CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;')
    sql(dump.read_text(encoding='utf-8'), 'baseline_restore_check')
    def table_hash(table, schema):
        return hashlib.sha256('\n'.join(sorted(sql('SELECT * FROM `' + table + '`;', schema).splitlines())).encode()).hexdigest()
    hashes = {table: table_hash(table, 'fujian_tourism') for table in tables}
    check('逻辑备份恢复到新验证库后27张表数据摘要全部一致', hashes == {table: table_hash(table, 'baseline_restore_check') for table in tables})
    REPORT['restoredTableHashes'] = hashes
    shutil.copytree(MEDIA, BACKUP / 'media')
    check('14个媒体与配置密钥已成套备份', manifest(MEDIA) == manifest(BACKUP / 'media'))
    stop_owned()
    check('暂存后端与MySQL均已正常停止', all(child.poll() is not None for child in PROCESSES))
    check('故障原目录逐文件保持不变', manifest(source) == before)
    check('运行配置在验证期间保持原样', CONFIG_PATH.read_bytes() == CONFIG_BYTES)
    REPORT.update(candidate=str(DATA), original=str(source), privateBackup=str(BACKUP), validated=True, activated=False)
    if activate:
        free_ports([3307, 8081, 5173])
        destination = LOCAL / 'media'; destination.mkdir(exist_ok=True)
        for path in MEDIA.iterdir():
            target = destination / path.name
            if target.exists():
                check('媒体同名文件校验，禁止覆盖不同内容', digest(target) == digest(path))
            else:
                shutil.copy2(path, target)
        next_config = dict(CONFIG, mysqlDataRoot=str(DATA))
        temp = LOCAL / 'runtime.baseline-next.json'
        temp.write_text(json.dumps(next_config, ensure_ascii=False, indent=2), encoding='utf-8')
        os.replace(temp, CONFIG_PATH)
        REPORT['activated'] = True
        pwsh = Path.home() / '.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe'
        result = subprocess.run([str(pwsh), '-NoLogo', '-NoProfile', '-File', str(ROOT / 'scripts/Start-Project.ps1'), '-NoBrowser',
            '-JavaHome', 'D:/Program Files/Java/jdk-21.0.12', '-NodeHome', 'D:/Program Files/nodejs'],
            stdout=(BACKUP / 'project-start.log').open('wb'), stderr=subprocess.STDOUT, timeout=180,
            creationflags=subprocess.CREATE_NO_WINDOW)
        check('正常启动脚本成功启用新主库与后台', result.returncode == 0)
        for url in ['http://127.0.0.1:8081/actuator/health', 'http://127.0.0.1:5173/']:
            with urllib.request.urlopen(url, timeout=10) as response:
                check('正式项目服务可访问 ' + url, response.status == 200)
        check('除数据目录指针外运行配置全部保留',
              {k:v for k,v in json.loads(CONFIG_PATH.read_text(encoding='utf-8-sig')).items() if k != 'mysqlDataRoot'} ==
              {k:v for k,v in CONFIG.items() if k != 'mysqlDataRoot'})
        for name in ['wechat.json', 'order-keys.json', 'map.json']:
            if (BACKUP / name).exists():
                check('私有密钥文件保持不变 ' + name, digest(LOCAL / name) == digest(BACKUP / name))
    REPORT['complete'] = True


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--activate', action='store_true')
    args = parser.parse_args()
    try:
        main(args.activate)
    except Exception as error:
        REPORT['failure'] = str(error)[:300]
    finally:
        stop_owned()
        path = ROOT / '验收记录' / ('M6_真实基线重建_' + STAMP + '.json')
        path.write_text(json.dumps(REPORT, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(dict(complete=REPORT.get('complete', False), activated=REPORT.get('activated', False),
            checks=len(REPORT['checks']), passed=sum(c['passed'] for c in REPORT['checks']), failure=REPORT.get('failure'), report=path.name), ensure_ascii=False))
    raise SystemExit(0 if REPORT.get('complete') else 1)

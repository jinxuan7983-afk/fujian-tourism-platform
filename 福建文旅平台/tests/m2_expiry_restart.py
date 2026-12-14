"""真实进程重启及@Scheduled验收；全新隔离库、专用数据库账号，最终只清理本脚本创建的对象。"""
import base64
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import time
import urllib.error
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[1]
CONFIG = json.loads((ROOT / '.local/runtime.json').read_text(encoding='utf-8-sig'))
STAMP = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
IDENTIFIER = uuid.uuid4().hex[:10]
SCHEMA = 'm2_recovery_' + IDENTIFIER
DBUSER = 'm2r_' + IDENTIFIER
DBPASS = secrets.token_hex(24)
ADMINPASS = 'FixtureAa12_' + secrets.token_hex(16)
PORT = 18082
BASE = f'http://127.0.0.1:{PORT}'
MYSQL = str(Path(CONFIG['mysqlHome']) / 'bin/mysql.exe')
JAVA = r'D:\Program Files\Java\jdk-21.0.12\bin\java.exe'
JAR = ROOT / 'backend/target/tourism-0.1.0.jar'
REPORT = {'at': dt.datetime.now(dt.timezone.utc).isoformat(), 'scope': 'fresh isolated schema and child application processes; no production rows modified',
          'identityMode': 'synthetic database identity, not WeChat login', 'mockedBusinessApi': False,
          'jarSha256': hashlib.sha256(JAR.read_bytes()).hexdigest(),
          'scheduledInitialDelayMs': 1000, 'scheduledDelayMs': 500, 'dbLockWaitSeconds': 1, 'checks': []}
processes, streams = [], []
created_schema = created_user = False
lock = None


def check(name, passed, evidence=None):
    row = {'name': name, 'pass': bool(passed)}
    if evidence is not None:
        row['evidence'] = evidence
    REPORT['checks'].append(row)
    if not passed:
        raise AssertionError(name)


def mysql_command(root=False, schema=True):
    return [MYSQL, '--no-defaults', '--protocol=TCP', '-h', '127.0.0.1', '--port=' + str(CONFIG['dbPort']),
            '-u', 'root' if root else DBUSER, '--default-character-set=utf8mb4', '--batch', '--raw',
            '--skip-column-names', '--unbuffered'] + ([SCHEMA] if schema else [])


def db_env(root=False):
    environment = os.environ.copy()
    environment['MYSQL_PWD'] = CONFIG['rootPassword'] if root else DBPASS
    return environment


def sql(statement, root=False, schema=True):
    result = subprocess.run(mysql_command(root, schema), input=statement, encoding='utf-8', env=db_env(root), capture_output=True, timeout=20)
    if result.returncode:
        raise RuntimeError('隔离测试SQL失败；未打印SQL、错误正文或凭证')
    return result.stdout.strip()


def api(method, route, body=None, token=None, expected=200):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(BASE + '/api/v1' + route, data=None if body is None else json.dumps(body).encode(), headers=headers, method=method)
    try:
        response = urllib.request.urlopen(req, timeout=12)
    except urllib.error.HTTPError as error:
        response = error
    result = json.loads(response.read())
    if response.status != expected:
        raise RuntimeError(f'{method} {route.split("?")[0]}: {response.status} {result.get("code")}')
    return result['data']


def start(label, enabled, environment):
    log = ROOT / f'.local/logs/m2-expiry-restart-{STAMP}-{label}.log'
    stream = log.open('wb')
    streams.append(stream)
    child = subprocess.Popen([JAVA, '-jar', str(JAR), '--app.order-expiry-enabled=' + str(enabled).lower(),
                              '--app.order-expiry-initial-delay-ms=1000', '--app.order-expiry-delay-ms=500',
                              '--spring.datasource.hikari.connection-init-sql=SET SESSION innodb_lock_wait_timeout=1'],
                             cwd=ROOT, env=environment, stdout=stream, stderr=subprocess.STDOUT,
                             creationflags=subprocess.CREATE_NO_WINDOW)
    processes.append(child)
    end = time.monotonic() + 45
    while time.monotonic() < end:
        if child.poll() is not None:
            raise RuntimeError(f'隔离后端 {label} 提前退出，详见私有运行日志')
        try:
            with urllib.request.urlopen(BASE + '/actuator/health', timeout=1) as response:
                if response.status == 200 and json.loads(response.read()).get('status') == 'UP':
                    return child
        except (OSError, ValueError):
            pass
        time.sleep(.25)
    raise RuntimeError('隔离后端启动超时')


def stop_owned(child):
    if child is not None and child.poll() is None:
        child.kill()  # 只终止本脚本持有的Popen子进程；第一次用于模拟已提交订单后的进程中断。
        child.wait(timeout=10)


def wait_for(name, predicate, seconds=12):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if predicate():
            check(name, True)
            return
        time.sleep(.15)
    check(name, False)


def run():
    global created_schema, created_user, lock
    if not re.fullmatch(r'm2_recovery_[a-f0-9]{10}', SCHEMA) or not re.fullmatch(r'm2r_[a-f0-9]{10}', DBUSER):
        raise RuntimeError('隔离对象名称校验失败')
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', PORT))
    check('隔离端口可用且不会终止8081服务', True, {'port': PORT})
    sql(f'CREATE DATABASE `{SCHEMA}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;', True, False)
    created_schema = True
    sql(f"CREATE USER '{DBUSER}'@'127.0.0.1' IDENTIFIED BY '{DBPASS}'; GRANT ALL ON `{SCHEMA}`.* TO '{DBUSER}'@'127.0.0.1';", True, False)
    created_user = True
    environment = os.environ.copy()
    environment.update({'DB_URL': f'jdbc:mysql://127.0.0.1:{CONFIG["dbPort"]}/{SCHEMA}?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8',
                        'DB_USER': DBUSER, 'DB_PASSWORD': DBPASS, 'SERVER_PORT': str(PORT), 'SERVER_ADDRESS': '127.0.0.1',
                        'MEDIA_SECRET': secrets.token_hex(32), 'MEDIA_DIR': str(ROOT / f'.local/m2-recovery-{IDENTIFIER}/media'),
                        'BOOTSTRAP_ADMIN': 'm2_recovery_admin', 'BOOTSTRAP_PASSWORD': ADMINPASS,
                        'DEMO_PAYMENT_ENABLED': 'true', 'MEDIA_CLEANUP_ENABLED': 'false',
                        'ORDER_PHONE_KEY': base64.b64encode(secrets.token_bytes(32)).decode()})
    first = start('before-interruption', False, environment)
    check('空隔离库由当前JAR实际执行V1至V6迁移', sql('SELECT COUNT(*) FROM flyway_schema_history WHERE success=1;') == '6')
    admin = api('POST', '/admin/auth/login', {'username': 'm2_recovery_admin', 'password': ADMINPASS})['token']
    # 页面素材不是本专项的测试对象；这些最小外键夹具仅存在于隔离库。
    sql("""INSERT INTO scenic_category(name,created_at,updated_at) VALUES ('隔离恢复夹具',NOW(),NOW());
        INSERT INTO file_asset(owner_type,owner_admin_id,purpose,storage_key,original_name,mime_type,size_bytes,sha256,status,created_at,updated_at)
        SELECT 'ADMIN',id,'RESOURCE_IMAGE','isolated-scheduler.png','fixture.png','image/png',1,REPEAT('0',64),'ACTIVE',NOW(),NOW() FROM admin_user LIMIT 1;
        INSERT INTO scenic_spot(category_id,name,city,address,latitude,longitude,summary,description,open_hours,cover_asset_id,gallery_asset_ids,status,created_at,updated_at)
        VALUES (1,'隔离恢复虚拟景点','福州','虚拟地址',26,119,'测试夹具','测试内容','测试',1,'[]','PUBLISHED',NOW(),NOW());
        INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES ('isolated_scheduler_fixture','隔离恢复虚拟身份',NOW(),NOW());""")
    token = secrets.token_urlsafe(32)
    digest = hashlib.sha256(token.encode()).hexdigest()
    sql(f"INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('{digest}','USER',1,DATE_ADD(NOW(),INTERVAL 1 DAY),NOW(),NOW());")
    product = api('POST', '/admin/tickets', {'scenicId': '1', 'name': '隔离恢复演示票', 'bookingNotice': '仅测试恢复', 'status': 'ENABLED'}, admin, 201)
    day = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date() + dt.timedelta(days=2)
    dates = [(day + dt.timedelta(days=i)).isoformat() for i in range(2)]
    api('PUT', f'/admin/tickets/{product["id"]}/calendar', {'days': [{'date': d, 'priceCents': 1234, 'totalCount': 3, 'saleStatus': 'OPEN'} for d in dates]}, admin)
    orders = [api('POST', '/orders', {'clientRequestId': str(uuid.uuid4()), 'orderType': 'TICKET', 'ticketProductId': product['id'], 'useDate': d,
                                    'quantity': 1, 'contactName': '恢复虚拟联系人', 'contactPhone': '13800001234', 'expectedAmountCents': 1234}, token, 201) for d in dates]
    numbers = [o['orderNo'] for o in orders]
    check('真实HTTP创建两单并分别占用两日期库存', sql('SELECT SUM(held_count) FROM ticket_inventory;') == '2' and all(o['status'] == 'PENDING_PAYMENT' for o in orders))
    # 只移动隔离夹具的过期时点，避免15分钟墙钟等待；不修改应用BusinessClock或业务API。
    sql('UPDATE booking_order SET expires_at=DATE_SUB(NOW(),INTERVAL 1 SECOND);')
    stop_owned(first)
    check('进程中断后数据库保留两单PENDING和HELD', sql("SELECT COUNT(*) FROM booking_order WHERE status='PENDING_PAYMENT';") == '2' and sql("SELECT COUNT(*) FROM order_inventory WHERE state='HELD';") == '2')
    lock = subprocess.Popen(mysql_command() + ['-e', 'START TRANSACTION; SELECT id FROM ticket_inventory WHERE id=1 FOR UPDATE; SELECT SLEEP(45); COMMIT;'],
                            env=db_env(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding='utf-8', creationflags=subprocess.CREATE_NO_WINDOW)
    check('专用连接已持有第一日期库存锁', lock.stdout.readline().strip() == '1')
    second = start('after-restart', True, environment)
    check('第二进程确为新进程且首进程已退出', second.pid != first.pid and first.poll() is not None)
    wait_for('实际定时器遇到第一单锁冲突后仍过期第二单', lambda: sql(f"SELECT status FROM booking_order WHERE order_no='{numbers[1]}';") == 'EXPIRED')
    check('锁故障期间第一单保持原子状态且库存未提前释放', sql(f"SELECT status FROM booking_order WHERE order_no='{numbers[0]}';") == 'PENDING_PAYMENT' and sql('SELECT held_count FROM ticket_inventory WHERE id=1;') == '1')
    stop_owned(lock)
    wait_for('解除故障后下一轮真实扫描恢复第一单', lambda: sql("SELECT COUNT(*) FROM booking_order WHERE status='EXPIRED';") == '2')
    time.sleep(1.6)  # 至少跨越三个500ms扫描周期，检查释放和事件不会重复。
    check('重复扫描只释放一次且事件为SYSTEM来源', sql('SELECT SUM(held_count)+SUM(sold_count) FROM ticket_inventory;') == '0'
          and sql("SELECT COUNT(*) FROM order_inventory WHERE state='RELEASED';") == '2'
          and sql("SELECT COUNT(*) FROM order_event WHERE action='EXPIRE' AND actor_type='SYSTEM' AND request_id LIKE 'expiry-%';") == '2'
          and sql('SELECT COUNT(*) FROM order_event;') == '4')
    final = api('GET', '/admin/orders/' + numbers[0] + '?revealPhone=true', token=admin)
    check('重启后原订单快照金额及联系人仍可授权读取', final['status'] == 'EXPIRED' and final['amountCents'] == 1234
          and final['contactPhone'] == '13800001234' and [e['action'] for e in final['events']] == ['CREATE', 'EXPIRE'])
    REPORT['complete'] = True


if __name__ == '__main__':
    try:
        run()
    except Exception as error:
        REPORT['failure'] = str(error)[:300]
    finally:
        stop_owned(lock)
        for process in reversed(processes):
            stop_owned(process)
        for stream in streams:
            stream.close()
        if created_schema:
            sql(f'DROP DATABASE `{SCHEMA}`;', True, False)
        if created_user:
            sql(f"DROP USER '{DBUSER}'@'127.0.0.1';", True, False)
        REPORT['cleanup'] = {'childProcessesStopped': all(p.poll() is not None for p in processes), 'isolatedSchemaRemoved': created_schema, 'temporaryDbUserRemoved': created_user}
        name = f'M2_定时过期与进程重启_{STAMP}.json'
        (ROOT / '验收记录' / name).write_text(json.dumps(REPORT, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print(json.dumps({'checks': len(REPORT['checks']), 'passed': sum(c['pass'] for c in REPORT['checks']), 'failure': REPORT.get('failure'), 'report': name}, ensure_ascii=False))
    raise SystemExit(0 if REPORT.get('complete') else 1)

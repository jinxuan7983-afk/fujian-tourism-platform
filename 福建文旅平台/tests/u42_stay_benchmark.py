"""Run the U42 HTTP workload on a new, owner-verified local MySQL instance."""

import argparse
import base64
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import gzip
import http.client
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import threading
import time
import traceback
from urllib.parse import urlencode

import t38_baseline_runtime as runner
from t39_main_bundle import MAIN_PORTS, listening

perf, bundle, demo = runner.perf, runner.bundle, runner.demo
PRIVATE = perf.ROOT / '.local' / ('u42-stay-' + perf.STAMP)
REPORT = runner.REPORT
USERS, WARMUP, DURATION, THINK = 50, 15, 60, 1.0
CITIES = ('福州', '厦门', '泉州', '漳州', '莆田', '宁德', '南平', '三明', '龙岩')
SCHEMA = 't38_perf'
WINDOW = 90
MYSQL = perf.MYSQL.parent
JAVA = perf.JAVA.parent.parent
DATASET = 'CHECKSUM TABLE ' + ','.join(f'{SCHEMA}.{table}' for table in (
    'scenic_spot', 'hotel', 'room_type', 'room_inventory', 'booking_order')) + ' EXTENDED'


def save():
    demo.atomic(PRIVATE / 'report.json', REPORT)


def configure():
    runner.MYSQL = MYSQL
    perf.RUNTIME = Path(os.environ['TEMP']) / 'FujianTourismDev' / ('u42-stay-' + perf.STAMP)
    perf.save = save
    runner.metrics.MYSQL = MYSQL / 'bin' / 'mysqld.exe'
    demo.JOB = demo.job_guard()


def setup(jar):
    perf.RUNTIME.mkdir(parents=True)
    with socket.socket() as mysql_probe, socket.socket() as http_probe:
        mysql_probe.bind(('127.0.0.1', 0))
        http_probe.bind(('127.0.0.1', 0))
        perf.DB_PORT, perf.HTTP_PORT = mysql_probe.getsockname()[1], http_probe.getsockname()[1]
    protected_ports = {*MAIN_PORTS, 3306, demo.API_PORT, demo.ADMIN_PORT}
    perf.check('专项端口与项目及系统服务隔离', protected_ports.isdisjoint({perf.DB_PORT, perf.HTTP_PORT}),
               dict(dbPort=perf.DB_PORT, httpPort=perf.HTTP_PORT))
    data = perf.RUNTIME / 'data'
    data.mkdir()
    args = [str(perf.MYSQL / 'mysqld.exe'), '--no-defaults', '--basedir=' + str(MYSQL), '--datadir=' + str(data)]
    initialized = subprocess.run(args + ['--initialize-insecure'], capture_output=True,
                                 timeout=90, creationflags=subprocess.CREATE_NO_WINDOW)
    if initialized.returncode:
        (perf.RUNTIME / 'mysql-init.log').write_bytes(initialized.stderr)
    perf.check('全新 MySQL 数据目录初始化成功', initialized.returncode == 0)
    runner.launch(args + [f'--port={perf.DB_PORT}', '--bind-address=127.0.0.1', '--mysqlx=0',
                          '--innodb-buffer-pool-size=536870912', '--character-set-server=utf8mb4',
                          '--collation-server=utf8mb4_unicode_ci'], 'mysql')
    perf.RESOURCE_PIDS['mysql'] = runner.IDENTITY['server']
    perf.sql(f"ALTER USER 'root'@'localhost' IDENTIFIED BY '{perf.PASSWORD}';"
             f'CREATE DATABASE {SCHEMA} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;', password='')
    # Inherit Windows runtime paths only. All database and media credentials are generated for this instance.
    windows_paths = {'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATH', 'SYSTEMDRIVE', 'COMSPEC'}
    env = {key: value for key, value in os.environ.items() if key.upper() in windows_paths}
    env.update(DB_URL=f'jdbc:mysql://127.0.0.1:{perf.DB_PORT}/{SCHEMA}?connectionTimeZone=%2B08:00'
               '&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8', DB_USER='root',
               DB_PASSWORD=perf.PASSWORD, SERVER_ADDRESS='127.0.0.1', SERVER_PORT=str(perf.HTTP_PORT),
               MEDIA_DIR=str(perf.RUNTIME / 'media'), MEDIA_SECRET=secrets.token_hex(32),
               ORDER_PHONE_KEY=base64.b64encode(perf.PHONE_KEY).decode(), BOOTSTRAP_ADMIN='admin',
               BOOTSTRAP_PASSWORD=perf.ADMIN_PASSWORD, MEDIA_CLEANUP_ENABLED='false',
               ORDER_EXPIRY_ENABLED='false', ROUTE_FALLBACK_ENABLED='false')
    backend = runner.launch([str(perf.JAVA), '-Djava.net.preferIPv4Stack=true', '-XX:ActiveProcessorCount=4',
                             '-Xms256m', '-Xmx1024m', '-jar', str(jar),
                             '--spring.config.location=classpath:/application.yml',
                             f'--app.booking-window-days={WINDOW}'], 'backend', env)
    perf.wait_ready(f'http://127.0.0.1:{perf.HTTP_PORT}/actuator/health', backend)
    command = (f'Get-NetTCPConnection -State Listen -LocalPort {perf.HTTP_PORT} | '
               "ForEach-Object { '{0}:{1}' -f $_.LocalAddress,$_.OwningProcess }")
    listeners = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', command],
                               capture_output=True, encoding='utf8', timeout=20,
                               creationflags=subprocess.CREATE_NO_WINDOW)
    perf.check('隔离 HTTP 监听归属本轮后端', listeners.returncode == 0 and backend.poll() is None
               and listeners.stdout.strip() == f'127.0.0.1:{backend.pid}')
    perf.RESOURCE_PIDS['backend'] = backend.pid
    vm = subprocess.run([str(JAVA / 'bin' / 'jcmd.exe'), str(backend.pid), 'VM.version'],
                        capture_output=True, encoding='utf8', timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
    mysql_version = perf.sql('SELECT VERSION()')
    perf.check('实际 JVM21 与 MySQL26.7 版本确认', vm.returncode == 0 and '21.0.12' in vm.stdout
               and mysql_version == '26.7.0', dict(vm=vm.stdout.strip().splitlines(), mysql=mysql_version))
    perf.check('当前 JAR 隔离库迁移 V1 至 V10 成功',
               perf.sql(f'SELECT COUNT(*) FROM {SCHEMA}.flyway_schema_history WHERE success=1') == '10')
    REPORT['environment'] = dict(hostLogicalCpus=os.cpu_count(), javaActiveProcessors=4,
                                 jvmMaxHeapMiB=1024, mysqlBufferPoolMiB=512,
                                 jarSha256=bundle.sha(jar), mysqlVersion=mysql_version,
                                 mysqlListener=runner.IDENTITY, backendPid=backend.pid)


def seed(base):
    token = perf.api('/admin/auth/login', 'POST', dict(username='admin', password=perf.ADMIN_PASSWORD))['token']
    cover = int(perf.upload(token))
    spots = []
    for index, city in enumerate(CITIES[:2]):
        spot = perf.api('/admin/spots', 'POST', dict(
            categoryId='1', name=f'U42基准景点{index}', city=city, address='合成地址', latitude=26,
            longitude=119, summary='隔离容量测试', description='合成数据', openHours='演示',
            coverAssetId=str(cover), galleryAssetIds=[], tagIds=[]), token)
        perf.api(f"/admin/spots/{spot['id']}/status", 'PATCH', dict(version=spot['version'], status='PUBLISHED'), token)
        spots.append(int(spot['id']))
    perf.api('/admin/auth/logout', 'POST', token=token)
    cities = ','.join(f"'{city}'" for city in CITIES)
    perf.sql(f"""
        USE {SCHEMA};
        INSERT INTO hotel(name,city,scenic_id,address,latitude,longitude,description,
                          cover_asset_id,gallery_asset_ids,status,created_at,updated_at)
        WITH RECURSIVE nums(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM nums WHERE n<99)
        SELECT CONCAT('U42合成酒店',LPAD(n,3,'0'),IF(n<2,'山海','')),
               ELT(1+MOD(n,9),{cities}),IF(MOD(n,2)=0,{spots[0]},{spots[1]}),
               '合成地址',26,119,'隔离容量测试',{cover},JSON_ARRAY(),
               IF(n=99,'HIDDEN','PUBLISHED'),NOW(),NOW()
        FROM nums ORDER BY n;
        INSERT INTO room_type(hotel_id,name,bed_description,max_guests,facilities,status,created_at,updated_at)
        WITH rooms(r) AS (SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4)
        SELECT h.id,CONCAT('合成房型',r),'两床',2,'合成设施',
               IF(h.id=1 AND r=4,'DISABLED','ENABLED'),NOW(),NOW()
        FROM hotel h CROSS JOIN rooms;
        INSERT INTO room_inventory(room_type_id,stay_date,price_cents,total_count,held_count,sold_count,
                                   sale_status,created_at,updated_at)
        WITH RECURSIVE days(d) AS (SELECT 0 UNION ALL SELECT d+1 FROM days WHERE d<87),
        rooms AS (
            SELECT id,hotel_id,CAST(RIGHT(name,1) AS UNSIGNED) AS room_no,
                   hotel_id=100 OR (hotel_id=1 AND RIGHT(name,1)='4') AS decoy
            FROM room_type
        )
        SELECT id,DATE_ADD('{base}',INTERVAL d DAY),
               IF(decoy,0,IF(d>=30,500,1000)+10*(hotel_id-1)+7*room_no+MOD(d,3)),
               CASE WHEN decoy THEN 20 WHEN d=0 THEN 2 WHEN MOD(d,10)=3 THEN 6 ELSE 12 END,
               IF(decoy,0,IF(d=0 OR MOD(d,10)=3,1,2)),
               IF(decoy,0,IF(d=0 OR MOD(d,10)=3,1,3)),
               IF(NOT decoy AND (d=1 OR (hotel_id=2 AND d=2)),'CLOSED','OPEN'),NOW(),NOW()
        FROM rooms CROSS JOIN days;
    """)
    counts = perf.sql(f"""USE {SCHEMA};
        SELECT (SELECT COUNT(*) FROM hotel),(SELECT COUNT(*) FROM room_type),
               (SELECT COUNT(*) FROM room_inventory),(SELECT COUNT(*) FROM hotel WHERE status='PUBLISHED'),
               (SELECT COUNT(*) FROM room_type WHERE status='ENABLED'),MIN(stay_date),MAX(stay_date)
        FROM room_inventory;""").split('\t')
    perf.check('合成库存为 100 家酒店 × 4 房型 × 88 晚，含隐藏与停用诱饵',
               counts == ['100', '400', '35200', '99', '399', str(base), str(base + dt.timedelta(days=87))],
               dict(hotels=100, roomTypes=400, inventoryRows=35200, firstNight=str(base),
                    lastNight=str(base + dt.timedelta(days=87)), publishedHotels=99, enabledRoomTypes=399))
    return spots[1]


def endpoint(check_in, nights, quantity, **filters):
    return '/hotels/next-stay?' + urlencode(dict(checkIn=check_in, checkOut=check_in + dt.timedelta(days=nights),
                                               quantity=quantity, **filters))


def suggestion(base, offset, nights, quantity, hotel_offset, room_no):
    amount = quantity * sum(1000 + 10 * hotel_offset + 7 * room_no + day % 3
                            for day in range(offset, offset + nights))
    return dict(status='SUGGESTED', suggestion=dict(checkIn=str(base + dt.timedelta(days=offset)),
                checkOut=str(base + dt.timedelta(days=offset + nights)), quantity=quantity,
                nightCount=nights, amountCents=amount))


def scenarios(base, scenic_id):
    return {
        'province_suggested': (endpoint(base, 14, 2), suggestion(base, 2, 14, 2, 0, 1)),
        'city_current_available': (endpoint(base + dt.timedelta(days=2), 1, 5, city='厦门'),
                                   dict(status='CURRENT_AVAILABLE', suggestion=None)),
        'window_unavailable': (endpoint(base, 14, 5), dict(status='UNAVAILABLE', suggestion=None)),
        'scenic_keyword_suggested': (endpoint(base, 2, 2, scenicId=scenic_id, keyword='山海'),
                                     suggestion(base, 3, 2, 2, 1, 1)),
    }


def assert_scenario(name, case):
    path, expected = case
    status, body = perf.request(path)
    perf.check(name, status == 200 and body.get('code') == 'OK' and body.get('data') == expected,
               dict(path=path, status=status, response=body, expected=expected))


def exercise_inventory(base, cases):
    path, _ = cases['province_suggested']
    room_id = int(perf.sql(f"SELECT id FROM {SCHEMA}.room_type WHERE hotel_id=1 AND name='合成房型1'"))
    night = base + dt.timedelta(days=2)
    inventory = f'{SCHEMA}.room_inventory'
    condition = f"WHERE room_type_id={room_id} AND stay_date='{night}'"
    try:
        perf.sql(f'UPDATE {inventory} SET held_count=6, sold_count=5 {condition};')
        perf.check('计量后夹具的一晚仅剩一间',
                   perf.sql(f'SELECT total_count-held_count-sold_count FROM {inventory} {condition}') == '1')
        assert_scenario('实时重查改用同日次低价的完整房型', (path, suggestion(base, 2, 14, 2, 0, 2)))
    finally:
        perf.sql(f'UPDATE {inventory} SET held_count=2, sold_count=3 {condition};')
    assert_scenario('隔离库存恢复后恢复原报价', cases['province_suggested'])


def benchmark(cases):
    start = end = 0.0

    def begin():
        nonlocal start, end
        start = time.perf_counter() + WARMUP
        end = start + DURATION
        REPORT['measurementStartedAt'] = (dt.datetime.now(perf.ZONE) + dt.timedelta(seconds=WARMUP)).isoformat()

    barrier = threading.Barrier(USERS + 1, action=begin, timeout=30)
    groups = tuple(cases)
    samples = [[] for _ in range(USERS)]

    def worker(index):
        barrier.wait()
        step = index
        conn = http.client.HTTPConnection('127.0.0.1', perf.HTTP_PORT, timeout=10)
        try:
            while (sent := time.perf_counter()) < end:
                group = groups[step % len(groups)]
                path, expected = cases[group]
                step += 1
                status, body, raw, error = None, None, None, None
                try:
                    conn.request('GET', '/api/v1' + path)
                    response = conn.getresponse()
                    status = response.status
                    raw_bytes = response.read()
                    received = time.perf_counter()
                    raw = raw_bytes.decode('utf8', errors='replace')
                    body = json.loads(raw)
                except (OSError, ValueError, http.client.HTTPException) as cause:
                    received = time.perf_counter()
                    error = type(cause).__name__
                    conn.close()
                if sent >= start:
                    valid = (status == 200 and isinstance(body, dict) and body.get('code') == 'OK'
                             and body.get('data') == expected)
                    samples[index].append(dict(virtualUser=index, startOffsetSeconds=sent-start,
                        elapsedMs=(received-sent)*1000, group=group, path=path, status=status,
                        responseBody=raw, error=error, valid=valid))
                if time.perf_counter() + THINK >= end:
                    break
                time.sleep(THINK)
        finally:
            conn.close()

    resources = []
    try:
        with ThreadPoolExecutor(max_workers=USERS) as pool:
            futures = [pool.submit(worker, index) for index in range(USERS)]
            barrier.wait()
            while time.perf_counter() < end or not all(future.done() for future in futures):
                resources.append(runner.resource_sample())
                time.sleep(min(5, max(.2, end - time.perf_counter())))
            resources.append(runner.resource_sample())
            for future in futures:
                future.result()
    finally:
        rows = sorted((row for user in samples for row in user), key=lambda row: row['startOffsetSeconds'])
        raw_path = PRIVATE / 'requests.jsonl.gz'
        with gzip.open(raw_path, 'wt', encoding='utf8') as stream:
            for row in rows:
                stream.write(json.dumps(row, ensure_ascii=False) + '\n')
        REPORT.update(rawSamples=raw_path.name, rawSamplesSha256=bundle.sha(raw_path),
                      measuredRequests=len(rows), throughputRps=len(rows) / DURATION, resourceSamples=resources)
        summary = REPORT['perScenario'] = {}
        for group in groups:
            group_rows = [row for row in rows if row['group'] == group]
            durations = [row['elapsedMs'] for row in group_rows]
            errors = sum(not row['valid'] for row in group_rows)
            summary[group] = dict(count=len(group_rows), errorCount=errors,
                errorRate=errors / len(group_rows) if group_rows else None,
                p50Ms=perf.percentile(durations, .50), p95Ms=perf.percentile(durations, .95),
                p99Ms=perf.percentile(durations, .99), maxMs=max(durations, default=None),
                httpStatuses=dict(Counter(str(row['status']) for row in group_rows)))
        save()
    perf.check('50 名虚拟用户均有测量样本，窗口完整且逐用户请求间保留 1 秒思考',
               all(samples) and resources[0]['monotonic'] <= start <= end <= resources[-1]['monotonic']
               and all(0 <= row['startOffsetSeconds'] < DURATION for row in rows)
               and all((b['startOffsetSeconds'] - a['startOffsetSeconds']) * 1000 >= a['elapsedMs'] + 999.99
                       for user in samples for a, b in zip(user, user[1:])))
    perf.check('四类查询各自满足专项比较线 P95≤1000ms、非预期错误率<1%',
               all(m['count'] and m['p95Ms'] <= 1000 and m['errorRate'] < .01 for m in summary.values()))
    perf.check('测量窗口四类查询全部命中精确状态与报价', all(row['valid'] for row in rows))


def sql_plan_counters():
    # Observe the actual endpoint digests without duplicating its production window query.
    return perf.sql(f"""SELECT DIGEST_TEXT,COUNT_STAR,SUM_ROWS_EXAMINED,SUM_CREATED_TMP_TABLES,
                                SUM_CREATED_TMP_DISK_TABLES,SUM_SORT_ROWS
        FROM performance_schema.events_statements_summary_by_digest
        WHERE SCHEMA_NAME='{SCHEMA}' AND DIGEST_TEXT LIKE 'WITH %stay_windows%'
        ORDER BY DIGEST_TEXT;""").splitlines()


def main(jar):
    PRIVATE.mkdir(parents=True)
    REPORT.update(complete=False, failure=None, mode='U42_LOCAL_SHORT', scope=(
        'Same-host U42-only synthetic HTTP benchmark at 100 hotels / 400 room types / 35,200 nightly rows. '
        'Uses T38 per-scenario numerical thresholds for comparison. The original NFR01 mix and window, '
        'NFR02 write concurrency, public HTTPS, LAN and physical devices are outside this run.'),
        virtualUsers=USERS, warmupSeconds=WARMUP, measurementSeconds=DURATION, thinkSeconds=THINK,
        measurement='Closed loop, barrier start, time from HTTP request start through reading full response; '
                    'classified by request start timestamp; nearest-rank percentiles.',
        sourceSha256=bundle.sha(__file__))
    perf.save = save
    body_passed = False
    save()
    source_digest = None
    try:
        perf.check('主项目数据库、后端与后台均已停止', not any(map(listening, MAIN_PORTS)))
        source_digest = bundle.sha(jar)
        runtime_jar = PRIVATE / 'tourism-0.1.0.jar'
        shutil.copyfile(jar, runtime_jar)
        perf.check('隔离执行的冻结 JAR 与指定构建逐字节一致',
                   bundle.sha(runtime_jar) == source_digest, dict(sha256=source_digest))
        configure()
        setup(runtime_jar)
        base = dt.datetime.now(perf.ZONE).date() + dt.timedelta(days=1)
        scenic_id = seed(base)
        cases = scenarios(base, scenic_id)
        REPORT['cases'] = {name: dict(path=path, expected=expected) for name, (path, expected) in cases.items()}
        for name, case in cases.items():
            assert_scenario('预检 ' + name, case)
        assert_scenario('景点与关键词匹配而城市不同则无房', (
            endpoint(base, 2, 2, scenicId=scenic_id, keyword='山海', city='福州'),
            dict(status='UNAVAILABLE', suggestion=None)))
        status, body = perf.request(endpoint(base, 1, 0))
        perf.check('无效间数仍返回 HTTP 400', status == 400 and body.get('code') == 'INVALID_ARGUMENT')
        checksum = perf.sql(DATASET)
        REPORT['mysqlDigests'] = dict(columns=['digestText', 'executions', 'rowsExamined',
            'temporaryTables', 'diskTemporaryTables', 'sortRows'], beforeWarmup=sql_plan_counters())
        try:
            benchmark(cases)
        finally:
            REPORT['mysqlDigests']['afterWarmupAndMeasurement'] = sql_plan_counters()
        perf.check('合成库存与订单在计量前后指纹一致', checksum == perf.sql(DATASET))
        exercise_inventory(base, cases)
        perf.check('验证库存变化后恢复隔离数据指纹', checksum == perf.sql(DATASET))
        perf.check('测量至收尾的 MySQL 实际监听归属一致',
                   runner.metrics.identify(perf.DB_PORT, perf.RUNTIME / 'data') == (
                       runner.IDENTITY['server'], runner.IDENTITY['launcher']))
        body_passed = True
    except Exception as error:
        REPORT['failure'] = type(error).__name__
        (PRIVATE / 'diagnostic-private.txt').write_text(traceback.format_exc(), encoding='utf8')
    finally:
        try:
            if perf.PROCESSES:
                runner.cleanup()
            perf.check('主项目三个端口收尾时仍停止', not any(map(listening, MAIN_PORTS)))
            if source_digest is not None:
                perf.check('指定构建与冻结运行包的摘要均保持', bundle.sha(jar) == source_digest
                           and bundle.sha(runtime_jar) == source_digest)
        except Exception as error:
            REPORT['failure'] = REPORT['failure'] or type(error).__name__
            (PRIVATE / 'cleanup-diagnostic-private.txt').write_text(traceback.format_exc(), encoding='utf8')
        REPORT['complete'] = bool(body_passed and not REPORT['failure'] and REPORT.get('ownedProcessesStopped')
                                  and all(item['passed'] for item in REPORT['checks']))
        REPORT['finishedAt'] = dt.datetime.now(perf.ZONE).isoformat()
        save()
    print(json.dumps(dict(complete=REPORT['complete'], report=str(PRIVATE / 'report.json'),
                          measuredRequests=REPORT.get('measuredRequests')), ensure_ascii=False), flush=True)
    return 0 if REPORT['complete'] else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--jar', type=Path, required=True, help='Current JAR built from the source under acceptance')
    raise SystemExit(main(parser.parse_args().jar.resolve(strict=True)))

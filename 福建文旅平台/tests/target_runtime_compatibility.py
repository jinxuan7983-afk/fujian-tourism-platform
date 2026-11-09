"""Java17/MySQL8.4基线兼容性：独立实例、源码副本及完整后端回归。

不替换主项目JAR、运行配置、系统PATH或服务；不将回环兼容性当目标性能验收。
"""
import base64
import datetime as dt
import hashlib
import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
import uuid
import xml.etree.ElementTree as ET
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t39_restore import main_state

TOOLS = ROOT / '.local/toolchains'
# This 8.4 Windows launcher lost its child arguments under a Chinese binary path.
# Use the identical verified package in an ASCII-only private directory.
MYSQL = Path(os.environ['LOCALAPPDATA']) / 'FujianTourismDev/toolchains/mysql-8.4.13-winx64'
JAVA = TOOLS / 'OpenJDK17U-jdk_x64_windows_hotspot_17.0.20.1_1-extracted/jdk-17.0.20.1+1'
MAVEN = Path('D:/Program Files/IntelliJ IDEA 2026.1.4/plugins/maven/lib/maven3/bin/mvn.cmd')
INSTANCE = None
REPORT = {}
PRIVATE = None
OUTPUT = None


def save(): demo.atomic(OUTPUT, REPORT)


def check(name, ok, evidence=None):
    REPORT['checks'].append(dict(name=name, passed=bool(ok), evidence=evidence)); save()
    bundle.require(ok, name)


class Environment(demo.Demo):
    def launch(self, args, name, env=None, cwd=ROOT):
        if name == 'backend': self.application_env = env.copy()
        child = super().launch(args, name, env, cwd)
        if name == 'mysql':
            # Avoid expected pre-listener PowerShell errors in the legacy helper;
            # exact listener/executable/ancestry validation still runs in start().
            for _ in range(150):
                if child.poll() is not None: break
                with socket.socket() as probe:
                    if probe.connect_ex(('127.0.0.1', self.profile['dbPort'])) == 0: break
                time.sleep(.2)
        return child


def raw_http(path, method='GET', body=None, token=None):
    headers = {'Content-Type': 'application/json'}
    if token: headers['Authorization'] = 'Bearer ' + token
    conn = http.client.HTTPConnection('127.0.0.1', demo.API_PORT, timeout=20)
    try:
        conn.request(method, '/api/v1' + path, None if body is None else json.dumps(body).encode(), headers)
        r = conn.getresponse(); v = json.loads(r.read()); return r.status, v
    finally: conn.close()


def runtime_version(label):
    done = subprocess.run([str(JAVA / 'bin/jcmd.exe'), str(INSTANCE.backend.pid), 'VM.version'], capture_output=True, encoding='utf8', timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
    check(label + '实际JVM为Java17', done.returncode == 0 and '17.0.20.1' in done.stdout, done.stdout.strip().splitlines())


def main():
    global INSTANCE, PRIVATE, OUTPUT, REPORT
    demo.MYSQL, demo.JAVA = MYSQL, JAVA / 'bin/java.exe'
    for p in [demo.JAVA, MYSQL / 'bin/mysqld.exe', MAVEN]: bundle.require(p.is_file(), '目标依赖未准备：' + p.name)
    for port in [demo.API_PORT, demo.ADMIN_PORT]: demo.port_free(port)
    demo.BASE.mkdir(parents=True, exist_ok=True)
    lock = (demo.BASE / 'runner.lock').open('a+b'); lock.seek(0)
    import msvcrt
    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    demo.JOB = demo.job_guard()
    INSTANCE = Environment()
    PRIVATE = ROOT / '.local' / ('compatibility-' + INSTANCE.run_id); PRIVATE.mkdir()
    OUTPUT = ROOT / '验收记录' / ('M6_基线环境兼容_' + INSTANCE.run_id + '.json')
    REPORT = dict(at=dt.datetime.now().astimezone().isoformat(), runId=INSTANCE.run_id,
                  scope='Java17/MySQL8.4 isolated compatibility; not device, LAN/HTTPS or 4core/8GB performance',
                  sourceSha256=bundle.sha(__file__), checks=[], failure=None, sources={})
    before = main_state(); demo.atomic(PRIVATE / 'main-before-private.json', before)
    original_jar = bundle.sha(ROOT / 'backend/target/tourism-0.1.0.jar')
    REPORT['acquisition'] = []
    for item in bundle.read_json(TOOLS / 'acquisition-20261024.json'):
        public = {k: v for k, v in item.items() if k not in ('resolvedUrl', 'extractRoot')}
        resolved = urlsplit(item['resolvedUrl'])
        public['resolvedHost'] = resolved.hostname
        REPORT['acquisition'].append(public)
    for name in ['java.exe', 'jcmd.exe']:
        REPORT['sources']['toolchain/' + name] = bundle.sha(JAVA / 'bin' / name)
    for name in ['mysqld.exe', 'mysql.exe', 'mysqladmin.exe']:
        REPORT['sources']['toolchain/' + name] = bundle.sha(MYSQL / 'bin' / name)
    try:
        INSTANCE.start()
        identity = INSTANCE.db.identity()
        check('实际SQL为MySQL8.4独立端口', identity['mysqlVersion'].startswith('8.4.') and identity['dbPort'] not in (3306, 3307), dict(version=identity['mysqlVersion'], port=identity['dbPort']))
        check('现有JAR在目标组合完成10迁移和27表', INSTANCE.db.sql('SELECT COUNT(*) FROM flyway_schema_history WHERE success=1') == '10' and len(INSTANCE.db.sql('SHOW TABLES').splitlines()) == 27)
        runtime_version('原生产JAR')
        fixture = bundle.read_json(INSTANCE.private / 'fixture-private.json'); token = fixture['sessions'][0]['token']
        body = dict(clientRequestId=str(uuid.uuid4()), orderType='TICKET', ticketProductId=fixture['ticketId'], useDate=fixture['date'], quantity=2, contactName='基线合成游客', contactPhone='13800001001', expectedAmountCents=2400)
        status, value = raw_http('/orders', 'POST', body, token); order = value.get('data') or {}
        check('原JAR真实HTTP创建两份2400分门票', status == 201 and order.get('amountCents') == 2400 and order.get('status') == 'PENDING_PAYMENT', dict(status=status, code=value['code']))
        number = order['orderNo']; REPORT['syntheticOrderNo'] = number
        status, value = raw_http('/orders', 'POST', body, token)
        check('目标组合幂等重放返回同一订单', status == 200 and value['data']['orderNo'] == number)
        conflict = dict(body, quantity=3, expectedAmountCents=3600)
        status, value = raw_http('/orders', 'POST', conflict, token)
        check('目标组合冲突载荷返回409', status == 409 and value['code'] == 'IDEMPOTENCY_CONFLICT')
        status, value = raw_http('/me/orders/' + number + '/demo-pay', 'POST', token=token)
        check('目标组合模拟支付和SOLD两份一致', status == 200 and value['data']['status'] == 'CONFIRMED' and INSTANCE.db.sql('SELECT SUM(sold_count) FROM ticket_inventory') == '2')
        # Build/test in a byte-identical source copy; the live target/JAR stays intact.
        work = PRIVATE / 'workspace'; clone = work / '福建文旅平台'; backend = clone / 'backend'
        shutil.copytree(ROOT / 'backend/src', backend / 'src'); shutil.copyfile(ROOT / 'backend/pom.xml', backend / 'pom.xml')
        shutil.copytree(ROOT / 'tests/fixtures', clone / 'tests/fixtures')
        (work / '开发文档').mkdir(); shutil.copyfile(ROOT.parent / '开发文档/05_接口设计文档.md', work / '开发文档/05_接口设计文档.md')
        source_files = [ROOT / 'backend/pom.xml'] + [p for p in (ROOT / 'backend/src').rglob('*') if p.is_file()]
        REPORT['sourceFiles'] = {p.relative_to(ROOT).as_posix(): bundle.sha(p) for p in source_files}
        check('完整后端源码副本逐字节一致', all(bundle.sha(clone / p.relative_to(ROOT)) == digest for p, digest in [(p, bundle.sha(p)) for p in source_files]))
        schema = 'm6_contract_compatibility'
        INSTANCE.db.sql('CREATE DATABASE ' + schema + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', False)
        env = INSTANCE.application_env.copy()
        env.update(JAVA_HOME=str(JAVA), PATH=str(JAVA / 'bin') + os.pathsep + os.environ.get('PATH', ''), DB_URL=f"jdbc:mysql://127.0.0.1:{identity['dbPort']}/{schema}?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8", MEDIA_DIR=str(PRIVATE / 'test-media'), ORDER_EXPIRY_ENABLED='false', MEDIA_CLEANUP_ENABLED='false')
        reports = {key: ROOT / '验收记录' / (prefix + INSTANCE.run_id + '.json') for key, prefix in [('m6.contract.report', 'M6_基线环境_106接口矩阵_'), ('contract.report', 'M6_基线环境_M1注册_'), ('m2.contract.report', 'M6_基线环境_M2矩阵_')]}
        args = [str(MAVEN), '-B', '-Ddatabase.tests=true'] + ['-D' + key + '=' + str(value) for key, value in reports.items()] + ['package']
        build = INSTANCE.launch(args, 'java17-full-build', env, backend)
        code = build.wait(timeout=900)
        totals = {key: 0 for key in ['tests', 'failures', 'errors', 'skipped']}; versions = set(); suites = []
        xml_dir = PRIVATE / 'surefire-reports'; xml_dir.mkdir()
        for p in (backend / 'target/surefire-reports').glob('TEST-*.xml'):
            node = ET.parse(p).getroot()
            for key in totals: totals[key] += int(node.attrib.get(key, 0))
            versions.update(x.attrib['value'] for x in node.findall('./properties/property') if x.attrib.get('name') == 'java.version')
            shutil.copyfile(p, xml_dir / p.name)
            suites.append(dict(name=node.attrib['name'], counts={key: int(node.attrib.get(key, 0)) for key in totals}, rawXmlSha256=bundle.sha(p), cases=[dict(name=c.attrib['name'], className=c.attrib.get('classname'), seconds=c.attrib.get('time'), status='ERROR' if c.find('error') is not None else 'FAILURE' if c.find('failure') is not None else 'SKIPPED' if c.find('skipped') is not None else 'PASS') for c in node.findall('testcase')]))
        REPORT['junit'] = dict(totals=totals, javaVersions=sorted(versions), reportCount=len(list(xml_dir.glob('TEST-*.xml'))))
        demo.atomic(ROOT / '验收记录' / ('M6_基线环境_JUnit_' + INSTANCE.run_id + '.json'), dict(runId=INSTANCE.run_id, scope='sanitized actual Surefire XML results; raw logs/properties private', suites=suites, **REPORT['junit']))
        check('Java17完整编译打包及全部后端测试无失败跳过', code == 0 and totals['tests'] >= 253 and not any(totals[k] for k in ['failures', 'errors', 'skipped']) and versions and all(v.startswith('17.') for v in versions), REPORT['junit'])
        matrix = bundle.read_json(reports['m6.contract.report'])
        check('8.4全106接口矩阵成功', matrix['complete'] and matrix['endpoints'] == 106 and matrix['failedChecks'] == 0)
        REPORT['matrix'] = dict(file=reports['m6.contract.report'].name, sha256=bundle.sha(reports['m6.contract.report']), requests=sum(len(c.get('requests', [])) for item in matrix['items'] for c in item['checks']))
        built = backend / 'target/tourism-0.1.0.jar'; REPORT['builtJarSha256'] = bundle.sha(built)
        INSTANCE.backend.terminate(); INSTANCE.backend.wait(timeout=25)
        INSTANCE.backend = INSTANCE.launch([str(demo.JAVA), '-Xmx512m', '-jar', str(built)], 'backend-built-java17', INSTANCE.application_env)
        INSTANCE.wait_http(demo.API_PORT, '/actuator/health', INSTANCE.backend); runtime_version('Java17新构建JAR')
        status, value = raw_http('/me/orders/' + number, token=token)
        check('新构建JAR复用原库会话及订单密钥正确解密', status == 200 and value['data']['contactPhone'] == body['contactPhone'] and value['data']['status'] == 'CONFIRMED')
        status, value = raw_http('/me/orders/' + number + '/cancel', 'POST', dict(reason='基线兼容验证完成'), token)
        check('重启后取消释放两份且保留事件', status == 200 and value['data']['status'] == 'CANCELLED' and INSTANCE.db.sql('SELECT SUM(sold_count)+SUM(held_count) FROM ticket_inventory') == '0' and INSTANCE.db.sql("SELECT COUNT(*) FROM order_event WHERE action='CREATE'") == '1')
        check('全流程正式源码与运行JAR未改动', original_jar == bundle.sha(ROOT / 'backend/target/tourism-0.1.0.jar') and all(bundle.sha(ROOT / p) == h for p, h in REPORT['sourceFiles'].items()))
        REPORT['complete'] = True
    except Exception as error:
        REPORT['failure'] = str(error)[:180] if isinstance(error, RuntimeError) else type(error).__name__
        save(); raise
    finally:
        INSTANCE.stop()
        check('本轮正常停机且没有清理错误', INSTANCE.public.get('cleanupErrors') == [])
        check('主27表四配置媒体全树与开轮前不变', before == main_state(), dict(tables=len(before['tables']), configs=len(before['configs']), media=len(before['media'])))
        check('原生产JAR未被复制构建覆盖', bundle.sha(ROOT / 'backend/target/tourism-0.1.0.jar') == original_jar)
        for port in [demo.API_PORT, demo.ADMIN_PORT] + ([INSTANCE.profile['dbPort']] if INSTANCE.profile else []):
            with socket.socket() as s: check('本轮端口释放 ' + str(port), s.connect_ex(('127.0.0.1', port)) != 0)
        REPORT['finishedAt'] = dt.datetime.now().astimezone().isoformat(); save(); lock.close()


if __name__ == '__main__':
    try:
        main()
        print(json.dumps(dict(complete=REPORT.get('complete', False), report=OUTPUT.name, checks=len(REPORT['checks'])), ensure_ascii=False), flush=True)
    except Exception as error:
        print('基线兼容验证未完成：' + (str(error) if isinstance(error, RuntimeError) else type(error).__name__), file=sys.stderr)
        sys.exit(1)

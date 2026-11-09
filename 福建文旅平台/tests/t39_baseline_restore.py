"""Run the existing nonempty bundle exercise on Java17 and MySQL8.4.

Only fresh isolated databases/directories are written. The main project is
fingerprinted read-only. Historical drivers and production artifacts stay intact.
"""
import datetime as dt
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import traceback
import uuid

import t39_restore as exercise
import t38_mysql_metrics as process_identity

ROOT = Path(__file__).resolve().parents[1]
bundle, demo = exercise.bundle, __import__('demo_environment')
MYSQL = Path(os.environ['LOCALAPPDATA']) / 'FujianTourismDev/toolchains/mysql-8.4.13-winx64'
JAVA = ROOT / '.local/toolchains/OpenJDK17U-jdk_x64_windows_hotspot_17.0.20.1_1-extracted/jdk-17.0.20.1+1'
STAMP = dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z') + '-' + uuid.uuid4().hex[:8]
PRIVATE = ROOT / '.local' / ('t39-baseline-' + STAMP)
OUTPUT = ROOT / '验收记录' / ('T39_基线版本非空成套恢复_' + STAMP + '.json')
SOURCES = [Path(__file__), ROOT/'tests/t39_restore.py', ROOT/'scripts/backup_bundle.py',
           ROOT/'scripts/demo_environment.py', ROOT/'tests/t38_mysql_metrics.py',
           ROOT/'backend/target/tourism-0.1.0.jar']
JVM_RUNS = []


class BaselineInstance(exercise.Instance):
    def launch(self, args, label, env=None):
        child = super().launch(args, label, env)
        if label == 'mysql':
            self.mysql = child
            for _ in range(150):
                bundle.require(child.poll() is None, '本轮MySQL启动器提前退出')
                with socket.socket() as probe:
                    if probe.connect_ex(('127.0.0.1', self.profile['dbPort'])) == 0:
                        break
                time.sleep(.2)
            else:
                raise RuntimeError('本轮MySQL监听超时')
        return child

    def initialize(self):
        if not (PRIVATE/'main-before-private.json').exists():
            demo.atomic(PRIVATE/'main-before-private.json',exercise.MAIN_BEFORE)
        super().initialize()
        identity = self.db.identity()
        exercise.check(self.label + '真实SQL读回MySQL8.4.13', identity['mysqlVersion'] == '8.4.13',
                       dict(port=identity['dbPort'], version=identity['mysqlVersion']))

    def start(self, profile, wrong_key=False):
        super().start(profile, wrong_key)
        result = subprocess.run([str(JAVA/'bin/jcmd.exe'), str(self.backend.pid), 'VM.version'],
            capture_output=True, encoding='utf-8', timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
        lines = result.stdout.strip().splitlines()
        item = dict(instance=self.label, pid=self.backend.pid, wrongKeyNegative=wrong_key,
                    jcmdExit=result.returncode, versionLines=lines)
        JVM_RUNS.append(item)
        exercise.REPORT['jvmRuns'] = JVM_RUNS
        exercise.check(self.label + '实际运行JVM读回Java17', result.returncode == 0
                       and any('JDK 17.0.20.1' in line for line in lines), item)


def prepare():
    exercise.MYSQL, exercise.JAVA = MYSQL, JAVA/'bin/java.exe'
    process_identity.MYSQL = MYSQL/'bin/mysqld.exe'
    exercise.PRIVATE, exercise.STAMP, exercise.OUTPUT = PRIVATE, STAMP, OUTPUT
    exercise.RUNTIME = Path(os.environ['TEMP'])/'FujianTourismDev'/('baseline-restore-'+STAMP)
    exercise.Instance = BaselineInstance
    exercise.REPORT = dict(at=dt.datetime.now().astimezone().isoformat(), runId=STAMP,
        scope='Java17/MySQL8.4 source and restore; same-host synthetic nonempty bundle only',
        sourceSha256=bundle.sha(__file__), reusedExerciseSha256=bundle.sha(ROOT/'tests/t39_restore.py'),
        checks=[], failures=[], complete=False, jvmRuns=JVM_RUNS,
        sources={p.relative_to(ROOT).as_posix():bundle.sha(p) for p in SOURCES})
    for port, path in [(8081, '/actuator/health'), (5173, '/')]:
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=8)
        try:
            conn.request('GET', path); response = conn.getresponse(); response.read()
            exercise.check('开轮主HTTP可用 ' + str(port), response.status == 200)
        finally:
            conn.close()
    previous = bundle.read_json(ROOT/'验收记录/M6_基线环境兼容_20261024T081428+0800-9d43fb25.json')['sources']
    tools = {}
    for name, directory in [('java.exe',JAVA/'bin'),('jcmd.exe',JAVA/'bin'),
        ('mysqld.exe',MYSQL/'bin'),('mysqladmin.exe',MYSQL/'bin'),('mysql.exe',MYSQL/'bin')]:
        path = directory/name
        bundle.require(path.is_file(), '缺基线依赖 ' + name)
        digest = bundle.sha(path); tools[name] = digest
        exercise.check('执行工具与已核验基线字节一致 ' + name, digest == previous['toolchain/'+name])
    dump = MYSQL/'bin/mysqldump.exe'
    result = subprocess.run([str(dump),'--version'],capture_output=True,encoding='utf-8',timeout=10,
                            creationflags=subprocess.CREATE_NO_WINDOW)
    tools['mysqldump.exe'] = bundle.sha(dump)
    exercise.check('实际备份客户端读回8.4.13',result.returncode == 0 and '8.4.13' in result.stdout,
                   dict(exitCode=result.returncode,version=result.stdout.strip()))
    exercise.REPORT['toolHashes'] = tools
    demo.JOB = demo.job_guard()


def main():
    prepare()
    # Existing complete exercise: fixtures, offline bundle, negative guards,
    # source shutdown, wrong-key failure, correct-key HTTP and media checks.
    # No monkeypatching clocks, signatures, JDBC/API outcomes or business data.
    exercise.main()
    exercise.check('两套独立数据库均实际为8.4.13', all(exercise.REPORT['environment'][name]['mysqlVersion'] == '8.4.13'
        for name in ['source','restored']))
    exercise.check('源及错key/正确key恢复三次JVM启动均实测Java17', len(JVM_RUNS) == 3
        and [item['wrongKeyNegative'] for item in JVM_RUNS] == [False,True,False])
    exercise.REPORT.update(scopeAccepted='NFR06/TC43 nonempty bundle recovery on Java17/MySQL8.4; same host only',
        targetDeploymentAccepted=False, limitations=[
            'Synthetic six orders and four media, not a restore of the actual Java21/MySQL26.7 main project',
            'Source and target are two MySQL8.4.13 instances on one Windows host, not cross-version downgrade or another machine',
            'Loopback HTTP, not target LAN/domain/HTTPS deployment',
            'Synthetic identity and DEMO payment, not real WeChat login/payment or Android/iOS acceptance',
            'No new TC closure; 37 direct/7 partial, T39 and M6 remain incomplete'])


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        exercise.REPORT.update(complete=False, failure=dict(reasonCode=bundle.reason(error),
            stage=getattr(error,'stage','DRIVER'), errorType=type(error).__name__))
        PRIVATE.mkdir(exist_ok=True)
        (PRIVATE/'failure-private.txt').write_text(traceback.format_exc(),encoding='utf-8')
    finally:
        report = exercise.REPORT
        cleanup=[]
        for instance in reversed(exercise.INSTANCES):
            try:
                instance.shutdown()
                cleanup.append(dict(instance=instance.label, stopped=True, dbPort=instance.profile['dbPort'], apiPort=instance.api_port))
            except Exception as error:
                cleanup.append(dict(instance=instance.label, stopped=False, errorType=type(error).__name__))
        report['cleanup']=cleanup
        report['ownedProcessesStopped']=all(item['stopped'] for item in cleanup)
        try:
            if exercise.MAIN_BEFORE is not None:
                main_after = exercise.main_state()
                demo.atomic(PRIVATE/'main-after-private.json',main_after)
                exercise.check('主27表四配置106媒体与开轮前相同', exercise.MAIN_BEFORE == main_after,
                    dict(tables=len(exercise.MAIN_BEFORE['tables']), configs=len(exercise.MAIN_BEFORE['configs']),
                         media=len(exercise.MAIN_BEFORE['media'])))
            exercise.check('原驱动依赖及生产JAR均保持', all(bundle.sha(ROOT/p)==digest for p,digest in report['sources'].items()))
            for item in cleanup:
                if not item['stopped']:continue
                for port in [item['dbPort'],item['apiPort']]:
                    with socket.socket() as probe:
                        exercise.check('本轮独立端口释放 '+str(port), probe.connect_ex(('127.0.0.1',port)) != 0)
        except Exception:
            report['complete']=False
        if not report['ownedProcessesStopped']:
            report['complete']=False
        report['finishedAt']=dt.datetime.now().astimezone().isoformat()
        exercise.save()
        print(json.dumps(dict(complete=report.get('complete',False), checks=len(report['checks']),
            passed=sum(item['passed'] for item in report['checks']), failure=report.get('failure'), report=OUTPUT.name),ensure_ascii=False),flush=True)
    raise SystemExit(0 if report.get('complete') else 1)

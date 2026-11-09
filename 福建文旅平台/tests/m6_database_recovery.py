"""项目主库的离线副本诊断：只操作新副本，不修改原目录或切换运行配置。

保留原目录与密钥备份；在新副本中隔离与最新普通重做日志头不一致的文件，
使用独立13307端口正常启动（不使用force_recovery），只读核对、逻辑备份并正常关闭。
这是本次混入旧重做日志的恢复探针，不是通用MySQL灾难恢复工具。
"""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = ROOT / '.local/runtime.json'
CONFIG = json.loads(CONFIG_PATH.read_text(encoding='utf-8-sig'))
STAMP = dt.datetime.now().strftime('%Y%m%d-%H%M%S')
PORT = 13307
report = dict(at=dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(), scope='offline recovery copy only; original directory and 3306/3307 remain untouched', checks=[])
process = None


def check(name, passed, evidence=None):
    report['checks'].append(dict(name=name, passed=bool(passed), **({'evidence': evidence} if evidence is not None else {})))
    if not passed:
        raise AssertionError(name)


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(block)
    return value.hexdigest()


def manifest(directory):
    return {p.relative_to(directory).as_posix(): digest(p) for p in directory.rglob('*') if p.is_file()}


def db_env():
    env = os.environ.copy(); env['MYSQL_PWD'] = CONFIG['rootPassword']; return env


def sql(statement):
    result = subprocess.run([str(Path(CONFIG['mysqlHome']) / 'bin/mysql.exe'), '--no-defaults', '--protocol=TCP', '-h127.0.0.1', f'--port={PORT}', '-uroot', '--connect-timeout=2', '--default-character-set=utf8mb4', '--batch', '--raw', '--skip-column-names'], input=statement, env=db_env(), encoding='utf-8', capture_output=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
    if result.returncode:
        raise RuntimeError('恢复副本SQL连接/检查失败，未打印凭证或原始SQL')
    return result.stdout.strip()


def main():
    global process
    source = Path(CONFIG['mysqlDataRoot']).resolve()
    expected = (Path(os.environ['LOCALAPPDATA']) / 'FujianTourismDev' / hashlib.sha256(str(ROOT).encode()).hexdigest()[:12]).resolve()
    check('来源严格限制在本项目独立MySQL目录', source.parent == expected and CONFIG['dbPort'] == 3307)
    check('只诊断本次故障旧目录，禁止复制当前已恢复主库', source.name == 'mysql-data-rebuilt-20261019')
    for port in [3307, PORT]:
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', port))
    check('原3307离线且恢复端口独立可用', True)
    backup = ROOT / '.local/backup' / ('recovery-' + STAMP); backup.mkdir(parents=True)
    for name in ['runtime.json', 'order-keys.json', 'wechat.json']:
        path = ROOT / '.local' / name
        if path.exists():
            shutil.copy2(path, backup / name)
    before = manifest(source)
    candidate = expected / ('mysql-data-recovered-' + STAMP)
    check('恢复副本为新目录', not candidate.exists() and candidate.parent == expected)
    shutil.copytree(source, candidate)
    check('副本逐文件SHA256与原目录一致', manifest(candidate) == before, {'files': len(before)})
    (backup / 'source-manifest.json').write_text(json.dumps(before, indent=2), encoding='utf-8')
    redo = candidate / '#innodb_redo'
    active = [p for p in redo.iterdir() if re.fullmatch(r'#ib_redo\d+', p.name)]
    check('存在普通重做日志且格式一致', bool(active) and all(p.read_bytes()[:4] == b'\0\0\0\6' for p in active))
    newest = max(active, key=lambda p: int(p.name.removeprefix('#ib_redo')))
    group = newest.read_bytes()[4:8]
    quarantine = candidate / 'quarantined-redo'; quarantine.mkdir()
    moved = []
    for path in redo.iterdir():
        if re.fullmatch(r'#ib_redo\d+(?:_tmp)?', path.name) and path.read_bytes()[4:8] != group:
            if path.resolve().parent != redo.resolve():
                raise RuntimeError('文件路径越界')
            destination = quarantine / path.name
            path.rename(destination); moved.append(path.name)
    check('只在副本隔离不同日志头的旧文件，未删除', bool(moved), dict(retainedNewest=newest.name, quarantined=sorted(moved), observedHeaderGroup=group.hex()))
    report['candidate'] = str(candidate)
    report['privateBackup'] = str(backup)
    (ROOT / '.local/database-recovery-candidate.json').write_text(json.dumps(dict(candidate=str(candidate), original=str(source), backup=str(backup), port=PORT)), encoding='utf-8')
    stream = (backup / 'mysql-recovery.log').open('wb')
    try:
        process = subprocess.Popen([str(Path(CONFIG['mysqlHome']) / 'bin/mysqld.exe'), '--no-defaults', '--basedir=' + CONFIG['mysqlHome'], '--datadir=' + str(candidate), f'--port={PORT}', '--bind-address=127.0.0.1', '--mysqlx=0', '--skip-log-bin', '--read-only=ON', '--super-read-only=ON', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_unicode_ci', '--log-error=' + str(candidate / 'recovery.err'), '--pid-file=' + str(candidate / 'recovery.pid')], stdout=stream, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
        for _ in range(100):
            if process.poll() is not None:
                raise RuntimeError('恢复副本正常启动失败；详见副本目录recovery.err，原库保持不动')
            try:
                identity = sql('SELECT @@port,@@datadir,@@global.read_only,@@global.super_read_only;').split('\t')
                break
            except RuntimeError:
                time.sleep(.2)
        else:
            raise RuntimeError('恢复副本启动超时')
        check('正常启动恢复副本且SQL只读，无force_recovery', identity[0] == str(PORT) and Path(identity[1]).resolve() == candidate.resolve() and identity[2:] == ['1', '1'])
        tables = sql("SELECT table_name FROM information_schema.tables WHERE table_schema='fujian_tourism' ORDER BY table_name;").splitlines()
        report['observedSchemas'] = sql('SELECT schema_name FROM information_schema.schemata ORDER BY schema_name;').splitlines()
        report['observedTables'] = tables
        check('业务库现存表可枚举', len(tables) >= 18 and all(re.fullmatch(r'[a-zA-Z0-9_]+', table) for table in tables))
        checks = sql('CHECK TABLE ' + ','.join('`fujian_tourism`.`' + table + '`' for table in tables) + ';').splitlines()
        check('所有现存表CHECK TABLE均为OK', len(checks) == len(tables) and all(row.endswith('\tstatus\tOK') for row in checks), dict(tables=len(tables)))
        counts = {table: int(sql('SELECT COUNT(*) FROM `fujian_tourism`.`' + table + '`;')) for table in tables}
        report['tableCounts'] = counts
        report['publishedSpots'] = sql("SELECT id,name FROM fujian_tourism.scenic_spot WHERE status='PUBLISHED' ORDER BY id;").splitlines()
        dump = backup / 'fujian_tourism-recovered.sql'
        with dump.open('wb') as output:
            result = subprocess.run([str(Path(CONFIG['mysqlHome']) / 'bin/mysqldump.exe'), '--no-defaults', '--protocol=TCP', '-h127.0.0.1', f'--port={PORT}', '-uroot', '--default-character-set=utf8mb4', '--single-transaction', '--skip-lock-tables', '--hex-blob', '--set-gtid-purged=OFF', '--routines', '--triggers', '--events', 'fujian_tourism'], env=db_env(), stdout=output, stderr=subprocess.PIPE, timeout=60, creationflags=subprocess.CREATE_NO_WINDOW)
        check('只读副本成功逻辑导出并保留校验值', result.returncode == 0 and dump.stat().st_size > 30000, dict(bytes=dump.stat().st_size, sha256=digest(dump)))
        report['dumpSha256'] = digest(dump)
        check('符合当前交接基线且没有缺失业务表', counts.get('scenic_spot', 0) >= 11 and counts.get('hotel', 0) >= 3 and len(tables) == 27)
        report['complete'] = True
    finally:
        if process is not None and process.poll() is None:
            shutdown = subprocess.run([str(Path(CONFIG['mysqlHome']) / 'bin/mysqladmin.exe'), '--no-defaults', '--protocol=TCP', '-h127.0.0.1', f'--port={PORT}', '-uroot', 'shutdown'], env=db_env(), capture_output=True, timeout=25, creationflags=subprocess.CREATE_NO_WINDOW)
            if shutdown.returncode != 0:
                raise RuntimeError('恢复副本关闭失败，未切换主库配置')
            process.wait(timeout=25)
        stream.close()
        check('原目录逐文件SHA256保持不变', manifest(source) == before)
        report['ownedProcessStopped'] = process is not None and process.poll() is not None


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        report['failure'] = str(error)[:300]
    path = ROOT / '验收记录' / ('M6_主库副本恢复_' + STAMP + '.json')
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(dict(checks=len(report['checks']), passed=sum(r['passed'] for r in report['checks']), complete=report.get('complete', False), failure=report.get('failure'), report=path.name, counts=report.get('tableCounts')), ensure_ascii=False))
    raise SystemExit(0 if report.get('complete') and not report.get('failure') else 1)

"""Back up the real stopped local project and restore into a new isolated DB.

The parent controls main services outside the child Windows Job, so returning
from the restore worker cannot kill the restarted main project. Never resets
the source, reuses a target, or creates synthetic business in the main database.
"""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
import traceback
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import backup_bundle as bundle
import demo_environment as demo
import t39_restore as prior

PWSH = Path('C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe')
API_PORT = 18101
MAIN_PORTS = (3307, 8081, 5173)
MAIN_JAR = ROOT / 'backend/target/tourism-0.1.0.jar'


def listening(port):
    with socket.socket() as sock:
        sock.settimeout(1)
        return sock.connect_ex(('127.0.0.1', port)) == 0


def worker(private, stamp):
    output = ROOT / '验收记录' / ('T39_实际主项目_隔离恢复_' + stamp + '.json')
    report = dict(at=dt.datetime.now().astimezone().isoformat(), runId=stamp, checks=[], complete=False,
                  sourceSha256=bundle.sha(__file__), scope='restore of real local baseline, not synthetic orders or target deployment')
    def save(): demo.atomic(output, report)
    def check(name, passed, evidence=None):
        report['checks'].append(dict(name=name, passed=bool(passed), evidence=evidence)); save()
        bundle.require(passed, name)
    prior.PRIVATE = private
    prior.RUNTIME = Path(os.environ['TEMP']) / 'FujianTourismDev' / ('main-restore-' + stamp)
    prior.RUNTIME.mkdir()
    prior.check = check
    demo.JOB = demo.job_guard()
    runtime_jar = private / 'tourism-0.1.0.jar'
    class Target(prior.Instance):
        def launch(self, args, label, env=None):
            if label.startswith('backend-'):
                jar_arg = args.index('-jar') + 1
                bundle.require(args[jar_arg] == str(MAIN_JAR) and bundle.sha(runtime_jar) == report['runtimeJarSha256'],
                               '恢复运行包或启动参数有变化')
                args = list(args)
                args[jar_arg] = str(runtime_jar)
            child = super().launch(args, label, env)
            if label == 'mysql':
                for _ in range(150):
                    bundle.require(child.poll() is None, '恢复实例MySQL提前退出')
                    if listening(self.profile['dbPort']): break
                    time.sleep(.2)
                else: raise RuntimeError('恢复实例监听超时')
            return child
    target = None
    try:
        target = Target('actual_restore', API_PORT)
        target.initialize()
        demo.atomic(private / 'worker-ready-private.json', dict(port=target.profile['dbPort'], backendPort=API_PORT))
        deadline = time.monotonic() + 300
        while not (private / 'backup-ready-private.json').exists():
            bundle.require(time.monotonic() < deadline, '等待父进程备份超时')
            time.sleep(.2)
        message = bundle.read_json(private / 'backup-ready-private.json')
        backup = Path(message['bundle'])
        manifest = bundle.verify(backup)
        check('真实源数据库及两个主应用均停止，无法回源', not any(map(listening, MAIN_PORTS)))
        destination = private / 'restored'
        status = bundle.restore(backup, target.profile, destination)
        check('恢复启动前27表行数数据结构与真实备份一致', status['status'] == 'VERIFIED'
              and target.db.fingerprint() == manifest['tables'], dict(tables=len(manifest['tables'])))
        check('所有物理媒体及四配置逐字节恢复', bundle.tree(destination / 'media') == bundle.tree(backup / 'media')
              and all(bundle.sha(destination / 'config-original' / name) == bundle.sha(backup / 'config-original' / name)
                      for name in bundle.CONFIGS), dict(mediaFiles=len(bundle.tree(destination / 'media')), configs=4))
        report['restoredCounts'] = {name: item['rowCount'] for name, item in manifest['tables'].items()}
        report['tableFingerprintSha256'] = hashlib.sha256(json.dumps(manifest['tables'], sort_keys=True).encode()).hexdigest()
        report['restoreStatus'] = status
        report['environment'] = target.db.identity()
        connection = bundle.read_json(destination / 'recovery-connection.json')
        report['runtimeJarSha256'] = bundle.sha(runtime_jar)
        check('恢复使用与备份同批的运行包', report['runtimeJarSha256'] == message['runtimeJarSha256'])
        target.start(connection)
        check('恢复应用就绪时源三个端口仍关闭', not any(map(listening, MAIN_PORTS)))
        for endpoint, table in [('spots', 'scenic_spot'), ('hotels', 'hotel'), ('articles', 'article'), ('activities', 'activity')]:
            expected_ids = target.db.sql("SELECT id FROM " + table + " WHERE status='PUBLISHED' ORDER BY id").splitlines()
            first = target.api('/' + endpoint + '?size=50')
            items = list(first['items'])
            for page in range(2, (first['total'] + 49) // 50 + 1):
                items.extend(target.api('/' + endpoint + '?size=50&page=' + str(page))['items'])
            check('独立API读出全部真实已发布资源 ' + endpoint, len(items) == len(expected_ids)
                  and {s['id'] for s in items} == set(expected_ids), dict(published=len(expected_ids)))
            media_checks = []
            for item in items:
                detail = target.api('/' + endpoint + '/' + item['id'])
                actual_status, raw = target.raw(detail['coverUrl'])
                expected_hash = target.db.sql('SELECT f.sha256 FROM file_asset f JOIN ' + table
                    + ' s ON f.id=s.cover_asset_id WHERE s.id=' + item['id'])
                media_checks.append(actual_status == 200 and hashlib.sha256(raw).hexdigest() == expected_hash)
            check('公开封面通过恢复API读取且字节SHA一致 ' + endpoint, all(media_checks), dict(covers=len(media_checks)))
        cfg = bundle.read_json(connection['configFiles']['runtime.json'])
        token = target.api('/admin/auth/login', 'POST', dict(username=cfg['adminUser'], password=cfg['adminPassword']))['token']
        check('恢复的管理员原凭据可登录并退出', bool(token))
        target.api('/admin/auth/logout', 'POST', token=token)
        day = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()
        stay = f'/hotels/next-stay?checkIn={day}&checkOut={day + dt.timedelta(days=1)}'
        availability = target.api(stay + '&quantity=1')
        reply = availability['status']
        check('恢复应用可查询新版住宿改期接口', reply in {'CURRENT_AVAILABLE', 'SUGGESTED', 'UNAVAILABLE'}
              and bool(availability['suggestion']) == (reply == 'SUGGESTED'), dict(status=reply))
        check('恢复应用拒绝零间房', target.api(stay + '&quantity=0', expected=400).get('code') == 'INVALID_ARGUMENT')
        check('恢复验证结束源仍完全停止', not any(map(listening, MAIN_PORTS)))
        report['bodyPassed'] = True
    except Exception as error:
        report['failure'] = dict(type=type(error).__name__, code=bundle.reason(error))
        (private / 'worker-diagnostic-private.txt').write_text(traceback.format_exc(), encoding='utf8')
    finally:
        try:
            if target is not None:
                target.shutdown()
                check('恢复实例正常关库并释放两端口', not listening(target.profile['dbPort']) and not listening(API_PORT))
        except Exception as error:
            report['cleanupFailure'] = type(error).__name__
        report['complete'] = bool(report.get('bodyPassed') and not report.get('failure')
                                  and not report.get('cleanupFailure') and all(c['passed'] for c in report['checks']))
        report['finishedAt'] = dt.datetime.now().astimezone().isoformat(); save()
    return 0 if report['complete'] else 1


def main():
    stamp = dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z') + '-' + uuid.uuid4().hex[:8]
    private = ROOT / '.local' / ('main-backup-' + stamp); private.mkdir()
    output = ROOT / '验收记录' / ('T39_实际主项目_成套备份_' + stamp + '.json')
    report = dict(at=dt.datetime.now().astimezone().isoformat(), runId=stamp, checks=[], complete=False,
        sourceSha256=bundle.sha(__file__), scope='actual stopped main project; new isolated restore; no source business writes',
        jarSha256=bundle.sha(MAIN_JAR),
        dependencies={p.relative_to(ROOT).as_posix(): bundle.sha(p) for p in [ROOT / 'scripts/backup_bundle.py',
            ROOT / 'scripts/demo_environment.py', ROOT / 'tests/t39_restore.py', ROOT / 'tests/t38_mysql_metrics.py']
            + sorted((ROOT / 'scripts').glob('*.ps1'))})
    def save(): demo.atomic(output, report)
    def check(name, passed, evidence=None):
        report['checks'].append(dict(name=name, passed=bool(passed), evidence=evidence)); save()
        bundle.require(passed, name)
    def control(script, extra=()):
        path = private / (script + '-' + uuid.uuid4().hex[:6] + '.log')
        with path.open('wb') as stream:
            done = subprocess.run([str(PWSH), '-NoLogo', '-NoProfile', '-File', str(ROOT / 'scripts' / script)] + list(extra),
                stdout=stream, stderr=subprocess.STDOUT, timeout=150, creationflags=subprocess.CREATE_NO_WINDOW)
        report.setdefault('controlLogs', []).append(dict(name=path.name, sha256=bundle.sha(path), exitCode=done.returncode))
        save(); bundle.require(done.returncode == 0, '主项目控制命令失败：' + script)
    before = None; child = None; touched_main = False; log = None; started_idle = False
    import msvcrt
    lock = (ROOT / '.local/main-backup.lock').open('a+b'); lock.seek(0)
    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    try:
        ports = [listening(p) for p in MAIN_PORTS]
        check('主项目为完整运行或完整停止，恢复端口空闲', (all(ports) or not any(ports)) and not listening(API_PORT))
        started_idle = not any(ports)
        report['initialState'] = 'stopped' if started_idle else 'running'
        runtime_jar = private / 'tourism-0.1.0.jar'
        shutil.copyfile(MAIN_JAR, runtime_jar)
        check('同批运行包逐字节保存', bundle.sha(runtime_jar) == report['jarSha256'] == bundle.sha(MAIN_JAR))
        if started_idle:
            touched_main = True
            control('Start-Database.ps1')
        before = prior.main_state(); demo.atomic(private / 'main-before-private.json', before)
        report['sourceCounts'] = {name: row['rowCount'] for name, row in before['tables'].items()}
        log = (private / 'worker-output-private.log').open('wb')
        child = subprocess.Popen([sys.executable, '-X', 'utf8', __file__, '--worker', str(private), '--run-id', stamp],
            stdout=log, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
        deadline = time.monotonic() + 120
        while not (private / 'worker-ready-private.json').exists():
            bundle.require(child.poll() is None and time.monotonic() < deadline, '恢复环境未就绪，主项目尚未停止')
            time.sleep(.2)
        if not started_idle:
            touched_main = True
            control('Stop-Project.ps1')
            control('Start-Database.ps1')
        script_path = str(ROOT / 'scripts/New-BackupProfile.ps1').replace("'", "''")
        command = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); & '" + script_path + "'; if (!$?) { exit 1 }"
        done = subprocess.run([str(PWSH), '-NoProfile', '-Command', command],
            capture_output=True, timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
        bundle.require(done.returncode == 0, '生成实际私有备份profile失败')
        profile_path = bundle.plain_path(Path(done.stdout.decode('utf8').strip().lstrip('\ufeff')))
        bundle.require(profile_path.parent == ROOT / '.local/backup-profiles', '备份profile输出目录不符')
        profile = bundle.read_json(profile_path)
        backup = ROOT / '.local/backup' / ('actual-main-' + stamp)
        result = bundle.backup(profile, backup); manifest = bundle.verify(backup)
        check('真实主库停写后同批27表四配置及全部媒体备份完成', result['complete'] and len(manifest['tables']) == 27
              and manifest['tables'] == before['tables'], result)
        report['backup'] = dict(manifestSha256=bundle.sha(backup / 'manifest.json'), fileCount=len(manifest['files']),
            pathRelativeToProject=backup.relative_to(ROOT).as_posix(), **result)
        control('Stop-Database.ps1')
        check('恢复前主数据库及两个主应用已完全停止', not any(map(listening, MAIN_PORTS)))
        demo.atomic(private / 'backup-ready-private.json', dict(bundle=str(backup), runtimeJarSha256=report['jarSha256']))
        code = child.wait(timeout=300)
        worker_path = ROOT / '验收记录' / ('T39_实际主项目_隔离恢复_' + stamp + '.json')
        restored = bundle.read_json(worker_path)
        check('隔离恢复子进程实际exit0且全部检查通过', code == 0 and restored['complete']
              and all(c['passed'] for c in restored['checks']), dict(exitCode=code, checks=len(restored['checks'])))
        report['workerReport'] = dict(name=worker_path.name, sha256=bundle.sha(worker_path))
        report['bodyPassed'] = True
    except Exception as error:
        report['failure'] = dict(type=type(error).__name__, code=bundle.reason(error))
        (private / 'parent-diagnostic-private.txt').write_text(traceback.format_exc(), encoding='utf8')
    finally:
        try:
            if child is not None and child.poll() is None:
                child.terminate(); child.wait(timeout=25)  # Child Job reaps only isolated descendants.
        except Exception as error:
            report['workerCleanupFailure'] = type(error).__name__
        if log:
            try: log.close()
            except OSError: report['workerLogCloseFailure'] = True
        if touched_main and not started_idle:
            try:
                control('Start-Project.ps1', ['-NoBrowser', '-JavaHome', 'D:/Program Files/Java/jdk-21.0.12'])
                check('源主项目已恢复三个监听', all(map(listening, MAIN_PORTS)))
            except Exception as error: report['mainRestartFailure'] = type(error).__name__
        if before is not None:
            try:
                if started_idle and not listening(3307):
                    control('Start-Database.ps1')
                after = prior.main_state(); demo.atomic(private / 'main-after-private.json', after)
                check('主27表结构数据四配置106媒体全树保持', before == after,
                      dict(tables=len(after['tables']), configs=len(after['configs']), media=len(after['media'])))
                check('原运行JAR及本轮执行源码依赖未改动', report['jarSha256'] == bundle.sha(MAIN_JAR)
                      and report['sourceSha256'] == bundle.sha(__file__)
                      and all(bundle.sha(ROOT / path) == digest for path, digest in report['dependencies'].items()))
            except Exception as error: report['mainProtectionFailure'] = type(error).__name__
        if touched_main and started_idle:
            try:
                if listening(3307):
                    control('Stop-Database.ps1')
                check('源主项目已恢复开始时的停止状态', not any(map(listening, MAIN_PORTS)))
            except Exception as error: report['mainRestartFailure'] = type(error).__name__
        report['complete'] = bool(report.get('bodyPassed') and not any(report.get(k) for k in
            ['failure', 'mainRestartFailure', 'mainProtectionFailure', 'workerCleanupFailure', 'workerLogCloseFailure'])
            and all(c['passed'] for c in report['checks']))
        report['finishedAt'] = dt.datetime.now().astimezone().isoformat(); save(); lock.close()
    print(json.dumps(dict(complete=report['complete'], report=output.name), ensure_ascii=False), flush=True)
    return 0 if report['complete'] else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--worker', type=Path); parser.add_argument('--run-id')
    args = parser.parse_args()
    if args.worker:
        path = bundle.plain_path(args.worker)
        bundle.require(path.parent == ROOT / '.local' and path.name == 'main-backup-' + args.run_id, '私有运行目录不符')
        raise SystemExit(worker(path, args.run_id))
    raise SystemExit(main())

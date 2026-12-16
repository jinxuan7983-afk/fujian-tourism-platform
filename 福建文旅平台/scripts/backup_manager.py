"""项目私有备份、隔离恢复、前台定期校验。不要导入来源不可信的备份。"""
import argparse
from contextlib import contextmanager
import datetime as dt
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import time

import backup_bundle as bundle

LOCAL = Path(__file__).resolve().parents[1] / '.local'
BATCH = re.compile(r'[0-9]{8}T[0-9]{6}-[0-9]{6}Z-[a-f0-9]{8}')


def batch_id():
    return dt.datetime.now(dt.UTC).strftime('%Y%m%dT%H%M%S-%fZ-') + secrets.token_hex(4)


def profile():
    """Only a previously registered main project. Do not create missing keys or a database."""
    files = {name: str(bundle.plain_path(LOCAL / name)) for name in bundle.CONFIGS}
    runtime = bundle.read_json(files['runtime.json'])
    data = bundle.plain_path(runtime['mysqlDataRoot'])
    media = bundle.plain_path(LOCAL / 'media')
    bundle.require(runtime['dbPort'] == 3307 and (data / 'mysql').is_dir() and media.is_dir()
                   and all(Path(file).is_file() for file in files.values()), '缺少已登记的项目库、媒体或配置', 'NOT_REGISTERED')
    # Fail before the launcher asks to pause the application. A missing order key
    # cannot be replaced by a new one, even when the tables currently look empty.
    home = Path(runtime['mysqlHome'])
    bundle.require(home.is_absolute() and all((home / 'bin' / name).is_file() for name in
                   ('mysqld.exe', 'mysql.exe', 'mysqldump.exe', 'mysqladmin.exe')),
                   'MySQL 工具不完整', 'MYSQL_HOME_MISSING')
    bundle.require(isinstance(runtime.get('dbPassword'), str) and runtime['dbPassword']
                   and isinstance(runtime.get('mediaSecret'), str) and len(runtime['mediaSecret']) >= 32,
                   '缺少运行密钥', 'RUNTIME_INVALID')
    bundle.phone_key(files['order-keys.json'])
    for name in ['backups', 'backup-work']:
        directory = bundle.plain_path(LOCAL / name)
        bundle.separate(directory, [media, data])
        bundle.require(not directory.exists() or directory.is_dir(),
                       '备份路径不可用于输出', 'OUTPUT_NOT_DIRECTORY')
    return dict(mysqlHome=runtime['mysqlHome'], mysqlDataRoot=str(data), dbPort=3307, dbUser='fujian_app',
                dbPassword=runtime['dbPassword'], schema='fujian_tourism', backendPort=8081,
                mediaDir=str(media), configFiles=files)


def create_backup(source):
    name = batch_id()
    work = bundle.plain_path(LOCAL / 'backup-work' / name)
    target = bundle.plain_path(LOCAL / 'backups' / name)
    bundle.require(not target.exists(), '批次重复', 'OUTPUT_EXISTS')
    # Only publish a complete, verified batch. Preserve incomplete batches for local diagnostics.
    summary = bundle.backup(source, work)
    target.parent.mkdir(parents=True, exist_ok=True)
    work.rename(target)
    print(f"备份已校验并保存至 {target}（{summary['tables']} 张表，{summary['mediaFiles']} 个媒体文件）。")
    return target


def batches():
    directory = bundle.plain_path(LOCAL / 'backups')
    result = sorted(path for path in directory.iterdir() if BATCH.fullmatch(path.name)) if directory.is_dir() else []
    bundle.require(result, '没有本工具生成的备份', 'NO_BACKUPS')
    return result


def verify_all(record=False):
    checks = []
    try:
        files = batches()
    except Exception as error:
        files = []
        checks.append(dict(ok=False, reason=bundle.reason(error)))
    for path in files:
        try:
            bundle.verify(path)
            checks.append(dict(batch=path.name, ok=True))
        except Exception as error:
            checks.append(dict(batch=path.name, ok=False, reason=bundle.reason(error)))
    stamp = dt.datetime.now().astimezone().isoformat(timespec='seconds')
    failures = [item for item in checks if not item['ok']]
    if record:
        report = bundle.plain_path(LOCAL / 'backup-checks' / (batch_id() + '.json'))
        report.parent.mkdir(parents=True, exist_ok=True)
        bundle.write_json(report, dict(at=stamp, checks=checks, ok=not failures))
    print(f"{stamp} 共校验 {len(files)} 份备份，{'发现问题' if failures else '全部通过'}。", flush=True)
    for item in failures:
        print(item.get('batch', '备份目录'), item['reason'], flush=True)
    return not failures


def watch(hours):
    print(f'每 {hours} 小时只读校验全部备份，报告保存在 .local/backup-checks。关闭窗口或按 Ctrl+C 停止。', flush=True)
    while True:
        verify_all(record=True)
        time.sleep(hours * 3600)


def free_port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        port = probe.getsockname()[1]
    bundle.require(port not in (3306, 3307, 8081, 18081), '端口未隔离', 'PROTECTED_PORT')
    return port


@contextmanager
def isolated_mysql(runtime):
    # Reuse the demo launcher's Windows Job guard and PID/parent/executable/data-directory checks.
    import demo_environment as demo
    home = demo.MYSQL
    bundle.require(home.is_absolute() and all((home / 'bin' / name).is_file() for name in
                   ('mysqld.exe', 'mysql.exe', 'mysqladmin.exe')), '找不到 MySQL', 'MYSQL_HOME_MISSING')
    if demo.JOB is None:
        demo.JOB = demo.job_guard()
    data = runtime / 'mysql-data'
    data.mkdir(parents=True, exist_ok=False)
    port = free_port()
    schema = 'recover' + secrets.token_hex(6)
    root_secret, secret = secrets.token_hex(32), secrets.token_hex(32)
    connection = dict(mysqlHome=str(home), mysqlDataRoot=str(data), dbPort=port, dbUser='recovery',
                      dbPassword=secret, schema=schema, backendPort=free_port())
    bundle.require(connection['backendPort'] != port, '端口冲突', 'PORT_CONFLICT')
    opts = [str(home / 'bin/mysqld.exe'), '--no-defaults', '--basedir=' + str(home), '--datadir=' + str(data)]
    hidden = dict(capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
    result = subprocess.run(opts + ['--initialize-insecure'], timeout=120, **hidden)
    bundle.require(result.returncode == 0, '隔离库初始化失败', 'INITIALIZE_FAILED')
    # The import account can only create and populate the fresh schema. No global FILE privilege.
    init = runtime / 'initialize-once.sql'
    stream = init.open('x', encoding='ascii')
    try:
        with stream as output:
            output.write(f"ALTER USER 'root'@'localhost' IDENTIFIED BY '{root_secret}';\n")
            output.write(f"CREATE USER 'recovery'@'127.0.0.1' IDENTIFIED BY '{secret}';\n")
            output.write(f"GRANT ALL PRIVILEGES ON {schema}.* TO 'recovery'@'127.0.0.1';\n")
        process = subprocess.Popen(opts + ['--bind-address=127.0.0.1', '--port=' + str(port),
            '--init-file=' + str(init), '--mysqlx=0', '--secure-file-priv=NULL', '--local-infile=0',
            '--innodb-buffer-pool-size=134217728', '--max-connections=15', '--skip-log-bin',
            '--character-set-server=utf8mb4', '--collation-server=utf8mb4_unicode_ci'],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
        deadline = time.monotonic() + 50
        while time.monotonic() < deadline:
            bundle.require(process.poll() is None, '隔离库提前退出', 'MYSQL_EXITED')
            with socket.socket() as probe:
                probe.settimeout(.25)
                if probe.connect_ex(('127.0.0.1', port)) == 0:
                    break
            time.sleep(.3)
        else:
            raise bundle.BundleError('等待隔离库超时', 'MYSQL_TIMEOUT')
        demo.identify_mysql(port, data, process.pid)
    finally:
        init.unlink(missing_ok=True)
    try:
        yield connection
    finally:
        bundle.require(process.poll() is None, '隔离库提前退出', 'MYSQL_EXITED')
        demo.identify_mysql(port, data, process.pid)
        done = subprocess.run([str(home / 'bin/mysqladmin.exe'), '--no-defaults', '--no-login-paths',
            '--protocol=TCP', '-h127.0.0.1', '--port=' + str(port), '--user=root', 'shutdown'],
            env={**os.environ, 'MYSQL_PWD': root_secret}, timeout=40, **hidden)
        bundle.require(done.returncode == 0 and process.wait(timeout=25) == 0, '隔离库正常关闭未确认', 'SHUTDOWN_FAILED')


def check_copied_files(manifest, destination):
    # Also check unreferenced media and every private config file. Database
    # references and one successful sample decryption alone cannot cover these.
    restored = {}
    for folder in ('media', 'config-original'):
        restored.update({folder + '/' + path: details
                         for path, details in bundle.tree(destination / folder).items()})
    expected = {path: details for path, details in manifest['files'].items()
                if path.startswith(('media/', 'config-original/'))}
    bundle.require(restored == expected, '恢复副本不一致', 'RESTORED_FILESET_MISMATCH')
    return len(restored)


def restore(batch=None):
    candidates = batches()
    selected = candidates[-1] if batch is None else next((item for item in candidates if item.name == batch), None)
    bundle.require(selected is not None, '未找到该备份批次', 'UNKNOWN_BATCH')
    manifest = bundle.verify(selected)  # Never silently fall back to older data when the latest copy is damaged.
    run = batch_id()
    destination = bundle.plain_path(LOCAL / 'recoveries' / run)
    # MySQL on Windows needs an ASCII runtime path when the project directory contains Chinese characters.
    runtime = bundle.plain_path(Path(os.environ['LOCALAPPDATA']) / 'FujianTourismDev' / 'recoveries' / run)
    protected = [selected, manifest['source']['mysqlDataRoot'], manifest['source']['mediaDir']]
    bundle.separate(destination, protected)
    bundle.separate(runtime, protected + [destination])
    bundle.require(not runtime.exists() and not destination.exists(), '恢复目标已存在', 'OUTPUT_EXISTS')
    print(f'已核对批次 {selected.name}，正在恢复到新的隔离实例。', flush=True)
    with isolated_mysql(runtime) as connection:
        result = bundle.restore(selected, connection, destination)
    # Only mark the overall recovery complete after shutdown and full file
    # comparison. restore-status.json belongs to the lower-level import tool.
    copied = check_copied_files(manifest, destination)
    bundle.write_json(destination / 'recovery-verified.json', dict(
        batch=selected.name, verifiedAt=dt.datetime.now().astimezone().isoformat(timespec='seconds'),
        files=copied, tables=result['tables'], contacts=result['contacts'], mysqlStopped=True))
    print(f"恢复核验通过，隔离实例已关闭。核对 {result['tables']} 张表、{result['contacts']} 位联系人、{copied} 个媒体与配置文件。")
    print('恢复文件位于', destination)
    print('独立数据目录位于', runtime / 'mysql-data')
    return destination


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest='action', required=True)
    for name in ['preflight', 'backup', 'verify']:
        actions.add_parser(name)
    actions.add_parser('restore').add_argument('--batch', help='指定本工具生成的备份目录名，默认最新批次')
    actions.add_parser('watch').add_argument('--hours', type=int, choices=range(1, 169), default=24, metavar='1..168')
    args = parser.parse_args(argv)
    try:
        if args.action == 'preflight':
            profile()
        elif args.action == 'backup':
            create_backup(profile())
        elif args.action == 'restore':
            restore(args.batch)
        elif args.action == 'verify':
            return 0 if verify_all() else 1
        else:
            watch(args.hours)
    except KeyboardInterrupt:
        print('已停止。')
        return 130
    except Exception as error:
        print(f'操作失败（{bundle.reason(error)}）。请核对本机依赖、配置和备份完整性。原备份与主库均未替换。', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

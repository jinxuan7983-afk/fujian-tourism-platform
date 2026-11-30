"""同批逻辑备份、只读验证、仅向全新隔离库恢复；不替换正式运行配置。

密码仅从私有profile读取并通过MYSQL_PWD传给客户端，SQL诊断不打印。
备份要求应用已停止；恢复拒绝3306/3307和已存在schema，失败保留现场。
"""
import argparse
import base64
import datetime as dt
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import socket
import stat
import subprocess
import sys
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

FORMAT = 'fujian-tourism-backup/v1'
FINGERPRINT = 'hex-columns-and-semantic-ddl/v2'
CONFIGS = ('runtime.json', 'order-keys.json', 'wechat.json', 'map.json')
MAIN_BACKEND_PORTS = (8081, 18081)
COLUMN_FIELDS = 'COLUMN_NAME,ORDINAL_POSITION,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME,COLLATION_NAME,GENERATION_EXPRESSION,COLUMN_COMMENT,CHARACTER_MAXIMUM_LENGTH,CHARACTER_OCTET_LENGTH,NUMERIC_PRECISION,NUMERIC_SCALE,DATETIME_PRECISION,SRS_ID,DATA_TYPE'


class BundleError(RuntimeError):
    def __init__(self, message, code='VALIDATION_FAILED', stage='PREFLIGHT'):
        super().__init__(message)
        self.code, self.stage = code, stage


def reason(error):
    if isinstance(error, BundleError):
        return error.code
    if isinstance(error, FileExistsError):
        return 'OUTPUT_EXISTS'
    if isinstance(error, FileNotFoundError):
        return 'REQUIRED_FILE_MISSING'
    return 'OPERATION_FAILED'


def require(ok, message, code='VALIDATION_FAILED'):
    if not ok:
        raise BundleError(message, code)


def sha(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def write_json(path, value):
    with Path(path).open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2)


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def plain_path(path):
    original = Path(path).absolute()
    for ancestor in [original, *original.parents]:
        try:
            info = ancestor.lstat()
        except FileNotFoundError:
            continue
        require(not stat.S_ISLNK(info.st_mode) and not (getattr(info, 'st_file_attributes', 0) & 0x400), '路径包含符号链接、junction或其他重解析点', 'PATH_LINK')
    return original.resolve()


def separate(path, protected):
    for root in protected:
        root = plain_path(root)
        require(not path.is_relative_to(root) and not root.is_relative_to(path), '输出目录与数据、媒体或备份原目录重叠', 'PATH_OVERLAP')


def identifier(value):
    require(isinstance(value, str) and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,63}', value), '数据库标识符无效')
    return '`' + value + '`'


def structure(ddl, columns):
    # Only the real column attribute immediately after its exact COLUMN_TYPE
    # can lose redundant charset spelling. Defaults/comments/expressions stay.
    lines = ddl.splitlines()
    for column in columns:
        name, _, kind, _, _, _, charset, collation = column[:8]
        if charset is None or collation is None:
            continue
        prefix = '  ' + identifier(name) + ' ' + kind
        verbose = ' CHARACTER SET ' + charset + ' COLLATE ' + collation
        for index, line in enumerate(lines):
            if line.startswith(prefix + verbose):
                lines[index] = prefix + ' COLLATE ' + collation + line[len(prefix + verbose):]
    semantic = '\n'.join(lines).encode()
    metadata = json.dumps(columns, ensure_ascii=False, separators=(',', ':')).encode()
    return dict(ddlSha256=hashlib.sha256(semantic).hexdigest(), columnMetadataSha256=hashlib.sha256(metadata).hexdigest())


def inside(root, relative):
    require(isinstance(relative, str) and '\\' not in relative and ':' not in relative, '备份路径无效')
    parts = PurePosixPath(relative)
    require(not parts.is_absolute() and parts.parts and all(p not in ('.', '..') for p in parts.parts), '备份路径越界')
    root = plain_path(root)
    candidate = root.joinpath(*parts.parts)
    require(plain_path(candidate).is_relative_to(root), '备份路径越界或符号链接')
    return candidate


def tree(root):
    root = plain_path(root)
    require(root.is_dir(), '媒体目录不存在')
    result = {}
    for path in sorted(root.rglob('*')):
        require(plain_path(path).is_relative_to(root), '目录包含链接或越界路径')
        if path.is_file():
            relative = path.relative_to(root).as_posix()
            require(inside(root, relative) == path, '文件路径无效')
            result[relative] = dict(sizeBytes=path.stat().st_size, sha256=sha(path))
    return result


def stopped(port):
    require(isinstance(port, int) and 1 <= port <= 65535, '应用端口无效')
    with socket.socket() as probe:
        probe.settimeout(1)
        require(probe.connect_ex(('127.0.0.1', port)) != 0, '请先停止该源或目标应用，再执行备份恢复', 'APPLICATION_RUNNING')


def require_backup_application_stopped(profile):
    configured_port = profile['backendPort']
    stopped(configured_port)
    # A saved main profile can outlive a switch between the launcher's two ports.
    if profile['dbPort'] == 3307 and profile['schema'].casefold() == 'fujian_tourism':
        for port in MAIN_BACKEND_PORTS:
            if port != configured_port:
                stopped(port)


class Database:
    def __init__(self, profile):
        self.profile = profile
        self.port = profile['dbPort']
        require(isinstance(self.port, int) and self.port != 3306 and 1 <= self.port <= 65535, '拒绝系统3306或无效端口')
        self.schema = profile['schema']
        identifier(self.schema)
        require(self.schema not in ('mysql', 'sys', 'performance_schema', 'information_schema'), '拒绝系统schema')
        self.bin = Path(profile['mysqlHome']).resolve() / 'bin'
        self.env = os.environ.copy()
        self.env['MYSQL_PWD'] = profile['dbPassword']
        self.options = ['--no-defaults', '--protocol=TCP', '-h127.0.0.1', '--port=' + str(self.port), '--user=' + profile['dbUser'], '--default-character-set=utf8mb4']

    def sql(self, statement, schema=True):
        args = [str(self.bin / 'mysql.exe')] + self.options + ['--batch', '--raw', '--skip-column-names']
        if schema:
            args.append(self.schema)
        result = subprocess.run(args, input=statement, encoding='utf-8', capture_output=True, env=self.env, timeout=120, creationflags=subprocess.CREATE_NO_WINDOW)
        require(result.returncode == 0, '数据库操作失败；未输出SQL、凭证或联系人')
        return result.stdout.rstrip('\r\n')

    def identity(self):
        port, directory, version = self.sql('SELECT @@port,@@datadir,VERSION()', False).split('\t')
        require(port == str(self.port) and Path(directory).resolve() == Path(self.profile['mysqlDataRoot']).resolve(), '数据库实际端口或目录不匹配')
        return dict(dbPort=self.port, mysqlDataRoot=str(Path(directory).resolve()), schema=self.schema, mysqlVersion=version)

    def fingerprint(self):
        # HEX with explicit NULL tags is unambiguous for arbitrary BLOBs,
        # UTF-8, delimiters, line breaks, empty strings and literal NULL text.
        tables = self.sql('SHOW FULL TABLES').splitlines()
        result = {}
        for item in tables:
            name, kind = item.split('\t')
            require(kind == 'BASE TABLE', '当前工具只支持本项目基础表，不忽略视图')
            table = identifier(name)
            metadata = [json.loads(line) for line in self.sql('SELECT JSON_ARRAY(' + COLUMN_FIELDS + ") FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='" + self.schema + "' AND TABLE_NAME='" + name + "' ORDER BY ORDINAL_POSITION").splitlines()]
            columns = [column[0] for column in metadata]
            expressions = ["IF(" + identifier(c) + " IS NULL,'N',CONCAT('V',HEX(CAST(" + identifier(c) + " AS BINARY))))" for c in columns]
            rows = sorted(self.sql("SELECT CONCAT_WS(':'," + ','.join(expressions) + ') FROM ' + table).splitlines())
            content = ('\n'.join(rows)).encode('ascii')
            ddl = self.sql('SHOW CREATE TABLE ' + table).split('\t', 1)[1]
            result[name] = dict(rowCount=len(rows), rowSha256=hashlib.sha256(content).hexdigest(), **structure(ddl, metadata))
        require(bool(result), '源数据库没有表')
        return result

    def raw_ddl_hashes(self, tables):
        return {name: hashlib.sha256(self.sql('SHOW CREATE TABLE ' + identifier(name)).split('\t', 1)[1].encode()).hexdigest() for name in tables}

    def media_rows(self):
        rows = self.sql("SELECT storage_key,size_bytes,sha256 FROM file_asset WHERE status<>'DELETED' ORDER BY id").splitlines()
        return [dict(storageKey=r[0], sizeBytes=int(r[1]), sha256=r[2]) for r in (line.split('\t') for line in rows)]

    def phone_rows(self):
        rows = self.sql('SELECT HEX(contact_phone_cipher),phone_key_version,order_no,user_id,contact_phone_last4 FROM booking_order ORDER BY id').splitlines()
        return [dict(cipherHex=r[0], version=r[1], orderNo=r[2], userId=r[3], last4=r[4]) for r in (line.split('\t') for line in rows)]


def phone_key(path):
    config = read_json(path)
    try:
        value = base64.b64decode(config['phoneKey'], validate=True)
    except (KeyError, ValueError):
        raise BundleError('独立订单密钥无效，不生成替代密钥', 'KEY_INVALID') from None
    require(config.get('version') == 'v1' and len(value) == 32, '独立订单密钥版本或长度不正确', 'KEY_INVALID')
    return value


def decrypt(rows, key):
    for row in rows:
        try:
            require(row['version'] == 'v1', '未知密钥版本')
            value = bytes.fromhex(row['cipherHex'])
            aad = ('v1:' + row['orderNo'] + ':' + str(row['userId'])).encode()
            phone = AESGCM(key).decrypt(value[:12], value[12:], aad).decode()
            require(re.fullmatch(r'1[3-9][0-9]{9}', phone) and phone.endswith(row['last4']), '联系人不匹配')
        except Exception:
            raise BundleError('联系人解密校验失败，不将该备份或恢复记作成功', 'CONTACT_DECRYPT_FAILED') from None
    return len(rows)


def validate_media(rows, files):
    for row in rows:
        key = row['storageKey']
        require(key in files and files[key] == dict(sizeBytes=row['sizeBytes'], sha256=row['sha256']), '数据库媒体引用缺失或内容不一致', 'MEDIA_MISMATCH')


def backup(profile, output):
    db = Database(profile)
    require_backup_application_stopped(profile)
    identity = db.identity()
    # No DDL, triggers, events or routines can run during this project backup.
    count = db.sql("SELECT (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TRIGGERS WHERE TRIGGER_SCHEMA='" + db.schema + "')+(SELECT COUNT(*) FROM INFORMATION_SCHEMA.EVENTS WHERE EVENT_SCHEMA='" + db.schema + "')+(SELECT COUNT(*) FROM INFORMATION_SCHEMA.ROUTINES WHERE ROUTINE_SCHEMA='" + db.schema + "')")
    require(count == '0', '当前项目工具不支持触发器、事件或存储过程，不能静默漏备')
    source_media = plain_path(profile['mediaDir'])
    before = db.fingerprint()
    raw_ddl = db.raw_ddl_hashes(before)
    files_before = tree(source_media)
    media_rows = db.media_rows()
    validate_media(media_rows, files_before)
    configs = {name: plain_path(profile['configFiles'][name]) for name in CONFIGS}
    config_hashes = {name: sha(path) for name, path in configs.items()}
    rows = db.phone_rows()
    decrypt(rows, phone_key(configs['order-keys.json']))
    runtime = read_json(configs['runtime.json'])
    require(isinstance(runtime.get('mediaSecret'), str) and len(runtime['mediaSecret']) >= 32, '媒体签名配置无效')
    output = plain_path(output)
    separate(output, [source_media, identity['mysqlDataRoot']])
    output.mkdir(parents=True, exist_ok=False)
    # A failed/incomplete bundle has no COMPLETE marker and cannot be restored.
    with (output / 'database.sql').open('xb') as stream:
        args = [str(db.bin / 'mysqldump.exe')] + db.options + ['--single-transaction', '--hex-blob', '--set-gtid-purged=OFF', '--no-tablespaces', '--skip-add-drop-table', '--skip-add-locks', '--skip-comments', '--skip-triggers', '--skip-routines', '--skip-events', '--order-by-primary', db.schema]
        result = subprocess.run(args, stdout=stream, stderr=subprocess.PIPE, env=db.env, timeout=180, creationflags=subprocess.CREATE_NO_WINDOW)
    require(result.returncode == 0, '数据库备份失败，未生成完成标记')
    shutil.copytree(source_media, output / 'media', symlinks=False)
    (output / 'config-original').mkdir()
    for name, path in configs.items():
        shutil.copyfile(path, output / 'config-original' / name)
    require_backup_application_stopped(profile)
    require(before == db.fingerprint(), '备份期间数据库有变化，拒绝完成')
    require(files_before == tree(source_media) == tree(output / 'media'), '备份期间媒体有变化，拒绝完成')
    require(config_hashes == {name: sha(path) for name, path in configs.items()} == {name: sha(output / 'config-original' / name) for name in CONFIGS}, '配置备份批次不一致')
    identity['mediaDir'] = str(source_media)
    manifest = dict(format=FORMAT, fingerprintAlgorithm=FINGERPRINT, at=dt.datetime.now().astimezone().isoformat(), source=identity, tables=before, rawDdlSha256=raw_ddl, mediaRows=media_rows, contactCount=len(rows), keyProbe=rows[0] if rows else None, files=tree(output), writerAssumption='Application stopped; no other SQL writers or DDL operators; before/after fingerprints checked')
    write_json(output / 'manifest.json', manifest)
    write_json(output / 'COMPLETE.json', dict(format=FORMAT, manifestSha256=sha(output / 'manifest.json')))
    verify(output)
    return dict(complete=True, tables=len(before), contacts=len(rows), mediaFiles=len(files_before))


def verify(bundle):
    bundle = plain_path(bundle)
    marker, manifest = read_json(bundle / 'COMPLETE.json'), read_json(bundle / 'manifest.json')
    require(marker.get('format') == manifest.get('format') == FORMAT and marker.get('manifestSha256') == sha(bundle / 'manifest.json'), '备份缺少有效完成标记或清单损坏', 'MANIFEST_MISMATCH')
    require(manifest.get('fingerprintAlgorithm') == FINGERPRINT, '备份指纹算法不支持，不混用旧规则', 'FINGERPRINT_VERSION')
    actual = tree(bundle)
    actual.pop('manifest.json', None)
    actual.pop('COMPLETE.json', None)
    require(actual == manifest['files'], '备份文件缺失、额外出现或摘要不一致', 'FILESET_MISMATCH')
    for relative in manifest['files']:
        inside(bundle, relative)
    for name in CONFIGS:
        require('config-original/' + name in actual, '同批配置不完整')
    require('database.sql' in actual, '缺少数据库逻辑备份')
    validate_media(manifest['mediaRows'], {name.removeprefix('media/'): value for name, value in actual.items() if name.startswith('media/')})
    key = phone_key(bundle / 'config-original/order-keys.json')
    require(isinstance(manifest['contactCount'], int) and manifest['contactCount'] >= 0 and bool(manifest.get('keyProbe')) == bool(manifest['contactCount']), '联系人校验探针不完整')
    if manifest['keyProbe']:
        decrypt([manifest['keyProbe']], key)
    return manifest


def restore(bundle, profile, destination):
    manifest = verify(bundle)  # Read-only preflight always precedes target writes.
    target = Database(profile)
    require(target.port not in (3306, 3307), '恢复只允许独立测试端口，拒绝3306/3307', 'PROTECTED_PORT')
    identity = target.identity()
    require(plain_path(identity['mysqlDataRoot']) != plain_path(manifest['source']['mysqlDataRoot']), '恢复必须使用另一独立MySQL数据目录')
    stopped(profile['backendPort'])
    exists = target.sql("SELECT COUNT(*) FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME='" + target.schema + "'", False)
    require(exists == '0', '目标schema已存在，拒绝覆盖或清空', 'SCHEMA_EXISTS')
    destination, bundle = plain_path(destination), plain_path(bundle)
    separate(destination, [bundle, identity['mysqlDataRoot'], manifest['source']['mysqlDataRoot'], manifest['source']['mediaDir']])
    destination.mkdir(parents=True, exist_ok=False)
    status = dict(status='IN_PROGRESS', stage='CREATE_SCHEMA', sourceManifestSha256=sha(bundle / 'manifest.json'), targetSchema=target.schema, targetPort=target.port)
    status_path = destination / 'restore-status.json'
    try:
        target.sql('CREATE DATABASE ' + identifier(target.schema) + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', False)
        status['stage'] = 'IMPORT'
        with (bundle / 'database.sql').open('rb') as stream:
            args = [str(target.bin / 'mysql.exe')] + target.options + ['--binary-mode', target.schema]
            imported = subprocess.run(args, stdin=stream, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, env=target.env, timeout=180, creationflags=subprocess.CREATE_NO_WINDOW)
        require(imported.returncode == 0, '导入失败；目标保留现场，不使用忽略错误选项', 'IMPORT_FAILED')
        status['stage'] = 'COPY_FILES'
        shutil.copytree(bundle / 'media', destination / 'media')
        shutil.copytree(bundle / 'config-original', destination / 'config-original')
        status['stage'] = 'FINGERPRINT'
        actual_tables = target.fingerprint()
        if actual_tables != manifest['tables']:
            status['tableDifferences'] = {name: dict(expected=manifest['tables'].get(name), actual=actual_tables.get(name)) for name in sorted(set(actual_tables) | set(manifest['tables'])) if actual_tables.get(name) != manifest['tables'].get(name)}
        require(actual_tables == manifest['tables'], '恢复后表数据、结构或计数不一致', 'DATABASE_MISMATCH')
        target_raw = target.raw_ddl_hashes(actual_tables)
        status['equivalentDdlPresentationDifferences'] = {name: dict(sourceRawSha256=manifest['rawDdlSha256'][name], restoredRawSha256=target_raw[name]) for name in actual_tables if manifest['rawDdlSha256'][name] != target_raw[name]}
        status['stage'] = 'MEDIA_VERIFY'
        validate_media(target.media_rows(), tree(destination / 'media'))
        status['stage'] = 'DECRYPT'
        contact_count = decrypt(target.phone_rows(), phone_key(destination / 'config-original/order-keys.json'))
        require(contact_count == manifest['contactCount'], '恢复联系人数量不一致')
        connection = {key: profile[key] for key in ['mysqlHome', 'mysqlDataRoot', 'dbPort', 'dbUser', 'dbPassword', 'schema', 'backendPort']}
        connection.update(mediaDir=str(destination / 'media'), configFiles={name: str(destination / 'config-original' / name) for name in CONFIGS}, originalRuntimeIsArchive=True)
        write_json(destination / 'recovery-connection.json', connection)
        status.update(status='VERIFIED', stage='COMPLETE', tables=len(manifest['tables']), contacts=contact_count)
    except Exception as error:
        status.update(status='FAILED', reasonCode=reason(error))
        raise BundleError('恢复失败，原环境不变，目标保留诊断现场', reason(error), status['stage']) from None
    finally:
        write_json(status_path, status)
    return status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='action', required=True)
    verify_command = sub.add_parser('verify', help='仅校验备份，不连接数据库或写入')
    verify_command.add_argument('--bundle', type=Path, required=True)
    for action, output_arg in [('backup', '--output'), ('restore', '--destination')]:
        command = sub.add_parser(action)
        command.add_argument('--profile', type=Path, required=True)
        command.add_argument(output_arg, type=Path, required=True)
        if action == 'restore':
            command.add_argument('--bundle', type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.action == 'verify':
            manifest = verify(args.bundle)
            result = dict(verified=True, tables=len(manifest['tables']), contacts=manifest['contactCount'])
        elif args.action == 'backup':
            result = backup(read_json(args.profile), args.output)
        else:
            result = restore(args.bundle, read_json(args.profile), args.destination)
        print(json.dumps(result, ensure_ascii=False))
    except Exception as error:
        print(json.dumps(dict(success=False, stage=getattr(error, 'stage', 'PREFLIGHT'), reasonCode=reason(error), message='操作失败，未输出SQL、密钥或联系人；已创建的失败目标保留，不覆盖原环境。'), ensure_ascii=False), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

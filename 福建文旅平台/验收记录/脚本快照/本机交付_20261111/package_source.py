"""Create a local source ZIP exactly matching the previously verified publication tree.

Reads committed Git blobs plus three explicit publication-only overrides. Does not
read working-tree source, runtime configuration, credentials, or user media.
"""
import base64
import datetime as dt
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import subprocess
import zipfile


ROOT = Path(r'C:\毕业设计')
PROJECT = ROOT / '福建文旅平台'
UPLOAD = PROJECT / '.local/github-upload'
OUT = PROJECT / '.local/delivery/source-c50ea9f-20261111'
SOURCE = 'c50ea9f97b3842f9146f39390c04d994c8663c39'
REMOTE = '858b9f0d902ed3e57c0c03f604e512a63fa18a6c'
TREE = 'b499b13fc05e7b911079423cf801102c37edb50f'
REDACTED = '福建文旅平台/验收记录/M1_活动时间首次失败_20261018.txt'
ZIP_NAME = '福建文旅平台_源码与开发文档_c50ea9f_20261111.zip'
MANIFEST_NAME = 'source-manifest.json'
REPORT_NAME = 'source-package-verification.json'


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def json_new(path, value):
    with path.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2)
        stream.write('\n')


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def blob_sha(data):
    return hashlib.sha1(b'blob ' + str(len(data)).encode('ascii') + b'\0' + data).hexdigest()


def git(*arguments, input=None):
    result = subprocess.run(['git', '-C', str(ROOT), *arguments], input=input,
                            capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
    require(result.returncode == 0, 'Git read-only command failed')
    return result.stdout


def safe_path(value):
    path = PurePosixPath(value)
    require(value == path.as_posix() and not path.is_absolute() and '..' not in path.parts,
            'Unsafe tree path')
    require(not any(part in ('.local', '.git', 'node_modules') for part in path.parts),
            'Private/generated path in publication tree')
    require(value in ('README.md', '.gitignore') or path.parts[0] in ('福建文旅平台', '开发文档'),
            'Path outside the authorized publication scope')


def main():
    require(OUT.resolve() == Path(__file__).resolve().parent, 'Unexpected output directory')
    for name in (ZIP_NAME, MANIFEST_NAME, REPORT_NAME, '交付说明.md'):
        require(not (OUT / name).exists(), 'Refusing to overwrite a delivery artifact')
    publication = read_json(UPLOAD / 'map-remote-new-tree-private.json')
    require(publication['sha'] == TREE and publication.get('truncated') is False,
            'Unexpected/incomplete publication tree')
    require(all(row['type'] in ('blob', 'tree') for row in publication['tree']),
            'Unexpected tree entry type')
    rows = sorted((row for row in publication['tree'] if row['type'] == 'blob'),
                  key=lambda row: row['path'].encode('utf-8'))
    require(len(rows) == 1526 and len({row['path'] for row in rows}) == 1526,
            'Unexpected/duplicate publication file count')
    for row in rows:
        safe_path(row['path'])
        require(row['mode'] == '100644', 'Unexpected publication file mode')
    publisher = Path(read_json(UPLOAD / 'publish-current-private.json')['directory']).resolve()
    require(publisher.parent == UPLOAD.resolve(), 'Unexpected publisher directory')
    delta = {row['path']: row for row in read_json(UPLOAD / 'map-delta-files-private.json')}
    readme = delta['README.md']
    require(readme['mode'] == '100644' and readme['type'] == 'blob', 'Unexpected root README mode/type')
    if readme['encoding'] == 'utf-8':
        root_readme = readme['content'].encode('utf-8')
    elif readme['encoding'] == 'base64':
        root_readme = base64.b64decode(readme['content'], validate=True)
    else:
        raise RuntimeError('Unexpected root README encoding')
    require(blob_sha(root_readme) == readme['gitBlobSha'], 'Delta README blob mismatch')
    overrides = {
        'README.md': (root_readme, 'latest_published_root_readme_delta'),
        '.gitignore': ((publisher / '.gitignore').read_bytes(), 'prior_filtered_publisher_root_gitignore'),
        REDACTED: ((publisher / Path(REDACTED)).read_bytes(), 'prior_filtered_publisher_redacted_expired_media_signatures'),
    }
    # Enumerate committed files/modes first; source bytes are obtained by object ID.
    committed = {}
    for entry in git('ls-tree', '-rz', SOURCE, '--', '福建文旅平台', '开发文档').split(b'\0'):
        if entry:
            metadata, path = entry.split(b'\t', 1)
            mode, kind, digest = metadata.decode('ascii').split(' ')
            require(kind == 'blob', 'Unexpected committed entry type')
            committed[path.decode('utf-8')] = (mode, digest)
    requested = []
    for row in rows:
        path = row['path']
        if path not in overrides:
            require(path in committed, 'Publication path missing from committed source: ' + path)
            mode, digest = committed[path]
            require((mode, digest) == (row['mode'], row['sha']),
                    'Committed path/mode/blob differs from publication: ' + path)
            requested.append((path, digest))
    raw_batch = git('cat-file', '--batch', input=b''.join(digest.encode('ascii') + b'\n' for _, digest in requested))
    batch = io.BytesIO(raw_batch)
    data_by_path = {}
    for path, expected in requested:
        header = batch.readline().rstrip(b'\n').decode('ascii').split(' ')
        require(len(header) == 3 and header[:2] == [expected, 'blob'], 'Invalid Git batch header')
        size = int(header[2])
        data = batch.read(size)
        require(len(data) == size and batch.read(1) == b'\n', 'Incomplete Git batch object')
        data_by_path[path] = (data, 'git_commit_' + SOURCE)
    require(batch.read() == b'', 'Unexpected extra Git batch bytes')
    data_by_path.update(overrides)
    del raw_batch
    commit_epoch = int(git('show', '-s', '--format=%ct', SOURCE).strip())
    zip_date = tuple(dt.datetime.fromtimestamp(commit_epoch, dt.timezone.utc).timetuple()[:6])
    files = []
    with zipfile.ZipFile(OUT / ZIP_NAME, mode='x', compression=zipfile.ZIP_DEFLATED,
                         compresslevel=6, allowZip64=True) as archive:
        for row in rows:
            data, origin = data_by_path[row['path']]
            require(blob_sha(data) == row['sha'] and len(data) == row['size'],
                    'Pre-ZIP publication blob/size mismatch: ' + row['path'])
            info = zipfile.ZipInfo(row['path'], date_time=zip_date)
            info.create_system = 3
            info.external_attr = int(row['mode'], 8) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)
            files.append(dict(path=row['path'], mode=row['mode'], gitBlobSha=row['sha'],
                              sizeBytes=len(data), sha256=sha256(data), origin=origin))
    archive_path = OUT / ZIP_NAME
    with zipfile.ZipFile(archive_path) as archive:
        require(archive.testzip() is None, 'ZIP CRC check failed')
        entries = archive.infolist()
        require(len(entries) == 1526 and len({entry.filename for entry in entries}) == 1526,
                'ZIP entry count/uniqueness mismatch')
        require([entry.filename for entry in entries] == [row['path'] for row in files],
                'ZIP paths/order differ from the publication tree')
        for entry, row in zip(entries, files):
            data = archive.read(entry)
            require(not entry.is_dir() and not (entry.flag_bits & 1), 'Unexpected directory/encrypted entry')
            require(entry.create_system == 3 and (entry.external_attr >> 16) == int(row['mode'], 8),
                    'ZIP file mode mismatch: ' + row['path'])
            require(entry.file_size == row['sizeBytes'] and sha256(data) == row['sha256']
                    and blob_sha(data) == row['gitBlobSha'], 'ZIP read-back mismatch: ' + row['path'])
    zip_hash = sha256(archive_path.read_bytes())
    now = dt.datetime.now().astimezone().isoformat()
    manifest = dict(format='fujian-tourism-source-package/v1', createdAt=now,
                    localSourceCommit=SOURCE, githubRemoteCommit=REMOTE, githubTree=TREE,
                    publicationFileCount=1526, archive=ZIP_NAME, archiveSha256=zip_hash,
                    archiveSizeBytes=archive_path.stat().st_size, files=files)
    json_new(OUT / MANIFEST_NAME, manifest)
    manifest_hash = sha256((OUT / MANIFEST_NAME).read_bytes())
    report = dict(complete=True, createdAt=now, scope='Local exact published source/docs ZIP; no build or business test executed',
                  localSourceCommit=SOURCE, githubRemoteCommit=REMOTE, githubTree=TREE,
                  archivePath=str(archive_path), archiveSha256=zip_hash,
                  archiveSizeBytes=archive_path.stat().st_size,
                  sourceManifestPath=str(OUT / MANIFEST_NAME), sourceManifestSha256=manifest_hash,
                  checks=dict(authoritativeTreeNotTruncated=True, exactPublicationFileCount=1526,
                              pathsModesAndGitBlobShaMatched=1526, sourceFromCommittedGitBlobs=1523,
                              explicitPublicationOnlyOverrides=3, zipCrcPassed=True,
                              zipReadbackPathModeBlobSha256AndSizeMatched=1526,
                              privateRuntimeConfigsDatabaseAndUserMediaExcluded=True,
                              worktreeAndGitUnchangedByPackaging=True, buildExecuted=False,
                              businessAcceptanceExecuted=False),
                  externalPending=['strict TC31 same-stream naturally expired uncached Range recovery',
                                   'phone background lifecycle', 'GPS and complete Android/iOS',
                                   'TC44 first-use human evidence'],
                  paper='deferred by user; M6 remains incomplete')
    json_new(OUT / REPORT_NAME, report)
    explanation = f'''# 本机源码交付快照

此ZIP严格包含已发布树的1526个文件，项目源码、开发文档和脱敏验收证据均按路径、文件模式与Git blob摘要核对；ZIP已完成CRC及逐文件读回校验。本次仅打包，未重新编译、未执行业务测试，未上传文件。

- 本地源码提交：`{SOURCE}`
- GitHub私有仓库提交：`{REMOTE}`
- 发布树：`{TREE}`
- 包文件：`{ZIP_NAME}`
- ZIP SHA256：`{zip_hash}`
- 源码清单：`{MANIFEST_NAME}`
- 校验报告：`{REPORT_NAME}`

项目与开发文档从指定Git提交读取。仓库根README使用最新发布增量，根忽略规则与一份已脱敏历史失败日志使用先前过滤发布副本，三份内容也均与发布树一致。未包含工作区未提交改动、`.local`、数据库、运行配置/密钥、用户媒体、依赖目录、生成产物或学校其他材料。

当前交付目标为这台Windows电脑。运行及环境说明见ZIP内`开发文档/26_本机部署与运行说明.md`，操作手册见27文档，独立演示见29文档，当前剩余验收见08、55、56、58文档。正式运行包与数据库/媒体/四配置的同批私有备份由本轮另一交付目录单独保存，不在此源码ZIP中。不要将私有配置或备份上传GitHub。

严格TC31同一已播放音流在自然到期后由未缓存Range取得真实401并恢复、手机后台、GPS及完整Android/iOS、TC44首次使用者真人仍待验。论文按用户要求暂缓；本包不表示M6整体完成。
'''
    with (OUT / '交付说明.md').open('x', encoding='utf-8', newline='\n') as stream:
        stream.write(explanation)
    print(json.dumps(dict(complete=True, files=1526, archivePath=str(archive_path),
                          archiveSha256=zip_hash, archiveSizeBytes=archive_path.stat().st_size,
                          manifestPath=str(OUT / MANIFEST_NAME), reportPath=str(OUT / REPORT_NAME)),
                     ensure_ascii=False))


if __name__ == '__main__':
    main()

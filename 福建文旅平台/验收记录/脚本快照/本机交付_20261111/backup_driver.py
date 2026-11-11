"""One operational current-main backup; uses the existing guarded backup tool."""
from pathlib import Path
import datetime as dt
import hashlib
import json
import msvcrt
import os
import subprocess
import sys
import traceback
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
import backup_bundle as bundle

PWSH = Path(r'C:\Users\15987\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\powershell\pwsh.exe')
run = dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z') + '-' + uuid.uuid4().hex[:8]
private = ROOT / '.local/delivery' / ('backup-' + run)
private.mkdir(exist_ok=False)
output = ROOT / '验收记录' / ('M6_本机交付_同批备份_' + run + '.json')
backup_path = ROOT / '.local/backup' / ('local-delivery-' + run)
report = dict(at=dt.datetime.now().astimezone().isoformat(), runId=run, complete=False,
    scope='Current actual local project batch backup and read-only verify; not a new restore exercise or phone acceptance.',
    sourceCommit=subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
    driverSha256=bundle.sha(__file__), toolSha256=bundle.sha(ROOT / 'scripts/backup_bundle.py'),
    checks=[], controls=[], backupRelativePath=backup_path.relative_to(ROOT).as_posix())

def save():
    temporary = output.with_suffix('.json.tmp')
    temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(temporary, output)

def check(name, passed, evidence=None):
    report['checks'].append(dict(name=name, passed=bool(passed), evidence=evidence))
    save()
    bundle.require(passed, name)

def control(script, arguments=()):
    target = private / (script + '-' + uuid.uuid4().hex[:6] + '.log')
    with target.open('wb') as log:
        done = subprocess.run([str(PWSH), '-NoLogo', '-NoProfile', '-File', str(ROOT / 'scripts' / script), *arguments],
            stdout=log, stderr=subprocess.STDOUT, timeout=180, creationflags=subprocess.CREATE_NO_WINDOW)
    report['controls'].append(dict(script=script, exitCode=done.returncode, logSha256=bundle.sha(target)))
    save()
    bundle.require(done.returncode == 0, 'Project control failed', 'PROJECT_CONTROL_FAILED')

def health():
    result = {}
    for name, url in [('backend', 'http://127.0.0.1:8081/actuator/health'), ('admin', 'http://127.0.0.1:5173/')]:
        with urllib.request.urlopen(url, timeout=5) as response:
            result[name] = response.status
    return result

lock = (ROOT / '.local/main-backup.lock').open('a+b')
lock.seek(0)
msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
touched_main = False
before = None
try:
    check('main backend and admin healthy before backup', health() == dict(backend=200, admin=200))
    profile_script = str(ROOT / 'scripts/New-BackupProfile.ps1').replace("'", "''")
    command = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); & '" + profile_script + "'; if (!$?) { exit 1 }"
    prepared = subprocess.run([str(PWSH), '-NoLogo', '-NoProfile', '-Command', command], capture_output=True,
        timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
    bundle.require(prepared.returncode == 0, 'Profile generation failed')
    profile_path = bundle.plain_path(Path(prepared.stdout.decode('utf-8-sig').strip()))
    bundle.require(profile_path.parent == ROOT / '.local/backup-profiles', 'Unexpected profile directory')
    profile = bundle.read_json(profile_path)
    database = bundle.Database(profile)
    database.identity()
    configs = {name: bundle.sha(ROOT / '.local' / name) for name in bundle.CONFIGS}
    before = dict(tables=database.fingerprint(), media=bundle.tree(ROOT / '.local/media'), configs=configs,
        jar=bundle.sha(ROOT / 'backend/target/tourism-0.1.0.jar'))
    bundle.write_json(private / 'main-before-private.json', before)
    touched_main = True
    control('Stop-Project.ps1')
    control('Start-Database.ps1')
    bundle.stopped(8081)
    result = bundle.backup(profile, backup_path)
    manifest = bundle.verify(backup_path)
    check('current batch backup and verify completed', result['complete'] and len(manifest['tables']) == 27,
        dict(tables=len(manifest['tables']), mediaFiles=result['mediaFiles'], contacts=result['contacts']))
    check('backup carries the current exact database, media and four configs',
        manifest['tables'] == before['tables'] and bundle.tree(backup_path / 'media') == before['media'] and
        all(bundle.sha(backup_path / 'config-original' / name) == digest for name, digest in configs.items()))
    report['manifestSha256'] = bundle.sha(backup_path / 'manifest.json')
    report['payloadFiles'] = len(manifest['files'])
    report['bodyPassed'] = True
except Exception as error:
    report['failure'] = dict(type=type(error).__name__, code=bundle.reason(error))
    (private / 'diagnostic-private.txt').write_text(traceback.format_exc(), encoding='utf-8')
finally:
    if touched_main:
        try:
            control('Start-Project.ps1', ('-NoBrowser',))
            check('main backend and admin restored after backup', health() == dict(backend=200, admin=200))
        except Exception as error:
            report['restartFailure'] = dict(type=type(error).__name__, code=bundle.reason(error))
    if before is not None:
        try:
            after = dict(tables=database.fingerprint(), media=bundle.tree(ROOT / '.local/media'),
                configs={name: bundle.sha(ROOT / '.local' / name) for name in bundle.CONFIGS},
                jar=bundle.sha(ROOT / 'backend/target/tourism-0.1.0.jar'))
            bundle.write_json(private / 'main-after-private.json', after)
            check('main database media configs and stable JAR unchanged', before == after,
                dict(tables=len(after['tables']), mediaFiles=len(after['media']), configs=len(after['configs']), jarSha256=after['jar']))
        except Exception as error:
            report['preservationFailure'] = dict(type=type(error).__name__, code=bundle.reason(error))
    report['complete'] = bool(report.get('bodyPassed') and not any(report.get(k) for k in
        ('failure', 'restartFailure', 'preservationFailure')) and all(c['passed'] for c in report['checks']))
    report['finishedAt'] = dt.datetime.now().astimezone().isoformat()
    save()
    lock.close()
print(json.dumps(dict(complete=report['complete'], report=output.name, backup=backup_path.relative_to(ROOT).as_posix()), ensure_ascii=False), flush=True)
raise SystemExit(0 if report['complete'] else 1)

"""Reuse a user-trusted private test folder and invoke the official CLI.

The optional 2609250 compatibility fix renames only the lost AUTO argument in
the child process's memory. Vendor files, trust and service-port settings are
never written. All business credentials remain in private runtime files.
"""
import argparse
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
LOCAL = ROOT / '.local'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def private_path(path):
    path = path.absolute()
    if LOCAL.resolve() not in path.resolve().parents:
        raise RuntimeError('Only project-private test paths are accepted')
    for candidate in [path, *path.parents]:
        if candidate == LOCAL.parent:
            break
        if candidate.exists() and candidate.stat().st_file_attributes & 0x400:
            raise RuntimeError('Reparse points are not accepted')
    return path


def main(args):
    if not re.fullmatch(r'\d{8}T\d{6}\+0800-[a-z0-9]{8}', args.run_id):
        raise RuntimeError('Invalid run id')
    directory = private_path(LOCAL / ('resilience-' + args.run_id))
    config_path = directory / 'runtime-private.json'
    config = json.loads(config_path.read_text(encoding='utf-8'))
    if config['runId'] != args.run_id:
        raise RuntimeError('Runtime id mismatch')
    source = private_path(Path(config['projects']['TC31']['path']))
    target = private_path(Path(args.trusted_project))
    if source == target or source in target.parents or target in source.parents:
        raise RuntimeError('Source and trusted folder must be separate')
    if not (target / 'project.config.json').is_file():
        raise RuntimeError('Expected an existing user-trusted Mini Program folder')
    manifest_path = directory / 'gui-execution-manifest.json'
    if manifest_path.exists():
        raise RuntimeError('Refusing to replace existing GUI execution evidence')
    backup = directory / 'trusted-project-before'
    shutil.copytree(target, backup, ignore=shutil.ignore_patterns('project.private.config.json'))
    originals = config_path.read_bytes()
    (directory / 'runtime-before-gui-private.json').write_bytes(originals)
    hashes = {}
    files = sorted(source.rglob('*'), key=lambda p: (p.name == 'app.js', p.as_posix()))
    for file in files:
        private_path(file)
        if not file.is_file() or file.name == 'project.private.config.json':
            continue
        relative = file.relative_to(source)
        destination = private_path(target / relative)
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(file, destination)
        if sha(file) != sha(destination):
            raise RuntimeError('GUI source copy mismatch')
        hashes[relative.as_posix()] = sha(file)
    config['projects']['TC31']['preparedPath'] = str(source)
    config['projects']['TC31']['path'] = str(target)
    config_path.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding='utf-8')
    vendor = Path(args.cli_root) / 'resources/app.asar.unpacked/js/common/cli/index.js'
    executable = Path(args.cli_root) / '微信开发者工具.exe'
    before = sha(vendor)
    # Preserve the original module filename so the official CLI uses the same
    # already-authorized IDE profile. No profile contents are copied or read here.
    bootstrap = r'''const fs=require('fs'),Module=require('module'),path=require('path');
const e=process.argv[1],args=process.argv.slice(2),fix=args.shift()==='1';
let code=fs.readFileSync(e,'utf8');
if(fix){const old='await r.auto({port:e["auto-port"]';
if(code.split(old).length!==2)throw Error('Official CLI source mismatch');
code=code.replace(old,'await r.auto({autoPort:e["auto-port"]');}
process.argv=[process.execPath,'--ms-enable-electron-run-as-node',e,'--electron'].concat(args);
const cli=new Module(e,module);cli.filename=e;cli.paths=Module._nodeModulePaths(path.dirname(e));cli._compile(code,e);'''
    command = [str(executable), '-e', bootstrap, str(vendor),
               '1' if args.auto_port_compat else '0', 'auto', '--project', str(target),
               '--auto-port', '19449', '--port', str(args.ide_port), '--lang', 'zh']
    process = subprocess.run(command, env=dict(os.environ, ELECTRON_RUN_AS_NODE='1'),
                             capture_output=True, timeout=35, creationflags=subprocess.CREATE_NO_WINDOW)
    (directory / 'official-cli-private.log').write_bytes(process.stdout + process.stderr)
    deadline, ready = time.monotonic() + 20, False
    while time.monotonic() < deadline:
        with socket.socket() as connection:
            connection.settimeout(.5)
            ready = connection.connect_ex(('127.0.0.1', 19449)) == 0
        if ready:
            break
        time.sleep(.25)
    report = dict(runId=args.run_id, preparedProject=str(source), executionProject=str(target),
                  previousProjectBackup=str(backup), sourceFiles=hashes,
                  configBeforeSha256=hashlib.sha256(originals).hexdigest(),
                  officialCliExitCode=process.returncode, tcpListenerReady=ready,
                  vendorSha256=before, vendorUnchanged=sha(vendor) == before,
                  memoryOnlyAutoPortCompatibility=args.auto_port_compat,
                  note='TCP readiness only; native driver must verify compiled run id and actual behavior')
    with manifest_path.open('x', encoding='utf-8') as output:
        json.dump(report, output, ensure_ascii=False, indent=2)
    if process.returncode or not ready or not report['vendorUnchanged']:
        raise RuntimeError('Official CLI automation is not ready; private diagnostics preserved')
    print(json.dumps(dict(ready=True, runId=args.run_id, filesVerified=len(hashes), vendorUnchanged=True)))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run-id', required=True)
    parser.add_argument('--trusted-project', required=True)
    parser.add_argument('--cli-root', default='D:/Program Files/微信web开发者工具')
    parser.add_argument('--ide-port', type=int, default=27669)
    parser.add_argument('--auto-port-compat', action='store_true')
    main(parser.parse_args())

import datetime as dt,hashlib,json,subprocess,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8');root=Path.cwd();phase=sys.argv[1]
files=['miniprogram/pages/community/detail.js','miniprogram/utils/api.js','miniprogram/utils/community.js','miniprogram/utils/session.js','miniprogram/utils/behavior.js','tests/mini-community-detail-race.test.cjs','tests/package.json']
if phase=='修复前':
    directory=root/'验收记录/脚本快照/社区详情竞态_修复前_20261027';directory.mkdir(parents=True,exist_ok=True)
    for name in files[:-1]:(directory/Path(name).name).write_bytes((root/name).read_bytes())
command=['D:/Program Files/nodejs/node.exe','--test','tests/mini-community-detail-race.test.cjs']
if phase.startswith('最终全量'):
    scripts=json.loads((root/'tests/package.json').read_text())['scripts']['test'].split()[2:]
    command=['D:/Program Files/nodejs/node.exe','--test',*[str(Path('tests')/s) for s in scripts]]
    files+=['tests/'+s for s in scripts if 'tests/'+s not in files]
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
before={p:sha(root/p) for p in files};r=subprocess.run(command,cwd=root,capture_output=True)
report=dict(at=dt.datetime.now().astimezone().isoformat(),scope='VM production page/API/session/community/behavior, controlled transport/storage/lifecycle; not backend or WeChat identity acceptance',sourceFiles=before,command=command,exitCode=r.returncode,complete=r.returncode==0,sourceFilesUnchanged=before=={p:sha(root/p) for p in files},output=r.stdout.decode('utf-8')+r.stderr.decode('utf-8'))
p=root/'验收记录'/('M6_社区详情竞态_'+phase+'_20261027.json');assert not p.exists();p.write_bytes(json.dumps(report,ensure_ascii=False,indent=2).encode('utf-8'))
print(report['output']);print(json.dumps(dict(exitCode=r.returncode,complete=report['complete'],report=p.name),ensure_ascii=False));sys.exit(r.returncode)

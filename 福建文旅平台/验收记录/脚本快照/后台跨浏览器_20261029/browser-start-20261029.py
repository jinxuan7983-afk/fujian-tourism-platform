import datetime as dt,json,subprocess,sys,uuid
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'tests'));import t39_restore as h
run=dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z')+'-'+uuid.uuid4().hex[:8]
private=ROOT/'.local'/('browser-acceptance-'+run);private.mkdir()
for name in ['t37-runtime.json','t37-command.json']:
 p=ROOT/'.local'/name
 if p.exists():(private/('previous-'+name)).write_bytes(p.read_bytes())
(private/'main-before.json').write_bytes(json.dumps(h.main_state(),ensure_ascii=False,indent=2).encode())
active=dict(runId=run,privateDirectory=str(private))
(ROOT/'.local/browser-acceptance-active.json').write_bytes(json.dumps(active).encode())
(ROOT/'.local/t37-command.json').write_bytes(json.dumps(dict(id=uuid.uuid4().hex,action='start-backend')).encode())
print(json.dumps(dict(runId=run,starting=True)),flush=True)
r=subprocess.run([sys.executable,'-X','utf8',str(ROOT/'tests/t37_isolated.py')],cwd=ROOT)
print(json.dumps(dict(runId=run,runnerExit=r.returncode)),flush=True)
sys.exit(r.returncode)

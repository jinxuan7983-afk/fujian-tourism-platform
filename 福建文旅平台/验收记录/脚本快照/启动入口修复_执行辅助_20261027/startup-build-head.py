import json,os,subprocess,sys,hashlib
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8');root=Path.cwd();repo=root.parent;a=json.loads((root/'.local/startup-repair-active.json').read_text(encoding='utf-8'));private=Path(a['directory']);work=private/'head-build';work.mkdir(exist_ok=True)
prefix='福建文旅平台/backend/';paths=subprocess.check_output(['git','ls-tree','-r','--name-only','-z','HEAD','--',prefix],cwd=repo).decode('utf-8').rstrip('\0').split('\0')
for rel in paths:
    assert rel.startswith(prefix);p=work/'backend'/rel.removeprefix(prefix);assert p.resolve().is_relative_to(work.resolve());p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(subprocess.check_output(['git','show','HEAD:'+rel],cwd=repo))
env=os.environ.copy();env['JAVA_HOME']='D:/Program Files/Java/jdk-21.0.12';env['PATH']=env['JAVA_HOME']+'/bin'+os.pathsep+env.get('PATH','')
with (private/'head-build-private.log').open('wb') as log:
    p=subprocess.Popen(['D:/Program Files/IntelliJ IDEA 2026.1.4/plugins/maven/lib/maven3/bin/mvn.cmd','-B','-DskipTests','package'],cwd=work/'backend',env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
    try:code=p.wait(timeout=240)
    except subprocess.TimeoutExpired:p.kill();p.wait(timeout=10);raise
result=dict(exitCode=code,sourceCommit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=repo).decode().strip(),source='Git HEAD backend, author worktree changes excluded',jarPath=str(work/'backend/target/tourism-0.1.0.jar'))
if code==0:result['jarSha256']=hashlib.sha256(Path(result['jarPath']).read_bytes()).hexdigest()
(private/'head-build-result-private.json').write_bytes(json.dumps(result,ensure_ascii=False,indent=2).encode('utf-8'));print(json.dumps(result,ensure_ascii=False));sys.exit(code)

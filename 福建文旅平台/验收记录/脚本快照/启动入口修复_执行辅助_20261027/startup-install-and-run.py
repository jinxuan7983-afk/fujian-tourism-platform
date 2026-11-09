import json,os,shutil,subprocess,sys,socket,hashlib
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8');root=Path.cwd();active=json.loads((root/'.local/startup-repair-active.json').read_text(encoding='utf-8'));private=Path(active['directory']);build=json.loads((private/'head-build-result-private.json').read_text(encoding='utf-8'))
assert build['exitCode']==0
with socket.socket() as s:assert s.connect_ex(('127.0.0.1',8081))!=0
jar=root/'backend/target/tourism-0.1.0.jar';archive=private/'user-built-before.jar';assert not archive.exists();shutil.copy2(jar,archive);shutil.copy2(build['jarPath'],jar);assert hashlib.sha256(jar.read_bytes()).hexdigest()==build['jarSha256']
with (private/'bat-first-private.log').open('wb') as log:
    child=subprocess.Popen(['cmd.exe','/d','/c',str(root/'启动项目.bat'),'-NoBrowser'],cwd=private,env=dict(os.environ,FUJIAN_NO_PAUSE='1'),stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
    try:code=child.wait(timeout=150)
    except subprocess.TimeoutExpired:child.kill();child.wait(timeout=10);raise
result=dict(exitCode=code,jarSha256=build['jarSha256'],headSourceCommit=build['sourceCommit'],archivedUserBuildSha256=hashlib.sha256(archive.read_bytes()).hexdigest(),cwdDifferentFromProject=True)
(private/'bat-first-result-private.json').write_bytes(json.dumps(result,ensure_ascii=False,indent=2).encode('utf-8'));print(json.dumps(result));sys.exit(code)

import json,os,subprocess,sys,re,time,socket
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8');root=Path.cwd();local=root/'.local';a=json.loads((local/'startup-repair-active.json').read_text(encoding='utf-8'));private=Path(a['directory']);cfg=json.loads((local/'runtime.json').read_text(encoding='utf-8-sig'))
manifest=json.loads((local/'backup/actual-main-20261024T235951+0800-29e60c06/manifest.json').read_text(encoding='utf-8'));original=Path(manifest['source']['mysqlDataRoot']);assert (original/'mysql').is_dir() and len(list((original/'fujian_tourism').glob('*.ibd')))==27
ps='C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe';proc=json.loads(subprocess.check_output([ps,'-NoProfile','-Command',"Get-CimInstance Win32_Process -Filter 'ProcessId=11756' | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress"],encoding='utf-8'));assert proc['ProcessId']==11756 and Path(proc['ExecutablePath']).resolve()==(Path(cfg['mysqlHome'])/'bin/mysqld.exe').resolve()
cmd=proc['CommandLine'].replace('"','').lower();assert '--datadir='+str(cfg['mysqlDataRoot']).lower() in cmd and '--port=3307' in cmd and '--bind-address=127.0.0.1' in cmd
env=dict(os.environ,MYSQL_PWD='');options=['--no-defaults','--no-login-paths','--protocol=TCP','-h127.0.0.1','--port=3307','-uroot']
query="SELECT @@port,@@datadir; SELECT COUNT(*) FROM information_schema.schemata WHERE SCHEMA_NAME NOT IN ('mysql','sys','information_schema','performance_schema');"
r=subprocess.run([str(Path(cfg['mysqlHome'])/'bin/mysql.exe'),*options,'--batch','--raw','--skip-column-names','-e',query],env=env,capture_output=True,timeout=10,creationflags=subprocess.CREATE_NO_WINDOW);assert r.returncode==0;lines=r.stdout.decode('utf-8').splitlines();lines=[v for v in lines if v.strip()];values=lines[0].split('\t');assert values[0]=='3307' and values[1].replace('\\','/').rstrip('/').lower()==str(cfg['mysqlDataRoot']).replace('\\','/').rstrip('/').lower() and lines[1]=='0'
result=dict(emptyInstanceVerified=True,emptyInstancePid=11756,emptyInstanceDataRoot=cfg['mysqlDataRoot'],originalPhysicalRoot=str(original),originalSchemaFiles=27)
r=subprocess.run([str(Path(cfg['mysqlHome'])/'bin/mysqladmin.exe'),*options,'shutdown'],env=env,capture_output=True,timeout=25,creationflags=subprocess.CREATE_NO_WINDOW);assert r.returncode==0
for _ in range(100):
    with socket.socket() as p:free=p.connect_ex(('127.0.0.1',3307))!=0
    if free:break
    time.sleep(.1)
assert free
before=cfg.copy();cfg.update(mysqlDataRoot=str(original),mysqlRuntime=str(original.parent));assert {k for k in set(before)|set(cfg) if before.get(k)!=cfg.get(k)}=={'mysqlDataRoot','mysqlRuntime'}
(local/'runtime.json').write_bytes(json.dumps(cfg,ensure_ascii=False,indent=2).encode('utf-8'));result.update(emptyInstanceStoppedGracefully=True,onlyTwoPathFieldsChanged=True);(private/'location-repair-private.json').write_bytes(json.dumps(result,ensure_ascii=False,indent=2).encode('utf-8'));print(json.dumps(result,ensure_ascii=False))

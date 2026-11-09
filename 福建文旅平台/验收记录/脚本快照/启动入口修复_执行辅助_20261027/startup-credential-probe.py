import datetime as dt,json,os,subprocess,sys,hashlib
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8');root=Path.cwd();local=root/'.local';cfg=json.loads((local/'runtime.json').read_text(encoding='utf-8-sig'))
run=dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z');private=local/('startup-repair-'+run);private.mkdir();(private/'runtime-before-private.json').write_bytes((local/'runtime.json').read_bytes())
paths=[local/'runtime.json',local/'backup/actual-main-20261024T235951+0800-29e60c06/config-original/runtime.json',local/'backup/actual-main-20261024T162421+0800-ed2daa68/config-original/runtime.json',local/'backup/t36-release-20261021-163131/runtime.json',local/'backup/baseline-20261021-152940/runtime.json']
attempts=[];seen=set();successes=[]
for p in paths:
    if not p.is_file():continue
    c=json.loads(p.read_text(encoding='utf-8-sig'))
    if str(c.get('mysqlDataRoot','')).replace('\\','/').lower()!=str(cfg['mysqlDataRoot']).replace('\\','/').lower():continue
    for user,key in [('fujian_app','dbPassword'),('root','rootPassword')]:
        secret=c.get(key)
        if not secret or (user,secret) in seen:continue
        seen.add((user,secret));env=os.environ.copy();env['MYSQL_PWD']=secret
        query='SELECT @@port,@@datadir,@@pid_file,CURRENT_USER()'
        r=subprocess.run([str(Path(cfg['mysqlHome'])/'bin/mysql.exe'),'--no-defaults','--protocol=TCP','--connect-timeout=5','-h127.0.0.1','--port='+str(cfg['dbPort']),'-u'+user,'--batch','--raw','--skip-column-names','-e',query],env=env,capture_output=True,timeout=10,creationflags=subprocess.CREATE_NO_WINDOW)
        attempt=dict(source=p.relative_to(root).as_posix(),user=user,exitCode=r.returncode,accessDenied=b'Access denied' in r.stderr,currentConfigSame=secret==cfg.get(key))
        if r.returncode==0:
            values=r.stdout.decode('utf-8').strip().split('\t');attempt.update(portMatches=values[0]==str(cfg['dbPort']),dataRootMatches=values[1].replace('\\','/').rstrip('/').lower()==str(cfg['mysqlDataRoot']).replace('\\','/').rstrip('/').lower(),account=values[3]);successes.append(dict(source=str(p),user=user,key=key))
        attempts.append(attempt)
result=dict(runId=run,scope='read-only credentials from existing same-datadir config backups; no password guessing/reset',attempts=attempts,successfulCandidates=successes)
(private/'probe-private.json').write_bytes(json.dumps(result,ensure_ascii=False,indent=2).encode('utf-8'));(local/'startup-repair-active.json').write_bytes(json.dumps(dict(runId=run,directory=str(private)),ensure_ascii=False).encode('utf-8'))
print(json.dumps(dict(runId=run,attempts=attempts),ensure_ascii=False))

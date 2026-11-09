import json,os,subprocess,sys,hashlib
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8');root=Path.cwd();cfg=json.loads((root/'.local/runtime.json').read_text(encoding='utf-8-sig'));active=json.loads((root/'.local/startup-repair-active.json').read_text(encoding='utf-8'));private=Path(active['directory'])
sql="SELECT User,Host,plugin,LENGTH(authentication_string),account_locked FROM mysql.user WHERE User IN ('root','fujian_app'); SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='fujian_tourism';"
r=subprocess.run([str(Path(cfg['mysqlHome'])/'bin/mysql.exe'),'--no-defaults','--no-login-paths','--protocol=TCP','-h127.0.0.1','--port=3307','-uroot','--batch','--skip-column-names','-e',sql],env=dict(os.environ,MYSQL_PWD=''),capture_output=True,timeout=10,creationflags=subprocess.CREATE_NO_WINDOW);assert r.returncode==0
print(r.stdout.decode('utf-8'))
sys.path.insert(0,str(root/'scripts'));import backup_bundle as b
db=b.Database(dict(dbPort=3307,schema='fujian_tourism',mysqlHome=cfg['mysqlHome'],mysqlDataRoot=cfg['mysqlDataRoot'],dbUser='root',dbPassword=''));db.identity()
state=dict(tables=db.fingerprint(),configs={name:b.sha(root/'.local'/name) for name in b.CONFIGS},media=b.tree(root/'.local/media'))
(private/'main-before-private.json').write_bytes(json.dumps(state,ensure_ascii=False,indent=2).encode('utf-8'));print(json.dumps(dict(counts={k:len(v) for k,v in state.items()},actualEmptyRootAuthenticated=True,appAccountsMissing="fujian_app" not in r.stdout.decode('utf-8'))))

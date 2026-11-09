import json,os,subprocess,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8');root=Path.cwd();cfg=json.loads((root/'.local/runtime.json').read_text(encoding='utf-8-sig'))
query='SELECT @@port,@@datadir,@@pid_file,CURRENT_USER()'
r=subprocess.run([str(Path(cfg['mysqlHome'])/'bin/mysql.exe'),'--no-defaults','--no-login-paths','--protocol=TCP','-h127.0.0.1','--port=3307','-uroot','--batch','--skip-column-names','-e',query],env=dict(os.environ,MYSQL_PWD=''),capture_output=True,timeout=10,creationflags=subprocess.CREATE_NO_WINDOW);assert r.returncode==0;print(r.stdout.decode('utf-8'))
manifest=json.loads((root/'.local/backup/actual-main-20261024T235951+0800-29e60c06/manifest.json').read_text(encoding='utf-8'));source=Path(manifest['source']['mysqlDataRoot'])
print(json.dumps(dict(physicalSource=str(source),exists=source.exists(),schemaDirectory=(source/'fujian_tourism').is_dir(),schemaFiles=len(list((source/'fujian_tourism').glob('*'))),dataFiles=[dict(name=p.name,bytes=p.stat().st_size) for p in source.glob('ibdata*')]),ensure_ascii=False))

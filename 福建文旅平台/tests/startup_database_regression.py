"""Real owned-database launcher controls; never changes main accounts or schema."""
import datetime as dt,hashlib,json,os,secrets,shutil,socket,subprocess,sys,uuid
from pathlib import Path
import t39_restore as helper
sys.stdout.reconfigure(encoding='utf-8');ROOT=helper.ROOT;B=helper.bundle
RUN=dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z')+'-'+uuid.uuid4().hex[:6]
PRIVATE=ROOT/'.local'/('startup-database-test-'+RUN);PRIVATE.mkdir();PROJECT=PRIVATE/'project';(PROJECT/'scripts').mkdir(parents=True);(PROJECT/'.local').mkdir()
LOCAL=Path(os.environ['TEMP'])/'FujianStartupTest'/RUN;LOCAL.mkdir(parents=True);PS='C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe'
files=['scripts/Start-Database.ps1','scripts/Stop-Database.ps1','scripts/Database-Identity.ps1','scripts/Database-Location.ps1','tests/startup_database_regression.py','tests/startup_database_ownership.ps1']
REPORT=dict(runId=RUN,scope='fresh owned MySQL on random port and ASCII datadir; main read-only',complete=False,checks=[],sourceFiles={p:B.sha(ROOT/p) for p in files});OUTPUT=ROOT/'验收记录'/('M6_启动入口修复_隔离回归_'+RUN+'.json')
def save():OUTPUT.write_bytes(json.dumps(REPORT,ensure_ascii=False,indent=2).encode('utf-8'))
def check(name,ok):
    REPORT['checks'].append(dict(name=name,passed=bool(ok)));save()
    if not ok:raise RuntimeError(name)
def launch(name,label):
    env=dict(os.environ,LOCALAPPDATA=str(LOCAL));env.pop('MYSQL_PWD',None)
    r=subprocess.run([PS,'-NoProfile','-File',str(PROJECT/'scripts'/name)],cwd=PRIVATE,env=env,capture_output=True,timeout=100,creationflags=subprocess.CREATE_NO_WINDOW);(PRIVATE/(label+'-private.log')).write_bytes(r.stdout+r.stderr);REPORT.setdefault('exits',{})[label]=r.returncode;save();return r.returncode
def runtime():return json.loads((PROJECT/'.local/runtime.json').read_text(encoding='utf-8-sig'))
def put(value):(PROJECT/'.local/runtime.json').write_bytes(json.dumps(value,ensure_ascii=False,indent=2).encode('utf-8'))
def connected(secret,user='fujian_app'):
    r=subprocess.run([str(Path(cfg['mysqlHome'])/'bin/mysql.exe'),'--no-defaults','--no-login-paths','--protocol=TCP','-h127.0.0.1','--port='+str(port),'-u'+user,'--batch','--raw','--skip-column-names','--database=fujian_tourism','-e','SELECT @@port,@@datadir,@@pid_file'],env=dict(os.environ,MYSQL_PWD=secret),capture_output=True,timeout=10,creationflags=subprocess.CREATE_NO_WINDOW);return r.returncode==0
def account_digest():
    r=subprocess.run([str(Path(cfg['mysqlHome'])/'bin/mysql.exe'),'--no-defaults','--no-login-paths','--protocol=TCP','-h127.0.0.1','--port='+str(port),'-uroot','--batch','--raw','--skip-column-names','-e','SELECT User,Host,authentication_string,account_locked FROM mysql.user ORDER BY User,Host'],env=dict(os.environ,MYSQL_PWD=cfg['rootPassword']),capture_output=True,timeout=10,creationflags=subprocess.CREATE_NO_WINDOW);assert r.returncode==0;return hashlib.sha256(r.stdout).hexdigest()
before=helper.main_state();main_config_before=B.sha(ROOT/'.local/runtime.json');cfg=None;started=False
try:
    ownership=subprocess.run([PS,'-NoProfile','-File',str(ROOT/'tests/startup_database_ownership.ps1')],capture_output=True,timeout=20,creationflags=subprocess.CREATE_NO_WINDOW)
    (PRIVATE/'ownership-private.log').write_bytes(ownership.stdout+ownership.stderr)
    REPORT['ownershipCases']=json.loads(ownership.stdout.decode('utf-8'))
    check('初始化账号前十三种归属和认证故障注入均符合预期',ownership.returncode==0 and len(REPORT['ownershipCases'])==13 and all(x['passed'] for x in REPORT['ownershipCases']))
    for rel in files[:4]:shutil.copy2(ROOT/rel,PROJECT/rel)
    with socket.socket() as p:p.bind(('127.0.0.1',0));port=p.getsockname()[1]
    check('独立端口避开3306和3307',port not in (3306,3307))
    cfg=dict(dbPort=port,dbPassword=secrets.token_hex(24),rootPassword=secrets.token_hex(24),mediaSecret=secrets.token_hex(32),adminUser='admin',adminPassword=secrets.token_hex(24),mysqlHome='D:/Program Files/MySQL/MySQL Server 26.7');put(cfg)
    path_hash=hashlib.sha256(str(PROJECT).encode('utf-8')).hexdigest()[:12];legacy=LOCAL/'FujianTourismDev'/path_hash/'database-ready';legacy.parent.mkdir(parents=True);legacy.write_text('stale marker from another data directory',encoding='ascii')
    check('旧全局marker不跳过新实例账号初始化',launch('Start-Database.ps1','fresh-with-stale-marker')==0);started=True;cfg=runtime()
    check('应用和root使用本轮配置正常连接',connected(cfg['dbPassword']) and connected(cfg['rootPassword'],'root'))
    marker=Path(cfg['mysqlDataRoot'])/'.fujian-database-ready';check('标记绑定本轮datadir',marker.is_file() and legacy.is_file())
    auth_before=account_digest();original=dict(cfg);put(dict(cfg,dbPassword=secrets.token_hex(24)))
    check('相同PID但错密码也拒绝复用',launch('Start-Database.ps1','same-pid-wrong-password')!=0)
    check('错误密码未修改既有账号或停止实例',connected(original['dbPassword']) and account_digest()==auth_before);put(original)
    marker.unlink();check('已初始化实例缺新marker仍正确复用',launch('Start-Database.ps1','existing-without-marker')==0)
    check('补marker不修改任何账号',marker.is_file() and account_digest()==auth_before)
    wrong=Path(cfg['mysqlDataRoot']).parent/'different-datadir';wrong.mkdir();put(dict(original,mysqlDataRoot=str(wrong)))
    check('同PID不同datadir拒绝启动复用',launch('Start-Database.ps1','same-pid-wrong-datadir')!=0)
    check('不同datadir不能停止既有实例',launch('Stop-Database.ps1','stop-wrong-datadir')!=0 and connected(original['dbPassword']))
    put(original);check('正确实例正常停止',launch('Stop-Database.ps1','stop-owned')==0);started=False
    with socket.socket() as p:check('本轮测试端口释放',p.connect_ex(('127.0.0.1',port))!=0)
    check('端口根路径防护拒绝相似前缀和未安装包目录',subprocess.run([PS,'-NoProfile','-Command',". '"+str(PROJECT/'scripts/Database-Location.ps1').replace("'","''")+"'; $denied=0; foreach($p in @('C:/Windows/outside','"+str(LOCAL/'Packages/OpenAI.Codex_uninstalled/LocalCache/Local/FujianTourismDev'/path_hash/'data').replace("'","''")+"')) { try { Resolve-ProjectDatabaseLocation -ProjectRoot '"+str(PROJECT).replace("'","''")+"' -ConfiguredDataRoot $p -LocalApplicationData '"+str(LOCAL).replace("'","''")+"' | Out-Null } catch { $denied++ } }; if($denied-ne 2){exit 1}"],capture_output=True,timeout=20,creationflags=subprocess.CREATE_NO_WINDOW).returncode==0)
    REPORT['complete']=True
except Exception as error:REPORT.update(complete=False,failureType=type(error).__name__,failure=str(error)[:180])
finally:
    if started and cfg:
        try:put(cfg);REPORT['failureCleanupExitCode']=launch('Stop-Database.ps1','failure-stop-owned')
        except Exception as error:REPORT['failureCleanupError']=type(error).__name__
    try:
        after=helper.main_state();B.write_json(PRIVATE/'main-before-private.json',before);B.write_json(PRIVATE/'main-after-private.json',after);check('主库配置和完整媒体保持',before==after and main_config_before==B.sha(ROOT/'.local/runtime.json'))
    except Exception as error:REPORT.update(complete=False,mainProtectionError=type(error).__name__)
    REPORT['sourceFilesUnchanged']=all(B.sha(ROOT/p)==h for p,h in REPORT['sourceFiles'].items());REPORT['complete']=REPORT['complete'] and REPORT['sourceFilesUnchanged'];save();print(json.dumps(dict(runId=RUN,complete=REPORT['complete'],checks=len(REPORT['checks']),failure=REPORT.get('failure')),ensure_ascii=False))
sys.exit(0 if REPORT['complete'] else 1)

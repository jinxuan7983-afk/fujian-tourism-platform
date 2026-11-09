"""Real cmd/BAT lifecycle of the repaired local project, preserving business state."""
import ctypes,datetime as dt,hashlib,http.client,json,os,subprocess,sys,zipfile,uuid
from pathlib import Path
import t39_restore as helper
sys.stdout.reconfigure(encoding='utf-8');ROOT=helper.ROOT;B=helper.bundle
active=json.loads((ROOT/'.local/startup-repair-active.json').read_text(encoding='utf-8'));BASE=Path(active['directory']);RUN=active['runId']+'-'+uuid.uuid4().hex[:6];PRIVATE=BASE/('bat-lifecycle-'+RUN);PRIVATE.mkdir();OUTPUT=ROOT/'验收记录'/('M6_启动入口修复_BAT实测_'+RUN+'.json')
PS='C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe'
files=['启动项目.bat','停止项目.bat','scripts/Start-Project.ps1','scripts/Start-Database.ps1','scripts/Stop-Project.ps1','scripts/Stop-Database.ps1','scripts/Database-Identity.ps1','scripts/Database-Location.ps1','scripts/Project-Common.ps1','tests/startup_bat_regression.py']
REPORT=dict(runId=RUN,at=dt.datetime.now().astimezone().isoformat(),scope='actual cmd/BAT, -NoBrowser and FUJIAN_NO_PAUSE=1; not a physical mouse double click',complete=False,checks=[],sourceFiles={p:B.sha(ROOT/p) for p in files})
def save():OUTPUT.write_bytes(json.dumps(REPORT,ensure_ascii=False,indent=2).encode('utf-8'))
def check(name,ok,evidence=None):
    REPORT['checks'].append(dict(name=name,passed=bool(ok),evidence=evidence));save()
    if not ok:raise RuntimeError(name)
def listeners():
    command="@(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in 3306,3307,8081,5173 } | Select-Object LocalAddress,LocalPort,OwningProcess) | ConvertTo-Json -Compress"
    value=json.loads(subprocess.check_output([PS,'-NoProfile','-Command',command],encoding='utf-8'));return value if isinstance(value,list) else [value] if value else []
def package_identity(pid):
    kernel=ctypes.WinDLL('kernel32',use_last_error=True);kernel.OpenProcess.argtypes=[ctypes.c_uint32,ctypes.c_int,ctypes.c_uint32];kernel.OpenProcess.restype=ctypes.c_void_p;kernel.CloseHandle.argtypes=[ctypes.c_void_p];kernel.GetPackageFamilyName.argtypes=[ctypes.c_void_p,ctypes.POINTER(ctypes.c_uint32),ctypes.c_wchar_p]
    handle=kernel.OpenProcess(0x1000,False,pid)
    if not handle:return dict(observed=False)
    try:
        size=ctypes.c_uint32();code=kernel.GetPackageFamilyName(handle,ctypes.byref(size),None)
        if code==15700:return dict(observed=True,packaged=False)
        if code==122:
            value=ctypes.create_unicode_buffer(size.value);code=kernel.GetPackageFamilyName(handle,ctypes.byref(size),value)
            return dict(observed=code==0,packaged=True,family=value.value if code==0 else None)
        return dict(observed=False,resultCode=code)
    finally:kernel.CloseHandle(handle)
def launch(file,label):
    args=['cmd.exe','/d','/c',str(ROOT/file)]+(['-NoBrowser'] if file=='启动项目.bat' else [])
    with (PRIVATE/(label+'-private.log')).open('wb') as log:
        child=subprocess.Popen(args,cwd=PRIVATE,env=dict(os.environ,FUJIAN_NO_PAUSE='1'),stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
        context=package_identity(child.pid)
        try:code=child.wait(timeout=150)
        except subprocess.TimeoutExpired:child.kill();child.wait(timeout=10);raise
    REPORT.setdefault('executions',[]).append(dict(label=label,exitCode=code,cmdIdentity=context));save();return code
def health():
    values={}
    for port,path in [(8081,'/actuator/health'),(5173,'/')]:
        c=http.client.HTTPConnection('127.0.0.1',port,timeout=10);c.request('GET',path);r=c.getresponse();values[str(port)]=r.status;r.read();c.close()
    return values
before=helper.main_state();B.write_json(PRIVATE/'bat-main-before-private.json',before);before_listen=listeners();jar=ROOT/'backend/target/tourism-0.1.0.jar';jar_sha=B.sha(jar);stat=jar.stat();buildlog=ROOT/'.local/logs/backend-build.log';build_before=B.sha(buildlog) if buildlog.exists() else None
try:
    first=json.loads((BASE/'bat-first-result-private.json').read_text(encoding='utf-8'));check('首次修复后实际BAT启动exit0',first['exitCode']==0 and jar_sha==first['jarSha256'])
    check('运行包来自已验收Git源码并排除作者开发改动',first['headSourceCommit']=='f3999d1daf40f3e9f6dec429871f9d665b91baf0')
    baseline=ROOT/'.local/note-author-backend-20261027T111538+0800-bedc8e1c/source/backend/target/classes'
    with zipfile.ZipFile(jar) as z:
        actual={n.removeprefix('BOOT-INF/classes/'):hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith('BOOT-INF/classes/') and n.endswith('.class')}
    expected={p.relative_to(baseline).as_posix():B.sha(p) for p in baseline.rglob('*.class')};check('90个生产class与作者修改前编译结果一致',len(actual)==90 and actual==expected);REPORT['mainClassHashes']=actual
    # Exercise source-newer-than-JAR without changing source bytes or JAR contents.
    os.utime(jar,ns=(stat.st_atime_ns,stat.st_mtime_ns-7*86400*1000000000))
    try:check('源码较新时重复启动BAT仍exit0',launch('启动项目.bat','repeat-source-newer')==0)
    finally:os.utime(jar,ns=(stat.st_atime_ns,stat.st_mtime_ns))
    after_repeat=listeners();own=lambda rows:{r['LocalPort']:r['OwningProcess'] for r in rows if r['LocalPort'] in (8081,5173,3307)}
    check('重复启动复用同一组本项目进程',own(before_listen)==own(after_repeat))
    text=(PRIVATE/'repeat-source-newer-private.log').read_text(encoding='utf-8',errors='replace');check('源码更新仅提示而不自动构建',('源码更新' in text) and B.sha(jar)==jar_sha and (B.sha(buildlog) if buildlog.exists() else None)==build_before)
    check('重复启动后三端本机回环且HTTP健康',health()=={'8081':200,'5173':200} and all(r['LocalAddress']=='127.0.0.1' for r in after_repeat if r['LocalPort'] in (8081,5173,3307)))
    check('停止BAT实际exit0',launch('停止项目.bat','stop-main')==0)
    stopped=listeners();check('本项目三端停止且系统3306保留',not own(stopped) and [r for r in stopped if r['LocalPort']==3306]==[r for r in before_listen if r['LocalPort']==3306])
    check('冷启动BAT实际exit0',launch('启动项目.bat','restart-main')==0)
    restarted=listeners();check('冷启动后三端回环并HTTP健康',set(own(restarted))=={3307,8081,5173} and all(r['LocalAddress']=='127.0.0.1' for r in restarted if r['LocalPort'] in (3307,8081,5173)) and health()=={'8081':200,'5173':200})
    check('实际BAT命令进程为普通非打包桌面上下文',all(r['cmdIdentity'].get('observed') and not r['cmdIdentity'].get('packaged') for r in REPORT['executions']))
    after=helper.main_state();B.write_json(PRIVATE/'bat-main-after-private.json',after);check('停启全过程主27表四配置106媒体保持',before==after and len(after['tables'])==27 and len(after['media'])==106)
    check('运行JAR保持且未发布作者未完成代码',B.sha(jar)==jar_sha)
    cfg=B.read_json(ROOT/'.local/runtime.json');check('配置已固定原物理数据库路径', 'Packages' in Path(cfg['mysqlDataRoot']).parts and Path(cfg['mysqlRuntime'])==Path(cfg['mysqlDataRoot']).parent and (Path(cfg['mysqlDataRoot'])/'.fujian-database-ready').is_file())
    original=B.read_json(PRIVATE/'runtime-before-private.json');check('原运行配置仅两个路径字段改变',{k for k in set(original)|set(cfg) if original.get(k)!=cfg.get(k)}=={'mysqlDataRoot','mysqlRuntime'})
    REPORT.update(complete=True,mainCounts={k:len(v) for k,v in after.items()},jarSha256=jar_sha,health=health(),finalListeners=restarted)
except Exception as error:REPORT.update(complete=False,failureType=type(error).__name__,failure=str(error)[:200])
finally:
    REPORT['sourceFilesUnchanged']=all(B.sha(ROOT/p)==h for p,h in REPORT['sourceFiles'].items());REPORT['complete']=REPORT['complete'] and REPORT['sourceFilesUnchanged'];REPORT['finishedAt']=dt.datetime.now().astimezone().isoformat();save();print(json.dumps(dict(complete=REPORT['complete'],checks=len(REPORT['checks']),failure=REPORT.get('failure'),report=OUTPUT.name),ensure_ascii=False))
sys.exit(0 if REPORT['complete'] else 1)

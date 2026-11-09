import datetime as dt,hashlib,json,os,subprocess,sys,uuid
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8')
root=Path.cwd();sys.path.insert(0,str(root/'tests'));import t39_restore as helper
run=dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z')+'-'+uuid.uuid4().hex[:8]
private=root/'.local'/('profile-race-'+run);private.mkdir()
before=helper.main_state();(private/'main-before-private.json').write_text(json.dumps(before,ensure_ascii=False,indent=2),encoding='utf-8')
env=os.environ.copy();env['PROFILE_RACE_RUN']=run;env.pop('WECHAT_APP_SECRET',None)
timed_out=False;child=None;owned_close_exit=None;launch_error=None
try:
    with (private/'native-private.log').open('wb') as stream:
        child=subprocess.Popen(['D:/Program Files/nodejs/node.exe','tests/profile_session_race.cjs'],cwd=root,env=env,stdout=stream,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
        try:child.wait(timeout=240)
        except subprocess.TimeoutExpired:
            timed_out=True;child.kill();child.wait(timeout=10)
except Exception as error:launch_error=type(error).__name__
finally:
    if child is not None and child.poll() is None:child.kill();child.wait(timeout=10)
    if timed_out:
        project=(private/'miniprogram').resolve()
        try:
            assert project.is_relative_to(private.resolve()) and json.loads((project/'project.config.json').read_text(encoding='utf-8'))['projectname']=='profile-race-'+run
            ps='C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe'
            command="& 'D:/Program Files/微信web开发者工具/cli.bat' close --project '"+str(project).replace("'","''")+"'"
            owned_close_exit=subprocess.run([ps,'-NoProfile','-Command',command],cwd=root,capture_output=True,timeout=30,creationflags=subprocess.CREATE_NO_WINDOW).returncode
        except Exception as error:owned_close_exit=type(error).__name__
after=helper.main_state();(private/'main-after-private.json').write_text(json.dumps(after,ensure_ascii=False,indent=2),encoding='utf-8')
p=root/'验收记录'/('M6_个人资料会话_原生受控_'+run+'.json');report=json.loads(p.read_text(encoding='utf-8')) if p.exists() else dict(complete=False)
receipt=dict(runId=run,scope='read-only main fingerprint and actually observed native child exit',mainUnchanged=before==after,mainCounts={k:len(v) for k,v in after.items()},nativeExitCode=child.returncode if child else None,nativeComplete=report['complete'],nativeTimedOut=timed_out,launchError=launch_error,timeoutOwnedProjectCloseExit=owned_close_exit,nativeReportSha256=hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else None)
(root/'验收记录'/('M6_个人资料会话_主环境核对_'+run+'.json')).write_text(json.dumps(receipt,ensure_ascii=False,indent=2),encoding='utf-8')
(root/'.local/profile-race-active.json').write_text(json.dumps(dict(runId=run,directory=str(private),receipt=receipt),ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(receipt,ensure_ascii=False));sys.exit(0 if before==after and child and child.returncode==0 and report['complete'] and not timed_out and not launch_error else 1)

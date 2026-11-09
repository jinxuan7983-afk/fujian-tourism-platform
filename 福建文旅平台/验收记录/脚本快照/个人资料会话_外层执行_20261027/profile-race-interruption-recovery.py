import hashlib,json,subprocess,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8')
root=Path.cwd();sys.path.insert(0,str(root/'tests'));import t39_restore as helper
run='20261027T092321+0800-3b688b87';private=root/'.local'/('profile-race-'+run)
report_path=root/'验收记录'/('M6_个人资料会话_原生受控_'+run+'.json')
report=json.loads(report_path.read_text(encoding='utf-8'));assert report.get('finishedAt') and not report['complete']
project=(private/'miniprogram').resolve();assert project.is_relative_to(private.resolve())
assert json.loads((project/'project.config.json').read_text(encoding='utf-8'))['projectname']=='profile-race-'+run
ps='C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe'
close=subprocess.run([ps,'-NoProfile','-Command',"& 'D:/Program Files/微信web开发者工具/cli.bat' close --project '"+str(project).replace("'","''")+"'"],capture_output=True,timeout=30,creationflags=subprocess.CREATE_NO_WINDOW)
(private/'recovery-close-private.log').write_bytes(close.stdout+close.stderr)
before=json.loads((private/'main-before-private.json').read_text(encoding='utf-8'));after=helper.main_state()
(private/'main-after-private.json').write_text(json.dumps(after,ensure_ascii=False,indent=2),encoding='utf-8')
receipt=dict(runId=run,scope='Recovered after missing exec handle and confirmed absent driver processes; no child exit code was observed',mainUnchanged=before==after,mainCounts={k:len(v) for k,v in after.items()},nativeExitCode=None,nativeComplete=report['complete'],nativeTimedOut=None,launchError=None,outerObservationInterrupted=True,recoveryOwnedProjectCloseExit=close.returncode,nativeReportSha256=hashlib.sha256(report_path.read_bytes()).hexdigest())
(root/'验收记录'/('M6_个人资料会话_主环境核对_'+run+'.json')).write_text(json.dumps(receipt,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(receipt,ensure_ascii=False))
assert before==after

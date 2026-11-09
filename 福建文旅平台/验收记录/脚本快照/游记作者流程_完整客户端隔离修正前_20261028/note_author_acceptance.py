"""Capture actual client/native exits and compare main environment without fixture writes."""
import datetime as dt,json,os,subprocess,sys,uuid
from pathlib import Path
import t39_restore as helper
sys.stdout.reconfigure(encoding='utf-8');ROOT=helper.ROOT;B=helper.bundle;MODE=sys.argv[1]
RUN=dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z')+'-'+uuid.uuid4().hex[:8]
PRIVATE=ROOT/'.local'/('note-author-'+MODE+'-'+RUN);PRIVATE.mkdir()
OUTPUT=ROOT/'验收记录'/('M6_游记作者流程_'+MODE+'_'+RUN+'.json')
suite=json.loads((ROOT/'tests/package.json').read_text())['scripts']['test'].split()[2:]
inputs=[Path(__file__),ROOT/'tests/package.json',ROOT/'tests/t39_restore.py',ROOT/'scripts/backup_bundle.py',*[(ROOT/'tests'/p) for p in suite],*[(ROOT/'miniprogram'/p) for p in ['app.js','app.json','project.config.json']]]
inputs += [p for p in (ROOT/'miniprogram/utils').glob('*.js')]
inputs += [p for p in (ROOT/'miniprogram/pages').rglob('*') if p.is_file() and p.suffix in ('.js','.json','.wxml','.wxss')]
if MODE=='native':inputs += [ROOT/'tests/note_author_native.cjs',ROOT/'tests/tc04_real_login.cjs']
REPORT=dict(runId=RUN,at=dt.datetime.now().astimezone().isoformat(),mode=MODE,complete=False,sourceFiles={p.relative_to(ROOT).as_posix():B.sha(p) for p in inputs},checks=[])
def save():OUTPUT.write_bytes(json.dumps(REPORT,ensure_ascii=False,indent=2).encode('utf-8'))
def check(name,ok):
 REPORT['checks'].append(dict(name=name,passed=bool(ok)));save()
 if not ok:raise RuntimeError(name)
before=None
try:
 before=helper.main_state();B.write_json(PRIVATE/'main-before-private.json',before);jar_before=B.sha(ROOT/'backend/target/tourism-0.1.0.jar')
 node='D:/Program Files/nodejs/node.exe'
 args=[node,'--test-isolation=none','--test-timeout=10000','--test-reporter=tap','--test',*suite] if MODE=='client' else [node,'note_author_native.cjs']
 log=PRIVATE/'stdout-private.txt'
 with log.open('wb') as stream:
  child=subprocess.Popen(args,cwd=ROOT/'tests',stdout=stream,stderr=subprocess.STDOUT,env=dict(os.environ,NOTE_AUTHOR_RUN=RUN),creationflags=subprocess.CREATE_NO_WINDOW)
  try:code=child.wait(timeout=150 if MODE=='client' else 420)
  except subprocess.TimeoutExpired:child.kill();child.wait(timeout=10);raise RuntimeError('Bounded acceptance timeout')
 REPORT['exitCode']=code;REPORT['stdoutSha256']=B.sha(log);save()
 if MODE=='client':
  text=log.read_text(encoding='utf-8',errors='replace');import re
  REPORT['totals']={key:int(re.search(r'^# '+key+r' (\d+)$',text,re.M)[1]) for key in ['tests','pass','fail','cancelled','skipped']}
  public=ROOT/'验收记录'/('M6_游记作者流程_完整客户端_'+RUN+'.txt');public.write_bytes(log.read_bytes());REPORT['stdoutFile']=public.name
  check('完整客户端退出0且全部用例通过无跳过',code==0 and REPORT['totals']['tests']==REPORT['totals']['pass'] and REPORT['totals']['fail']==REPORT['totals']['cancelled']==REPORT['totals']['skipped']==0)
 else:
  native=ROOT/'验收记录'/('M6_游记作者流程_原生受控_'+RUN+'.json');REPORT['nativeFile']=native.name;REPORT['nativeSha256']=B.sha(native);n=json.loads(native.read_text(encoding='utf-8'))
  check('原生受控独立进程退出0及报告完成',code==0 and n['complete'] and n['sourceFilesUnchanged'] and n.get('ownedWindowClosed') and n.get('httpServerStopped'))
 REPORT['complete']=True
except Exception as error:REPORT.update(complete=False,failureType=type(error).__name__,failure=str(error)[:160] if isinstance(error,RuntimeError) else 'Private diagnostics retained')
finally:
 try:
  after=helper.main_state();B.write_json(PRIVATE/'main-after-private.json',after)
  check('主27表四配置106媒体保持',before==after and len(after['tables'])==27 and len(after['configs'])==4 and len(after['media'])==106)
  check('原运行包保持',B.sha(ROOT/'backend/target/tourism-0.1.0.jar')==jar_before)
 except Exception as error:REPORT.update(complete=False,protectionFailure=type(error).__name__)
 REPORT['sourceFilesUnchanged']=all(B.sha(ROOT/p)==h for p,h in REPORT['sourceFiles'].items());REPORT['complete']=REPORT['complete'] and REPORT['sourceFilesUnchanged'] and all(c['passed'] for c in REPORT['checks']);REPORT['finishedAt']=dt.datetime.now().astimezone().isoformat();save()
 print(json.dumps(dict(runId=RUN,complete=REPORT['complete'],exitCode=REPORT.get('exitCode'),totals=REPORT.get('totals'),failure=REPORT.get('failure')),ensure_ascii=False))
sys.exit(0 if REPORT['complete'] else 1)

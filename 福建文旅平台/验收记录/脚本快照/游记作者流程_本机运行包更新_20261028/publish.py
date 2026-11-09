import sys,json,datetime as dt,subprocess,shutil,http.client,zipfile,hashlib
from pathlib import Path
sys.path.insert(0,str(Path('C:/毕业设计/福建文旅平台/tests')));import t39_restore as h
sys.stdout.reconfigure(encoding='utf-8');ROOT=h.ROOT;B=h.bundle
RUN=dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z');PRIVATE=ROOT/'.local'/('note-author-publish-'+RUN);PRIVATE.mkdir()
OUTPUT=ROOT/'验收记录'/('M6_游记作者流程_本机运行包更新_'+RUN+'.json');REPORT=dict(runId=RUN,complete=False,checks=[],runnerSha256=B.sha(__file__))
def save():OUTPUT.write_bytes(json.dumps(REPORT,ensure_ascii=False,indent=2).encode('utf-8'))
def check(name,ok,evidence=None):
 REPORT['checks'].append(dict(name=name,passed=bool(ok),evidence=evidence));save()
 if not ok:raise RuntimeError(name)
PS='C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe'
def listeners():return json.loads(subprocess.check_output([PS,'-NoProfile','-Command',"@(Get-NetTCPConnection -State Listen | Where-Object {$_.LocalPort -in 3306,3307,8081,5173} | Select-Object LocalAddress,LocalPort,OwningProcess) | ConvertTo-Json -Compress"],encoding='utf-8'))
def health():
 out={}
 for port,p in [(8081,'/actuator/health'),(5173,'/')]:
  c=http.client.HTTPConnection('127.0.0.1',port,timeout=10);c.request('GET',p);r=c.getresponse();out[str(port)]=r.status;r.read();c.close()
 return out
try:
 before=h.main_state();B.write_json(PRIVATE/'main-before-private.json',before);previous=listeners();main=ROOT/'backend/target/tourism-0.1.0.jar'
 check('本轮更新前后端和后台均未运行',all(p['LocalPort'] not in (8081,5173) for p in previous))
 report=ROOT/'验收记录/M6_游记作者流程_后端_完整复测_20261027T170759+0800-3c639c13.json';r=B.read_json(report)
 check('后端完整255及106接口和44检查证明完成',r['complete'] and r['junit']['totals']==dict(tests=255,failures=0,errors=0,skipped=0) and r['contractMatrix']['complete'] and r['contractMatrix']['endpoints']==106 and len(r['checks'])==44 and all(x['passed'] for x in r['checks']))
 check('当前全部后端及执行辅助仍与完整验收输入相同',all(B.sha(ROOT/p)==v for p,v in r['sourceFiles'].items()))
 private_build=ROOT/'.local/note-author-backend-20261027T170759+0800-3c639c13/source/backend';jar=private_build/'target/tourism-0.1.0.jar'
 check('仅安装255测试后的同一构建包',r['packageExitCode']==0 and B.sha(jar)==r['newJarSha256'])
 with zipfile.ZipFile(jar) as z:actual={n.removeprefix('BOOT-INF/classes/'):hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith('BOOT-INF/classes/') and n.endswith('.class')}
 expected={p.relative_to(private_build/'target/classes').as_posix():B.sha(p) for p in (private_build/'target/classes').rglob('*.class')}
 check('全部生产class逐字节匹配通过测试的私有构建',bool(actual) and actual==expected,dict(classes=len(actual)));REPORT['productionClassHashes']=actual
 old=B.sha(main);shutil.copy2(main,PRIVATE/'previous.jar');check('上一稳定运行包原件已归档',old==B.sha(PRIVATE/'previous.jar')=='6efefa2a3ff0402ee2cbc779a02662ebfb4d2d71a98fdbbc8937389bb98e0428')
 shutil.copy2(jar,main);REPORT.update(previousJarSha256=old,newJarSha256=B.sha(main),backendEvidenceFile=report.name,backendEvidenceSha256=B.sha(report));save()
 with (PRIVATE/'start-project-private.log').open('wb') as stream:result=subprocess.run(['cmd.exe','/d','/c',str(ROOT/'启动项目.bat'),'-NoBrowser'],cwd=PRIVATE,env={**__import__('os').environ,'FUJIAN_NO_PAUSE':'1'},stdout=stream,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW,timeout=150)
 REPORT['startupExitCode']=result.returncode;check('实际BAT使用新运行包启动成功',result.returncode==0 and B.sha(main)==r['newJarSha256'])
 statuses=health();check('本机后端和后台健康均200',statuses=={'8081':200,'5173':200},statuses)
 after=h.main_state();B.write_json(PRIVATE/'main-after-private.json',after);check('运行包更新及启动未改变主27表四配置106媒体',before==after)
 current=listeners();check('三端回环且系统3306保持',all(p['LocalAddress']=='127.0.0.1' for p in current if p['LocalPort'] in (3307,8081,5173)) and {p['LocalPort'] for p in current}>={3307,8081,5173} and [p for p in current if p['LocalPort']==3306]==[p for p in previous if p['LocalPort']==3306]);REPORT['listeners']=current
 REPORT['complete']=True
except Exception as e:REPORT.update(complete=False,failureType=type(e).__name__,failure=str(e)[:160] if isinstance(e,RuntimeError) else 'Private diagnostics retained')
finally:
 REPORT['finishedAt']=dt.datetime.now().astimezone().isoformat();save();(ROOT/'.local/note-author-publish-active.json').write_bytes(json.dumps(dict(runId=RUN,directory=str(PRIVATE),report=str(OUTPUT))).encode());print(json.dumps(dict(runId=RUN,complete=REPORT['complete'],checks=len(REPORT['checks']),failure=REPORT.get('failure')),ensure_ascii=False))
sys.exit(0 if REPORT['complete'] else 1)

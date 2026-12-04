"""Author-state regression: private source build and owned MySQL, no main test writes."""
import base64,datetime as dt,hashlib,json,os,shutil,socket,subprocess,sys,time,uuid,xml.etree.ElementTree as ET
from pathlib import Path
import t39_restore as helper
import demo_environment as demo
sys.stdout.reconfigure(encoding='utf-8')
ROOT=helper.ROOT;B=helper.bundle;PHASE=sys.argv[1]
RUN=dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z')+'-'+uuid.uuid4().hex[:8]
PRIVATE=ROOT/'.local'/('note-author-backend-'+RUN);RUNTIME=Path(os.environ['TEMP'])/'FujianTourismDev'/('note-author-'+RUN)
OUTPUT=ROOT/'验收记录'/('M6_游记作者流程_后端_'+PHASE+'_'+RUN+'.json')
MAIN_JAR=ROOT/'backend/target/tourism-0.1.0.jar';PRIVATE.mkdir();RUNTIME.mkdir(parents=True)
DESIGN=ROOT.parent/'开发文档/05_接口设计文档.md'
inputs=[Path(__file__),DESIGN,ROOT/'backend/pom.xml',*sorted((ROOT/'backend/src').rglob('*')),*[ROOT/p for p in ['tests/t39_restore.py','tests/t38_mysql_metrics.py','scripts/backup_bundle.py','scripts/demo_environment.py']]];inputs=[p for p in inputs if p.is_file()]
REPORT=dict(runId=RUN,at=dt.datetime.now().astimezone().isoformat(),phase=PHASE,scope='private source copy, real Spring proxy tests and owned MySQL; synthetic HTTP identities; no main business writes',complete=False,checks=[],sourceFiles={Path(os.path.relpath(p,ROOT)).as_posix():B.sha(p) for p in inputs},mainJarBefore=B.sha(MAIN_JAR))
def save():OUTPUT.write_bytes(json.dumps(REPORT,ensure_ascii=False,indent=2).encode('utf-8'))
def check(name,ok,evidence=None):
    REPORT['checks'].append(dict(name=name,passed=bool(ok),evidence=evidence));save()
    if not ok:raise RuntimeError(name)
def command(args,label,cwd,env):
    with (PRIVATE/(label+'-private.log')).open('wb') as stream:
        child=subprocess.Popen(args,cwd=cwd,env=env,stdout=stream,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
        try:code=child.wait(timeout=600)
        except subprocess.TimeoutExpired:child.kill();child.wait(timeout=20);raise RuntimeError(label+' timed out')
    REPORT[label+'ExitCode']=code;save();return code
def http_checks(instance,cfg):
    def api(path,method='GET',body=None,token=None,status=200):
        code,raw=instance.raw('/api/v1'+path,method,body,token);value=json.loads(raw)
        check(method+' '+path.split('?')[0]+' '+str(status),code==status,dict(status=code,code=value.get('code')));return value
    admin=api('/admin/auth/login','POST',dict(username='admin',password=cfg['adminPassword']))['data']['token'];users=[]
    for ident in (1,2):
        token=__import__('secrets').token_urlsafe(32);instance.db.sql("INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES ('note-author-fixture-"+str(ident)+"','作者流程虚构用户',NOW(),NOW())")
        uid=instance.db.sql("SELECT id FROM app_user WHERE openid='note-author-fixture-"+str(ident)+"'")
        instance.db.sql("INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('"+hashlib.sha256(token.encode()).hexdigest()+"','USER',"+uid+",DATE_ADD(NOW(),INTERVAL 1 DAY),NOW(),NOW())");users.append(token)
    (PRIVATE/'tokens-private.json').write_bytes(json.dumps(users+[admin]).encode())
    image=instance.upload('NOTE_IMAGE',users[0]);other=instance.upload('NOTE_IMAGE',users[1])
    body=dict(title='作者恢复下架稿',content='这是隔离作者验收的自撰虚构游记，用于核对下架后恢复草稿以及重新审核。',scenicId='',imageAssetIds=[image])
    draft=api('/me/notes','POST',body,users[0],201)['data'];nid=draft['id'];pending=api('/me/notes/'+nid+'/submit','POST',dict(version=draft['version']),users[0])['data']
    published=api('/admin/notes/'+nid+'/review','POST',dict(version=pending['version'],decision='APPROVE'),admin)['data'];public=api('/notes/'+nid)['data'];old_media=public['imageUrls'][0]
    hidden=api('/admin/notes/'+nid+'/hide','POST',dict(version=published['version'],reason='隔离验收：请修改后重提'),admin)['data'];own=api('/me/notes/'+nid,token=users[0])['data'];check('本人可读取下架原因',own['status']=='HIDDEN' and own['reviewReason']=='隔离验收：请修改后重提')
    api('/notes/'+nid,status=404);api('/notes/'+nid+'/comments',status=404)
    media_status,_=instance.raw(old_media);check('下架旧公开图片当前不可访问',media_status==404,dict(status=media_status))
    api('/me/notes/'+nid+'/submit','POST',dict(version=hidden['version']),users[0],409)
    body.update(version=hidden['version'],title='改正后的作者草稿')
    api('/me/notes/'+nid,'PUT',body,users[1],404)
    conflict=api('/me/notes/'+nid,'PUT',dict(body,version=hidden['version']-1),users[0],409);check('旧下架版本明确冲突',conflict['code']=='VERSION_CONFLICT')
    before=instance.db.sql('SELECT status,title,version FROM travel_note WHERE id='+nid)
    api('/me/notes/'+nid,'PUT',dict(body,imageAssetIds=[other]),users[0],400)
    check('非法图片失败后状态正文版本引用保持',before==instance.db.sql('SELECT status,title,version FROM travel_note WHERE id='+nid) and instance.db.sql('SELECT asset_id FROM note_image WHERE note_id='+nid)==image)
    saved=api('/me/notes/'+nid,'PUT',body,users[0])['data'];check('下架匹配版本保存回草稿',saved['status']=='DRAFT' and saved['version']==hidden['version']+1)
    api('/notes/'+nid,status=404);api('/notes/'+nid+'/comments',status=404);status,_=instance.raw(old_media);check('草稿仍不能使用旧公开图片',status==404)
    pending=api('/me/notes/'+nid+'/submit','POST',dict(version=saved['version']),users[0])['data'];api('/notes/'+nid,status=404)
    old=api('/admin/notes/'+nid+'/review','POST',dict(version=hidden['version'],decision='APPROVE'),admin,409);check('旧审核不能发布恢复稿',old['code']=='VERSION_CONFLICT')
    approved=api('/admin/notes/'+nid+'/review','POST',dict(version=pending['version'],decision='APPROVE'),admin)['data'];check('新版本审核后才重新公开',api('/notes/'+nid)['data']['title']==body['title'])
    check('管理员下架审计仍保留',instance.db.sql("SELECT COUNT(*) FROM operation_log WHERE action='NOTE_HIDE' AND target_id='"+nid+"'")=='1')
    withdrawn=api('/me/notes/'+nid,'PUT',dict(body,version=approved['version']),users[0])['data'];api('/me/notes/'+nid+'?version='+str(withdrawn['version']),'DELETE',token=users[0]);api('/me/notes/'+nid,token=users[0],status=404)
    api('/me/notes/'+nid,'PUT',dict(body,version=withdrawn['version']+1),users[0],409);api('/me/notes/'+nid+'/submit','POST',dict(version=withdrawn['version']+1),users[0],409)
    check('删除仍为终态',instance.db.sql('SELECT status FROM travel_note WHERE id='+nid)=='DELETED')
    for token in users+[admin]:api('/auth/logout' if token in users else '/admin/auth/logout','POST',token=token)

instance=None;before=None;JOB=None
try:
    save();before=helper.main_state();B.write_json(PRIVATE/'main-before-private.json',before)
    JOB=demo.job_guard();helper.PRIVATE,helper.RUNTIME,helper.OUTPUT,helper.REPORT=PRIVATE,RUNTIME,OUTPUT,REPORT;helper.check=check;helper.save=save;helper.INSTANCES=[]
    with socket.socket() as p:p.bind(('127.0.0.1',0));api_port=p.getsockname()[1]
    instance=helper.Instance('noteauthor',api_port)
    if PHASE!='修复前':instance.profile['schema']='m6_contract_noteauthor';instance.db=B.Database(instance.profile)
    instance.initialize();instance.db.sql('CREATE DATABASE '+instance.profile['schema']+' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',False)
    work=PRIVATE/'source';shutil.copytree(ROOT/'backend',work/'backend',ignore=shutil.ignore_patterns('target','.idea'))
    shutil.copytree(ROOT/'tests/fixtures',work/'tests/fixtures');(work/'验收记录').mkdir()
    (PRIVATE/'开发文档').mkdir();shutil.copy2(DESIGN,PRIVATE/'开发文档'/DESIGN.name)
    REPORT['privateBackendFiles']={p.relative_to(work/'backend').as_posix():B.sha(p) for p in (work/'backend').rglob('*') if p.is_file()};save()
    env=os.environ.copy()
    for name in ['WECHAT_APP_ID','WECHAT_APP_SECRET','TENCENT_MAP_KEY']:env.pop(name,None)
    secret=__import__('secrets');env.update(JAVA_HOME='D:/Program Files/Java/jdk-21.0.12',PATH='D:/Program Files/Java/jdk-21.0.12/bin'+os.pathsep+env.get('PATH',''),DB_URL=f"jdbc:mysql://127.0.0.1:{instance.profile['dbPort']}/{instance.profile['schema']}?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8",DB_USER='root',DB_PASSWORD=instance.profile['dbPassword'],MEDIA_SECRET=secret.token_hex(32),MEDIA_DIR=str(RUNTIME/'junit-media'),ORDER_PHONE_KEY=base64.b64encode(secret.token_bytes(32)).decode(),BOOTSTRAP_ADMIN='admin',BOOTSTRAP_PASSWORD=secret.token_hex(24),MEDIA_CLEANUP_ENABLED='false',ORDER_EXPIRY_ENABLED='false',DEMO_PAYMENT_ENABLED='true')
    maven='D:/Program Files/IntelliJ IDEA 2026.1.4/plugins/maven/lib/maven3/bin/mvn.cmd';args=[maven,'-B','-Ddatabase.tests=true','-Dcontract.report=../验收记录/contract-private.json','-Dm2.contract.report=../验收记录/m2-private.json','-Dm6.contract.report=../验收记录/m6-private.json']
    if PHASE=='修复前':args.append('-Dtest=M5CommunityTest')
    test_exit=command([*args,'test'],'junit',work/'backend',env)
    suites=[]
    for p in sorted((work/'backend/target/surefire-reports').glob('TEST-*.xml')):
        xml=ET.parse(p).getroot();suites.append(dict(file=p.name,sha256=B.sha(p),name=xml.attrib['name'],**{k:int(xml.attrib.get(k,0)) for k in ['tests','failures','errors','skipped']},cases=[dict(name=c.attrib['name'],failureKinds=[e.tag for e in c if e.tag in ['failure','error','skipped']]) for c in xml.findall('testcase')]))
    REPORT['junit']=dict(totals={k:sum(r[k] for r in suites) for k in ['tests','failures','errors','skipped']},suites=suites);save();totals=REPORT['junit']['totals']
    check('隔离真实Spring数据库测试通过且无跳过',test_exit==0 and totals['tests']>0 and totals['failures']==totals['errors']==totals['skipped']==0,totals)
    if PHASE!='修复前':
        matrix=json.loads((work/'验收记录/m6-private.json').read_text(encoding='utf-8'));REPORT['contractMatrix']=matrix;save()
        check('107接口矩阵完整通过且设计原文摘要一致',matrix['complete'] and matrix['endpoints']==107 and matrix['failedChecks']==0 and matrix['designSha256']==B.sha(DESIGN))
        check('私有源码构建新JAR',command([maven,'-B','-DskipTests','package'],'package',work/'backend',env)==0)
        jar=work/'backend/target/tourism-0.1.0.jar';REPORT['newJarSha256']=B.sha(jar);save()
        instance.profile['schema']='note_author_http';instance.db=B.Database(instance.profile);instance.db.sql('CREATE DATABASE note_author_http CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',False)
        cfg=helper.configure(instance);original=instance.launch
        def launch(args,label,env=None):return original([str(jar) if str(v)==str(MAIN_JAR) else v for v in args],label,env)
        instance.launch=launch;instance.start(instance.profile);check('私有新JAR迁移V1至V12',instance.db.sql('SELECT COUNT(*) FROM flyway_schema_history WHERE success=1')=='12')
        http_checks(instance,cfg)
    REPORT['complete']=True
except Exception as error:REPORT.update(complete=False,failureType=type(error).__name__,failure=str(error)[:200] if isinstance(error,RuntimeError) else 'private diagnostics retained')
finally:
    try:
        if instance:instance.shutdown()
        REPORT['ownedProcessesStopped']=not instance or (not instance.backend or instance.backend.poll() is not None) and (not instance.mysql or instance.mysql.poll() is not None)
    except Exception as error:REPORT.update(complete=False,cleanupFailureType=type(error).__name__)
    try:
        after=helper.main_state();B.write_json(PRIVATE/'main-after-private.json',after);REPORT.update(mainUnchanged=before==after,mainCounts={k:len(v) for k,v in after.items()},mainJarUnchanged=B.sha(MAIN_JAR)==REPORT['mainJarBefore'],sourceFilesUnchanged=all(B.sha(ROOT/p)==h for p,h in REPORT['sourceFiles'].items()))
        REPORT['complete']=REPORT['complete'] and REPORT['mainUnchanged'] and REPORT['mainJarUnchanged'] and REPORT['sourceFilesUnchanged'] and REPORT.get('ownedProcessesStopped',False)
    except Exception as error:REPORT.update(complete=False,protectionFailureType=type(error).__name__)
    REPORT['finishedAt']=dt.datetime.now().astimezone().isoformat();save();(ROOT/'.local/note-author-backend-active.json').write_bytes(json.dumps(dict(runId=RUN,directory=str(PRIVATE),report=str(OUTPUT)),ensure_ascii=False).encode('utf-8'))
    print(json.dumps(dict(runId=RUN,complete=REPORT['complete'],junit=REPORT.get('junit',{}).get('totals'),checks=len(REPORT['checks']),failure=REPORT.get('failure')),ensure_ascii=False))
sys.exit(0 if REPORT['complete'] else 1)

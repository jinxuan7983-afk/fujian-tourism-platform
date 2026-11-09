"""TC04 real WeChat first-login concurrency, isolated database and actual gateway."""
import datetime as dt
import hashlib
import json
import msvcrt
import os
from pathlib import Path
import socket
import subprocess
import time
import uuid

import t39_restore as helper

bundle,ROOT=helper.bundle,helper.ROOT
import demo_environment as demo

RUN=dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z')+'-'+uuid.uuid4().hex[:8]
PRIVATE=ROOT/'.local'/('tc04-real-'+RUN)
RUNTIME=Path(os.environ['TEMP'])/'FujianTourismDev'/('tc04-real-'+RUN)
OUTPUT=ROOT/'验收记录'/('M6_TC04_真实微信并发_'+RUN+'.json')
NODE=Path('D:/Program Files/nodejs/node.exe')
PWSH=Path('C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe')
CLI=Path('D:/Program Files/微信web开发者工具/cli.bat')
REPORT=dict(at=dt.datetime.now().astimezone().isoformat(),runId=RUN,scope='actual WeChat codes and production gateway; new isolated MySQL/18091; no main business writes',
    complete=False,mockedWechat=False,checks=[],sourceFiles={p.relative_to(ROOT).as_posix():bundle.sha(p) for p in [Path(__file__),
        ROOT/'tests/tc04_real_login.cjs',ROOT/'tests/t39_restore.py',ROOT/'tests/t38_mysql_metrics.py',
        ROOT/'scripts/backup_bundle.py',ROOT/'scripts/demo_environment.py',
        *sorted((ROOT/'backend/src/main/java/cn/fujian/tourism/auth').glob('*.java'))]},
    jarSha256=bundle.sha(ROOT/'backend/target/tourism-0.1.0.jar'))


def save():demo.atomic(OUTPUT,REPORT)


def check(name,ok,evidence=None):
    REPORT['checks'].append(dict(name=name,passed=bool(ok),evidence=evidence));save();bundle.require(ok,name)


def phase_state(instance):
    users=instance.db.sql('SELECT COUNT(*),COUNT(DISTINCT openid),COALESCE(MAX(version),0) FROM app_user')
    sessions=instance.db.sql("SELECT COUNT(*),COUNT(DISTINCT user_id),COALESCE(SUM(revoked_at IS NULL),0) FROM auth_session WHERE subject_type='USER'")
    return dict(users=users,sessions=sessions)


def stop_instance(instance, client_failed, directory, report):
    """A corrupt private ledger must never bypass owned-process shutdown."""
    try:
        if client_failed and (directory/'tokens-private.json').exists():
            cleanup=[]
            for token in bundle.read_json(directory/'tokens-private.json'):
                try:
                    status,_=instance.raw('/api/v1/auth/logout','POST',token=token);cleanup.append(status)
                except Exception:cleanup.append('unconfirmed')
            report['failureSessionCleanupStatuses']=cleanup
    except Exception as error:
        report.update(complete=False,sessionCleanupFailureType=type(error).__name__)
    finally:
        instance.shutdown()


def main():
    PRIVATE.mkdir();RUNTIME.mkdir(parents=True)
    helper.PRIVATE,helper.RUNTIME,helper.OUTPUT,helper.REPORT=PRIVATE,RUNTIME,OUTPUT,REPORT
    helper.save=save;helper.INSTANCES=[]
    lock=(ROOT/'.local/tc04-real.lock').open('a+b');lock.seek(0);msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
    demo.JOB=demo.job_guard()
    instance=None;client=None;log=None;before=None
    try:
        before=helper.main_state();demo.atomic(PRIVATE/'main-before-private.json',before)
        demo.port_free(18091)
        # An IDE endpoint can remain attached to an earlier project window.
        # Use a fresh listener, then require the exact new run marker before wx.login.
        with socket.socket() as probe:
            probe.bind(('127.0.0.1',0));automation_port=probe.getsockname()[1]
        REPORT['automationPort']=automation_port
        wx=bundle.read_json(ROOT/'.local/wechat.json')
        check('真实服务端微信配置已准备',bool(wx.get('appId') and wx.get('appSecret')))
        instance=helper.Instance('tc04',18091);instance.initialize()
        instance.db.sql('CREATE DATABASE '+instance.profile['schema']+' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',False)
        helper.configure(instance)
        original_launch=instance.launch
        def launch(args,label,env=None):
            if label.startswith('backend-'):
                env=env.copy();env.update(WECHAT_APP_ID=wx['appId'],WECHAT_APP_SECRET=wx['appSecret'])
                args=[*args,'--server.tomcat.accesslog.enabled=true','--server.tomcat.accesslog.buffered=false',
                    '--server.tomcat.accesslog.directory='+str(PRIVATE/'access'),
                    '--server.tomcat.accesslog.pattern=%{begin:msec}t|%{end:msec}t|%I|%s|%{X-Request-Id}o|%U']
            return original_launch(args,label,env)
        instance.launch=launch
        instance.start(instance.profile)
        check('真实JAR迁移V1至V10',instance.db.sql('SELECT COUNT(*) FROM flyway_schema_history WHERE success=1')=='10')
        initial=phase_state(instance)
        check('真实首次登录前隔离库无用户和USER会话',initial==dict(users='0\t0\t0',sessions='0\t0\t0'),initial)
        project=PRIVATE/'miniprogram';(project/'pages/probe').mkdir(parents=True)
        config=bundle.read_json(ROOT/'miniprogram/project.config.json')
        check('凭证来源项目AppID与后端一致',config.get('appid')==wx['appId'])
        config['projectname']='TC04-real-'+RUN;demo.atomic(project/'project.config.json',config)
        (project/'app.js').write_text('App({globalData:'+json.dumps(dict(verificationRunId=RUN,apiBase='http://127.0.0.1:18091/api/v1'))+'})',encoding='utf-8')
        demo.atomic(project/'app.json',dict(pages=['pages/probe/index'],window=dict(navigationBarTitleText='TC04真实凭证验收')))
        (project/'pages/probe/index.js').write_text('Page({})',encoding='utf-8')
        (project/'pages/probe/index.wxml').write_text('<view>TC04 独立真实微信凭证与并发认证验收。不含合成用户或替换微信回调。</view>',encoding='utf-8')
        credentials=dict(runId=RUN,privateDirectory=str(PRIVATE),backendPort=18091,automationPort=automation_port,appId=wx['appId'])
        demo.atomic(PRIVATE/'client-config-private.json',credentials)
        demo.atomic(ROOT/'.local/tc04-real-active.json',dict(runId=RUN,directory=str(PRIVATE),status='starting'))
        q=lambda s:"'"+str(s).replace("'","''")+"'"
        with (PRIVATE/'ide-private.log').open('wb') as stream:
            opened=subprocess.run([str(PWSH),'-NoLogo','-NoProfile','-Command',
                '& '+q(CLI)+' auto --project '+q(project)+' --auto-port '+str(automation_port)],stdout=stream,stderr=subprocess.STDOUT,
                timeout=90,creationflags=subprocess.CREATE_NO_WINDOW)
        check('官方CLI打开本轮独立项目',opened.returncode==0)
        env=os.environ.copy();env['TC04_CONFIG']=str(PRIVATE/'client-config-private.json')
        env.pop('WECHAT_APP_SECRET',None)
        log=(PRIVATE/'client-private.log').open('wb')
        client=subprocess.Popen([str(NODE),str(ROOT/'tests/tc04_real_login.cjs')],cwd=ROOT,env=env,
            stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
        default_version=int(instance.db.sql("SELECT COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='"+instance.profile['schema']+"' AND TABLE_NAME='app_user' AND COLUMN_NAME='version'"))
        REPORT['initialUserVersion']=default_version
        expected={'concurrent':dict(users='1\t1\t'+str(default_version+2),sessions='2\t1\t2'),
            'again':dict(users='1\t1\t'+str(default_version+3),sessions='3\t1\t3'),
            'replay':dict(users='1\t1\t'+str(default_version+3),sessions='3\t1\t3')}
        seen=set();deadline=time.monotonic()+150
        while client.poll() is None:
            bundle.require(time.monotonic()<deadline,'真实登录客户端超时，不重复申请凭证')
            for phase,wanted in expected.items():
                if phase in seen or not (PRIVATE/('phase-'+phase+'.json')).exists():continue
                state=phase_state(instance)
                tokens=bundle.read_json(PRIVATE/'tokens-private.json')
                hashes=set(instance.db.sql("SELECT token_hash FROM auth_session WHERE subject_type='USER'").splitlines())
                matched=hashes=={hashlib.sha256(t.encode()).hexdigest() for t in tokens}
                count=int(wanted['sessions'].split('\t')[0])
                ttl=instance.db.sql("SELECT COUNT(*),COALESCE(SUM(TIMESTAMPDIFF(SECOND,created_at,expires_at) BETWEEN 604799 AND 604801),0) FROM auth_session WHERE subject_type='USER'")
                ttl_ok=ttl==str(count)+'\t'+str(count)
                demo.atomic(PRIVATE/('ack-'+phase+'.json'),dict(confirmed=state==wanted and matched and ttl_ok))
                check('隔离SQL阶段 '+phase,state==wanted,state)
                check('会话摘要映射及七天期限 '+phase,matched and ttl_ok,dict(tokenHashSetMatched=matched,validSevenDaySessions=count if ttl_ok else 0))
                seen.add(phase)
            time.sleep(.1)
        log.close();log=None
        result=bundle.read_json(PRIVATE/'client-report.json');REPORT['client']=result
        check('两真实code并发与再次登录客户端通过',client.returncode==0 and result['complete'],dict(exitCode=client.returncode))
        check('三阶段SQL均已实际读回',seen==set(expected))
        check('所有真实用户会话均已撤销',phase_state(instance)==dict(users='1\t1\t'+str(default_version+3),sessions='3\t1\t0'),phase_state(instance))
        logs=[]
        for file in (PRIVATE/'access').glob('*'):
            if file.is_file():logs.extend(file.read_text(encoding='utf-8').splitlines())
        entries=[]
        for line in logs:
            fields=line.split('|')
            if len(fields)==6 and fields[-1]=='/api/v1/auth/wechat':
                entries.append(dict(beginEpochMs=int(fields[0]),endEpochMs=int(fields[1]),thread=fields[2],status=int(fields[3]),requestId=fields[4],path=fields[5]))
        pair=[next(e for e in entries if e['requestId']==r['requestId']) for r in result['concurrent']]
        overlap=min(e['endEpochMs'] for e in pair)-max(e['beginEpochMs'] for e in pair)
        check('后端真实并发请求区间及独立线程已对应',overlap>0 and len({e['thread'] for e in pair})==2
            and all(e['status']==200 for e in pair),dict(overlapMs=overlap,requests=pair))
        REPORT['accessRequests']=entries
        REPORT['complete']=True
    except Exception as error:
        REPORT.update(complete=False,failureType=type(error).__name__)
        import traceback
        (PRIVATE/'failure-private.txt').write_text(traceback.format_exc(),encoding='utf-8')
    finally:
        if client is not None and client.poll() is None:
            for phase in ['concurrent','again','replay']:
                if not (PRIVATE/('ack-'+phase+'.json')).exists():demo.atomic(PRIVATE/('ack-'+phase+'.json'),dict(confirmed=False))
            try:client.wait(timeout=30)
            except subprocess.TimeoutExpired:client.terminate();client.wait(timeout=20)
        if log:log.close()
        try:
            if instance:stop_instance(instance,client is not None and client.returncode!=0,PRIVATE,REPORT)
            check('本轮隔离进程正常停止',instance is not None and all(p is None or p.poll() is not None for p in [instance.backend,instance.mysql]))
            for port in [18091]+([instance.profile['dbPort']] if instance else []):
                with socket.socket() as probe:check('隔离端口释放 '+str(port),probe.connect_ex(('127.0.0.1',port))!=0)
            after=helper.main_state();demo.atomic(PRIVATE/'main-after-private.json',after)
            check('主27表四配置106媒体保持',before==after,dict(tables=len(after['tables']),configs=len(after['configs']),media=len(after['media'])))
            check('JAR和全部执行源码保持',REPORT['jarSha256']==bundle.sha(ROOT/'backend/target/tourism-0.1.0.jar')
                and all(bundle.sha(ROOT/p)==h for p,h in REPORT['sourceFiles'].items()))
        except Exception as error:REPORT.update(complete=False,cleanupFailureType=type(error).__name__)
        REPORT['complete']=REPORT['complete'] and all(c['passed'] for c in REPORT['checks'])
        REPORT['finishedAt']=dt.datetime.now().astimezone().isoformat();save();lock.close()
        demo.atomic(ROOT/'.local/tc04-real-active.json',dict(runId=RUN,directory=str(PRIVATE),status='stopped',complete=REPORT['complete']))
    print(json.dumps(dict(complete=REPORT['complete'],report=OUTPUT.name,checks=len(REPORT['checks'])),ensure_ascii=False),flush=True)
    return 0 if REPORT['complete'] else 1


if __name__=='__main__':raise SystemExit(main())

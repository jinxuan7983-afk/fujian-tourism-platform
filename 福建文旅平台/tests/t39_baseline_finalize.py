"""Audit retained baseline recovery evidence after both runners have exited."""
import argparse
import datetime as dt
import hashlib
import http.client
import json
import os
from pathlib import Path
import socket
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t39_restore import main_state


def main(first, final):
    output=ROOT/'验收记录'/('T39_基线版本恢复交付核对_'+final+'.json')
    bundle.require(not output.exists(),'拒绝覆盖已有交付核对')
    result=dict(at=dt.datetime.now().astimezone().isoformat(),sourceSha256=bundle.sha(__file__),
        scope='same-host Java17/MySQL8.4 synthetic nonempty recovery; not actual-main downgrade or target deployment',
        observedRunnerExitCodes={first:0,final:0},exitCodeSource='primary exec/write_stdin terminal observations',
        checks=[],evidenceSha256={},complete=False,targetDeploymentAccepted=False)

    def check(name,ok,evidence=None):
        result['checks'].append(dict(name=name,passed=bool(ok),evidence=evidence))
        demo.atomic(output,result)
        bundle.require(ok,name)

    snapshots=ROOT/'验收记录/脚本快照/T39_基线恢复_进程登记修复前_20261025.py'
    reports=[]; main_states=[]; ports=set(); shutdowns=[]
    for run,driver in [(first,snapshots),(final,ROOT/'tests/t39_baseline_restore.py')]:
        path=ROOT/'验收记录'/('T39_基线版本非空成套恢复_'+run+'.json')
        report=bundle.read_json(path); reports.append(report)
        result['evidenceSha256'][path.name]=bundle.sha(path)
        check(run+'报告完整且所有检查通过', report['runId']==run and report['complete'] is True
            and len(report['checks'])==90 and all(c['passed'] for c in report['checks'])
            and report['ownedProcessesStopped'] is True and not report.get('failure') and bool(report.get('finishedAt')))
        check(run+'执行驱动与精确版本绑定', report['sourceSha256']==bundle.sha(driver))
        for relative,digest in report['sources'].items():
            actual=driver if relative=='tests/t39_baseline_restore.py' else ROOT/relative
            check(run+'依赖或JAR保持 '+relative,bundle.sha(actual)==digest)
        check(run+'两套真实MySQL版本', all(report['environment'][n]['mysqlVersion']=='8.4.13'
            for n in ['source','restored']))
        check(run+'三次真实JVM版本',len(report['jvmRuns'])==3
            and [j['wrongKeyNegative'] for j in report['jvmRuns']]==[False,True,False]
            and all(j['jcmdExit']==0 and any('JDK 17.0.20.1' in line for line in j['versionLines']) for j in report['jvmRuns']))
        business=report['sourceBusiness']
        check(run+'六单逐单数据与恢复相同',business==report['restoredBusiness']
            and [business[k] for k in ['users','orders','inventoryLines','events','totalAmountCents','confirmedAmountCents']]
            ==[2,6,12,10,37500,7500]
            and business['states']=={'PENDING_PAYMENT':2,'CONFIRMED':2,'CANCELLED':2})
        check(run+'九个明确预期负例',len(report['failures'])==9 and all(f['expected'] for f in report['failures']))
        backup=ROOT/report['backup']['privatePath']
        manifest=bundle.verify(backup)
        check(run+'私有备份再次只读验证',bundle.sha(backup/'manifest.json')==report['backup']['manifestSha256']
            and len(manifest['tables'])==27 and report['backup']['contacts']==6 and report['backup']['mediaFiles']==4)
        private=ROOT/'.local'/('t39-baseline-'+run)
        before=bundle.read_json(private/'main-before-private.json')
        after=bundle.read_json(private/'main-after-private.json')
        check(run+'正式指纹前后相同',before==after)
        main_states.append(after)
        runtime=Path(os.environ['TEMP'])/'FujianTourismDev'/('baseline-restore-'+run)
        for item in report['cleanup']:
            check(run+'独立服务收尾 '+item['instance'],item['stopped'])
            ports.update([item['dbPort'],item['apiPort']])
            logs=list((runtime/(item['instance']+'-data')).glob('*.err'))
            matches=[log for log in logs if b'Shutdown complete' in log.read_bytes() and b'8.4.13' in log.read_bytes()]
            check(run+'真实MySQL日志正常停止 '+item['instance'],bool(matches))
            shutdowns.extend(dict(runId=run,instance=item['instance'],logSha256=bundle.sha(log)) for log in matches)
    current=main_state()
    check('两轮及当前正式27表四配置106媒体相同',all(s==current for s in main_states),
        dict(tables=len(current['tables']),configs=len(current['configs']),physicalMedia=len(current['media'])))
    for port in sorted(ports):
        with socket.socket() as probe:
            check('独立端口释放 '+str(port),probe.connect_ex(('127.0.0.1',port))!=0)
    for port,path in [(8081,'/actuator/health'),(5173,'/')]:
        conn=http.client.HTTPConnection('127.0.0.1',port,timeout=8)
        try:
            conn.request('GET',path); response=conn.getresponse(); response.read()
            check('正式HTTP仍运行 '+str(port),response.status==200)
        finally:conn.close()
    for phase,expected in [('修复前','FAILED (failures=1)'),('修复后','OK')]:
        path=ROOT/'验收记录'/('T39_基线进程登记_'+phase+'_20261025.txt')
        content=path.read_text(encoding='utf-8')
        check('真实子进程登记回归原件 '+phase,'Ran 1 test' in content and expected in content)
        result['evidenceSha256'][path.name]=bundle.sha(path)
    result.update(complete=True,shutdownLogHashes=shutdowns,
        mainStateCanonicalSha256=hashlib.sha256(json.dumps(current,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest(),
        sourceHashes={p.relative_to(ROOT).as_posix():bundle.sha(p) for p in
            [ROOT/'tests/t39_baseline_restore.py',ROOT/'tests/test_t39_baseline_ownership.py',snapshots]},
        observedOwnershipTestExits={'before':1,'after':0},
        limits=['Two equivalent runs do not count as 180 independent scenarios',
                'Ownership test injects listener-observation failure around a real Python child, not a full MySQL startup failure drill',
                'No actual-main MySQL26.7 downgrade, another-machine, LAN/HTTPS, phone or real payment acceptance',
                '37 direct/7 partial and T39/M6 incomplete unchanged'])
    demo.atomic(output,result)
    print(json.dumps(dict(complete=True,checks=len(result['checks']),report=output.name),ensure_ascii=False))


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--first-run',required=True)
    parser.add_argument('--final-run',required=True)
    args=parser.parse_args()
    main(args.first_run,args.final_run)

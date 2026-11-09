"""Recompute completed current-host performance evidence without rerunning load."""
import argparse
from collections import Counter
import datetime as dt
import gzip
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import socket
import sys
from urllib.parse import urlsplit

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t39_restore import main_state


def main(run, observed_exit_code, observation_source):
    path=ROOT/'验收记录'/('T38_实际本机全窗口_'+run+'.json')
    output=ROOT/'验收记录'/('T38_实际本机交付核对_'+run+'.json')
    bundle.require(not output.exists(),'拒绝覆盖已有交付记录')
    data=bundle.read_json(path)
    result=dict(at=dt.datetime.now().astimezone().isoformat(),runId=run,sourceSha256=bundle.sha(__file__),
        scope='recomputation of current-host local scope; not a second load test or public deployment',
        observedRunnerExitCode=observed_exit_code,exitEvidence=observation_source,
        exitEvidenceLimit='Caller-attested terminal observation; this verifier does not execute the runner or independently capture its exit status',
        checks=[],complete=False,evidenceSha256={path.name:bundle.sha(path)})

    def check(name,ok,evidence=None):
        result['checks'].append(dict(name=name,passed=bool(ok),evidence=evidence))
        demo.atomic(output,result);bundle.require(ok,name)

    check('调用者已提供实际运行退出零的观察',observed_exit_code==0 and bool(observation_source.strip()))
    check('主报告完整及本机门槛通过',data['complete'] and data['localDeploymentCriteriaPassed']
        and not data.get('failure') and data['cleanupErrors']==[] and data['ownedProcessesStopped']
        and all(c['passed'] for c in data['checks']))
    check('新旧执行入口精确绑定',data['entrypointSourceSha256']==bundle.sha(ROOT/'tests/t38_local_runtime.py')
        and data['orchestrationSha256']==bundle.sha(ROOT/'tests/t38_baseline_runtime.py')
        and all(bundle.sha(ROOT/p)==sha for p,sha in data['sourceFiles'].items()))
    check('用户本机范围与参考目标区分',data['deploymentScope']['userInstruction']=='项目准备本地部署不用云端部署'
        and data['deploymentScope']['cloudDeploymentRequested'] is False
        and data['referenceFourCore8GBLanTargetAccepted'] is False and data['targetEnvironmentAccepted'] is False)
    version=next(c['evidence'] for c in data['checks'] if c['name']=='实际本机版本JVM21和MySQL26.7读回')
    check('实际版本及固定测试资源参数',version['mysql']=='26.7.0'
        and any('21.0.12' in line for line in version['jvm']) and data['environment']['mysqlVersion']=='26.7.0'
        and data['environment']['javaActiveProcessors']==4 and data['environment']['jvmMaxHeapMiB']==1024
        and data['environment']['mysqlBufferPoolMiB']==512)
    java=Path('D:/Program Files/Java/jdk-21.0.12/bin')
    mysql=Path('D:/Program Files/MySQL/MySQL Server 26.7/bin')
    binaries={name:java/name for name in ['java.exe','jcmd.exe']}
    binaries.update({name:mysql/name for name in ['mysqld.exe','mysql.exe','mysqladmin.exe']})
    check('原生产JAR与实际工具链摘要保持',data['environment']['jarSha256']==bundle.sha(ROOT/'backend/target/tourism-0.1.0.jar')
        and data['toolchainSha256']=={name:bundle.sha(file) for name,file in binaries.items()})
    q=data['queryPerformance']
    check('原数据量和完整负载保持',data['fixture']['spots']==10000 and data['fixture']['orders']==100000
        and data['fixture']['articles']==1000 and data['fixture']['users']==100
        and (q['mode'],q['users'],q['warmupSeconds'],q['measurementSeconds'],q['thinkSeconds'])==('FULL',50,120,600,1.0))
    raw=ROOT/'验收记录'/q['rawSamples']
    check('原始样本属于当前运行编号',q['rawSamples']=='T38_请求样本_'+run+'.jsonl.gz')
    with gzip.open(raw,'rt',encoding='utf-8') as f:rows=[json.loads(line) for line in f]
    result['evidenceSha256'][raw.name]=bundle.sha(raw)
    check('全部原始请求落盘且位于600秒窗口',len(rows)==q['measuredRequests']
        and all(0<=r['startOffsetSeconds']<600 and r['elapsedMs']>=0 for r in rows))
    check('50个用户与HTTP语义标志有效',{r['virtualUser'] for r in rows}==set(range(50))
        and all(r['status']==200 and r['code']=='OK' and r['valid'] for r in rows))
    check('请求路径与四类分组相符',all(
        (urlsplit(r['path']).path=='/spots' if r['group']=='spots_list' else
         urlsplit(r['path']).path=='/articles' if r['group']=='articles_list' else
         urlsplit(r['path']).path.startswith('/spots/') and urlsplit(r['path']).path[7:].isdigit() if r['group']=='spot_detail' else
         r['group']=='article_detail' and urlsplit(r['path']).path.startswith('/articles/') and urlsplit(r['path']).path[10:].isdigit())
        for r in rows))
    for user in range(50):
        values=sorted((r for r in rows if r['virtualUser']==user),key=lambda r:r['startOffsetSeconds'])
        bundle.require(all((b['startOffsetSeconds']-a['startOffsetSeconds'])*1000>=a['elapsedMs']+999
            for a,b in zip(values,values[1:])),'单用户请求间隔不符合原1秒思考')
    check('全部单用户请求顺序与1秒思考通过',True)
    recomputed={}
    for group,weight in [('spots_list',.4),('spot_detail',.3),('articles_list',.2),('article_detail',.1)]:
        values=[r for r in rows if r['group']==group];latencies=sorted(r['elapsedMs'] for r in values)
        metric=q['metrics'][group]
        calculate=lambda p:latencies[max(0,math.ceil(p*len(latencies))-1)]
        codes=dict(Counter(str(r['status'])+':'+r['code'] for r in values))
        check('独立复算计数/分位/状态 '+group,len(values)==metric['count'] and metric['errorCount']==0
            and metric['errorRate']==0 and metric['codes']==codes
            and all(metric[key]==calculate(p) for key,p in [('p50Ms',.5),('p95Ms',.95),('p99Ms',.99)])
            and metric['maxMs']==max(latencies) and metric['p95Ms']<=1000
            and abs(len(values)/len(rows)-weight)<=.005)
        recomputed[group]=dict(count=len(values),p95Ms=calculate(.95),errors=0)
    check('吞吐量与样本窗口复算',q['throughputRps']==len(rows)/600
        and q['sampleWindowSeconds']['firstStart']==min(r['startOffsetSeconds'] for r in rows)
        and q['sampleWindowSeconds']['lastStart']==max(r['startOffsetSeconds'] for r in rows))
    samples=data['resources']['samples'];clock=data['measurementClock']
    check('屏障时钟保持完整预热与计量',clock['measurementStartsAfterSeconds']==120
        and clock['measurementDurationSeconds']==600)
    start=dt.datetime.fromisoformat(clock['warmupStartedAt'])+dt.timedelta(seconds=120)
    offsets=[(dt.datetime.fromisoformat(s['at'])-start).total_seconds() for s in samples]
    gaps=[b['monotonic']-a['monotonic'] for a,b in zip(samples,samples[1:])]
    drift=max(abs((offset-offsets[0])-(s['monotonic']-samples[0]['monotonic']))
        for offset,s in zip(offsets,samples))
    coverage=data['resourceCoverage']
    check('真实服务资源完整包围计量窗口',data['resourceCoverage']['fullMeasurementBracketed']
        and offsets[0]<=0 and offsets[-1]>=600 and all(0<g<=6 for g in gaps)
        and drift<.1 and coverage['firstMeasurementOffsetSeconds']==offsets[0]
        and coverage['lastMeasurementOffsetSeconds']==offsets[-1]
        and math.isclose(coverage['wallVsMonotonicMaximumDriftSeconds'],drift,abs_tol=1e-8)
        and coverage['maximumSampleGapSeconds']==max(gaps)
        and data['resourceCoverage']['sampleCount']==len(samples)
        and data['heldResourceProcesses']['mysql']['pid']==data['resourceProcessIdentity']['mysqlServerPid']
        and data['heldResourceProcesses']['backend']['pid']==data['resourceProcessIdentity']['backendPid'])
    for label in ['mysql','backend']:
        cpu=[(b['processes'][label]['cpuSeconds']-a['processes'][label]['cpuSeconds'])/g*100
            for a,b,g in zip(samples,samples[1:],gaps)]
        summary=data['resources']['summary'][label]
        mean=(samples[-1]['processes'][label]['cpuSeconds']-samples[0]['processes'][label]['cpuSeconds'])/(samples[-1]['monotonic']-samples[0]['monotonic'])*100
        check('资源统计复算 '+label,all(v>=0 for v in cpu)
            and summary['peakWorkingSetMiB']==max(s['processes'][label]['workingSetMiB'] for s in samples)
            and summary['peakPrivateMiB']==max(s['processes'][label]['privateMiB'] for s in samples)
            and math.isclose(summary['peakCpuOneCorePercent'],max(cpu),abs_tol=1e-8)
            and math.isclose(summary['meanCpuOneCorePercent'],mean,abs_tol=1e-8))
    t=data['ticketConcurrency'];hotel=data['hotelRollback']
    check('100抢10及酒店全回滚结果',t['users']==100 and t['barrier'] and t['success']==10 and t['stockRejected']==90 and not t['otherResults']
        and t['allOrderNumbersMatchResponses'] and t['distinctOrderNumbers']==10
        and t['inventory']=='10\t10\t0' and t['committedOrderCountAndQuantity']=='10\t10'
        and t['createEvents']=='10' and len(t['dateLines'])==10
        and len({line['orderNo'] for line in t['dateLines']})==10
        and all([line['lineCount'],line['quantity'],line['validHeldLines']]==['1','1','1'] for line in t['dateLines'])
        and hotel['status']==409 and hotel['code']=='STOCK_INSUFFICIENT'
        and hotel['orders']=='0' and hotel['beforeInventory']==hotel['afterInventory'])
    private=ROOT/'.local'/('t38-local-'+run)
    cfg=bundle.read_json(private/'credentials-private.json')
    before=bundle.read_json(private/'main-before-private.json');after=bundle.read_json(private/'main-after-private.json')
    check('主27表四配置106媒体与开轮前后相同',before==after==main_state()
        and len(after['tables'])==27 and len(after['configs'])==4 and len(after['media'])==106,
        dict(tables=len(after['tables']),configs=len(after['configs']),physicalMedia=len(after['media'])))
    logs=list((Path(os.environ['TEMP'])/'FujianTourismDev'/('t38-'+run)/'data').glob('*.err'))
    shutdown=[p for p in logs if b'Shutdown complete' in p.read_bytes() and b'26.7.0' in p.read_bytes()]
    check('实际MySQL26.7日志正常关闭',bool(shutdown))
    for port in [cfg['dbPort'],18089]:
        with socket.socket() as probe:check('独立端口释放 '+str(port),probe.connect_ex(('127.0.0.1',port))!=0)
    for port,path in [(8081,'/actuator/health'),(5173,'/')]:
        conn=http.client.HTTPConnection('127.0.0.1',port,timeout=8)
        try:
            conn.request('GET',path);response=conn.getresponse();response.read();check('收尾主HTTP健康 '+str(port),response.status==200)
        finally:conn.close()
    result.update(complete=True,recomputedQueries=recomputed,resourceOffsetsSeconds=[offsets[0],offsets[-1]],
        maximumSampleGapSeconds=max(gaps),shutdownLogHashes={p.name:bundle.sha(p) for p in shutdown},
        limits=['No second load test; row validity flags and validation source reviewed, not archived full HTTP payloads',
                'Current shared host and isolated fixed-resource configuration; not an exact load on formal main service',
                'Future4core8GB/LAN/publicHTTPS not exercised; phones/external identity/audio/first-user/manuscript remain pending'])
    demo.atomic(output,result)
    print(json.dumps(dict(complete=True,checks=len(result['checks']),report=output.name),ensure_ascii=False))


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--run-id',required=True)
    parser.add_argument('--observed-runner-exit-code',required=True,type=int,
        help='Actual terminal exit code observed by the caller, not inferred from the report')
    parser.add_argument('--observation-source',required=True,
        help='Identify the terminal tool/session observation; caller attestation, not independent exit capture')
    args=parser.parse_args()
    main(args.run_id,args.observed_runner_exit_code,args.observation_source)

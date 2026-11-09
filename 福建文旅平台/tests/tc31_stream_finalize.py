"""Verify the retained M4A prerequisite failure; never marks TC31 passed."""
import argparse
import datetime as dt
import http.client
import os
from pathlib import Path
import re
import socket
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t39_restore import main_state


def main(run, ui_exit, runner_exit, observation, label=''):
    evidence=ROOT/'验收记录'
    probe_path=evidence/('M6_TC31_M4A能力探测_'+run+'.json')
    network_path=evidence/('M6_TC16_TC31_网络与隔离_'+run+'.json')
    bundle.require(not label or re.fullmatch(r'[A-Za-z0-9_-]{1,32}',label),'复核标记无效')
    output=evidence/('M6_TC31_M4A前置失败核对_'+run+('_'+label if label else '')+'.json')
    bundle.require(not output.exists(),'拒绝覆盖已有诊断记录')
    probe=bundle.read_json(probe_path);network=bundle.read_json(network_path)
    private=ROOT/'.local'/('resilience-'+run);cfg=bundle.read_json(private/'runtime-private.json')
    state=bundle.read_json(Path(cfg['demoDirectory'])/'status.json')
    result=dict(at=dt.datetime.now().astimezone().isoformat(),runId=run,complete=False,
        scenarioPassed=False,capabilityPassed=False,auditLabel=label,sourceSha256=bundle.sha(__file__),checks=[],
        scope='evidence audit of a failed native M4A progressive-playback prerequisite; not TC31 natural expiry',
        terminalObservation=dict(uiExitCode=ui_exit,runnerExitCode=runner_exit,source=observation,
            attribution='Caller-observed terminal results, not independently captured by this verifier'),
        evidenceSha256={p.name:bundle.sha(p) for p in [probe_path,network_path]})

    def check(name,ok,value=None):
        result['checks'].append(dict(name=name,passed=bool(ok),evidence=value))
        demo.atomic(output,result);bundle.require(ok,name)

    check('实际UI失败和正常runner退出分别保留',ui_exit==1 and runner_exit==0 and bool(observation.strip()))
    check('原始失败没有改写为通过',not probe['complete'] and not probe['capabilityPassed']
        and probe['failure']['message']=='自然到期前原生加载错误，流式前置不成立')
    check('运行编号/SDK及执行驱动匹配',probe['runId']==network['runId']==cfg['runId']==run
        and probe['SDKVersion']=='3.17.4'
        and probe['sourceSha256']==bundle.sha(ROOT/'tests/tc31_stream_probe.cjs'))
    check('环境及生产组件执行源码保持',network['streamEntrypointSha256']==bundle.sha(ROOT/'tests/tc31_stream_runtime.py')
        and all(bundle.sha(ROOT/p)==h for p,h in network['sourceFiles'].items()))
    for file in sorted((ROOT/'miniprogram/components/audio-panel').glob('index.*')):
        check('隔离组件与生产相同 '+file.name,bundle.sha(file)==bundle.sha(Path(cfg['projects']['TC31']['path'])/'components/audio-panel'/file.name))
    text=(Path(cfg['projects']['TC31']['path'])/'app.js').read_text(encoding='utf-8')
    check('隔离副本带唯一运行标记',run in text and 'verificationRunId' in text
        and '127.0.0.1:18098/api/v1' in text)
    media=network['media'];clip=private/'single-encoded-faststart-private.m4a'
    check('真实编码及完整解码完成',media['encodeExitCode']==media['fullDecodeExitCode']==0
        and media['durationSeconds']==1200 and clip.stat().st_size==media['bytes']
        and media['encodedSha256']==bundle.sha(clip) and 128<media['bytes']<20*1024*1024)
    check('原始素材与本机FFmpeg绑定',media['sourceSha256']==bundle.sha(ROOT/'tests/fixtures/media/demo-guide.mp3')
        and media['ffmpegSha256']==bundle.sha(Path('D:/Program Files/oopz/ffmpeg.exe')))
    boxes=media['boxes']
    check('索引位于媒体数据之前',next(b['offset'] for b in boxes if b['type']=='moov')
        <next(b['offset'] for b in boxes if b['type']=='mdat'))
    cases=network['streamCases']
    check('三份隔离资产排除跨阶段URL缓存',set(cases)=={'FAST','SHAPED','NATURAL'}
        and len({v['assetId'] for v in cases.values()})==3 and len({v['spotId'] for v in cases.values()})==3
        and all(v['durationSeconds']==1200 and v['fileBytes']==media['bytes'] for v in cases.values()))
    fast=[s for s in probe['samples'] if s and s['case']=='FAST']
    shaped=[s for s in probe['samples'] if s and s['case']=='SHAPED']
    check('全速真实播放前进且没有恢复',len(fast)>=2 and max(s['native']['currentTime'] or 0 for s in fast)>5
        and all(not s['recovered'] and s['sameContext'] for s in fast)
        and any(e['type']=='play' for s in fast for e in s['events']))
    events=network['events'];requests=[e for e in events if e['kind']=='streamAudioRequest']
    fast_requests=[e for e in requests if e['case']=='FAST'];slow_requests=[e for e in requests if e['case']=='SHAPED']
    check('全速与慢速均为真实MP4完整200、无Range或到期响应',len(fast_requests)==1 and len(slow_requests)==2
        and all(e['upstreamStatus']==200 and e['range'] is None and e['contentType']=='audio/mp4'
            and int(e['contentLength'])==e['bodyBytes']==media['bytes'] and e['requestAtEpoch']<e['expiresAtEpoch'] for e in requests))
    error_time=min(e['at']/1000 for s in shaped for e in s['events'] if e['type']=='error')
    first=min(slow_requests,key=lambda e:e['requestAtEpoch'])
    elapsed=error_time-first['requestAtEpoch'];remaining=first['expiresAtEpoch']-error_time
    check('签名未到期时已发生真实原生错误',50<elapsed<90 and remaining>500,
        dict(requestToErrorSeconds=elapsed,secondsBeforeExpiry=remaining))
    check('全部慢速样本尚未播放',shaped and all(s['sameContext'] and s['native']['currentTime']==0
        and s['native']['buffered']==0 and s['native']['paused'] is True
        and not any(e['type']=='play' for e in s['events']) for s in shaped),dict(samples=len(shaped)))
    check('慢速前置失败未进入拖动或自然轮次','seek' not in probe
        and not any(e.get('case')=='NATURAL' and e['kind']=='streamAudioRequest' for e in events))
    lists=[e for e in events if e['kind']=='streamListResponse' and e['case']=='SHAPED']
    check('真实错误后只重新取一次实时列表',len(lists)==2 and all(e['mode']=='live' and e['upstreamStatus']==200 for e in lists)
        and slow_requests[1]['signedPathSha256']!=first['signedPathSha256']
        and slow_requests[1]['expiresAtEpoch']>first['expiresAtEpoch'])
    check('新链接等待时没有提前显示恢复成功',any(s['recovered'] and s['notice']=='正在恢复播放…' for s in shaped)
        and all(s['notice']!='已恢复播放' for s in shaped))
    ends=[e for e in events if e['kind']=='streamResponseEnded']
    fast_end=[e for e in ends if e['case']=='FAST'];slow_end=[e for e in ends if e['case']=='SHAPED']
    check('发送字节与提前关闭明确区分',len(fast_end)==1 and fast_end[0]['completeBodyHandedToSocket']
        and fast_end[0]['bytesSent']==media['bytes'] and len(slow_end)==2
        and all(not e['completeBodyHandedToSocket'] and 0<e['bytesSent']<media['bytes'] for e in slow_end))
    check('正式及本轮会话检查实际通过',all(c['passed'] for c in probe['checks'])
        and any(c['name']=='收尾正式会话键保持' for c in probe['checks'])
        and any(c['name']=='专属隔离会话来自本轮' for c in probe['checks']))
    check('隔离状态正常停止且无清理错误',state['status']=='stopped' and state['cleanupErrors']==[]
        and network.get('finishedAt') and all(c['passed'] for c in network['checks']))
    before=bundle.read_json(private/'main-before-private.json');after=main_state()
    check('主27表四配置106媒体保持',before==after and len(after['tables'])==27
        and len(after['configs'])==4 and len(after['media'])==106)
    check('生产JAR与本轮启动前相同',state['jarSha256']==bundle.sha(ROOT/'backend/target/tourism-0.1.0.jar'))
    logs=list((Path(os.environ['TEMP'])/'FujianTourismDev'/('demo-'+run)/'data').glob('*.err'))
    check('实际MySQL日志正常关闭',any(b'Shutdown complete' in p.read_bytes() and b'26.7.0' in p.read_bytes() for p in logs))
    for port in [state['dbPort'],18095,15179,18097,18098]:
        with socket.socket() as probe_socket:check('本轮服务端口释放 '+str(port),probe_socket.connect_ex(('127.0.0.1',port))!=0)
    for port,path in [(8081,'/actuator/health'),(5173,'/')]:
        conn=http.client.HTTPConnection('127.0.0.1',port,timeout=8)
        try:
            conn.request('GET',path);response=conn.getresponse();response.read();check('正式服务健康 '+str(port),response.status==200)
        finally:conn.close()
    result.update(complete=True,diagnosticEvidenceVerified=True,
        timing=dict(requestToErrorSeconds=elapsed,secondsBeforeExpiry=remaining),
        nativeSamples=dict(total=len(probe['samples']),shaped=len(shaped)),
        transportEnds=[dict(case=e['case'],requestId=e['requestId'],bytesSent=e['bytesSent'],
            completeBodyHandedToSocket=e['completeBodyHandedToSocket'],stopRequested=e['stopRequested']) for e in ends],
        startupDiagnostic=dict(observation='Primary exec session71542 initial chunk09dea8 showed a subprocess reader-thread UnicodeDecodeError before ready',
            attribution='Caller-transcribed tool observation, not archived original stderr bytes',
            causeEstablished=False,allLaterNativeAndCleanupEvidenceRetained=True),
        limits=['Probe failed before playback in shaped mode; TC31 remains partial, no natural expiry/Range pass',
            'One desktop SDK/version and one host; near60s error does not prove a universal fixed timeout policy',
            'Passive native properties/events and real proxy transport; no independent re-execution of the native case',
            'Per-phase shared pacing is source-reviewed; socket handed bytes are not a browser cache map',
            'Android/iOS, external identity/Tencent, first-user and manuscript remain pending; M6 not complete'])
    demo.atomic(output,result)
    print(demo.json.dumps(dict(complete=True,scenarioPassed=False,checks=len(result['checks']),report=output.name),ensure_ascii=False))


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--run-id',required=True)
    parser.add_argument('--observed-ui-exit-code',type=int,required=True)
    parser.add_argument('--observed-runner-exit-code',type=int,required=True)
    parser.add_argument('--observation-source',required=True)
    parser.add_argument('--audit-label',default='',help='Optional distinct recheck label; existing evidence is never overwritten')
    args=parser.parse_args();main(args.run_id,args.observed_ui_exit_code,args.observed_runner_exit_code,args.observation_source,args.audit_label)

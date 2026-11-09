"""Audit one updated-SDK prerequisite run; failed native playback stays a failed scenario."""
import argparse,datetime as dt,hashlib,http.client,json,os,socket,sys
from pathlib import Path
import t39_restore as h
ROOT=h.ROOT;B=h.bundle;sys.stdout.reconfigure(encoding='utf-8')
def main(run,label):
 ev=ROOT/'验收记录';private=ROOT/'.local'/('resilience-'+run);cfg=B.read_json(private/'runtime-private.json')
 assert not label or __import__('re').fullmatch(r'[A-Za-z0-9_-]{1,24}',label)
 output=ev/('M6_TC31_SDK更新负例核对_'+run+('_'+label if label else '')+'.json');assert not output.exists()
 probe_file=ev/('M6_TC31_M4A能力探测_'+run+'.json');network_file=ev/('M6_TC16_TC31_网络与隔离_'+run+'.json');sdk_file=ev/('M6_TC31_SDK更新执行_'+run+'.json')
 p=B.read_json(probe_file);n=B.read_json(network_file);sdk=B.read_json(sdk_file);state=B.read_json(Path(cfg['demoDirectory'])/'status.json')
 r=dict(runId=run,at=dt.datetime.now().astimezone().isoformat(),complete=False,scenarioPassed=False,capabilityPassed=False,scope='read-only audit of SDK3.17.5 prerequisite failure; not natural600s expiry or phone acceptance',checks=[],sourceSha256=B.sha(__file__),evidenceSha256={f.name:B.sha(f) for f in [probe_file,network_file,sdk_file]},terminalObservations=dict(runnerExitCode=0,runnerSource='Parent observed functions.write_stdin session28214 chunkabd60b',bootstrapExitCode=0,bootstrapSource='Parent observed functions.write_stdin session97877 chunk69c842',probeExitCode=sdk['probeExitCode'],probeSource='SDK wrapper captured Node child exit event'))
 r['auditLabel']=label
 B.write_json(output,r)
 def save():output.write_bytes(json.dumps(r,ensure_ascii=False,indent=2).encode('utf-8'))
 def check(name,ok,evidence=None):
  r['checks'].append(dict(name=name,passed=bool(ok),evidence=evidence));save()
  if not ok:raise RuntimeError(name)
 check('执行记录完成与业务前置失败分别保留',sdk['complete'] and sdk['probeExitCode']==1 and not sdk['capabilityPassed'] and not sdk['scenarioPassed'] and not p['complete'] and not p['capabilityPassed'])
 check('实际更新SDK及唯一运行号核验',sdk['SDKVersion']==p['SDKVersion']=='3.17.5' and p['runId']==n['runId']==cfg['runId']==sdk['runId']==run)
 check('能力驱动和环境源码未变',sdk['probeSha256']==p['sourceSha256']==B.sha(ROOT/'tests/tc31_stream_probe.cjs') and all(B.sha(ROOT/x)==v for x,v in n['sourceFiles'].items()))
 for f in (ROOT/'miniprogram/components/audio-panel').glob('index.*'):check('生产组件原字节 '+f.name,B.sha(f)==B.sha(Path(cfg['projects']['TC31']['path'])/'components/audio-panel'/f.name))
 media=n['media'];clip=private/'single-encoded-faststart-private.m4a'
 check('真实1200秒M4A编码和完整解码通过',media['durationSeconds']==1200 and media['encodeExitCode']==media['fullDecodeExitCode']==0 and media['bytes']==clip.stat().st_size and media['encodedSha256']==B.sha(clip))
 check('原始素材与FFmpeg一致',media['sourceSha256']==B.sha(ROOT/'tests/fixtures/media/demo-guide.mp3') and media['ffmpegSha256']==B.sha(Path('D:/Program Files/oopz/ffmpeg.exe')))
 check('索引在媒体体前',next(x['offset'] for x in media['boxes'] if x['type']=='moov')<next(x['offset'] for x in media['boxes'] if x['type']=='mdat'))
 cases=n['streamCases'];check('三份资产隔离且不共用缓存URL',set(cases)=={'FAST','SHAPED','NATURAL'} and len({x['assetId'] for x in cases.values()})==3 and len({x['spotId'] for x in cases.values()})==3)
 fast=[s for s in p['samples'] if s and s['case']=='FAST'];slow=[s for s in p['samples'] if s and s['case']=='SHAPED']
 check('全速播放进度与真实onPlay存在',len(fast)>=2 and max(s['native']['currentTime'] or 0 for s in fast)>5 and all(not s['recovered'] and s['sameContext'] for s in fast) and any(e['type']=='play' for s in fast for e in s['events']))
 requests=[e for e in n['events'] if e['kind']=='streamAudioRequest'];first=min((e for e in requests if e['case']=='SHAPED'),key=lambda e:e['requestAtEpoch']);errors=[e for s in slow for e in s['events'] if e['type']=='error'];error_time=min(e['at']/1000 for e in errors);elapsed=error_time-first['requestAtEpoch'];remaining=first['expiresAtEpoch']-error_time
 check('真实错误发生于签名未到期时',p['failure']['message']=='自然到期前原生加载错误，流式前置不成立' and 50<elapsed<90 and remaining>500,dict(requestToErrorSeconds=elapsed,secondsBeforeExpiry=remaining))
 before_error=[s for s in slow if s['at']/1000<error_time]
 check('发生错误前慢速样本尚未起播',bool(before_error) and all(s['native']['currentTime']==0 and s['native']['buffered']==0 and s['native']['paused'] is True and not any(e['type']=='play' for e in s['events']) for s in before_error),dict(samples=len(before_error)))
 check('所有实际媒体请求未过期且无Range',len(requests)==3 and all(e['upstreamStatus']==200 and e['range'] is None and e['contentType']=='audio/mp4' and e['requestAtEpoch']<e['expiresAtEpoch'] for e in requests))
 check('未执行拖动或自然到期轮次','seek' not in p and not any(e.get('case')=='NATURAL' and e['kind']=='streamAudioRequest' for e in n['events']))
 ends=[e for e in n['events'] if e['kind']=='streamResponseEnded'];check('完整下载和提前结束字节分别记录',len(ends)==3 and sum(bool(e['completeBodyHandedToSocket']) for e in ends)==1 and all(0<e['bytesSent']<=media['bytes'] for e in ends))
 check('正式与隔离会话原检查通过',all(x['passed'] for x in p['checks']) and any(x['name']=='收尾正式会话键保持' for x in p['checks']))
 check('SDK仅关闭本轮已核实窗口',sdk['cliExitCode']==0 and sdk['ownedWindowClosed'])
 check('独立环境正常停止',state['status']=='stopped' and state['cleanupErrors']==[] and bool(n.get('finishedAt')) and all(x['passed'] for x in n['checks']))
 current=h.main_state();check('主27表四配置106媒体保持',current==B.read_json(private/'main-before-private.json') and len(current['tables'])==27 and len(current['configs'])==4 and len(current['media'])==106)
 check('原生产运行包保持',state['jarSha256']==B.sha(ROOT/'backend/target/tourism-0.1.0.jar')=='9106b1ad97f1cfe6168fc04f5d28949767e8e32ad80bbb569be579325062f47d')
 logs=list((Path(os.environ['TEMP'])/'FujianTourismDev'/('demo-'+run)/'data').glob('*.err'));check('实际MySQL日志正常关闭',any(b'Shutdown complete' in p.read_bytes() for p in logs))
 for port in [state['dbPort'],18095,15179,18097,18098]:
  with socket.socket() as s:check('本轮端口释放 '+str(port),s.connect_ex(('127.0.0.1',port))!=0)
 for port,url in [(8081,'/actuator/health'),(5173,'/')]:
  c=http.client.HTTPConnection('127.0.0.1',port,timeout=8);c.request('GET',url);response=c.getresponse();response.read();check('正式服务200 '+str(port),response.status==200);c.close()
 r.update(complete=True,diagnosticEvidenceVerified=True,timing=dict(requestToErrorSeconds=elapsed,secondsBeforeExpiry=remaining),nativeSamples=dict(total=len(p['samples']),shaped=len(slow)),limits=['No natural expiry/Range acceptance; TC31 stays partial','One Windows host and SDK, no universal timeout claim','Recovery may replace native context; old observer samples do not prove the replacement context state','Transport bytes are socket handoff, not a browser cache map']);save()
 print(json.dumps(dict(complete=True,scenarioPassed=False,checks=len(r['checks']),timing=r['timing']),ensure_ascii=False))
if __name__=='__main__':
 parser=argparse.ArgumentParser();parser.add_argument('--run-id',required=True);parser.add_argument('--audit-label',default='');args=parser.parse_args();main(args.run_id,args.audit_label)

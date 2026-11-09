"""核对已落盘的网络/UI证据与主环境；中断轮次绝不补写正常停机。"""
import ast
import datetime as dt
import hashlib
import http.client
import json
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t39_restore import main_state

active=bundle.read_json(ROOT/'.local/resilience-active.json')
private=Path(active['directory']);cfg=bundle.read_json(private/'runtime-private.json')
run=cfg['runId'];out=ROOT/'验收记录'/('M6_TC16_TC31_交付核对_'+run+'.json')
report=dict(at=dt.datetime.now().astimezone().isoformat(),runId=run,sourceSha256=bundle.sha(__file__),runtimeOutcome='interrupted after completed observations; runner handle missing and ports absent; NOT normal shutdown',checks=[],limits=['No Android/iOS test','No real WeChat identity in this run','Cached stream did not naturally interrupt; recovery used stale descriptor replay','Second native error suppression not verified','Original IDE session hash and post-unmount context not re-read before environment interruption','Synthetic test order not cancelled after interruption; independent data retained'])

def save():demo.atomic(out,report)
def check(name,passed,evidence=None):
    report['checks'].append(dict(name=name,passed=bool(passed),evidence=evidence));save()
    bundle.require(passed,name)

network=bundle.read_json(private/'network.json')
network_out=ROOT/'验收记录'/('M6_TC16_TC31_网络与隔离_'+run+'.json')
if not network_out.exists():shutil.copyfile(private/'network.json',network_out)
check('落盘网络记录原字节归档',bundle.sha(network_out)==bundle.sha(private/'network.json'))
report['runtimeRecordedChecks']=network.get('checks',[])
check('本轮没有伪造正常停机结论','finishedAt' not in network and not network.get('checks'))

events=network['events'];commit=[e for e in events if e['kind']=='committedOrderResponseDiscarded'];retry=[e for e in events if e['kind']=='orderRetryForwarded' and e['upstreamStatus']==200]
check('订单真实提交后丢响应并同字节同号重放',len(commit)==len(retry)==1 and commit[0]['upstreamStatus']==201 and commit[0]['code']=='OK' and commit[0]['downstreamResponseBytes']==0 and commit[0]['requestKey']==retry[0]['requestKey'] and commit[0]['payloadSha256']==retry[0]['payloadSha256'] and commit[0]['committedRowProof']==['1',retry[0]['returnedOrderNo'],'2','2400'])

requests=[e for e in events if e['kind']=='audioRequest']
old=bundle.read_json(private/'first-audio-url-private.json')
old_hash=hashlib.sha256(old['path'].encode()).hexdigest()
expired=[e for e in requests if e.get('code')=='MEDIA_LINK_EXPIRED']
check('旧原签名自然过期后真实Range401',any(e['signedPathSha256']==old_hash and e['range']=='bytes=3900000-3904095' and e['upstreamStatus']==401 and e['requestAtEpoch']>e['expiresAtEpoch'] for e in expired))
stale=[e for e in events if e['kind']=='audioListResponse' and e['mode'].startswith('stale_')]
check('受控旧描述符仅回放一次',len(stale)==1)
stale_time=stale[0]['monotonic'];late=[e for e in expired if e['monotonic']>stale_time]
fresh=[e for e in requests if e['monotonic']>late[0]['monotonic'] and e['upstreamStatus'] in (200,206)]
check('旧描述符真实401后新签名成功',len(late)==len(fresh)==1 and fresh[0]['expiresAtEpoch']>late[0]['expiresAtEpoch'] and fresh[0]['signedPathSha256']!=late[0]['signedPathSha256'])
check('停用后有效期内新媒体Range404',any(e['signedPathSha256']==fresh[0]['signedPathSha256'] and e['upstreamStatus']==404 and e.get('code')=='NOT_FOUND' and e['requestAtEpoch']<e['expiresAtEpoch'] for e in requests))
check('停用后最后公开列表为空',[e for e in events if e['kind']=='audioListResponse'][-1]['listCount']==0)

ui=bundle.read_json(ROOT/'验收记录'/('M6_TC16_TC31_客户端_'+run+'.json'))
engine=[e for e in ui['observations'] if e['name']=='nativeAudioContext' and isinstance(e.get('detail'),dict)]
check('原生实际连续时钟跨600秒',any(e['detail']['currentTime']>600 and e['detail']['paused'] is False and e['at']<'2026-10-23T07:00:00' for e in engine))
advance=[e for e in engine if '2026-10-23T07:00:22'<e['at']<'2026-10-23T07:01:00' and e['detail']['paused'] is False]
check('恢复后无再次拖动的原生时钟660到670',len(advance)>=2 and advance[-1]['detail']['currentTime']-advance[0]['detail']['currentTime']>9 and advance[0]['detail']['currentTime']>=658,advance)
failed=[c for c in ui['checks'] if not c['passed']]
check('晚采样诊断原失败保留并有结束样本',len(failed)==1 and failed[0]['name']=='没有再次拖动时原生引擎继续增长' and any(e['name']=='lateAdvanceSampleDiagnostic' for e in ui['observations']) and engine[-1]['detail']['currentTime']==0 and engine[-1]['detail']['paused'] is True)
report['clientCheckCounts']=dict(passed=len(ui['checks'])-len(failed),diagnosticFailures=len(failed),finished=bool(ui.get('finishedAt')))
business=bundle.read_json(ROOT/'验收记录'/('M6_TC16_TC31_业务复核_'+run+'.json'))
unique={c['name']:c for c in business['checks']}
check('六订单检查三媒体检查三停用会话检查均通过',len(unique)==12 and all(c['passed'] for c in unique.values()))
report['businessCheckCounts']=dict(uniqueChecks=len(unique),recordedChecks=len(business['checks']),duplicatePreambleChecks=len(business['checks'])-len(unique))

before=bundle.read_json(private/'main-before-private.json');after=main_state()
check('中断后恢复主项目全部27表四配置106媒体仍保持',after==before,dict(tables=len(after['tables']),configs=len(after['configs']),media=len(after['media'])))
report['mainSnapshotSha256']=hashlib.sha256(json.dumps(after,sort_keys=True,separators=(',',':')).encode()).hexdigest()
for port in [18095,15179,18097,18098,bundle.read_json(Path(cfg['demoDirectory'])/'database-private.json')['dbPort']]:
    with socket.socket() as connection:check('独立测试监听已释放 '+str(port),connection.connect_ex(('127.0.0.1',port))!=0)
for port,path in [(8081,'/actuator/health'),(5173,'/')]:
    connection=http.client.HTTPConnection('127.0.0.1',port,timeout=10)
    try:
        connection.request('GET',path);response=connection.getresponse();response.read();check('主服务恢复HTTP就绪 '+str(port),response.status==200)
    finally:connection.close()

sources={}
for group in ['components/audio-panel/index','pages/booking/index']:
    for suffix in ['js','json','wxml','wxss']:
        relative=group+'.'+suffix;original=ROOT/'miniprogram'/relative
        if not original.exists():continue
        expected=bundle.sha(original)
        for name,project in cfg['projects'].items():check(name+'副本生产源码一致 '+relative,bundle.sha(Path(project['path'])/relative)==expected)
        sources['miniprogram/'+relative]=expected
for relative in ['scripts/demo_environment.py','scripts/backup_bundle.py','backend/target/tourism-0.1.0.jar','tests/fixtures/media/demo-guide.mp3']:
    sources[relative]=bundle.sha(ROOT/relative)
snapshots={bundle.sha(p):p.relative_to(ROOT).as_posix() for p in (ROOT/'验收记录/脚本快照').glob('TC16_TC31*')}
check('实际执行runtime有对应字节快照',network['sourceSha256'] in snapshots,dict(sha256=network['sourceSha256'],snapshot=snapshots.get(network['sourceSha256'])))
check('客户端执行工具字节一致',ui['driverSha256']==bundle.sha(ROOT/'tests/resilience_ui.cjs'))
check('各HTTP复核执行版本有对应字节',all(item['sha256'] in snapshots for item in business.get('phaseSources',[])))
for file in (ROOT/'tests').glob('*resilience*.py'):ast.parse(file.read_text(encoding='utf-8'));sources[file.relative_to(ROOT).as_posix()]=bundle.sha(file)
report['sources']=sources
save()
print(json.dumps(dict(report=out.name,checks=len(report['checks']),passed=sum(c['passed'] for c in report['checks']),client=report['clientCheckCounts'],business=report['businessCheckCounts']),ensure_ascii=False))

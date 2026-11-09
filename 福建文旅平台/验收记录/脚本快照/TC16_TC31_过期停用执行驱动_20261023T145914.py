"""只验证本轮独立网络故障实例；不改正式库/配置，凭证不进入公共报告。"""
import datetime as dt
import hashlib
import http.client
import json
from pathlib import Path
import sys
import time

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t40_demo import material

active=bundle.read_json(ROOT/'.local/resilience-active.json')
private=Path(active['directory']); cfg=bundle.read_json(private/'runtime-private.json')
bundle.require(cfg['runId']==active['runId'],'轮次不匹配')
directory=Path(cfg['demoDirectory'])
db,fixture,credentials=material(directory)
bundle.require(db.profile['dbPort'] not in (3306,3307),'拒绝正式数据库')
out=ROOT/'验收记录'/('M6_TC16_TC31_业务复核_'+cfg['runId']+'.json')
report=bundle.read_json(out) if out.exists() else dict(runId=cfg['runId'],scope='isolated HTTP/SQL; no phone or real WeChat identity claim',sourceSha256=bundle.sha(__file__),checks=[],observations=[])
report.setdefault('phaseSources',[]).append(dict(phase=sys.argv[1],sha256=bundle.sha(__file__)))

def save():demo.atomic(out,report)

def check(name,passed,evidence=None):
    report['checks'].append(dict(at=dt.datetime.now().astimezone().isoformat(),name=name,passed=bool(passed),evidence=evidence));save()
    bundle.require(passed,name)

def raw(path,method='GET',body=None,token=None,port=18095,extra=None):
    headers={'Content-Type':'application/json'}
    if token:headers['Authorization']='Bearer '+token
    if extra:headers.update(extra)
    connection=http.client.HTTPConnection('127.0.0.1',port,timeout=20)
    try:
        connection.request(method,path,None if body is None else json.dumps(body).encode(),headers)
        response=connection.getresponse();data=response.read()
        try:value=json.loads(data)
        except ValueError:value=None
        return response.status,value,len(data)
    finally:connection.close()

def order():
    network=bundle.read_json(private/'network.json')['events']
    first=[x for x in network if x['kind']=='committedOrderResponseDiscarded']
    retry=[x for x in network if x['kind']=='orderRetryForwarded' and x['upstreamStatus']==200]
    check('首次确实提交201且未发送HTTP响应',len(first)==1 and first[0]['upstreamStatus']==201 and first[0]['code']=='OK' and first[0]['downstreamResponseBytes']==0,first)
    check('界面重试使用相同请求号及原始请求字节摘要',len(retry)==1 and retry[0]['requestKey']==first[0]['requestKey'] and retry[0]['payloadSha256']==first[0]['payloadSha256'],retry)
    check('重试200返回原订单号',retry[0]['returnedOrderNo']==first[0]['committedRowProof'][1])
    body=bundle.read_json(private/'first-order-request-private.json');body.update(quantity=3,expectedAmountCents=3600)
    # The loss proxy is only needed for the UI loss/replay pair. Negative API
    # tests target the same isolated backend directly, preserving real HTTP409.
    status,value,_=raw('/api/v1/orders','POST',body,fixture['sessions'][0]['token'])
    check('相同请求号更换载荷409冲突',status==409 and value.get('code')=='IDEMPOTENCY_CONFLICT',dict(status=status,code=value.get('code')))
    proof=db.sql("SELECT COUNT(*),SUM(quantity),SUM(amount_cents),(SELECT COUNT(*) FROM order_event WHERE action='CREATE'),(SELECT SUM(held_count) FROM ticket_inventory),(SELECT SUM(sold_count) FROM ticket_inventory),(SELECT SUM(quantity) FROM order_inventory WHERE state='HELD') FROM booking_order")
    check('真实重试及冲突后仅一订单/CREATE/两份HELD',proof=='1\t2\t2400\t1\t2\t0\t2',proof.split('\t'))
    status,value,_=raw('/api/v1/me/orders/'+retry[0]['returnedOrderNo'],'GET',token=fixture['sessions'][0]['token'])
    check('同一会话可读取重试订单',status==200 and value['data']['amountCents']==2400)

def expired():
    old=bundle.read_json(private/'first-audio-url-private.json')
    now=time.time();check('未改TTL自然等待旧签名到期',now>old['expiresAtEpoch'],dict(nowEpoch=now,expiresAtEpoch=old['expiresAtEpoch'],secondsAfterExpiry=now-old['expiresAtEpoch']))
    status,value,_=raw(old['path'],port=18098,extra={'Range':'bytes=3900000-3904095'})
    check('自然过期旧音频Range真实401拒绝',status==401 and value.get('code')=='MEDIA_LINK_EXPIRED',dict(status=status,code=value.get('code'),range='bytes=3900000-3904095',signedPathSha256=hashlib.sha256(old['path'].encode()).hexdigest()))
    status,value,_=raw('/api/v1/spots/'+cfg['longAudio']['spotId']+'/audios',token=fixture['sessions'][0]['token'])
    fresh=value['data'][0]['url']
    status,_,size=raw(fresh,extra={'Range':'bytes=3900000-3904095'})
    check('新签名真实Range206与4096字节',status==206 and size==4096,dict(status=status,bytes=size,signedPathSha256=hashlib.sha256(fresh.encode()).hexdigest()))
    report['observations'].append(dict(name='直接HTTP换链与客户端回放测试分开计数',at=dt.datetime.now().astimezone().isoformat()));save()

def disable():
    status,value,_=raw('/api/v1/admin/auth/login','POST',dict(username=credentials['adminUser'],password=credentials['adminPassword']))
    bundle.require(status==200,'隔离管理员登录失败');admin=value['data']['token']
    path='/api/v1/admin/spots/'+cfg['longAudio']['spotId']+'/audios'
    status,value,_=raw(path,token=admin);bundle.require(status==200,'讲解读取失败')
    audios=value['data']['items'];audio=next(a for a in audios if a['id']==cfg['longAudio']['audioId'])
    body={key:audio[key] for key in ['assetId','title','transcript','sortOrder','version']};body['status']='DISABLED'
    status,value,_=raw('/api/v1/admin/audios/'+audio['id'],'PUT',body,admin)
    check('正常管理接口停用讲解',status==200,dict(status=status,code=value.get('code')))
    raw('/api/v1/admin/auth/logout','POST',token=admin)
    status,value,_=raw('/api/v1/spots/'+cfg['longAudio']['spotId']+'/audios',token=fixture['sessions'][0]['token'])
    check('停用后公开讲解为空',status==200 and value['data']==[],dict(status=status,listCount=len(value['data'])))
    order_no=db.sql('SELECT order_no FROM booking_order')
    status,value,_=raw('/api/v1/me/orders/'+order_no,token=fixture['sessions'][0]['token'])
    check('媒体过期和停用后原业务会话仍可读本人订单',status==200 and value['code']=='OK')

def cancel():
    order_no=db.sql('SELECT order_no FROM booking_order')
    status,value,_=raw('/api/v1/me/orders/'+order_no+'/cancel','POST',dict(reason='隔离验收完成'),fixture['sessions'][0]['token'])
    check('测试订单正常取消后两份库存释放',status==200 and db.sql('SELECT SUM(held_count)+SUM(sold_count) FROM ticket_inventory')=='0')

if __name__=='__main__':
    globals()[sys.argv[1]]()
    print(json.dumps(dict(report=out.name,passed=sum(c['passed'] for c in report['checks']),total=len(report['checks'])),ensure_ascii=False))

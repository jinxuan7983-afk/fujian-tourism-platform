"""TC16/TC31真实网络故障环境；不改wx回调、时钟、TTL或正式配置。

独立18095后端/随机MySQL，由既有Demo初始化；18097订单丢响应代理，
18098媒体及受控旧描述符代理。控制文件仅存在本轮私有目录，所有trace去凭证。
"""
import datetime as dt
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import socket
import struct
import sys
import threading
import time
from urllib.parse import urlsplit, parse_qs
import uuid

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t39_restore import main_state

LOSS_PORT,AUDIO_PORT=18097,18098
PRIVATE=None
STOP=threading.Event()
LOCK=threading.RLock()
REPORT={}
INSTANCE=None
FIRST_ORDER=None
LONG_ASSET=None
LONG_SPOT=None
STALE_LIST_USED=False


def event(kind,**fields):
    with LOCK:
        REPORT['events'].append(dict(kind=kind,at=dt.datetime.now().astimezone().isoformat(),monotonic=time.monotonic(),**fields))
        demo.atomic(PRIVATE/'network.json',REPORT)


def controls():
    return bundle.read_json(PRIVATE/'control.json')


def reset_connection(connection):
    # Real transport close, with no downstream HTTP response bytes. No wx mock.
    try:connection.setsockopt(socket.SOL_SOCKET,socket.SO_LINGER,struct.pack('hh',1,0))
    except OSError:pass
    connection.close()


class Handler(BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'
    def log_message(self,*args):pass
    def do_GET(self):self.forward()
    def do_POST(self):self.forward()
    def do_PATCH(self):self.forward()
    def do_PUT(self):self.forward()
    def do_HEAD(self):self.forward()
    def forward(self):
        global FIRST_ORDER, STALE_LIST_USED
        path=urlsplit(self.path)
        if not path.path.startswith(('/api/v1/','/actuator/health')) or path.netloc:
            self.send_error(400);return
        length=int(self.headers.get('Content-Length','0'))
        if length<0 or length>21*1024*1024:self.send_error(413);return
        body=self.rfile.read(length) if length else None
        loss=self.server.server_port==LOSS_PORT and self.command=='POST' and path.path=='/api/v1/orders'
        metadata={}
        if loss:
            value=json.loads(body);key=value.get('clientRequestId','')
            bundle.require(str(uuid.UUID(key))==key,'请求号不是规范UUID')
            metadata=dict(requestKey=key,payloadSha256=hashlib.sha256(body).hexdigest(),quantity=value.get('quantity'),amountCents=value.get('expectedAmountCents'))
            with LOCK:
                first=FIRST_ORDER is None
                if first:
                    FIRST_ORDER=metadata
                    demo.atomic(PRIVATE/'first-order-request-private.json',value)
                elif not controls()['allowOrderRetry']:
                    event('orderRetryBlockedBeforeHumanAction',**metadata)
                    self.close_connection=True;reset_connection(self.connection);return
        upstream=http.client.HTTPConnection('127.0.0.1',demo.API_PORT,timeout=30)
        headers={key:value for key,value in self.headers.items() if key.lower() not in ('host','connection','transfer-encoding','proxy-connection')}
        headers['Connection']='close'
        try:
            upstream.request(self.command,self.path,body,headers)
            response=upstream.getresponse()
            if loss:
                data=response.read();envelope=json.loads(data)
                if first:
                    proof=INSTANCE.db.sql("SELECT COUNT(*),MIN(order_no),SUM(quantity),SUM(amount_cents) FROM booking_order WHERE user_id=1 AND client_request_id='"+key+"'")
                    row=proof.split('\t');order=envelope.get('data',{})
                    valid=(response.status==201 and envelope.get('code')=='OK' and row==['1',order.get('orderNo'),str(value['quantity']),str(value['expectedAmountCents'])])
                    if not valid:
                        event('firstOrderValidationFailed',upstreamStatus=response.status,code=envelope.get('code'),committedRowProof=row,**metadata)
                        self.send_data(response,data)
                        bundle.require(False,'首次提交的HTTP与SQL不一致')
                    event('committedOrderResponseDiscarded',upstreamStatus=response.status,code=envelope.get('code'),committedRowProof=proof.split('\t'),downstreamResponseBytes=0,**metadata)
                    self.close_connection=True;reset_connection(self.connection);return
                event('orderRetryForwarded',upstreamStatus=response.status,code=envelope.get('code'),returnedOrderNo=(envelope.get('data') or {}).get('orderNo'),**metadata)
                self.send_data(response,data);return
            if path.path==('/api/v1/spots/'+str(LONG_SPOT)+'/audios'):
                data=response.read()
                envelope=json.loads(data);rows=envelope.get('data')
                success=response.status==200 and envelope.get('code')=='OK' and isinstance(rows,list)
                saved=PRIVATE/'first-audio-list-private.json'
                if success and not saved.exists():demo.atomic(saved,envelope)
                mode=controls().get('audioListMode','live')
                with LOCK:
                    stale=success and mode=='stale_once' and not STALE_LIST_USED
                    if stale:STALE_LIST_USED=True
                if stale:
                    cached=bundle.read_json(saved)
                    bundle.require(cached.get('code')=='OK' and isinstance(cached.get('data'),list),'旧描述符不是成功列表')
                    value=dict(envelope,data=cached['data'])
                    for item in value['data']:
                        # Non-signature query parameter avoids the IDE's local file cache.
                        # exp/signature and all business fields are kept unchanged.
                        item['url']+='&cacheProbe='+uuid.uuid4().hex
                    data=json.dumps(value,ensure_ascii=False).encode()
                    self.send_response(response.status)
                    self.send_header('Content-Type','application/json;charset=UTF-8')
                    self.send_header('Content-Length',str(len(data)))
                    self.send_header('Connection','close');self.end_headers()
                    self.wfile.write(data);self.wfile.flush();self.close_connection=True
                else:self.send_data(response,data)
                event('audioListResponse',upstreamStatus=response.status,mode='stale_descriptor_replay_with_cache_nonce' if stale else 'live',listCount=len(value['data'] if stale else rows) if isinstance(rows,list) else 0)
                return
            media=path.path==('/api/v1/media/'+str(LONG_ASSET))
            if media:
                query=parse_qs(path.query);expiry=int(query.get('exp',['0'])[0])
                data=response.read()
                meta=dict(method=self.command,upstreamStatus=response.status,range=self.headers.get('Range'),expiresAtEpoch=expiry,requestAtEpoch=time.time(),signedPathSha256=hashlib.sha256(self.path.encode()).hexdigest(),bodyBytes=len(data),authenticated=bool(self.headers.get('Authorization')))
                if response.status not in (200,206):
                    try:meta['code']=json.loads(data).get('code')
                    except (ValueError,TypeError):pass
                event('audioRequest',**meta)
                if not (PRIVATE/'first-audio-url-private.json').exists():
                    demo.atomic(PRIVATE/'first-audio-url-private.json',dict(path=self.path,expiresAtEpoch=expiry))
                if response.status==401 and meta.get('code')=='MEDIA_LINK_EXPIRED' and controls().get('delayExpiredResponseSeconds',0):
                    STOP.wait(min(5,float(controls()['delayExpiredResponseSeconds'])))
                self.send_headers(response)
                if self.command=='HEAD':return
                if response.status not in (200,206):self.wfile.write(data);self.wfile.flush();return
                rate=int(controls()['audioBytesPerSecond'])
                bundle.require(1000<=rate<=10000000,'限速配置无效')
                generation=int(controls()['cutAudioGeneration'])
                started=time.monotonic();sent=0;last_sample=started
                for offset in range(0,len(data),4096):
                    if STOP.is_set():break
                    if int(controls()['cutAudioGeneration'])>generation:
                        event('explicitAudioTransportCut',bytesSent=sent,requestSignedPathSha256=meta['signedPathSha256'])
                        reset_connection(self.connection);self.close_connection=True;return
                    self.wfile.write(data[offset:offset+4096]);self.wfile.flush();sent+=min(4096,len(data)-offset)
                    if time.monotonic()-last_sample>=30:
                        event('audioStreamProgress',bytesSent=sent,elapsedSeconds=time.monotonic()-started,rateLimitBytesPerSecond=rate,requestSignedPathSha256=meta['signedPathSha256']);last_sample=time.monotonic()
                    STOP.wait(max(0,sent/rate-(time.monotonic()-started)))
                event('audioStreamFinished',bytesSent=sent,elapsedSeconds=time.monotonic()-started,requestSignedPathSha256=meta['signedPathSha256'])
                return
            data=response.read();self.send_data(response,data)
        except (OSError,TimeoutError):
            event('transportClosed',method=self.command,path=path.path)
            self.close_connection=True
        finally:upstream.close()

    def send_headers(self,response):
        self.send_response(response.status)
        for key,value in response.getheaders():
            if key.lower() not in ('connection','transfer-encoding','keep-alive','date','server'):
                self.send_header(key,value)
        self.send_header('Connection','close');self.end_headers();self.close_connection=True
    def send_data(self,response,data):
        self.send_headers(response)
        if self.command!='HEAD':self.wfile.write(data);self.wfile.flush()


def prepare_long(instance,fixture):
    cfg=bundle.read_json(instance.private/'credentials-private.json')
    token=instance.api('/admin/auth/login','POST',dict(username=cfg['adminUser'],password=cfg['adminPassword']))['token']
    long_file=PRIVATE/'long-audio-private.mp3'
    # Repetition of the tracked, playable self-written 25s synthetic audio.
    # AudioMeta parses each MP3 frame; no fabricated duration field is supplied.
    source=ROOT/'tests/fixtures/media/demo-guide.mp3'
    long_file.write_bytes(source.read_bytes()*28)
    asset=instance.upload(long_file,'AUDIO',token)
    spot=instance.api('/admin/spots','POST',dict(categoryId='1',name='TC31·长音轨隔离验收',city='福州',address='合成测试地址',latitude=26.0806,longitude=119.2965,summary='仅隔离验收，非真实文旅资源。',description='自然等待媒体签名过期，不改时钟或签名有效期。',openHours='仅测试',coverAssetId='1',galleryAssetIds=[],tagIds=[]),token)
    instance.api('/admin/spots/'+spot['id']+'/status','PATCH',dict(version=spot['version'],status='PUBLISHED'),token)
    audio=instance.api('/admin/spots/'+spot['id']+'/audios','POST',dict(assetId=asset,title='TC31·超过10分钟的合成讲解',transcript='项目自撰25秒合成讲解重复28次，专用于自然签名到期与拖动恢复测试；不是景区官方音频。',sortOrder=1,status='ENABLED'),token)
    instance.api('/admin/auth/logout','POST',token=token)
    bundle.require(audio['durationSeconds']>600,'长音轨不足10分钟')
    event('longAudioPrepared',assetId=asset,spotId=spot['id'],audioId=audio['id'],durationSeconds=audio['durationSeconds'],fileBytes=long_file.stat().st_size,sourceAudioSha256=bundle.sha(source),longAudioSha256=bundle.sha(long_file),repeatCount=28)
    return dict(spotId=spot['id'],audioId=audio['id'],assetId=asset,durationSeconds=audio['durationSeconds'])


def clone(instance,fixture,purpose,port,long_audio):
    target=PRIVATE/('mini-'+purpose)
    shutil.copytree(instance.private/'miniprogram',target,ignore=shutil.ignore_patterns('project.private.config.json'))
    app=target/'app.js';text=app.read_text(encoding='utf-8');bundle.require(text.count('127.0.0.1:18095')==1,'副本API不明确');app.write_text(text.replace('127.0.0.1:18095','127.0.0.1:'+str(port)),encoding='utf-8')
    session=target/'utils/session.js';text=session.read_text(encoding='utf-8');bundle.require(text.count(fixture['storageKey'])==1,'副本会话键不明确');session.write_text(text.replace(fixture['storageKey'],fixture['storageKey']+'-'+purpose),encoding='utf-8')
    pc=bundle.read_json(target/'project.config.json');pc['projectname']=purpose+'-'+instance.run_id;demo.atomic(target/'project.config.json',pc)
    if purpose=='TC31':
        page=target/'pages/verification-audio';page.mkdir()
        (page/'index.json').write_text(json.dumps(dict(navigationBarTitleText='TC31·自然过期验收',usingComponents={'audio-panel':'/components/audio-panel/index'}),ensure_ascii=False),encoding='utf-8')
        (page/'index.js').write_text('Page({})',encoding='utf-8')
        (page/'index.wxml').write_text('<view style="padding:32rpx"><view>TC31 独立合成音轨 · 自然等待10分钟签名</view><view>复用未改动的讲解组件，不改时钟或微信回调。</view><audio-panel id="tc31-audio" spot-id="'+long_audio['spotId']+'"/></view>',encoding='utf-8')
        appcfg=bundle.read_json(target/'app.json');appcfg['pages'].append('pages/verification-audio/index');demo.atomic(target/'app.json',appcfg)
    return dict(path=str(target),storageKey=fixture['storageKey']+'-'+purpose,port=port,projectname=pc['projectname'])


def main():
    global PRIVATE,REPORT,INSTANCE,LONG_ASSET,LONG_SPOT
    demo.BASE.mkdir(parents=True,exist_ok=True)
    for port in [demo.API_PORT,demo.ADMIN_PORT,LOSS_PORT,AUDIO_PORT]:demo.port_free(port)
    lock=bundle.plain_path(demo.BASE/'runner.lock').open('a+b');lock.seek(0)
    import msvcrt
    msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
    demo.JOB=demo.job_guard()
    INSTANCE=demo.Demo()
    PRIVATE=ROOT/'.local'/('resilience-'+INSTANCE.run_id);PRIVATE.mkdir()
    REPORT.update(runId=INSTANCE.run_id,scope='real isolated HTTP faults; no clock/TTL/wx callback replacement; 3306 untouched, 3307 read-only fingerprint',sourceSha256=bundle.sha(__file__),events=[],checks=[])
    demo.atomic(PRIVATE/'main-before-private.json',main_state())
    servers=[]
    try:
        INSTANCE.start()
        fixture=bundle.read_json(INSTANCE.private/'fixture-private.json')
        long_audio=prepare_long(INSTANCE,fixture);LONG_ASSET=long_audio['assetId'];LONG_SPOT=long_audio['spotId']
        demo.atomic(PRIVATE/'control.json',dict(allowOrderRetry=False,audioBytesPerSecond=10000000,cutAudioGeneration=0,audioListMode='live',delayExpiredResponseSeconds=0))
        projects={purpose:clone(INSTANCE,fixture,purpose,port,long_audio) for purpose,port in [('TC16',LOSS_PORT),('TC31',AUDIO_PORT)]}
        config=dict(runId=INSTANCE.run_id,demoDirectory=str(INSTANCE.private),privateDirectory=str(PRIVATE),projects=projects,fixture=fixture,longAudio=long_audio)
        demo.atomic(PRIVATE/'runtime-private.json',config)
        demo.atomic(ROOT/'.local/resilience-active.json',dict(runId=INSTANCE.run_id,directory=str(PRIVATE)))
        for port in [LOSS_PORT,AUDIO_PORT]:
            server=ThreadingHTTPServer(('127.0.0.1',port),Handler);server.daemon_threads=True;servers.append(server)
            threading.Thread(target=server.serve_forever,daemon=True).start()
        event('ready',projects={p:{k:v for k,v in values.items() if k!='storageKey'} for p,values in projects.items()},longAudio=long_audio,dbPort=INSTANCE.profile['dbPort'])
        print(json.dumps(dict(ready=True,runId=INSTANCE.run_id,privateDirectory=str(PRIVATE)),ensure_ascii=False),flush=True)
        while not (PRIVATE/'STOP').exists() and not (INSTANCE.private/'STOP.json').exists():
            bundle.require(all(p.poll() is None for p in [INSTANCE.mysql,INSTANCE.backend,INSTANCE.admin]),'本轮服务提前退出')
            time.sleep(.5)
    finally:
        STOP.set()
        for server in servers:server.shutdown();server.server_close()
        INSTANCE.stop()
        same=main_state()==bundle.read_json(PRIVATE/'main-before-private.json')
        REPORT['checks'].append(dict(name='主27表/四配置/媒体全树摘要不变',passed=same))
        REPORT['finishedAt']=dt.datetime.now().astimezone().isoformat()
        demo.atomic(PRIVATE/'network.json',REPORT)
        (ROOT/'验收记录'/('M6_TC16_TC31_网络与隔离_'+INSTANCE.run_id+'.json')).write_text(json.dumps(REPORT,ensure_ascii=False,indent=2),encoding='utf-8')
        lock.close()


if __name__=='__main__':
    try:main()
    except KeyboardInterrupt:print('已停止本轮隔离环境。')
    except Exception as error:
        print('隔离网络验收失败：'+(str(error) if isinstance(error,RuntimeError) else type(error).__name__),file=sys.stderr);sys.exit(1)

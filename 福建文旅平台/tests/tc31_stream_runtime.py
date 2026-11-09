"""Isolated AAC/M4A progressive-playback capability probe; real TTL is unchanged.

Keeps the previous resilience runner frozen. Adds per-request transport evidence,
one shared bandwidth budget per probe phase, real decoded media and run markers.
"""
import datetime as dt
import hashlib
import http.client
import math
from pathlib import Path
import socket
import subprocess
import threading
import time
import uuid
from urllib.parse import parse_qs, urlsplit

import resilience_runtime as runtime

bundle, demo, ROOT = runtime.bundle, runtime.demo, runtime.ROOT
FFMPEG = Path('D:/Program Files/oopz/ffmpeg.exe')
CASES = {}
BUDGETS = {}
BUDGET_LOCK = threading.Lock()
ORIGINAL_CLONE = runtime.clone
SOURCES = {p.relative_to(ROOT).as_posix(): bundle.sha(p) for p in [
    Path(__file__), ROOT/'tests/resilience_runtime.py', ROOT/'scripts/demo_environment.py',
    ROOT/'scripts/backup_bundle.py', ROOT/'tests/t39_restore.py',
    *sorted((ROOT/'miniprogram/components/audio-panel').glob('index.*'))]}


def reserve(phase, rate, count):
    with BUDGET_LOCK:
        value = BUDGETS.setdefault(phase, dict(start=time.monotonic(), count=0, rate=rate))
        bundle.require(value['rate']==rate, '拒绝在活动传输阶段改变总限速')
        value['count'] += count
        delay = value['start'] + value['count']/rate-time.monotonic()
    return runtime.STOP.wait(max(0, delay))


class StreamHandler(runtime.Handler):
    def forward(self):
        parsed=urlsplit(self.path)
        case=next((v for v in CASES.values() if parsed.path in [
            '/api/v1/media/'+v['assetId'], '/api/v1/spots/'+v['spotId']+'/audios']),None)
        if case is None or self.command not in ('GET','HEAD'):
            return super().forward()
        request_id=uuid.uuid4().hex
        is_media=parsed.path.startswith('/api/v1/media/')
        kind='audio' if is_media else 'list'
        requested=time.time()
        cfg=runtime.controls(); phase=cfg.get('streamPhase','FAST')
        rate=int(cfg.get('streamRateBytesPerSecond',10000000))
        bundle.require(1000<=rate<=10000000,'总带宽配置无效')
        common=dict(requestId=request_id,case=case['case'],phase=phase,method=self.command,
            requestAtEpoch=requested,signedPathSha256=hashlib.sha256(self.path.encode()).hexdigest(),
            range=self.headers.get('Range'))
        if not is_media:
            runtime.event('streamListRequest',**common)
        connection=http.client.HTTPConnection('127.0.0.1',demo.API_PORT,timeout=30)
        sent=0;data=b'';complete=False;status=None
        try:
            headers={k:v for k,v in self.headers.items() if k.lower() not in
                ('host','connection','transfer-encoding','proxy-connection')}
            connection.request(self.command,self.path,headers=headers)
            response=connection.getresponse();status=response.status;data=response.read()
            if is_media:
                common.update(expiresAtEpoch=int(parse_qs(parsed.query).get('exp',['0'])[0]),
                    upstreamStatus=status,bodyBytes=len(data),contentRange=response.getheader('Content-Range'),
                    contentLength=response.getheader('Content-Length'),contentType=response.getheader('Content-Type'))
                if status not in (200,206):
                    try:common['code']=runtime.json.loads(data).get('code')
                    except (ValueError,TypeError):pass
                runtime.event('streamAudioRequest',**common)
            else:
                runtime.event('streamListResponse',upstreamStatus=status,bodyBytes=len(data),mode='live',**common)
            self.send_headers(response)
            if self.command=='HEAD':complete=True;return
            if not is_media or status not in (200,206):
                self.wfile.write(data);self.wfile.flush();sent=len(data);complete=True;return
            last=time.monotonic()
            for offset in range(0,len(data),4096):
                chunk=data[offset:offset+4096]
                if reserve(phase,rate,len(chunk)):
                    break
                self.wfile.write(chunk);self.wfile.flush();sent+=len(chunk)
                if time.monotonic()-last>=2:
                    runtime.event('streamBytesSent',requestId=request_id,case=case['case'],phase=phase,
                        bytesSent=sent,bodyBytes=len(data),rateBytesPerSecond=rate)
                    last=time.monotonic()
            complete=sent==len(data)
        except (OSError,TimeoutError) as error:
            runtime.event('streamClientOrUpstreamClosed',requestId=request_id,case=case['case'],
                phase=phase,errorType=type(error).__name__,bytesSent=sent)
            self.close_connection=True
        finally:
            connection.close()
            if is_media:
                runtime.event('streamResponseEnded',requestId=request_id,case=case['case'],phase=phase,
                    bytesSent=sent,bodyBytes=len(data),upstreamStatus=status,
                    completeBodyHandedToSocket=complete,stopRequested=runtime.STOP.is_set())


def prepare(instance, fixture):
    private=runtime.PRIVATE
    source=ROOT/'tests/fixtures/media/demo-guide.mp3'
    target=private/'single-encoded-faststart-private.m4a'
    command=[str(FFMPEG),'-hide_banner','-nostdin','-n','-loglevel','error',
        '-stream_loop','-1','-i',str(source),'-t','1200','-vn','-c:a','aac','-b:a','96k',
        '-ar','24000','-ac','1','-movflags','+faststart',str(target)]
    encoded=subprocess.run(command,capture_output=True,timeout=180,creationflags=subprocess.CREATE_NO_WINDOW)
    (private/'encode-private.log').write_bytes(encoded.stdout+encoded.stderr)
    bundle.require(encoded.returncode==0,'真实AAC编码失败，保留私有日志')
    decoded=subprocess.run([str(FFMPEG),'-hide_banner','-nostdin','-v','error','-i',str(target),
        '-f','null','-'],capture_output=True,timeout=180,creationflags=subprocess.CREATE_NO_WINDOW)
    (private/'decode-private.log').write_bytes(decoded.stdout+decoded.stderr)
    bundle.require(decoded.returncode==0,'M4A完整解码失败')
    data=target.read_bytes();boxes=[];offset=0
    while offset+8<=len(data):
        size=int.from_bytes(data[offset:offset+4],'big')
        bundle.require(size>=8 and offset+size<=len(data),'MP4顶层盒子损坏')
        boxes.append(dict(type=data[offset+4:offset+8].decode('ascii'),offset=offset,size=size))
        offset+=size
    bundle.require(offset==len(data) and 128<len(data)<20*1024*1024,'M4A大小/盒子尾部无效')
    bundle.require(next(b['offset'] for b in boxes if b['type']=='moov')<
        next(b['offset'] for b in boxes if b['type']=='mdat'),'moov未位于mdat前')
    credentials=bundle.read_json(instance.private/'credentials-private.json')
    token=instance.api('/admin/auth/login','POST',dict(username=credentials['adminUser'],password=credentials['adminPassword']))['token']
    try:
        for purpose in ['FAST','SHAPED','NATURAL']:
            boundary='TC31'+uuid.uuid4().hex
            body=('--'+boundary+'\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nAUDIO\r\n--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="guide.m4a"\r\nContent-Type: audio/mp4\r\n\r\n').encode()+data+('\r\n--'+boundary+'--\r\n').encode()
            conn=http.client.HTTPConnection('127.0.0.1',demo.API_PORT,timeout=40)
            try:
                conn.request('POST','/api/v1/assets',body,{'Authorization':'Bearer '+token,
                    'Content-Type':'multipart/form-data; boundary='+boundary})
                response=conn.getresponse();value=runtime.json.loads(response.read())
                bundle.require(response.status==201 and value.get('code')=='OK','隔离M4A上传失败')
                asset=value['data']
            finally:conn.close()
            spot=instance.api('/admin/spots','POST',dict(categoryId='1',name='TC31·M4A能力探测·'+purpose,
                city='福州',address='合成测试地址',latitude=26.0806,longitude=119.2965,
                summary='仅隔离合成音轨能力探测',description='不修改签名TTL、微信回调或正式数据。',
                openHours='仅测试',coverAssetId='1',galleryAssetIds=[],tagIds=[]),token)
            instance.api('/admin/spots/'+spot['id']+'/status','PATCH',dict(version=spot['version'],status='PUBLISHED'),token)
            audio=instance.api('/admin/spots/'+spot['id']+'/audios','POST',dict(assetId=asset['id'],
                title='TC31·20分钟合成讲解·'+purpose,transcript='项目自撰25秒合成讲解循环并单次编码为AAC/M4A，仅用于隔离验收。',
                sortOrder=1,status='ENABLED'),token)
            bundle.require(audio['durationSeconds']==1200,'后端真实M4A时长不符')
            CASES[purpose]=dict(case=purpose,spotId=spot['id'],audioId=audio['id'],assetId=asset['id'],
                durationSeconds=audio['durationSeconds'],fileBytes=len(data),
                probeRateBytesPerSecond=math.ceil(len(data)/audio['durationSeconds']*1.2))
    finally:instance.api('/admin/auth/logout','POST',token=token)
    runtime.REPORT.update(streamEntrypointSha256=SOURCES['tests/tc31_stream_runtime.py'],sourceFiles=SOURCES,
        streamCases=CASES,media=dict(sourceSha256=bundle.sha(source),encodedSha256=bundle.sha(target),
            ffmpegSha256=bundle.sha(FFMPEG),durationSeconds=1200,bytes=len(data),boxes=boxes,
            encodeExitCode=encoded.returncode,fullDecodeExitCode=decoded.returncode))
    runtime.event('streamMediaPrepared',cases=CASES,media=runtime.REPORT['media'])
    return CASES['NATURAL']


def clone(*args):
    value=ORIGINAL_CLONE(*args)
    target=Path(value['path']);app=target/'app.js';text=app.read_text(encoding='utf-8')
    bundle.require(text.count('globalData: {')==1,'运行标记插入点不唯一')
    app.write_text(text.replace('globalData: {','globalData: { verificationRunId: '+runtime.json.dumps(runtime.INSTANCE.run_id)+','),encoding='utf-8')
    if args[2]=='TC31':
        page=target/'pages/verification-audio'
        (page/'index.js').write_text("Page({data:{spotId:''},onLoad(o){this.setData({spotId:o.spotId})}})",encoding='utf-8')
        (page/'index.wxml').write_text('<view style="padding:32rpx">TC31 隔离合成音轨能力探测<audio-panel wx:if="{{spotId}}" id="tc31-audio" spot-id="{{spotId}}"/></view>',encoding='utf-8')
    return value


def main():
    runtime.prepare_long=prepare;runtime.clone=clone;runtime.Handler=StreamHandler
    runtime.main()
    bundle.require(all(bundle.sha(ROOT/p)==h for p,h in SOURCES.items()),'执行期间源码变化')
    bundle.require(runtime.INSTANCE.public['status']=='stopped' and not runtime.INSTANCE.public['cleanupErrors'],
        '隔离服务未正常停止')
    bundle.require(all(c['passed'] for c in runtime.REPORT['checks']),'主环境保护失败')
    print(runtime.json.dumps(dict(stopped=True,runId=runtime.INSTANCE.run_id,sourceFilesUnchanged=True)),flush=True)


if __name__=='__main__':
    main()

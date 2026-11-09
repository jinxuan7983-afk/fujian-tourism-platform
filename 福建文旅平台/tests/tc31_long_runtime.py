"""Natural long-audio acceptance fixture, with unchanged production 600-second TTL.

One production audio-panel lists three different 1200-second media assets. A is
played for over ten minutes; B/C remain cold until their original links expire.
All normal traffic is live and full speed. The optional one-shot U14 HTTP503 is
an explicitly injected transport fixture, never described as a natural failure.
No stale list replay, media URL rewrite, clock change or native callback patch.
"""
import datetime as dt
import hashlib
import http.client
from pathlib import Path
import subprocess
import sys
import time
import uuid
from urllib.parse import parse_qs, urlsplit

import resilience_runtime as runtime

bundle, demo, ROOT = runtime.bundle, runtime.demo, runtime.ROOT
FFMPEG = Path('D:/Program Files/oopz/ffmpeg.exe')
CASES = {}
ORIGINAL_CLONE = runtime.clone
SOURCES = {p.relative_to(ROOT).as_posix(): bundle.sha(p) for p in [
    Path(__file__), ROOT / 'tests/resilience_runtime.py',
    ROOT / 'scripts/demo_environment.py', ROOT / 'scripts/backup_bundle.py',
    ROOT / 'tests/t39_restore.py',
    *sorted((ROOT / 'miniprogram/components/audio-panel').glob('index.*'))]}


class LongAudioHandler(runtime.Handler):
    def forward(self):
        parsed = urlsplit(self.path)
        if self.command not in ('GET', 'HEAD'):
            return super().forward()
        media = next((c for c in CASES.values()
                      if parsed.path == '/api/v1/media/' + c['assetId']), None)
        list_request = bool(CASES) and parsed.path == (
            '/api/v1/spots/' + CASES['A']['spotId'] + '/audios')
        if not media and not list_request:
            return super().forward()

        request_id = uuid.uuid4().hex
        common = dict(requestId=request_id, case=media['case'] if media else 'LIST',
                      method=self.command, requestAtEpoch=time.time(),
                      signedPathSha256=hashlib.sha256(self.path.encode()).hexdigest(),
                      range=self.headers.get('Range'))
        if media:
            common['expiresAtEpoch'] = int(parse_qs(parsed.query).get('exp', ['0'])[0])

        # The sole fault control defaults off. Consume it once before answering;
        # no upstream request is made for this deliberately injected response.
        if list_request and self.command == 'GET':
            with runtime.LOCK:
                control = runtime.controls()
                inject = control.get('failNextAudioList') is True
                if inject:
                    control['failNextAudioList'] = False
                    demo.atomic(runtime.PRIVATE / 'control.json', control)
            if inject:
                value = dict(code='SERVICE_UNAVAILABLE', data=None, errorDetails=None,
                             requestId='tc31-injected-' + request_id,
                             serverTime=dt.datetime.now().astimezone().isoformat())
                data = runtime.json.dumps(value).encode('utf-8')
                runtime.event('longListResponse', upstreamStatus=None,
                              downstreamStatus=503, code=value['code'], mode='injected_once_503',
                              injected=True, bodyBytes=len(data), **common)
                self.send_response(503)
                self.send_header('Content-Type', 'application/json;charset=UTF-8')
                self.send_header('Content-Length', str(len(data)))
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Connection', 'close')
                self.end_headers()
                self.close_connection = True
                sent = 0
                try:
                    self.wfile.write(data)
                    self.wfile.flush()
                    sent = len(data)
                finally:
                    runtime.event('longResponseEnded', upstreamStatus=None, downstreamStatus=503,
                                  bodyBytes=len(data), bytesSent=sent,
                                  completeBodyHandedToSocket=sent == len(data), injected=True,
                                  stopRequested=runtime.STOP.is_set(), **common)
                return

        connection = http.client.HTTPConnection('127.0.0.1', demo.API_PORT, timeout=30)
        data, sent, status, complete = b'', 0, None, False
        try:
            headers = {k: v for k, v in self.headers.items() if k.lower() not in
                       ('host', 'connection', 'transfer-encoding', 'proxy-connection')}
            headers['Connection'] = 'close'
            connection.request(self.command, self.path, headers=headers)
            response = connection.getresponse()
            status = response.status
            data = response.read()
            metadata = dict(upstreamStatus=status, downstreamStatus=status, bodyBytes=len(data),
                            contentRange=response.getheader('Content-Range'),
                            contentLength=response.getheader('Content-Length'),
                            contentType=response.getheader('Content-Type'), injected=False)
            if status not in (200, 206):
                try:
                    metadata['code'] = runtime.json.loads(data).get('code')
                except (ValueError, TypeError, AttributeError):
                    pass
            if media:
                runtime.event('longAudioRequest', **metadata, **common)
                if status == 401 and metadata.get('code') == 'MEDIA_LINK_EXPIRED':
                    delay = min(3, max(0, float(runtime.controls().get('delayExpiredResponseSeconds', 0))))
                    if delay:
                        runtime.event('longExpiredResponseDelay', delaySeconds=delay,
                                      upstreamStatus=status, code=metadata['code'], **common)
                        runtime.STOP.wait(delay)
            else:
                # Only original live backend descriptors are returned. Do not
                # archive the list itself: it contains signed private media URLs.
                metadata['mode'] = 'live'
                if status == 200:
                    envelope = runtime.json.loads(data)
                    rows = envelope.get('data')
                    metadata['listCount'] = len(rows) if isinstance(rows, list) else None
                    if isinstance(rows, list):
                        metadata['audioIds'] = [str(row['id']) for row in rows]
                        descriptors = []
                        for row in rows:
                            signed = urlsplit(row['url'])
                            signed_path = signed.path + ('?' + signed.query if signed.query else '')
                            asset_id = signed.path.rsplit('/', 1)[-1]
                            descriptors.append(dict(
                                audioId=str(row['id']), assetId=asset_id,
                                expiresAtEpoch=int(parse_qs(signed.query).get('exp', ['0'])[0]),
                                signedPathSha256=hashlib.sha256(signed_path.encode()).hexdigest()))
                        metadata['descriptors'] = descriptors
                runtime.event('longListResponse', **metadata, **common)
            self.send_headers(response)
            if self.command == 'HEAD':
                complete = True
                return
            # Full speed, with ordinary client disconnects still observable.
            for offset in range(0, len(data), 65536):
                if runtime.STOP.is_set():
                    break
                chunk = data[offset:offset + 65536]
                self.wfile.write(chunk)
                self.wfile.flush()
                sent += len(chunk)
            complete = sent == len(data)
        except (OSError, TimeoutError) as error:
            runtime.event('longClientOrUpstreamClosed', errorType=type(error).__name__,
                          bytesSent=sent, upstreamStatus=status, **common)
            self.close_connection = True
        finally:
            connection.close()
            runtime.event('longResponseEnded', upstreamStatus=status, downstreamStatus=status,
                          bytesSent=sent, bodyBytes=len(data), completeBodyHandedToSocket=complete,
                          stopRequested=runtime.STOP.is_set(), injected=False, **common)


def prepare(instance, fixture):
    source = ROOT / 'tests/fixtures/media/demo-guide.mp3'
    target = runtime.PRIVATE / 'single-encoded-long-private.m4a'
    encoded = subprocess.run([
        str(FFMPEG), '-hide_banner', '-nostdin', '-n', '-loglevel', 'error',
        '-stream_loop', '-1', '-i', str(source), '-t', '1200', '-vn', '-c:a', 'aac',
        '-b:a', '96k', '-ar', '24000', '-ac', '1', '-movflags', '+faststart', str(target)],
        capture_output=True, timeout=180, creationflags=subprocess.CREATE_NO_WINDOW)
    (runtime.PRIVATE / 'encode-private.log').write_bytes(encoded.stdout + encoded.stderr)
    bundle.require(encoded.returncode == 0, '真实AAC编码失败，保留私有日志')
    decoded = subprocess.run([str(FFMPEG), '-hide_banner', '-nostdin', '-v', 'error',
                              '-i', str(target), '-f', 'null', '-'], capture_output=True,
                             timeout=180, creationflags=subprocess.CREATE_NO_WINDOW)
    (runtime.PRIVATE / 'decode-private.log').write_bytes(decoded.stdout + decoded.stderr)
    bundle.require(decoded.returncode == 0, '长M4A完整解码失败')
    data, boxes, offset = target.read_bytes(), [], 0
    while offset + 8 <= len(data):
        size = int.from_bytes(data[offset:offset + 4], 'big')
        bundle.require(size >= 8 and offset + size <= len(data), 'MP4顶层盒子损坏')
        boxes.append(dict(type=data[offset + 4:offset + 8].decode('ascii'), offset=offset, size=size))
        offset += size
    bundle.require(offset == len(data) and 128 < len(data) < 20 * 1024 * 1024, '长M4A大小/尾部无效')
    bundle.require(next(b['offset'] for b in boxes if b['type'] == 'moov') <
                   next(b['offset'] for b in boxes if b['type'] == 'mdat'), 'moov未在mdat前')
    credentials = bundle.read_json(instance.private / 'credentials-private.json')
    token = instance.api('/admin/auth/login', 'POST', dict(
        username=credentials['adminUser'], password=credentials['adminPassword']))['token']
    try:
        spot = instance.api('/admin/spots', 'POST', dict(
            categoryId='1', name='TC31·长音频自然到期隔离验收', city='福州',
            address='合成测试地址', latitude=26.0806, longitude=119.2965,
            summary='仅隔离合成音轨，非真实文旅资源。',
            description='自然等待600秒，不修改生产时钟、签名有效期或播放器。',
            openHours='仅测试', coverAssetId='1', galleryAssetIds=[], tagIds=[]), token)
        instance.api('/admin/spots/' + spot['id'] + '/status', 'PATCH', dict(
            version=spot['version'], status='PUBLISHED'), token)
        for index, case in enumerate(('A', 'B', 'C'), 1):
            boundary = 'TC31' + uuid.uuid4().hex
            body = ('--' + boundary + '\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nAUDIO\r\n--' + boundary +
                    '\r\nContent-Disposition: form-data; name="file"; filename="long.m4a"\r\nContent-Type: audio/mp4\r\n\r\n').encode() + data + ('\r\n--' + boundary + '--\r\n').encode()
            connection = http.client.HTTPConnection('127.0.0.1', demo.API_PORT, timeout=40)
            try:
                connection.request('POST', '/api/v1/assets', body, {
                    'Authorization': 'Bearer ' + token, 'Content-Type': 'multipart/form-data; boundary=' + boundary})
                response = connection.getresponse()
                envelope = runtime.json.loads(response.read())
                bundle.require(response.status == 201 and envelope.get('code') == 'OK', '隔离长M4A上传失败')
                asset = envelope['data']
            finally:
                connection.close()
            audio = instance.api('/admin/spots/' + spot['id'] + '/audios', 'POST', dict(
                assetId=asset['id'], title='TC31·20分钟合成讲解·' + case,
                transcript='项目自撰25秒合成讲解循环并单次编码为1200秒AAC/M4A；仅用于隔离验收。',
                sortOrder=index, status='ENABLED'), token)
            bundle.require(audio['durationSeconds'] == 1200, '后端真实长M4A时长不符')
            CASES[case] = dict(case=case, spotId=spot['id'], audioId=audio['id'], assetId=asset['id'],
                               durationSeconds=1200, fileBytes=len(data))
    finally:
        instance.api('/admin/auth/logout', 'POST', token=token)
    runtime.REPORT.update(longCases=CASES, longEntrypointSha256=SOURCES['tests/tc31_long_runtime.py'],
                          sourceFiles=SOURCES, longFixtureScope='full-speed natural expiry; optional one-shot explicitly injected list503',
                          media=dict(sourceSha256=bundle.sha(source), encodedSha256=bundle.sha(target),
                                     ffmpegSha256=bundle.sha(FFMPEG), durationSeconds=1200, bytes=len(data),
                                     boxes=boxes, encodeExitCode=encoded.returncode, fullDecodeExitCode=decoded.returncode))
    runtime.event('longMediaPrepared', cases=CASES, media=runtime.REPORT['media'])
    return dict(CASES['A'], cases=CASES)


def clone(instance, fixture, purpose, port, long_audio):
    value = ORIGINAL_CLONE(instance, fixture, purpose, port, long_audio)
    target = Path(value['path'])
    app = target / 'app.js'
    text = app.read_text(encoding='utf-8')
    bundle.require(text.count('globalData: {') == 1, '运行标记插入点不唯一')
    app.write_text(text.replace('globalData: {', 'globalData: { verificationRunId: ' +
                               runtime.json.dumps(runtime.INSTANCE.run_id) + ','), encoding='utf-8')
    if purpose == 'TC31':
        page = target / 'pages/verification-audio'
        (page / 'index.js').write_text("Page({leave(){wx.switchTab({url:'/pages/index/index'})}})", encoding='utf-8')
        (page / 'index.wxml').write_text(
            '<view style="padding:32rpx"><view>TC31 独立长音频自然到期验收</view>'
            '<view>A长播与拖动；B自然过期冷播放恢复；C明确注入一次列表503。</view>'
            '<audio-panel id="tc31-audio" spot-id="' + long_audio['spotId'] + '"/>'
            '<button id="leave-audio" bindtap="leave">返回首页并释放播放器</button></view>', encoding='utf-8')
        control = runtime.controls()
        control['failNextAudioList'] = False
        demo.atomic(runtime.PRIVATE / 'control.json', control)
    return value


def main():
    runtime.prepare_long, runtime.clone, runtime.Handler = prepare, clone, LongAudioHandler
    runtime.main()
    bundle.require(all(bundle.sha(ROOT / p) == expected for p, expected in SOURCES.items()), '执行期间源码变化')
    bundle.require(runtime.INSTANCE.public['status'] == 'stopped' and
                   not runtime.INSTANCE.public['cleanupErrors'], '隔离服务未正常停止')
    bundle.require(all(c['passed'] for c in runtime.REPORT['checks']), '主环境保护失败')
    print(runtime.json.dumps(dict(stopped=True, runId=runtime.INSTANCE.run_id,
                                  sourceFilesUnchanged=True)), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('TC31长音频隔离失败：' + (str(error) if isinstance(error, RuntimeError) else type(error).__name__),
              file=sys.stderr)
        sys.exit(1)

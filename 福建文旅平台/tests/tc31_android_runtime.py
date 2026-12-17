"""Isolated Android audio transport with a fixed, shared bandwidth test budget.

Reuses the unchanged 1200-second A/B/C fixture and ordinary 600-second backend
signatures. Lists and error bodies remain live, unshaped upstream responses.
Successful media bodies alone share one run-wide token bucket. The optional
natural-expiry probe also caps each response to reproduce simultaneous Android
downloads; its receipts cannot qualify as the default full run. No stale URLs,
synthetic 401, deliberate connection cut, native callback or clock replacement.
The existing desktop runner and its source files are not modified.
"""
import argparse
from collections import deque
import hashlib
import http.client
import math
import os
from pathlib import Path
import re
import sys
import threading
import time
import uuid
from urllib.parse import parse_qs, urlsplit

import tc31_long_runtime as long

runtime, bundle, demo, ROOT = long.runtime, long.bundle, long.demo, long.ROOT
BASE_HANDLER, BASE_SERVER = runtime.Handler, runtime.ThreadingHTTPServer
BACKEND_JAR = ROOT / 'backend/target/tourism-0.1.0.jar'
CHUNK_BYTES = 8192
BUDGET = None
SERVERS = []
SOURCES = dict(long.SOURCES)
SOURCES[Path(__file__).relative_to(ROOT).as_posix()] = bundle.sha(__file__)


class SharedBandwidth:
    """FIFO writes share one token bucket, capped at exactly one chunk.

    A successful receipt records when write/flush returned, not a claim about
    bytes received by the phone. Time spent blocked in write earns no credit;
    neither an idle period nor concurrent Range requests can build a large
    catch-up burst. A failed write may have handed an unknown partial chunk to
    the socket; the handler records that uncertainty separately.
    """
    def __init__(self, rate, phase, chunk_bytes=CHUNK_BYTES, *, response_rate=None):
        if not isinstance(rate, int) or not 1000 <= rate <= 10000000:
            raise ValueError('invalid bandwidth rate')
        if not isinstance(chunk_bytes, int) or not 0 < chunk_bytes <= CHUNK_BYTES:
            raise ValueError('invalid bandwidth burst bound')
        if response_rate is not None and (not isinstance(response_rate, int) or not 1000 <= response_rate <= rate):
            raise ValueError('invalid per-response rate')
        self._rate, self.phase, self.capacity = rate, phase, chunk_bytes
        self.response_rate = response_rate
        self._tokens = float(chunk_bytes)
        self._updated = time.monotonic_ns()
        self._condition = threading.Condition()
        self._queue = deque()

    @property
    def rate(self):
        return self._rate

    def for_response(self):
        if self.response_rate is None:
            return self.handoff
        local = SharedBandwidth(self.response_rate, self.phase, self.capacity)

        def handoff(data, write, stop):
            # A client can queue for the shared budget after earning its local
            # permit. Only the shared writer knows when the socket accepted it.
            receipt = None
            def send(chunk):
                nonlocal receipt
                receipt = self.handoff(chunk, write, stop)
            local.handoff(data, send, stop)
            return receipt

        return handoff

    def handoff(self, data, write, stop):
        if not 0 < len(data) <= self.capacity:
            raise ValueError('chunk exceeds shared burst bound')
        ticket = object()
        with self._condition:
            self._queue.append(ticket)
            try:
                while not stop.is_set():
                    if self._queue[0] is not ticket:
                        self._condition.wait(.05)
                        continue
                    now = time.monotonic_ns()
                    self._tokens = min(self.capacity, self._tokens +
                                       (now - self._updated) / 1e9 * self._rate)
                    self._updated = now
                    if self._tokens + 1e-9 < len(data):
                        self._condition.wait(min(.05, (len(data) - self._tokens) / self._rate))
                        continue
                    self._tokens -= len(data)
                    started = time.monotonic_ns()
                    try:
                        write(data)
                    finally:
                        # Do not accrue tokens while a socket write blocks.
                        self._updated = time.monotonic_ns()
                    return dict(bytes=len(data), writeStartedMonotonicNs=started,
                                handedMonotonicNs=self._updated)
                return None
            finally:
                self._queue.remove(ticket)
                self._condition.notify_all()


class DrainingServer(BASE_SERVER):
    """Wait for this runner's request records before the base final report."""
    def __init__(self, *args, **kwargs):
        self.request_threads = set()
        self.request_lock = threading.Lock()
        self.active_requests = 0
        self.drain_failed = False
        super().__init__(*args, **kwargs)
        SERVERS.append(self)

    def process_request(self, *args):
        # Count before starting the worker, so close cannot miss an accepted
        # request whose new thread has not yet had a chance to run.
        with self.request_lock:
            self.active_requests += 1
        try:
            return super().process_request(*args)
        except BaseException:
            with self.request_lock:
                self.active_requests -= 1
            raise

    def process_request_thread(self, *args):
        thread = threading.current_thread()
        with self.request_lock:
            self.request_threads.add(thread)
        try:
            return super().process_request_thread(*args)
        finally:
            with self.request_lock:
                self.request_threads.discard(thread)
                self.active_requests -= 1

    def server_close(self):
        super().server_close()
        deadline = time.monotonic() + 36
        while True:
            with self.request_lock:
                threads = list(self.request_threads)
                active = self.active_requests
            if not active:
                if runtime.PRIVATE is not None:
                    runtime.event('androidStreamServerDrained', port=self.server_port,
                                  activeRequests=0, drainFailed=False)
                return
            if time.monotonic() >= deadline:
                self.drain_failed = True
                if runtime.PRIVATE is not None:
                    runtime.event('androidStreamServerDrained', port=self.server_port,
                                  activeRequests=active, drainFailed=True)
                return  # Base runtime must still stop its owned DB/services.
            for thread in threads:
                thread.join(min(.1, max(0, deadline - time.monotonic())))
            if not threads:
                time.sleep(.005)


class AndroidStreamHandler(BASE_HANDLER):
    def setup(self):
        super().setup()
        # A disconnected/non-reading client cannot hold normal STOP forever.
        # Any timeout is reported as a transport failure, never expiry success.
        self.connection.settimeout(5)

    def forward(self):
        started_mono_ns, started_epoch = time.monotonic_ns(), time.time()
        parsed = urlsplit(self.path)
        case = next((c for c in long.CASES.values()
                     if parsed.path == '/api/v1/media/' + c['assetId']), None)
        is_list = bool(long.CASES) and parsed.path == (
            '/api/v1/spots/' + long.CASES['A']['spotId'] + '/audios')
        if self.command not in ('GET', 'HEAD') or not (case or is_list):
            return BASE_HANDLER.forward(self)
        bundle.require(BUDGET is not None, '共享带宽尚未准备')
        request_id = uuid.uuid4().hex
        common = dict(requestId=request_id, case=case['case'] if case else 'LIST',
                      method=self.command, requestAtEpoch=started_epoch, requestStartedMonotonicNs=started_mono_ns,
                      signedPathSha256=hashlib.sha256(self.path.encode()).hexdigest(),
                      range=self.headers.get('Range'), ifRange=self.headers.get('If-Range'),
                      bandwidthTest=bool(case), phase=BUDGET.phase,
                      rateBytesPerSecond=BUDGET.rate, burstBoundBytes=BUDGET.capacity,
                      injected=False, explicitTransportTruncation=False)
        if case:
            # Keep only a coarse diagnostic, never the raw client identifier.
            agent = self.headers.get('User-Agent', '').lower()
            common['clientHint'] = next((hint for hint in ('wechatdevtools', 'windows', 'android',
                                              'stagefright', 'okhttp') if hint in agent), 'unknown')
            try:
                common['expiresAtEpoch'] = int(parse_qs(parsed.query).get('exp', ['0'])[0])
            except (ValueError, TypeError) as error:
                common['expiresAtEpoch'] = None
                common['expiresAtParseError'] = type(error).__name__
            runtime.event('androidStreamMediaRequestStarted', **common)
        upstream = http.client.HTTPConnection('127.0.0.1', demo.API_PORT, timeout=30)
        data, sent, status, complete = b'', 0, None, False
        downstream_status = None
        pending, last_batch = [], time.monotonic()
        write_uncertain = 0
        error_type = None

        def flush_receipts():
            nonlocal last_batch
            if pending:
                runtime.event('androidStreamSocketHandoffs', handoffs=list(pending),
                              bodyBytesHandedToSocket=sent, **common)
                pending.clear()
            last_batch = time.monotonic()

        def write(chunk):
            nonlocal write_uncertain
            write_uncertain = len(chunk)
            count = self.wfile.write(chunk)
            if count is not None and count != len(chunk):
                raise OSError('partial downstream write')
            self.wfile.flush()
            write_uncertain = 0

        try:
            headers = {k: v for k, v in self.headers.items() if k.lower() not in
                       ('host', 'connection', 'transfer-encoding', 'proxy-connection')}
            headers['Connection'] = 'close'
            upstream.request(self.command, self.path, headers=headers)
            response = upstream.getresponse()
            status, data = response.status, response.read()
            metadata = dict(upstreamStatus=status, intendedDownstreamStatus=status,
                            bodyBytes=len(data), upstreamBodySha256=hashlib.sha256(data).hexdigest(),
                            contentRange=response.getheader('Content-Range'),
                            contentLength=response.getheader('Content-Length'),
                            contentType=response.getheader('Content-Type'),
                            acceptRanges=response.getheader('Accept-Ranges'),
                            etag=response.getheader('ETag'),
                            cacheControl=response.getheader('Cache-Control'))
            if status not in (200, 206):
                try:
                    metadata['code'] = runtime.json.loads(data).get('code')
                except (ValueError, TypeError, AttributeError):
                    pass
            if case:
                runtime.event('androidStreamMediaRequest', shaped=status in (200, 206) and self.command != 'HEAD',
                              **metadata, **common)
            else:
                metadata['mode'] = 'live'
                if status == 200 and self.command != 'HEAD':
                    # Metadata must never alter an upstream HTTP response.
                    # HEAD is empty by protocol; malformed GET payloads are
                    # forwarded unchanged and only lose descriptor metadata.
                    try:
                        rows = runtime.json.loads(data).get('data')
                        metadata['listCount'] = len(rows) if isinstance(rows, list) else None
                        if not isinstance(rows, list):
                            raise TypeError('unexpected list shape')
                        descriptors = []
                        for row in rows:
                            signed = urlsplit(row['url'])
                            signed_path = signed.path + ('?' + signed.query if signed.query else '')
                            descriptors.append(dict(audioId=str(row['id']),
                                assetId=signed.path.rsplit('/', 1)[-1],
                                expiresAtEpoch=int(parse_qs(signed.query).get('exp', ['0'])[0]),
                                signedPathSha256=hashlib.sha256(signed_path.encode()).hexdigest()))
                        metadata['descriptors'] = descriptors
                    except (ValueError, TypeError, KeyError, AttributeError) as error:
                        metadata['metadataParseError'] = type(error).__name__
                runtime.event('androidStreamListResponse', **metadata, **common)
            self.send_headers(response)
            downstream_status = status
            if self.command == 'HEAD':
                complete = True
                return
            if not case or status not in (200, 206):
                # Including real MEDIA_LINK_EXPIRED: preserve the exact body.
                write(data)
                sent, complete = len(data), True
                return
            match = re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)', metadata['contentRange'] or '')
            range_start = int(match[1]) if match else (0 if status == 200 else None)
            handoff = BUDGET.for_response()
            for offset in range(0, len(data), CHUNK_BYTES):
                chunk = data[offset:offset + CHUNK_BYTES]
                receipt = handoff(chunk, write, runtime.STOP)
                if receipt is None:
                    break
                receipt.update(bodyOffset=offset,
                               mediaOffset=range_start + offset if range_start is not None else None)
                pending.append(receipt)
                sent += len(chunk)
                if time.monotonic() - last_batch >= 2:
                    flush_receipts()
            complete = sent == len(data)
        except (OSError, TimeoutError, http.client.HTTPException) as error:
            error_type = type(error).__name__
            self.close_connection = True
            runtime.event('androidStreamClientOrUpstreamClosed', errorType=error_type,
                          bodyBytesHandedToSocket=sent, uncertainPartialWriteMaxBytes=write_uncertain,
                          stopRequested=runtime.STOP.is_set(), **common)
        finally:
            upstream.close()
            flush_receipts()
            runtime.event('androidStreamResponseEnded', upstreamStatus=status,
                          downstreamStatus=downstream_status, bodyBytes=len(data), bytesSent=sent,
                          completeBodyHandedToSocket=complete, stopRequested=runtime.STOP.is_set(),
                          stopTruncated=runtime.STOP.is_set() and not complete,
                          uncertainPartialWriteMaxBytes=write_uncertain, errorType=error_type, **common)


def prepare(instance, fixture, expected_jar_sha256, launcher_id=None, natural_probe=False):
    global BUDGET
    status = bundle.read_json(instance.private / 'status.json')
    bundle.require(status.get('runId') == instance.run_id and status.get('status') == 'ready' and
                   instance.backend.poll() is None and status.get('backendPid') == instance.backend.pid,
                   '隔离 Demo 状态与本轮后端不符')
    jar_sha256 = status.get('jarSha256')
    bundle.require(jar_sha256 == expected_jar_sha256 == bundle.sha(BACKEND_JAR),
                   '隔离 Demo 运行包与验收目标 SHA-256 不符')
    runtime.REPORT['jarSha256'] = jar_sha256
    result = long.prepare(instance, fixture)
    per_second = runtime.REPORT['media']['bytes'] / 1200
    if natural_probe:
        response_rate = math.ceil(per_second * 1.5)
        BUDGET = SharedBandwidth(response_rate * 2, 'ANDROID_RESPONSE_CAPPED_' + instance.run_id,
                                 response_rate=response_rate)
        profile = dict(responseRateBytesPerSecond=response_rate, responseRateFormula='ceil(encodedBytes/1200*1.5)',
                       rateFormula='2*responseRateBytesPerSecond', mode='fixed_per_response_with_shared_ceiling')
    else:
        BUDGET = SharedBandwidth(math.ceil(per_second * 1.2), 'ANDROID_SHARED_FIXED_' + instance.run_id)
        profile = dict(rateFormula='ceil(encodedBytes/1200*1.2)', mode='fixed_per_run_shared_token_bucket')
    runtime.REPORT.update(sourceFiles=SOURCES,
        androidEntrypointSha256=SOURCES[Path(__file__).relative_to(ROOT).as_posix()],
        longFixtureScope='Android explicit shared-bandwidth test; live unchanged backend signatures and media; not an automatic acceptance claim',
        androidBandwidth=dict(phase=BUDGET.phase, runnerPid=os.getpid(), launcherId=launcher_id,
            backendPid=status['backendPid'], jarSha256=jar_sha256, expectedJarSha256=expected_jar_sha256,
            rateBytesPerSecond=BUDGET.rate,
            burstBoundBytes=CHUNK_BYTES, **profile, clock='monotonic_ns',
            listsAndErrorsShaped=False, nativeCallbacksModified=False,
            signaturesModified=False, explicitTransportTruncation=False,
            legacyAudioBytesPerSecondControlIgnored=True))
    runtime.event('androidSharedBandwidthPrepared', **runtime.REPORT['androidBandwidth'])
    return result


def observe_clone_callbacks(source):
    """Log existing callback invocations only in the separate Android test copy.

    A second registration can replace the app's own onError on some runtimes.
    Refuse a changed source layout rather than silently lose a measurement.
    """
    hooks = {
        '      let nativePlaying = false': '''      const tc31Observed = (type) => {
        const app = getApp().globalData, record = app.__tc31Android
        if (!record || record.runId !== app.verificationRunId || record.component !== this || record.context !== context) return
        record.eventCounts[type] = (record.eventCounts[type] || 0) + 1
        if (record.events.length < 256) record.events.push({ type, at: Date.now() })
        const cleanup = app.__tc31AndroidCleanup
        if (type === 'stop' && cleanup && cleanup.observer === record) cleanup.stops += 1
      }
      let nativePlaying = false''',
    }
    for event in ('Play', 'Seeked', 'Ended', 'Error'):
        marker = 'context.on' + event + '(() => {'
        hooks[marker] = marker + " tc31Observed('" + event.lower() + "');"
    for event in ('Stop', 'Pause'):
        marker = 'context.on' + event
        hooks[marker + '(pausePlayback)'] = marker + "(() => { tc31Observed('" + event.lower() + "'); pausePlayback() })"
    for marker, replacement in hooks.items():
        bundle.require(source.count(marker) == 1, '播放器观测插入点不唯一')
        source = source.replace(marker, replacement, 1)
    return source


def clone(*args):
    value = long.clone(*args)
    if args[2] == 'TC31':
        if BUDGET.response_rate is not None:
            component = Path(value['path']) / 'components/audio-panel/index.js'
            source = component.read_text(encoding='utf-8')
            component.write_text(observe_clone_callbacks(source), encoding='utf-8')
            runtime.REPORT['androidBandwidth']['appTelemetryComponentSha256'] = bundle.sha(component)
            runtime.REPORT['androidBandwidth']['appTelemetry'] = 'record existing callbacks in isolated clone only'
        page = Path(value['path']) / 'pages/verification-audio/index.wxml'
        page.write_text('<view style="padding:32rpx"><view>TC31 Android共享带宽隔离验收</view>'
            '<view>同批真实20分钟A/B/C音轨；仅测试网络限速，原签名及播放器保持。</view>'
            '<audio-panel id="tc31-audio" spot-id="' + args[4]['spotId'] + '"/>'
            '<button id="leave-audio" bindtap="leave">返回首页并释放播放器</button></view>', encoding='utf-8')
    return value


def main(launcher_id=None, expected_jar_sha256=None, natural_probe=False):
    jar_sha256 = bundle.sha(BACKEND_JAR)
    expected_jar_sha256 = expected_jar_sha256 or jar_sha256
    bundle.require(jar_sha256 == expected_jar_sha256, '本机运行包与验收目标 SHA-256 不符')
    runtime.prepare_long = lambda instance, fixture: prepare(instance, fixture, expected_jar_sha256, launcher_id, natural_probe)
    runtime.clone = clone
    runtime.Handler, runtime.ThreadingHTTPServer = AndroidStreamHandler, DrainingServer
    runtime.main()
    bundle.require(all(bundle.sha(ROOT / p) == digest for p, digest in SOURCES.items()),
                   'Android长流执行期间源码变化')
    bundle.require(all(not server.drain_failed for server in SERVERS), '请求线程未正常排空')
    bundle.require(runtime.INSTANCE.public['status'] == 'stopped' and
                   not runtime.INSTANCE.public['cleanupErrors'], '隔离服务未正常停止')
    stopped = bundle.read_json(runtime.INSTANCE.private / 'status.json')
    bundle.require(stopped.get('runId') == runtime.INSTANCE.run_id and stopped.get('status') == 'stopped' and
                   stopped.get('backendPid') == runtime.REPORT['androidBandwidth']['backendPid'] and
                   stopped.get('jarSha256') == runtime.REPORT['jarSha256'] == expected_jar_sha256 ==
                   bundle.sha(BACKEND_JAR), '收尾时隔离 Demo 运行包取证不符')
    bundle.require(all(c['passed'] for c in runtime.REPORT['checks']), '主环境保护失败')
    print(runtime.json.dumps(dict(stopped=True, runId=runtime.INSTANCE.run_id,
                                 jarSha256=runtime.REPORT['jarSha256'], sourceFilesUnchanged=True,
                                 requestThreadsDrained=True)), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--launcher-id')
    parser.add_argument('--natural-expiry-probe', action='store_true')
    parser.add_argument('--expected-jar-sha256', type=str.lower)
    args = parser.parse_args()
    if args.launcher_id is not None and not re.fullmatch(r'[0-9a-f]{32}', args.launcher_id):
        parser.error('Invalid launcher id')
    if args.expected_jar_sha256 is not None and not re.fullmatch(r'[0-9a-f]{64}', args.expected_jar_sha256):
        parser.error('Invalid expected JAR SHA-256')
    try:
        main(args.launcher_id, args.expected_jar_sha256, args.natural_expiry_probe)
    except Exception as error:
        print('TC31 Android共享带宽隔离失败：' +
              (str(error) if isinstance(error, RuntimeError) else type(error).__name__), file=sys.stderr)
        sys.exit(1)

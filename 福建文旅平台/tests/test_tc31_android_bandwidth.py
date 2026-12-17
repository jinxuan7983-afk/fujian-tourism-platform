"""Real monotonic/thread tests of the Android fixture's shared transport cap.

These exercise the test proxy, not Android playback or natural-expiry success.
No production file, active runtime, SDK connection, phone or database is touched.
"""
import hashlib
import http.client
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import time
from types import SimpleNamespace
import unittest
from unittest import mock
from urllib.parse import parse_qs, urlsplit

import tc31_android_runtime as fixture
from tc31_android_runtime import SharedBandwidth


class RunJarReceiptTests(unittest.TestCase):
    def test_preparation_uses_jar_digest_from_ready_demo_status(self):
        with TemporaryDirectory() as directory:
            private = Path(directory)
            jar = private / 'backend.jar'
            jar.write_bytes(b'fixture for run provenance')
            digest = hashlib.sha256(jar.read_bytes()).hexdigest()
            backend = SimpleNamespace(pid=321, poll=lambda: None)
            instance = SimpleNamespace(private=private, run_id='this-run', backend=backend)
            status = dict(runId=instance.run_id, status='ready', backendPid=backend.pid, jarSha256=digest)
            status_path = private / 'status.json'
            report = dict(media=dict(bytes=12000000))
            with (mock.patch.object(fixture, 'BACKEND_JAR', jar),
                  mock.patch.object(fixture, 'BUDGET', None),
                  mock.patch.object(fixture.runtime, 'REPORT', report),
                  mock.patch.object(fixture.runtime, 'event') as event,
                  mock.patch.object(fixture.long, 'prepare', return_value={'assetId': 'A'}) as prepare_media):
                for invalid in [dict(runId='old-run'), dict(status='starting'),
                                dict(backendPid=999), dict(jarSha256='0' * 64)]:
                    with self.subTest(invalid=invalid):
                        status_path.write_text(json.dumps({**status, **invalid}), encoding='utf-8')
                        with self.assertRaises(RuntimeError):
                            fixture.prepare(instance, {}, digest, 'launcher')
                prepare_media.assert_not_called()
                event.assert_not_called()
                self.assertNotIn('jarSha256', report)

                status_path.write_text(json.dumps(status), encoding='utf-8')
                self.assertEqual(fixture.prepare(instance, {}, digest, 'launcher'), {'assetId': 'A'})
                self.assertEqual(report['jarSha256'], digest)
                self.assertEqual(report['androidBandwidth']['jarSha256'], digest)
                self.assertEqual(report['androidBandwidth']['expectedJarSha256'], digest)
                self.assertEqual(report['androidBandwidth']['backendPid'], backend.pid)
                event.assert_called_once_with('androidSharedBandwidthPrepared', **report['androidBandwidth'])
                self.assertEqual(report['androidBandwidth']['rateBytesPerSecond'], 12000)
                fixture.prepare(instance, {}, digest, 'launcher', natural_probe=True)
                self.assertEqual(report['androidBandwidth']['rateBytesPerSecond'], 30000)
                self.assertEqual(report['androidBandwidth']['responseRateBytesPerSecond'], 15000)
                self.assertEqual(report['androidBandwidth']['mode'], 'fixed_per_response_with_shared_ceiling')

    def test_probe_observes_only_existing_registrations_in_the_clone(self):
        source = (fixture.ROOT / 'miniprogram/components/audio-panel/index.js').read_text(encoding='utf-8')
        clone = fixture.observe_clone_callbacks(source)
        self.assertEqual(source.count('context.on'), clone.count('context.on'))
        self.assertIn("tc31Observed('error'); if (active())", clone)
        self.assertIn("tc31Observed('stop'); pausePlayback()", clone)
        self.assertNotIn('tc31Observed', source)
        for changed in (source.replace('context.onError', 'context.unavailable'), source + source):
            with self.assertRaises(RuntimeError):
                fixture.observe_clone_callbacks(changed)


class SharedBandwidthTests(unittest.TestCase):
    def assert_window_bound(self, receipts, rate, capacity):
        receipts = sorted(receipts, key=lambda r: r['handedMonotonicNs'])
        for start in range(len(receipts)):
            count = 0
            for end in range(start, len(receipts)):
                count += receipts[end]['bytes']
                elapsed = (receipts[end]['handedMonotonicNs'] -
                           receipts[start]['handedMonotonicNs']) / 1e9
                # Sub-byte rounding tolerance, not another thread's chunk.
                self.assertLessEqual(count, capacity + rate * elapsed + 1)

    def test_three_concurrent_requests_share_one_real_window_budget(self):
        rate, capacity = 16384, 1024
        budget = SharedBandwidth(rate, 'test-concurrent', capacity)
        barrier, stop = threading.Barrier(3), threading.Event()
        receipts, errors = [], []
        def request():
            try:
                barrier.wait(timeout=2)
                for _ in range(4):
                    receipt = budget.handoff(b'x' * capacity, lambda data: None, stop)
                    receipts.append(receipt)
            except BaseException as error:
                errors.append(error)
        threads = [threading.Thread(target=request) for _ in range(3)]
        start = time.monotonic()
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=4)
        self.assertFalse(any(t.is_alive() for t in threads))
        self.assertEqual(errors, [])
        self.assertEqual(len(receipts), 12)
        self.assertGreaterEqual(time.monotonic() - start, 11 * capacity / rate)
        self.assert_window_bound(receipts, rate, capacity)

    def test_idle_time_cannot_accumulate_more_than_one_chunk(self):
        rate, capacity = 16384, 1024
        budget, stop = SharedBandwidth(rate, 'test-idle', capacity), threading.Event()
        budget.handoff(b'x' * capacity, lambda data: None, stop)
        time.sleep(.2)  # Enough credit for several chunks in an uncapped clock.
        receipts = [budget.handoff(b'x' * capacity, lambda data: None, stop) for _ in range(5)]
        self.assert_window_bound(receipts, rate, capacity)
        elapsed = (receipts[-1]['handedMonotonicNs'] - receipts[0]['handedMonotonicNs']) / 1e9
        self.assertGreaterEqual(elapsed, 4 * capacity / rate)

    def test_stop_cancels_waiting_queue_without_another_socket_write(self):
        budget, stop = SharedBandwidth(1000, 'test-stop', 1000), threading.Event()
        calls, receipts = [], []
        budget.handoff(b'x' * 1000, lambda data: calls.append(len(data)), stop)
        threads = [threading.Thread(target=lambda: receipts.append(
            budget.handoff(b'x' * 1000, lambda data: calls.append(len(data)), stop))) for _ in range(3)]
        for thread in threads:
            thread.start()
        time.sleep(.03)
        stopped_at = time.monotonic()
        stop.set()
        for thread in threads:
            thread.join(timeout=.3)
        self.assertFalse(any(t.is_alive() for t in threads))
        self.assertLess(time.monotonic() - stopped_at, .3)
        self.assertEqual(calls, [1000])
        self.assertEqual(receipts, [None, None, None])

    def test_failed_write_releases_queue_and_cannot_bank_blocked_time(self):
        rate, capacity = 10000, 1000
        budget, stop = SharedBandwidth(rate, 'test-write-error', capacity), threading.Event()
        def broken_write(data):
            time.sleep(.12)
            raise BrokenPipeError('real socket failure stand-in')
        with self.assertRaises(BrokenPipeError):
            budget.handoff(b'x' * capacity, broken_write, stop)
        after_error = time.monotonic()
        receipt = budget.handoff(b'x' * capacity, lambda data: None, stop)
        self.assertIsNotNone(receipt)
        self.assertGreaterEqual(time.monotonic() - after_error, capacity / rate)
        self.assertEqual(list(budget._queue), [])

    def test_rate_is_fixed_and_oversize_chunk_rejected(self):
        budget = SharedBandwidth(15377, 'fixed')
        with self.assertRaises(AttributeError):
            budget.rate = 20000
        with self.assertRaises(ValueError):
            budget.handoff(b'x' * 8193, lambda data: None, threading.Event())

    def test_parallel_response_caps_still_use_one_shared_writer_and_keep_real_receipts(self):
        budget = SharedBandwidth(20000, 'split', chunk_bytes=1000, response_rate=10000)
        stop = threading.Event()
        left, right = budget.for_response(), budget.for_response()
        start = time.monotonic()
        first = left(b'a' * 1000, lambda data: None, stop)
        second = right(b'b' * 1000, lambda data: None, stop)
        self.assertGreaterEqual(second['writeStartedMonotonicNs'] - first['handedMonotonicNs'], 50_000_000)
        third = right(b'b' * 1000, lambda data: None, stop)
        self.assertGreaterEqual(third['writeStartedMonotonicNs'] - second['handedMonotonicNs'], 100_000_000)
        self.assertGreaterEqual(time.monotonic() - start, .15)
        stop.set()
        self.assertIsNone(left(b'a' * 1000, self.fail, stop))
        with self.assertRaises(ValueError):
            SharedBandwidth(20000, 'bad', response_rate=20001)


class UpstreamFixture(BaseHTTPRequestHandler):
    """An explicit HTTP unit-test upstream, not a business/expiry substitute."""
    protocol_version = 'HTTP/1.1'
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.reply()

    def do_HEAD(self):
        self.reply()

    def reply(self):
        self.server.requests.append(dict(method=self.command, path=self.path,
            range=self.headers.get('Range'), ifRange=self.headers.get('If-Range')))
        parsed = urlsplit(self.path)
        status, extra = 200, {}
        if parsed.path == '/api/v1/spots/spot-1/audios':
            body, content_type = self.server.list_body, 'application/json'
        else:
            exp = parse_qs(parsed.query).get('exp', [''])[0]
            content_type = 'audio/mp4'
            if exp == '1':
                status, body, content_type = 401, self.server.expired_body, 'application/json'
            elif exp == 'bad-number':
                status, body, content_type = 422, b'{"code":"INVALID_ARGUMENT","data":null}', 'application/json'
            elif self.headers.get('Range') == 'bytes=128-255':
                status, body = 206, self.server.media[128:256]
                extra['Content-Range'] = 'bytes 128-255/' + str(len(self.server.media))
            else:
                body = self.server.media
            extra['Accept-Ranges'] = 'bytes'
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        for key, value in extra.items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)
        self.close_connection = True


class HeaderFailureHandler(fixture.AndroidStreamHandler):
    def send_headers(self, response):
        if self.server.fail_headers:
            raise BrokenPipeError('unit-test header socket failure')
        return super().send_headers(response)


class CountingBudget(SharedBandwidth):
    def __init__(self):
        super().__init__(10000000, 'http-test-fixed')
        self.calls = 0

    def handoff(self, *args):
        self.calls += 1
        return super().handoff(*args)


class AndroidStreamHttpTests(unittest.TestCase):
    def setUp(self):
        self.upstream = ThreadingHTTPServer(('127.0.0.1', 0), UpstreamFixture)
        self.upstream.daemon_threads = True
        self.upstream.requests = []
        self.upstream.media = bytes(range(256)) * 80
        self.upstream.expired_body = b'{"code":"MEDIA_LINK_EXPIRED","requestId":"unit-expired","data":null}'
        self.upstream.list_body = json.dumps(dict(code='OK', data=[dict(id='audio-1',
            url='/api/v1/media/asset-1?exp=9999999999&signature=unit-only')])).encode()
        self.events, self.budget = [], CountingBudget()
        patches = [
            mock.patch.object(fixture.demo, 'API_PORT', self.upstream.server_port),
            mock.patch.object(fixture.long, 'CASES', {'A': dict(case='A', assetId='asset-1', spotId='spot-1')}),
            mock.patch.object(fixture, 'BUDGET', self.budget),
            mock.patch.object(fixture, 'SERVERS', []),
            mock.patch.object(fixture.runtime, 'PRIVATE', None),
            mock.patch.object(fixture.runtime, 'STOP', threading.Event()),
            mock.patch.object(fixture.runtime, 'event', lambda kind, **fields:
                              self.events.append(dict(kind=kind, **fields)))]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        self.proxy = fixture.DrainingServer(('127.0.0.1', 0), HeaderFailureHandler)
        self.proxy.daemon_threads = True
        self.proxy.fail_headers = False
        self.threads = [threading.Thread(target=server.serve_forever,
            kwargs={'poll_interval': .01}, daemon=True) for server in (self.upstream, self.proxy)]
        for thread in self.threads:
            thread.start()

    def tearDown(self):
        fixture.runtime.STOP.set()
        for server in (self.proxy, self.upstream):
            server.shutdown()
            server.server_close()
        for thread in self.threads:
            thread.join(timeout=2)

    def request(self, path, method='GET', headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.proxy.server_port, timeout=3)
        try:
            connection.request(method, path, headers=headers or {})
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def ended(self):
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            rows = [e for e in self.events if e['kind'] == 'androidStreamResponseEnded']
            if rows:
                return rows[-1]
            time.sleep(.005)
        self.fail('no terminal response record')

    def test_live_list_get_keeps_exact_body_and_descriptors_without_budget(self):
        status, headers, body = self.request('/api/v1/spots/spot-1/audios')
        self.assertEqual((status, body), (200, self.upstream.list_body))
        self.assertEqual(int(headers['Content-Length']), len(body))
        row = next(e for e in self.events if e['kind'] == 'androidStreamListResponse')
        self.assertEqual(row['upstreamBodySha256'], hashlib.sha256(body).hexdigest())
        self.assertEqual(row['intendedDownstreamStatus'], 200)
        self.assertNotIn('downstreamStatus', row)
        self.assertEqual(len(row['descriptors']), 1)
        self.assertEqual(self.ended()['downstreamStatus'], 200)
        self.assertEqual(self.budget.calls, 0)

    def test_list_head_preserves_status_content_length_and_empty_body(self):
        status, headers, body = self.request('/api/v1/spots/spot-1/audios', 'HEAD')
        self.assertEqual((status, body), (200, b''))
        self.assertEqual(int(headers['Content-Length']), len(self.upstream.list_body))
        row = next(e for e in self.events if e['kind'] == 'androidStreamListResponse')
        self.assertNotIn('metadataParseError', row)
        self.assertNotIn('descriptors', row)
        self.assertEqual(self.ended()['downstreamStatus'], 200)
        self.assertEqual(self.budget.calls, 0)

    def test_media_head_has_no_body_and_consumes_no_bandwidth(self):
        status, headers, body = self.request('/api/v1/media/asset-1?exp=9999999999', 'HEAD')
        self.assertEqual((status, body), (200, b''))
        self.assertEqual(int(headers['Content-Length']), len(self.upstream.media))
        self.assertEqual(self.ended()['bytesSent'], 0)
        self.assertEqual(self.budget.calls, 0)

    def test_capped_response_preserves_bytes_and_keeps_only_coarse_client_hint(self):
        with mock.patch.object(fixture, 'BUDGET', SharedBandwidth(2000000, 'test', response_rate=1000000)):
            status, headers, body = self.request('/api/v1/media/asset-1?exp=9999999999',
                                               headers={'User-Agent': 'Android private-device-name/1.0'})
        self.assertEqual(status, 200)
        self.assertEqual(body, self.upstream.media)
        self.assertEqual(self.ended()['clientHint'], 'android')
        self.assertNotIn('private-device-name', str(self.events))
        self.assertEqual(self.ended()['bytesSent'], len(body))
        self.assertTrue(self.ended()['completeBodyHandedToSocket'])

    def test_original_expired_401_body_is_unshaped_and_exact(self):
        status, headers, body = self.request('/api/v1/media/asset-1?exp=1')
        self.assertEqual((status, body), (401, self.upstream.expired_body))
        row = next(e for e in self.events if e['kind'] == 'androidStreamMediaRequest')
        self.assertEqual(row['code'], 'MEDIA_LINK_EXPIRED')
        self.assertFalse(row['shaped'])
        self.assertFalse(row['injected'])
        self.assertEqual(self.ended()['downstreamStatus'], 401)
        self.assertEqual(self.budget.calls, 0)

    def test_range_206_keeps_headers_bytes_offsets_and_shared_budget(self):
        status, headers, body = self.request('/api/v1/media/asset-1?exp=9999999999',
            headers={'Range': 'bytes=128-255', 'If-Range': 'unit-etag'})
        self.assertEqual((status, body), (206, self.upstream.media[128:256]))
        self.assertEqual(headers['Content-Range'], 'bytes 128-255/' + str(len(self.upstream.media)))
        self.assertEqual(self.upstream.requests[-1]['ifRange'], 'unit-etag')
        self.assertTrue(self.ended()['completeBodyHandedToSocket'])
        handoff = next(e for e in self.events if e['kind'] == 'androidStreamSocketHandoffs')['handoffs'][0]
        self.assertEqual((handoff['mediaOffset'], handoff['bytes']), (128, 128))
        self.assertEqual(self.budget.calls, 1)

    def test_media_ingress_is_visible_before_delayed_upstream_response(self):
        upstream_reached, allow_response = threading.Event(), threading.Event()
        reply = UpstreamFixture.reply

        def delayed(handler):
            upstream_reached.set()
            allow_response.wait(timeout=3)
            reply(handler)

        with mock.patch.object(UpstreamFixture, 'reply', delayed), ThreadPoolExecutor(max_workers=1) as pool:
            request = pool.submit(self.request, '/api/v1/media/asset-1?exp=9999999999', 'GET', {'Range': 'bytes=128-255'})
            try:
                self.assertTrue(upstream_reached.wait(timeout=2))
                self.assertEqual([row['kind'] for row in self.events], ['androidStreamMediaRequestStarted'])
                ingress = self.events[0]
            finally:
                allow_response.set()
            self.assertEqual(request.result(timeout=3)[0], 206)
            terminal = self.ended()
            metadata = next(row for row in self.events if row['kind'] == 'androidStreamMediaRequest')
            first_write = next(row for row in self.events if row['kind'] == 'androidStreamSocketHandoffs')['handoffs'][0]
            self.assertEqual({row['requestId'] for row in (ingress, metadata, terminal)}, {ingress['requestId']})
            self.assertEqual({row['requestStartedMonotonicNs'] for row in (ingress, metadata, terminal)}, {ingress['requestStartedMonotonicNs']})
            self.assertLessEqual(ingress['requestStartedMonotonicNs'], first_write['writeStartedMonotonicNs'])

    def test_header_socket_failure_cannot_claim_a_downstream_status(self):
        self.proxy.fail_headers = True
        with self.assertRaises(http.client.RemoteDisconnected):
            self.request('/api/v1/spots/spot-1/audios')
        row = self.ended()
        self.assertEqual(row['upstreamStatus'], 200)
        self.assertIsNone(row['downstreamStatus'])
        self.assertFalse(row['completeBodyHandedToSocket'])

    def test_bad_exp_is_forwarded_and_preserves_original_upstream_rejection(self):
        status, headers, body = self.request('/api/v1/media/asset-1?exp=bad-number')
        self.assertEqual((status, body), (422, b'{"code":"INVALID_ARGUMENT","data":null}'))
        self.assertIn('exp=bad-number', self.upstream.requests[-1]['path'])
        row = next(e for e in self.events if e['kind'] == 'androidStreamMediaRequest')
        self.assertIsNone(row['expiresAtEpoch'])
        self.assertEqual(row['expiresAtParseError'], 'ValueError')
        self.assertEqual(self.ended()['downstreamStatus'], 422)

    def test_invalid_json_200_list_is_forwarded_with_parse_error_metadata(self):
        self.upstream.list_body = b'not-json\xff'
        status, headers, body = self.request('/api/v1/spots/spot-1/audios')
        self.assertEqual((status, body), (200, self.upstream.list_body))
        row = next(e for e in self.events if e['kind'] == 'androidStreamListResponse')
        self.assertIn('metadataParseError', row)
        self.assertEqual(row['upstreamBodySha256'], hashlib.sha256(body).hexdigest())
        self.assertEqual(self.ended()['downstreamStatus'], 200)

    def test_empty_200_get_list_is_forwarded_with_original_zero_length(self):
        self.upstream.list_body = b''
        status, headers, body = self.request('/api/v1/spots/spot-1/audios')
        self.assertEqual((status, int(headers['Content-Length']), body), (200, 0, b''))
        row = next(e for e in self.events if e['kind'] == 'androidStreamListResponse')
        self.assertIn('metadataParseError', row)
        self.assertEqual(self.ended()['downstreamStatus'], 200)


if __name__ == '__main__':
    unittest.main(verbosity=2)

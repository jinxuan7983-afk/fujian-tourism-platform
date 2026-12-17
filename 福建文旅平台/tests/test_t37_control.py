import contextlib
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import t37_isolated as runner


class Child:
    def __init__(self):
        self.returncode = None
        self.terminations = 0

    def poll(self):
        return self.returncode

    def terminate(self):
        self.terminations += 1
        self.returncode = 0

    def wait(self, timeout):
        return self.returncode


class T37ControlTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.local = self.root / '.local'
        self.local.mkdir()
        (self.root / '验收记录').mkdir()
        self.command = self.local / 't37-command.json'
        self.ack = self.local / 't37-ack.json'
        self.report = self.root / '验收记录' / ('T37_隔离环境_' + runner.STAMP + '.json')
        self.runtime = self.root / 'runtime'
        self.runtime.mkdir()
        self.source_jar = self.root / 'backend' / 'target' / runner.JAR_NAME
        self.source_jar.parent.mkdir(parents=True)
        self.candidate_jar = self.runtime / runner.JAR_NAME
        patch = mock.patch.multiple(runner, ROOT=self.root, LOCAL=self.local, RUNTIME=self.runtime,
                                    REPORT={'runId': runner.RUN_ID}, PROCESSES=[], STREAMS=[])
        patch.start()
        self.addCleanup(patch.stop)

    def put(self, action, ident, run_id=runner.RUN_ID):
        if run_id is None:
            runner.write_json(self.command, {'id': ident, 'action': action})
        else:
            runner.write_json(self.command, {'id': ident, 'action': action, 'runId': run_id})

    def test_ignores_legacy_finish_wrong_run_and_invalid_commands(self):
        examples = [
            ('finish', 'historical-stop', None),
            ('finish', 'previous', '0' * 32),
            ('unrecognized', 'test', runner.RUN_ID),
            ('finish', '', runner.RUN_ID),
            ('finish', 12, runner.RUN_ID),
        ]
        for action, ident, run_id in examples:
            with self.subTest(action=action, ident=ident, same_run=run_id == runner.RUN_ID):
                self.put(action, ident, run_id)
                self.assertIsNone(runner.read_control(self.command, runner.RUN_ID, set()))
        self.command.write_text('{', encoding='utf-8')
        self.assertIsNone(runner.read_control(self.command, runner.RUN_ID, set()))
        self.command.write_text('[]', encoding='utf-8')
        self.assertIsNone(runner.read_control(self.command, runner.RUN_ID, set()))
        self.put('finish', 'current')
        self.assertEqual(runner.read_control(self.command, runner.RUN_ID, set()), ('current', 'finish'))
        self.assertIsNone(runner.read_control(self.command, runner.RUN_ID, {'current'}))

    def test_processes_current_stop_start_and_finish_in_order(self):
        first, second = Child(), Child()
        motions = iter([('stop-backend', 'one', runner.RUN_ID),
                        ('finish', 'one', runner.RUN_ID),
                        ('start-backend', 'other', '0' * 32),
                        ('start-backend', 'two', runner.RUN_ID),
                        ('finish', 'three', runner.RUN_ID)])
        receipts = []
        self.put('finish', 'previous', None)

        def update(_duration):
            if self.ack.exists():
                receipts.append(json.loads(self.ack.read_text(encoding='utf-8')))
            self.put(*next(motions))

        def restart(_label):
            runner.BACKEND = second

        with mock.patch.object(runner, 'BACKEND', first), mock.patch.object(runner.time, 'sleep', update):
            with mock.patch.object(runner, 'start_backend', side_effect=restart) as start:
                self.assertEqual(runner.watch_controls(Child(), Child()), 'three')
                start.assert_called_once_with('backend-restart-2')
        self.assertEqual(first.terminations, 1)
        self.assertEqual(second.terminations, 0)
        self.assertEqual(
            {(item['runId'], item['id'], item['action'], item['backendRunning']) for item in receipts},
            {(runner.RUN_ID, 'one', 'stop-backend', False), (runner.RUN_ID, 'two', 'start-backend', True)},
        )

    def test_backend_start_and_recovery_use_one_snapshot_after_source_replacement(self):
        original = b'initial backend artifact'
        self.source_jar.write_bytes(original)
        runner.snapshot_backend_jar()
        digest = hashlib.sha256(original).hexdigest()
        with mock.patch.object(runner, 'BACKEND', None):
            with mock.patch.object(runner, 'launch', side_effect=[Child(), Child()]) as launch:
                with mock.patch.object(runner, 'wait_http') as wait:
                    runner.start_backend('backend')
                    self.source_jar.write_bytes(b'rebuilt backend artifact')
                    runner.start_backend('backend-restart-2')
        self.assertEqual(wait.call_count, 2)
        self.assertEqual(self.candidate_jar.read_bytes(), original)
        self.assertEqual(runner.REPORT['jarSha256'], digest)
        self.assertEqual([call.args[0][2] for call in launch.call_args_list],
                         [str(self.candidate_jar)] * 2)
        self.assertEqual(runner.REPORT['backendStarts'], [
            {'label': 'backend', 'jarSha256': digest, 'ready': True},
            {'label': 'backend-restart-2', 'jarSha256': digest, 'ready': True},
        ])

    def test_changed_candidate_cannot_start_backend(self):
        self.source_jar.write_bytes(b'initial backend artifact')
        runner.snapshot_backend_jar()
        self.candidate_jar.write_bytes(b'changed private artifact')
        with mock.patch.object(runner, 'launch') as launch:
            with self.assertRaisesRegex(RuntimeError, '冻结运行包摘要不符'):
                runner.start_backend('backend-restart-2')
        launch.assert_not_called()
        self.assertNotIn('backendStarts', runner.REPORT)

    def test_snapshot_rejects_source_change_while_copying(self):
        self.source_jar.write_bytes(b'initial backend artifact')
        copy = runner.shutil.copyfileobj

        def replace_source(source, target):
            copy(source, target)
            self.source_jar.write_bytes(b'new backend artifact')

        with mock.patch.object(runner.shutil, 'copyfileobj', side_effect=replace_source):
            with self.assertRaisesRegex(RuntimeError, '复制期间源运行包变化'):
                runner.snapshot_backend_jar()
        self.assertNotIn('jarSha256', runner.REPORT)

    def test_snapshot_does_not_overwrite_existing_candidate(self):
        self.source_jar.write_bytes(b'initial backend artifact')
        self.candidate_jar.write_bytes(b'unrelated existing artifact')
        with self.assertRaisesRegex(RuntimeError, '隔离运行包复制失败'):
            runner.snapshot_backend_jar()
        self.assertEqual(self.candidate_jar.read_bytes(), b'unrelated existing artifact')
        self.assertNotIn('jarSha256', runner.REPORT)

    def test_startup_failure_returns_nonzero_and_runs_cleanup(self):
        with mock.patch.object(runner, 'main', side_effect=RuntimeError('隔离服务提前退出')):
            with mock.patch.object(runner, 'stop_owned', return_value=[]) as cleanup:
                with contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(runner.run(), 1)
                cleanup.assert_called_once()
        self.assertFalse(self.ack.exists())
        result = json.loads(self.report.read_text(encoding='utf-8'))
        self.assertFalse(result['complete'])
        self.assertTrue(result['ownedProcessesStopped'])
        self.assertEqual(result['failure'], '隔离服务提前退出')

    def test_finish_acknowledges_only_after_clean_shutdown(self):
        def cleanup():
            self.assertFalse(self.ack.exists())
            return []

        with mock.patch.object(runner, 'main', return_value='finish-current'):
            with mock.patch.object(runner, 'stop_owned', side_effect=cleanup):
                with contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(runner.run(), 0)
        self.assertEqual(json.loads(self.ack.read_text(encoding='utf-8')),
                         {'runId': runner.RUN_ID, 'id': 'finish-current', 'action': 'finish', 'backendRunning': False})
        self.assertTrue(json.loads(self.report.read_text(encoding='utf-8'))['complete'])

    def test_cleanup_failure_cannot_acknowledge_finish(self):
        with mock.patch.object(runner, 'main', return_value='finish-current'):
            with mock.patch.object(runner, 'stop_owned', return_value=['TimeoutExpired']):
                with contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(runner.run(), 1)
        self.assertFalse(self.ack.exists())
        result = json.loads(self.report.read_text(encoding='utf-8'))
        self.assertFalse(result['complete'])
        self.assertEqual(result['cleanupErrors'], ['TimeoutExpired'])

    def test_route_fixture_uses_distinct_published_coordinates_and_anonymous_map(self):
        origin, hidden = {'id': '10'}, {'id': '11'}
        template = {'name': '三坊七巷', 'latitude': 26.081, 'longitude': 119.297, 'coverAssetId': 'origin-cover'}
        items = [{'id': '10', 'latitude': '26.081000', 'longitude': 119.297},
                 {'id': '12', 'latitude': 26.0908, 'longitude': '119.291000'}]
        with (mock.patch.object(runner, 'upload', return_value='destination-cover') as upload,
              mock.patch.object(runner, 'api', side_effect=[{'id': '12', 'version': 0}, {'id': '12'}, {'items': items}]) as api,
              mock.patch.dict(runner.REPORT, checks=[])):
            result = runner.prepare_route_fixture(origin, hidden, template, 'isolated-admin')
            self.assertTrue(runner.REPORT['checks'][0]['passed'])
        self.assertEqual(result, {'originSpotId': '10', 'destinationSpotId': '12'})
        upload.assert_called_once_with(self.root / 'data/demo_catalog/landscape.png', 'RESOURCE_IMAGE', 'isolated-admin')
        self.assertEqual(template['coverAssetId'], 'origin-cover')
        self.assertEqual(api.call_args_list[0].args[2]['coverAssetId'], 'destination-cover')
        self.assertEqual(api.call_args_list[1], mock.call('/admin/spots/12/status', 'PATCH',
                                                        {'version': 0, 'status': 'PUBLISHED'}, 'isolated-admin'))
        self.assertEqual(api.call_args_list[2], mock.call('/map/spots?city=%E7%A6%8F%E5%B7%9E'))

    def test_route_fixture_rejects_visible_draft(self):
        origin, hidden = {'id': '10'}, {'id': '11'}
        template = {'latitude': 26.081, 'longitude': 119.297}
        items = [{'id': item_id, 'latitude': latitude, 'longitude': longitude} for item_id, latitude, longitude in
                 [('10', 26.081, 119.297), ('11', 26.081, 119.297), ('12', 26.0908, 119.291)]]
        with (mock.patch.object(runner, 'upload', return_value='destination-cover'),
              mock.patch.object(runner, 'api', side_effect=[{'id': '12', 'version': 0}, {'id': '12'}, {'items': items}]),
              mock.patch.dict(runner.REPORT, checks=[])):
            with self.assertRaisesRegex(RuntimeError, '未发布地点不可见'):
                runner.prepare_route_fixture(origin, hidden, template, 'isolated-admin')
            self.assertFalse(runner.REPORT['checks'][0]['passed'])


if __name__ == '__main__':
    unittest.main()

"""T37 订单专用测试。真实 HTTP/MySQL 复测入口为 t37_isolated.py --test-workflows。"""
import contextlib
import datetime as dt
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock
import urllib.error
import uuid

import t37_isolated as runner
import t37_workflows as samples


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.today = dt.date(2026, 12, 16)
        self.data = Path('t37-20261216T025632Z-aabbccdd/data').resolve()

    def test_auto_mode_uses_no_developer_configuration(self):
        private = dict.fromkeys(['WECHAT_APP_SECRET', 'TENCENT_MAP_KEY', 'APP_WECHAT_APP_SECRET',
                                 'SPRING_APPLICATION_JSON', 'SPRING_PROFILES_ACTIVE', 'SPRING_DATASOURCE_URL',
                                 'JAVA_TOOL_OPTIONS', 'DB_PASSWORD'], 'fixture')
        with (mock.patch.dict(runner.os.environ, private),
              mock.patch.object(Path, 'read_text') as read):
            env = runner.backend_environment(True)
        read.assert_not_called()
        self.assertTrue(private.keys().isdisjoint(env))
        self.assertEqual(env['SPRING_CONFIG_LOCATION'], 'classpath:/application.yml')
        self.assertEqual(env['ROUTE_FALLBACK_ENABLED'], 'false')

    def test_interactive_secrets_only_reach_backend_from_selected_files(self):
        inherited = dict.fromkeys([
            'SPRING_DATASOURCE_URL', 'SPRING_APPLICATION_JSON', 'JAVA_TOOL_OPTIONS',
            'NODE_OPTIONS', 'WECHAT_APP_SECRET', 'TENCENT_MAP_KEY', 'DB_PASSWORD',
            'VITE_PRIVATE', 'HTTP_PROXY', 'TOURISM_API_PROXY'], 'inherited')
        with (mock.patch.dict(runner.os.environ, dict(inherited, PATH='system'), clear=True),
              mock.patch.object(runner, 'API_BASE', 'http://127.0.0.1:18087'),
              mock.patch.object(Path, 'read_text', side_effect=[
                  '{"appId":"fixture","appSecret":"from-file"}',
                  '{"key":"map-fixture","timeoutMs":1234}']) as read):
            self.assertEqual(runner.system_environment(), {'PATH': 'system'})
            self.assertEqual(runner.vite_environment(),
                             {'PATH': 'system', 'TOURISM_API_PROXY': runner.API_BASE})
            read.assert_not_called()
            self.assertEqual(runner.backend_environment(False), {
                'PATH': 'system', 'SPRING_CONFIG_LOCATION': 'classpath:/application.yml',
                'WECHAT_APP_ID': 'fixture', 'WECHAT_APP_SECRET': 'from-file',
                'TENCENT_MAP_KEY': 'map-fixture', 'TENCENT_MAP_TIMEOUT_MS': '1234'})

    def test_no_proxy_and_no_http_redirect_even_with_authorization(self):
        handlers = runner.LOCAL_HTTP.handlers
        self.assertFalse(any(isinstance(h, runner.urllib.request.ProxyHandler)
                             and h.proxies for h in handlers))
        redirect = mock.MagicMock(code=302, msg='redirect', closed=False)
        redirect.read.return_value = b''
        redirect.info.return_value = {'location': 'http://127.0.0.1:8081/api/v1'}
        with (mock.patch.object(runner.urllib.request.HTTPHandler, 'do_open',
                                side_effect=[redirect]) as send,
              self.assertRaisesRegex(RuntimeError, '302')):
            runner.api('/example', token='synthetic')
        send.assert_called_once()
        request = send.call_args.args[1]
        self.assertFalse(request.has_proxy())
        self.assertEqual(request.full_url, runner.API_BASE + '/api/v1/example')

    def test_media_and_health_checks_use_same_local_opener(self):
        child = mock.Mock()
        child.poll.return_value = None
        with (mock.patch.object(runner.LOCAL_HTTP, 'open') as request,
              mock.patch.object(Path, 'read_bytes', return_value=b'fixture')):
            response = request.return_value.__enter__.return_value
            response.read.return_value = b'{"data":{"id":"21"}}'
            response.status = 200
            self.assertEqual(runner.upload(Path('cover.png'), 'RESOURCE_IMAGE', 'synthetic'), '21')
            runner.wait_http(runner.API_BASE + '/actuator/health', child)
            self.assertEqual(request.call_args_list[0].args[0].full_url,
                             runner.API_BASE + '/api/v1/assets')
            self.assertEqual(request.call_args_list[1].args[0], runner.API_BASE + '/actuator/health')

    def test_check_mysql_identity_before_altering_temporary_root(self):
        mysql = mock.Mock()
        mysql.poll.return_value = None
        for identity in ['52352\t' + str(self.data), '52351\t' + str(self.data.parent), '']:
            with (self.subTest(identity=identity), mock.patch.object(runner, 'PORT', 52351),
                  mock.patch.object(runner, 'sql', return_value=identity) as sql,
                  self.assertRaisesRegex(RuntimeError, '拒绝初始化')):
                runner.initialize_database(mysql, self.data)
            sql.assert_called_once_with('SELECT @@port, @@datadir;', password='')
        with (mock.patch.object(runner, 'PORT', 52351),
              mock.patch.object(runner, 'sql', return_value='52351\t' + str(self.data)) as sql):
            runner.initialize_database(mysql, self.data)
            self.assertEqual(sql.call_count, 2)
            self.assertIn('CREATE DATABASE t37_e2e', sql.call_args.args[0])

    def test_mysql_exit_or_timeout_cannot_fall_through_to_root_change(self):
        for exit_code in [1, None]:
            mysql = mock.Mock()
            mysql.poll.return_value = exit_code
            with (self.subTest(exit_code=exit_code), mock.patch.object(runner.time, 'sleep'),
                  mock.patch.object(runner, 'sql', side_effect=RuntimeError) as sql,
                  self.assertRaisesRegex(RuntimeError, '提前退出|超时')):
                runner.initialize_database(mysql, self.data)
            self.assertFalse(any('ALTER' in c.args[0] for c in sql.call_args_list))

    def test_refuse_main_ports_and_non_t37_path_before_sql(self):
        sql = mock.Mock()
        for port, path in [(3306, self.data), (3307, self.data), (0, self.data), (52351, Path('data'))]:
            with self.subTest(port=port), self.assertRaises(RuntimeError):
                samples.require_empty_instance(sql, port, path, self.today)
        sql.assert_not_called()

    def test_match_instance_date_and_empty_orders_before_preparing(self):
        valid = ['52351', str(self.data), self.today.isoformat(), '0']
        samples.require_empty_instance(mock.Mock(return_value='\t'.join(valid)), 52351, self.data, self.today)
        for index, value in enumerate(['52350', str(self.data.parent), '2026-12-17', '1']):
            fields = valid.copy()
            fields[index] = value
            sql = mock.Mock(return_value='\t'.join(fields))
            with self.subTest(index=index), self.assertRaises(RuntimeError):
                samples.require_empty_instance(sql, 52351, self.data, self.today)
            sql.assert_called_once()

    def test_shift_only_matching_generated_order(self):
        order = dict(clientRequestId=str(uuid.uuid4()), orderType='TICKET', ticketProductId='7',
                     useDate='2027-01-01', quantity=1, contactName='合成游客', contactPhone='138' + '0' * 8,
                     expectedAmountCents=1200)
        sql = mock.Mock(return_value='1\n1\n1\n2')
        for bad in ['Tinvalid', 'H' + 'a' * 32, 'T' + 'a' * 32 + "'"]:
            with self.subTest(number=bad), self.assertRaises(RuntimeError):
                samples.shift_sample(sql, bad, order)
        sql.assert_not_called()
        number = 'T' + 'a' * 32
        replay = samples.shift_sample(sql, number, order)
        self.assertEqual(replay, dict(order, useDate='2026-12-31'))
        statement = sql.call_args.args[0]
        self.assertIn('USE t37_e2e', statement)
        self.assertIn(order['clientRequestId'], statement)
        self.assertNotIn(order['contactPhone'], statement)
        sql.return_value = '0\n0\n0\n0'
        with self.assertRaisesRegex(RuntimeError, '未命中'):
            samples.shift_sample(sql, number, order)

    def test_guide_missing_full_spot_name_will_not_pass(self):
        fixture = dict(spotId='42', hotelId='21', articleId='22')
        api = mock.Mock(side_effect=[
            dict(id='23', version=1), dict(version=2), {}, dict(name='T37隔离·三坊七巷'),
            dict(items=[dict(id='21')]), dict(id='21', scenicId='42'),
            dict(items=[dict(id='22', category='GUIDE', summary='三坊七巷')]),
            dict(id='22', category='GUIDE', summary='T37隔离·三坊七巷'),
        ])
        with mock.patch.dict(runner.REPORT, checks=[]), self.assertRaisesRegex(RuntimeError, 'articles'):
            samples.seed_links(api, runner.check, fixture, 'admin', 'guest')

    def test_wrong_detail_or_crossover_recommendation_will_not_pass(self):
        fixture = dict(spotId='42', hotelId='21', articleId='22', routeFixture=dict(destinationSpotId='43'))
        for scenic_id in ['42', '43', None]:
            api = mock.Mock(side_effect=[
                dict(id='23', version=1), dict(version=2), {}, dict(name='T37隔离·三坊七巷'),
                dict(items=[dict(id='21')]), dict(id='21', scenicId=scenic_id), dict(items=[dict(id='21')]),
            ])
            with (self.subTest(scenic_id=scenic_id), mock.patch.dict(runner.REPORT, checks=[]),
                  self.assertRaisesRegex(RuntimeError, '另一景点' if scenic_id == '42' else '公开详情')):
                samples.seed_links(api, runner.check, fixture, 'admin', 'guest')
            if scenic_id == '42':
                self.assertEqual(api.call_args.args, ('/hotels?page=1&size=2&scenicId=43',))

    def test_rejection_requires_both_status_and_code(self):
        for status, code in [(409, 'VERSION_CONFLICT'), (409, 'BAD_REQUEST'), (500, 'VERSION_CONFLICT')]:
            response = io.BytesIO(json.dumps(dict(code=code)).encode())
            error = urllib.error.HTTPError('', status, '', {}, response)
            with self.subTest(status=status, code=code), mock.patch.object(
                    runner.LOCAL_HTTP, 'open', side_effect=error):
                if (status, code) == (409, 'VERSION_CONFLICT'):
                    runner.api('/example', expected_error=(409, 'VERSION_CONFLICT'))
                else:
                    with self.assertRaises(RuntimeError):
                        runner.api('/example', expected_error=(409, 'VERSION_CONFLICT'))
        with mock.patch.object(runner.LOCAL_HTTP, 'open'), self.assertRaisesRegex(RuntimeError, '已成功'):
            runner.api('/example', expected_error=(409, 'VERSION_CONFLICT'))

    def test_self_test_never_acknowledges_or_overwrites_interactive_report(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            reports = root / '验收记录'
            self.assertFalse(reports.exists())
            with (mock.patch.multiple(runner, ROOT=root, REPORT={}, PROCESSES=[]),
                  mock.patch.object(runner, 'acknowledge') as ack,
                  mock.patch.object(runner, 'main', return_value='workflows'),
                  mock.patch.object(runner, 'stop_owned', return_value=[]),
                  contextlib.redirect_stdout(io.StringIO())):
                self.assertEqual(runner.run(test_workflows=True), 0)
            ack.assert_not_called()
            self.assertEqual([path.name for path in reports.iterdir()],
                             ['T37_隔离订单回归_' + runner.STAMP + '.json'])


if __name__ == '__main__':
    unittest.main()

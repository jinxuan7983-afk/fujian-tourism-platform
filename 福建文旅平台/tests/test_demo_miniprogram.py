"""离线生成演示副本，使用实际入口、配置和缓存工具检查环境隔离。"""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import demo_environment as demo


class DemoMiniprogramTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root / 'miniprogram'
        (self.source / 'pages/auth').mkdir(parents=True)
        (self.source / 'utils').mkdir()
        for file in ('app.js', 'app.json', 'utils/session.js', 'utils/runtime-config.js'):
            shutil.copyfile(ROOT / 'miniprogram' / file, self.source / file)
        (self.source / 'project.config.json').write_text('{}', encoding='utf-8')
        (self.source / 'project.private.config.json').write_text('{}', encoding='utf-8')
        self.deployment = self.source / 'utils/deployment.js'
        self.cloud = "module.exports = {mode:'cloud',apiBase:'https://example.invalid/api/v1',sessionNamespace:'prod'}"
        self.deployment.write_text(self.cloud, encoding='utf-8')

    def clone(self, run_id):
        demo_run = object.__new__(demo.Demo)
        demo_run.private, demo_run.run_id = self.root / run_id, run_id
        fixture = dict(storageKey='tourism-demo-session-' + run_id, sessions=[dict(profile=dict(id='1'))])
        with mock.patch.object(demo, 'ROOT', self.root):
            return demo_run.clone_miniprogram(fixture)

    @staticmethod
    def runtime(project):
        script = """
const assert = require('node:assert/strict')
let app, gateway, storageKey
global.App = value => { app = value }
global.getApp = () => app
global.Page = value => { gateway = value }
global.wx = {
  setStorageSync(key, value) { storageKey = key; assert.equal(value.profile.id, '1') },
  removeStorageSync(key) { assert.equal(key, storageKey) },
  switchTab({url}) { assert.equal(url, '/pages/index/index') }
}
require('./app.js')
require('./pages/demo/index.js')
gateway.choose({currentTarget:{dataset:{index: 0}}})
gateway.guest()
console.log(JSON.stringify({...app.globalData, storageKey}))
"""
        return json.loads(subprocess.check_output(['node', '-e', script], cwd=project, timeout=15))

    def test_reused_demo_port_has_distinct_namespaces_and_still_supports_audio_proxy(self):
        one = self.clone('20261216T202000+0800-abcd1234')
        two = self.clone('20261216T202000+0800-efab1234')
        first, second = self.runtime(one), self.runtime(two)
        for project, data in [(one, first), (two, second)]:
            self.assertEqual(data['deploymentMode'], 'local')
            self.assertEqual(data['apiBase'], 'http://127.0.0.1:18095/api/v1')
            self.assertRegex(data['sessionNamespace'], r'^demo-[0-9a-f]{32}$')
            self.assertEqual(data['storageKey'], 'tourism-demo-session-' + project.parent.name)
            self.assertFalse((project / 'project.private.config.json').exists())
            self.assertEqual(demo.bundle.read_json(project / 'app.json')['pages'][0], 'pages/demo/index')
        self.assertNotEqual(first['sessionNamespace'], second['sessionNamespace'])
        self.assertEqual(self.deployment.read_text(encoding='utf-8'), self.cloud)
        app = one / 'app.js'
        source = app.read_text(encoding='utf-8')
        self.assertEqual(source.count('127.0.0.1:18095'), 1)
        for port in ('18097', '18098'):
            app.write_text(source.replace('127.0.0.1:18095', '127.0.0.1:' + port), encoding='utf-8')
            proxy = self.runtime(one)
            self.assertEqual(proxy['apiBase'], f'http://127.0.0.1:{port}/api/v1')
            self.assertEqual(proxy['sessionNamespace'], first['sessionNamespace'])

    def test_refuses_ambiguous_namespace_before_writing_synthetic_sessions(self):
        app = self.source / 'app.js'
        app.write_text(app.read_text(encoding='utf-8').replace("mapTargetId: ''", "sessionNamespace: ''"),
                       encoding='utf-8')
        with self.assertRaisesRegex(demo.bundle.BundleError, '拒绝演示克隆'):
            self.clone('invalid')
        self.assertFalse((self.root / 'invalid/miniprogram/utils/demo-sessions.js').exists())


if __name__ == '__main__':
    unittest.main()

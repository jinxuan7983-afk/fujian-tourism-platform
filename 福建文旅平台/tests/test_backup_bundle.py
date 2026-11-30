"""恢复结构等价与真实Windows junction边界；不连接数据库。"""
import copy
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import backup_bundle as bundle


class StructureTests(unittest.TestCase):
    def setUp(self):
        self.column = ['name', 1, 'varchar(20)', 'YES', None, '', 'utf8mb4', 'utf8mb4_unicode_ci', '', '说明', 20, 80, None, None, None, None, 'varchar']
        self.simple = "CREATE TABLE `test` (\n  `name` varchar(20) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '说明'\n) ENGINE=InnoDB"
        self.verbose = self.simple.replace('varchar(20) COLLATE', 'varchar(20) CHARACTER SET utf8mb4 COLLATE')

    def test_equivalent_explicit_charset_has_identical_semantic_fingerprint(self):
        self.assertEqual(bundle.structure(self.simple, [self.column]), bundle.structure(self.verbose, [self.column]))

    def test_actual_type_collation_and_default_changes_are_detected(self):
        original = bundle.structure(self.simple, [self.column])
        for index, value in [(2, 'varchar(21)'), (4, 'NULL'), (6, 'latin1'), (7, 'utf8mb4_general_ci')]:
            changed = copy.deepcopy(self.column)
            changed[index] = value
            # Even if a caller supplied the same DDL spelling, metadata differs.
            self.assertNotEqual(original, bundle.structure(self.simple, [changed]))

    def test_same_words_in_comment_and_default_are_never_removed(self):
        phrase = 'CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
        ddl = self.verbose.replace("DEFAULT NULL COMMENT '说明'", "DEFAULT '" + phrase + "' COMMENT '" + phrase + "'")
        expected = ddl.replace('varchar(20) CHARACTER SET utf8mb4 COLLATE', 'varchar(20) COLLATE', 1)
        changed = copy.deepcopy(self.column)
        changed[4] = changed[9] = phrase
        self.assertEqual(bundle.structure(ddl, [changed]), bundle.structure(expected, [changed]))
        self.assertNotEqual(bundle.structure(ddl, [changed]), bundle.structure(expected.replace(phrase, '另一个值'), [changed]))


class OwnershipTests(unittest.TestCase):
    def test_unverified_listener_never_receives_shutdown_command(self):
        import t39_restore
        instance = object.__new__(t39_restore.Instance)
        instance.backend, instance.mysql, instance.logs = None, SimpleNamespace(poll=lambda: None), []
        instance.listener_verified = False
        with mock.patch.object(t39_restore.subprocess, 'run', side_effect=AssertionError('must not execute a client')):
            with self.assertRaises(bundle.BundleError):
                instance.shutdown()


class BackupApplicationTests(unittest.TestCase):
    def test_legacy_main_profile_refuses_backup_while_fallback_is_listening(self):
        profile = dict(dbPort=3307, schema='fujian_tourism', backendPort=8081)
        with tempfile.TemporaryDirectory() as folder, \
                mock.patch.object(bundle, 'Database') as database, \
                mock.patch.object(bundle.socket, 'socket') as socket:
            source = database.return_value
            source.schema = profile['schema']
            probe = socket.return_value.__enter__.return_value
            probe.connect_ex.side_effect = lambda address: 0 if address == ('127.0.0.1', 18081) else 10061
            output = Path(folder) / 'backup'
            with self.assertRaises(bundle.BundleError) as error:
                bundle.backup(profile, output)
            self.assertEqual(error.exception.code, 'APPLICATION_RUNNING')
            self.assertEqual(probe.connect_ex.call_args_list, [
                mock.call(('127.0.0.1', 8081)), mock.call(('127.0.0.1', 18081))
            ])
            source.identity.assert_not_called()
            source.sql.assert_not_called()
            self.assertFalse(output.exists())

    def test_isolated_backup_checks_only_its_configured_application(self):
        profile = dict(dbPort=43307, schema='tourism_demo', backendPort=18095)
        with mock.patch.object(bundle, 'stopped') as stopped:
            bundle.require_backup_application_stopped(profile)
        stopped.assert_called_once_with(18095)


@unittest.skipUnless(sys.platform == 'win32', 'Windows reparse point test')
class JunctionTests(unittest.TestCase):
    def setUp(self):
        # Retain this small private temp tree; never recursively delete junctions.
        self.base = Path(tempfile.mkdtemp(prefix='t39-path-test-'))
        self.target = self.base / 'target'
        self.target.mkdir()
        (self.target / 'kept.txt').write_text('keep', encoding='utf-8')

    def junction(self, path, target):
        env = os.environ.copy()
        env.update(T39_TEST_LINK=str(path), T39_TEST_TARGET=str(target))
        result = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:T39_TEST_LINK -Target $env:T39_TEST_TARGET | Out-Null"], env=env, capture_output=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
        self.assertEqual(result.returncode, 0)

    def test_root_and_ancestor_junction_are_rejected(self):
        link = self.base / 'root-link'
        self.junction(link, self.target)
        for path in [link, link / 'kept.txt', link / 'new-child']:
            with self.assertRaises(bundle.BundleError) as error:
                bundle.plain_path(path)
            self.assertEqual(error.exception.code, 'PATH_LINK')
        self.assertEqual((self.target / 'kept.txt').read_text(), 'keep')

    def test_nested_junction_into_same_tree_is_rejected(self):
        self.junction(self.base / 'nested-link', self.target)
        with self.assertRaises(bundle.BundleError) as error:
            bundle.tree(self.base)
        self.assertEqual(error.exception.code, 'PATH_LINK')
        self.assertEqual((self.target / 'kept.txt').read_text(), 'keep')


if __name__ == '__main__':
    unittest.main(verbosity=2)

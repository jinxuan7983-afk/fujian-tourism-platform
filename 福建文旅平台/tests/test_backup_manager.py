"""备份管理器只使用临时目录和合成数据；可另行开启两套隔离 MySQL 的端到端测试。"""
import base64
import contextlib
import io
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import backup_manager as manager
from backup_manager import bundle


class BackupTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.local = self.root / '合成项目' / '.local'
        self.local.mkdir(parents=True)
        self.enterContext(mock.patch.object(manager, 'LOCAL', self.local))
        self.enterContext(mock.patch.dict(os.environ, {'LOCALAPPDATA': str(self.root)}))
        self.output = self.enterContext(contextlib.redirect_stdout(io.StringIO()))

    def test_missing_main_configuration_does_not_generate_an_empty_database(self):
        with mock.patch.object(bundle, 'Database') as database:
            with self.assertRaises(FileNotFoundError):
                manager.profile()
            database.assert_not_called()
        self.assertEqual(list(self.local.iterdir()), [])

    def test_only_registered_main_port_accepted(self):
        media = self.local / 'media'
        media.mkdir()
        (self.root / 'db' / 'mysql').mkdir(parents=True)
        for name in bundle.CONFIGS:
            bundle.write_json(self.local / name, dict(dbPort=3306, mysqlDataRoot=str(self.root / 'db')))
        with self.assertRaises(bundle.BundleError):
            manager.profile()

    def test_preflight_checks_necessary_tools_and_keys_before_pausing(self):
        home = self.root / 'mysql-home'
        (home / 'bin').mkdir(parents=True)
        (self.local / 'media').mkdir()
        (self.root / 'db' / 'mysql').mkdir(parents=True)
        for name in bundle.CONFIGS:
            bundle.write_json(self.local / name, dict(dbPort=3307, mysqlHome=str(home),
                mysqlDataRoot=str(self.root / 'db'), dbPassword=secrets.token_hex(16),
                mediaSecret=secrets.token_hex(32)))
        with mock.patch.object(bundle, 'Database') as db:
            with self.assertRaises(bundle.BundleError) as caught:
                manager.profile()
            self.assertEqual(caught.exception.code, 'MYSQL_HOME_MISSING')
            for exe in ('mysqld.exe', 'mysql.exe', 'mysqldump.exe', 'mysqladmin.exe'):
                (home / 'bin' / exe).touch()
            with self.assertRaises(bundle.BundleError) as caught:
                manager.profile()
            self.assertEqual(caught.exception.code, 'KEY_INVALID')
            key = self.local / 'order-keys.json'
            key.unlink()
            bundle.write_json(key, dict(version='v1', phoneKey=base64.b64encode(secrets.token_bytes(32)).decode()))
            self.assertEqual(manager.profile()['dbPort'], 3307)
            (self.local / 'backup-work').touch()
            with self.assertRaises(bundle.BundleError) as caught:
                manager.profile()
            self.assertEqual(caught.exception.code, 'OUTPUT_NOT_DIRECTORY')
            db.assert_not_called()

    def test_restore_rejects_damaged_private_files_and_unreferenced_media(self):
        destination = self.root / 'restored'
        for name in ('media/unreferenced.jpg', 'config-original/map.json'):
            file = destination / name
            file.parent.mkdir(parents=True)
            file.write_bytes(b'synthetic')
        manifest = {'files': {**bundle.tree(destination), 'database.sql': {}}}
        self.assertEqual(manager.check_copied_files(manifest, destination), 2)
        for path in ('media/unreferenced.jpg', 'config-original/map.json'):
            with self.subTest(file=path):
                (destination / path).write_bytes(b'different')
                with self.assertRaises(bundle.BundleError) as caught:
                    manager.check_copied_files(manifest, destination)
                self.assertEqual(caught.exception.code, 'RESTORED_FILESET_MISMATCH')
                (destination / path).write_bytes(b'synthetic')

    def test_incomplete_or_duplicate_batch_never_published_or_overwritten(self):
        name = manager.batch_id()
        destination = self.local / 'backups' / name

        def failed(profile, work):
            work.mkdir(parents=True)
            (work / 'database.sql').write_bytes(b'incomplete')
            raise bundle.BundleError('synthetic')

        with mock.patch.object(manager, 'batch_id', return_value=name), mock.patch.object(bundle, 'backup', failed):
            with self.assertRaises(bundle.BundleError):
                manager.create_backup({})
            self.assertFalse(destination.exists())
            self.assertTrue((self.local / 'backup-work' / name / 'database.sql').exists())
            destination.mkdir(parents=True)
            (destination / 'existing').write_bytes(b'original')
            with self.assertRaises(bundle.BundleError) as caught:
                manager.create_backup({})
            self.assertEqual(caught.exception.code, 'OUTPUT_EXISTS')
            self.assertEqual((destination / 'existing').read_bytes(), b'original')

    def test_latest_corruption_unknown_batch_or_reused_target_stop_before_instance(self):
        old = self.local / 'backups' / '20260101T120000-000000Z-aaaaaaaa'
        latest = self.local / 'backups' / '20260102T120000-000000Z-bbbbbbbb'
        old.mkdir(parents=True)
        latest.mkdir()
        with mock.patch.object(manager, 'isolated_mysql') as launch, mock.patch.object(bundle, 'verify') as verify:
            verify.side_effect = bundle.BundleError('invalid', 'FILESET_MISMATCH')
            with self.assertRaises(bundle.BundleError):
                manager.restore()
            verify.assert_called_once_with(latest)
            with self.assertRaises(bundle.BundleError):
                manager.restore('../other')
            verify.side_effect = None
            verify.return_value = dict(source=dict(mysqlDataRoot=str(self.root / 'main'), mediaDir=str(self.root / 'media')))
            (self.local / 'recoveries' / old.name).mkdir(parents=True)
            with mock.patch.object(manager, 'batch_id', return_value=old.name), self.assertRaises(bundle.BundleError):
                manager.restore(old.name)
            verify.assert_called_with(old)
            launch.assert_not_called()

    def test_failure_redaction_and_read_only_verification(self):
        (self.local / 'backups' / manager.batch_id()).mkdir(parents=True)
        with mock.patch.object(bundle, 'verify', side_effect=RuntimeError('PRIVATE DATA')), contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(manager.main(['verify']), 1)
            self.assertEqual(manager.main(['restore']), 1)
            self.assertNotIn('PRIVATE DATA', err.getvalue() + self.output.getvalue())
            self.assertEqual([entry.name for entry in self.local.iterdir()], ['backups'])

    def test_watch_reports_empty_failure_then_success_and_sleeps(self):
        def tick(seconds):
            self.assertEqual(seconds, 24 * 3600)
            if len(list((self.local / 'backup-checks').iterdir())) == 2:
                raise KeyboardInterrupt
            for _ in range(2):
                (self.local / 'backups' / manager.batch_id()).mkdir(parents=True)
        with mock.patch.object(bundle, 'verify', return_value={}) as verify, mock.patch.object(manager.time, 'sleep', side_effect=tick):
            self.assertEqual(manager.main(['watch']), 130)
        reports = [bundle.read_json(path) for path in (self.local / 'backup-checks').glob('*.json')]
        self.assertCountEqual([entry['ok'] for entry in reports], [False, True])
        self.assertEqual(verify.call_count, 2)


@unittest.skipUnless(os.name == 'nt' and shutil.which('pwsh.exe'), '需要 Windows PowerShell 7')
class LauncherTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.project = Path(directory.name) / '演示 备份'
        self.scripts = self.project / 'scripts'
        self.scripts.mkdir(parents=True)
        (self.project / '.local').mkdir()
        bundle.write_json(self.project / '.local/runtime.json', dict(dbPort=3307, dbPassword='SENSITIVE'))
        (self.project / '.local/mysql').mkdir()
        shutil.copy(ROOT / 'scripts/Backup-Project.ps1', self.scripts)
        # Run actual BAT/PowerShell dispatch, replacing every external service with inert temporary fixtures.
        for name in ('一键备份', '一键验证恢复', '定期校验备份'):
            shutil.copy(ROOT / (name + '.bat'), self.project)
        (self.scripts / 'backup_manager.py').write_text(
            "import sys, pathlib, os\nprint(' '.join(sys.argv[1:]))\n"
            "sys.exit(7 if sys.argv[1] == os.environ.get('TEST_FAIL') else 0)", encoding='utf8')
        self.stub('Project-Common', """
$projectRoot = Split-Path -Parent $PSScriptRoot
$localRoot = Join-Path $projectRoot '.local'
$pwshPath = Join-Path $PSHOME 'pwsh.exe'
function Open-ProjectLock { [IO.MemoryStream]::new() }
function Read-ProjectState { @{ backend=@{ port=8081 } } }
function Test-ProjectProcess { return [bool]$env:TEST_RUNNING }
function Get-PortListeners { if (!$env:TEST_STOPPED -or (Test-Path started)) { @{ OwningProcess=7; LocalAddress='127.0.0.1' } } }
function Assert-ProjectPort { if ($env:TEST_UNKNOWN) { throw 'SENSITIVE' } }
function Stop-ProjectProcess { New-Item -ItemType File -Path paused | Out-Null }
""")
        self.stub('Database-Identity', 'function Assert-ProjectDatabaseIdentity { }')
        self.stub('Database-Location', """
function Resolve-ProjectDatabaseLocation { @{ DataRoot=$localRoot; Runtime=$localRoot } }
function Assert-DatabaseLaunchPath { }
""")
        for script, marker in [('Start-Database', 'started'), ('Stop-Database', 'stopped'), ('Start-Project', 'resumed')]:
            self.stub(script, 'New-Item -ItemType File -Path ' + marker + ' | Out-Null')

    def stub(self, name, content):
        (self.scripts / (name + '.ps1')).write_text(content, encoding='utf8')

    def launch(self, name=None, args=None, **options):
        command = ['cmd.exe', '/d', '/c', name + '.bat'] if name else [
            shutil.which('pwsh.exe'), '-NoProfile', '-File', str(self.scripts / 'Backup-Project.ps1'),
            *(args or ['-PauseBackend'])]
        return subprocess.run(command, cwd=self.project, env={**os.environ, 'FUJIAN_NO_PAUSE': '1', **options},
                              encoding='utf8', errors='replace', capture_output=True, timeout=35,
                              creationflags=subprocess.CREATE_NO_WINDOW)

    def test_batch_restore_and_custom_interval_do_not_call_project_services(self):
        batch = manager.batch_id()
        for args, expected in [
            (['-Action', 'restore', '-Batch', batch], 'restore --batch ' + batch),
            (['-Action', 'watch', '-Hours', '3'], 'watch --hours 3'),
            (['-Action', 'verify'], 'verify')
        ]:
            result = self.launch(args=args, TEST_RUNNING='1')
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn(expected, result.stdout)
        for args in [['-Action', 'restore', '-Batch', '../invalid'], ['-Hours', '1'], ['-Batch', batch]]:
            self.assertNotEqual(self.launch(args=args, TEST_STOPPED='1').returncode, 0)
        for mark in ['started', 'stopped', 'paused', 'resumed']:
            self.assertFalse((self.project / mark).exists())

    def test_three_launchers_backup_temporarily_starts_only_registered_database(self):
        for name, action in [('一键备份', 'backup'), ('一键验证恢复', 'restore'), ('定期校验备份', 'watch')]:
            result = self.launch(name, TEST_STOPPED='1')
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn(action, result.stdout)
        for file in ['started', 'stopped']:
            self.assertTrue((self.project / file).exists())
        self.assertFalse((self.project / 'paused').exists())

    def test_pause_requires_confirmed_managed_process_and_failure_resumes_backend(self):
        for options in [dict(TEST_RUNNING='1', TEST_UNKNOWN='1'), dict(TEST_RUNNING='1')]:
            result = self.launch('一键备份', **options)
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn('SENSITIVE', result.stdout + result.stderr)
            self.assertFalse((self.project / 'paused').exists())
        result = self.launch(TEST_RUNNING='1', TEST_FAIL='preflight')
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.project / 'paused').exists())
        self.assertFalse((self.project / 'resumed').exists())
        result = self.launch(TEST_RUNNING='1', TEST_FAIL='backup')
        self.assertEqual(result.returncode, 7, result.stdout + result.stderr)
        for file in ['paused', 'resumed']:
            self.assertTrue((self.project / file).exists())
        self.assertFalse((self.project / 'stopped').exists())


@unittest.skipUnless(os.name == 'nt' and os.environ.get('FUJIAN_BACKUP_INTEGRATION') == '1', '按需创建两个独立 MySQL 实例')
class IsolatedRoundTrip(unittest.TestCase):
    def test_two_fresh_mysql_instances(self):
        result = subprocess.run([sys.executable, '-X', 'utf8', __file__, '--isolated-fixture'],
                                timeout=240, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
        self.assertEqual(result.returncode, 0, '隔离 MySQL 备份恢复失败，请核对安装路径与权限。')


def isolated_fixture():
    """Both MySQL processes inherit a private Job that ends with this child process."""
    with tempfile.TemporaryDirectory(prefix="FujianBackup-") as root:
        root = Path(root)
        manager.LOCAL = root/'合成项目/.local'
        manager.LOCAL.mkdir(parents=True)
        os.environ['LOCALAPPDATA']=str(root)
        with manager.isolated_mysql(root/'source') as profile:
            folder = manager.LOCAL
            media = folder / 'media'
            media.mkdir()
            (media/'one.png').write_bytes(b'fake image')
            key = secrets.token_bytes(32)
            configs = {}
            for name in bundle.CONFIGS:
                configs[name]=str(folder/name)
                value = dict(version='v1',phoneKey=base64.b64encode(key).decode()) if name=='order-keys.json' else dict(mediaSecret=secrets.token_hex(20))
                bundle.write_json(folder/name,value)
            profile.update(configFiles=configs,mediaDir=str(media))
            db=bundle.Database(profile)
            db.identity()
            db.sql('CREATE DATABASE '+profile['schema']+' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',False)
            db.sql('CREATE TABLE file_asset (id INT PRIMARY KEY,storage_key VARCHAR(128),size_bytes BIGINT,sha256 CHAR(64),status VARCHAR(20))')
            db.sql("INSERT INTO file_asset VALUES(1,'one.png',10,'"+bundle.sha(media/'one.png')+"','ACTIVE')")
            db.sql('CREATE TABLE booking_order (id INT PRIMARY KEY,contact_phone_cipher VARBINARY(100),'
                   'phone_key_version CHAR(2),order_no VARCHAR(33),user_id BIGINT,contact_phone_last4 CHAR(4),'
                   'order_suffix VARCHAR(10) GENERATED ALWAYS AS (RIGHT(order_no,10)) VIRTUAL,'
                   'INDEX ix_order_suffix (order_suffix))')
            nonce = secrets.token_bytes(12)
            cipher = nonce + AESGCM(key).encrypt(nonce, b'13'+b'0'*9, b'v1:T1:1')
            db.sql("INSERT INTO booking_order VALUES(1,UNHEX('"+cipher.hex()+"'),'v1','T1',1,'0000',DEFAULT)")
            batch=manager.create_backup(profile)
        before=bundle.tree(batch)
        assert manager.verify_all(record=True)
        destination=manager.restore()
        assert bundle.read_json(destination / 'restore-status.json')['status']=='VERIFIED'
        report=bundle.read_json(destination/'recovery-verified.json')
        assert report['batch']==batch.name and report['mysqlStopped'] and report['tables']==2
        assert report['files']==1+len(bundle.CONFIGS) and report['contacts']==1
        assert bundle.tree(batch)==before
        assert bundle.sha(destination/'media/one.png')==bundle.sha(media/'one.png')
        (batch/'media/one.png').write_bytes(b'tampered')
        assert not manager.verify_all()
        try:
            manager.restore()
        except bundle.BundleError as error:
            assert error.code=='FILESET_MISMATCH'
        else:
            raise AssertionError('damaged backup restored')

if __name__ == '__main__':
    if sys.argv[1:] == ['--isolated-fixture']:
        isolated_fixture()
    else:
        unittest.main()

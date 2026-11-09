"""Real Windows reader/delete sharing conflicts on acceptance JSON updates."""
import ctypes
from ctypes import wintypes as W
import json
import os
from pathlib import Path
import sys
import threading
import time
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from demo_environment import atomic

KERNEL = ctypes.WinDLL('kernel32', use_last_error=True)
KERNEL.CreateFileW.argtypes = [W.LPCWSTR, W.DWORD, W.DWORD, ctypes.c_void_p, W.DWORD, W.DWORD, W.HANDLE]
KERNEL.CreateFileW.restype = W.HANDLE
KERNEL.CloseHandle.argtypes = [W.HANDLE]


@unittest.skipUnless(os.name == 'nt', 'native Windows sharing semantics required')
class AtomicReportTests(unittest.TestCase):
    def setUp(self):
        self.directory = ROOT / '.local' / ('atomic-report-' + uuid.uuid4().hex)
        self.directory.mkdir()
        self.path = self.directory / 'report.json'
        self.path.write_bytes(b'{"version": "old"}')

    def lock_reader(self):
        handle = KERNEL.CreateFileW(str(self.path), 0x80000000, 1, None, 3, 0x80, None)
        self.assertNotEqual(handle, ctypes.c_void_p(-1).value)
        self.addCleanup(KERNEL.CloseHandle, handle)
        return handle

    def test_regular_replace(self):
        atomic(self.path, {'version': 'new'})
        self.assertEqual(json.loads(self.path.read_text(encoding='utf8')), {'version': 'new'})
        self.assertEqual(list(self.directory.glob('*.tmp')), [])

    def test_reader_released_during_write(self):
        handle = self.lock_reader(); result = []
        def write():
            try: atomic(self.path, {'version': 'new'}); result.append('OK')
            except Exception as error: result.append(type(error).__name__)
        thread = threading.Thread(target=write, daemon=True); thread.start()
        time.sleep(.15)
        was_waiting = thread.is_alive()
        original = json.loads(self.path.read_text(encoding='utf8'))
        KERNEL.CloseHandle(handle); self._cleanups.pop()
        thread.join(3)
        self.assertTrue(was_waiting, 'writer must tolerate a transient real reader lock')
        self.assertEqual(original, {'version': 'old'})
        self.assertEqual(result, ['OK'])
        self.assertEqual(json.loads(self.path.read_text(encoding='utf8')), {'version': 'new'})

    def test_persistent_reader_failure_preserves_original(self):
        self.lock_reader(); result = []
        def write():
            try: atomic(self.path, {'version': 'new'}); result.append('UNEXPECTED_SUCCESS')
            except Exception as error: result.append(type(error).__name__)
        thread = threading.Thread(target=write, daemon=True); thread.start(); thread.join(3)
        self.assertFalse(thread.is_alive(), 'retry must be bounded')
        self.assertEqual(result, ['PermissionError'])
        self.assertEqual(json.loads(self.path.read_text(encoding='utf8')), {'version': 'old'})
        self.assertEqual(len(list(self.directory.glob('*.tmp'))), 1)


if __name__ == '__main__':
    unittest.main(verbosity=2)

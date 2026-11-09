"""Harness cleanup failure-path tests, not business/real WeChat acceptance."""
import json
from pathlib import Path
import tempfile
import unittest

from tc04_real_runtime import stop_instance


class Instance:
    def __init__(self):
        self.stopped=False
        self.calls=[]

    def raw(self,route,method,token):
        self.calls.append(token)
        if token=='broken':raise OSError('fixture only')
        return 200,b''

    def shutdown(self):self.stopped=True


class CleanupTest(unittest.TestCase):
    def test_invalid_ledger_still_shuts_down(self):
        with tempfile.TemporaryDirectory() as folder:
            directory=Path(folder)
            (directory/'tokens-private.json').write_text('{invalid',encoding='utf-8')
            instance=Instance();report=dict(complete=True)
            stop_instance(instance,True,directory,report)
            self.assertTrue(instance.stopped)
            self.assertFalse(report['complete'])
            self.assertEqual(report['sessionCleanupFailureType'],'JSONDecodeError')

    def test_revoke_failure_does_not_skip_next_session_or_shutdown(self):
        with tempfile.TemporaryDirectory() as folder:
            directory=Path(folder)
            (directory/'tokens-private.json').write_text(json.dumps(['broken','remaining']),encoding='utf-8')
            instance=Instance();report=dict(complete=False)
            stop_instance(instance,True,directory,report)
            self.assertTrue(instance.stopped)
            self.assertEqual(instance.calls,['broken','remaining'])
            self.assertEqual(report['failureSessionCleanupStatuses'],['unconfirmed',200])


if __name__=='__main__':unittest.main()

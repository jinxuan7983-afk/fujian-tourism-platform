"""A real child remains registered when listener observation itself fails."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import t39_baseline_restore as baseline


class BaselineOwnershipTest(unittest.TestCase):
    def test_real_child_is_registered_before_listener_observation(self):
        instance=object.__new__(baseline.BaselineInstance)
        instance.label='ownership-fault'
        instance.profile={'dbPort':1}
        instance.logs=[]
        instance.mysql=None
        started=[]
        original=baseline.exercise.Instance.launch

        def launch(owner,args,label,env=None):
            child=original(owner,args,label,env)
            started.append(child)
            return child

        with tempfile.TemporaryDirectory(prefix='t39-ownership-') as directory:
            try:
                with patch.object(baseline.exercise,'RUNTIME',Path(directory)), \
                     patch.object(baseline.exercise.Instance,'launch',new=launch), \
                     patch.object(baseline.socket,'socket',side_effect=OSError('injected listener observation failure')):
                    with self.assertRaises(OSError):
                        instance.launch([sys.executable,'-c','import time; time.sleep(20)'],'mysql')
                self.assertEqual(len(started),1)
                self.assertIsNone(started[0].poll())
                self.assertIs(instance.mysql,started[0])
            finally:
                for child in started:
                    if child.poll() is None:
                        child.terminate()
                    child.wait(timeout=10)
                for log in instance.logs:
                    log.close()


if __name__=='__main__':
    unittest.main(verbosity=2)

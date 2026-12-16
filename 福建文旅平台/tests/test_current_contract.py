"""Offline regression checks for the current Flyway and T36 acceptance gates."""
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import current_contract as contract


class MigrationChecks(unittest.TestCase):
    def setUp(self):
        self.names = contract.migration_scripts()
        self.rows = [f'{n}\t{name}\tSQL\t1' for n, name in enumerate(self.names, 1)]

    def test_current_migrations_include_order_indexes_and_query_uses_named_schema(self):
        self.assertEqual('V18__order_queue_indexes.sql', self.names[17])
        calls = []

        def sql(statement):
            calls.append(statement)
            return '\r\n'.join(self.rows) + '\r\n'

        self.assertTrue(contract.migrations_match(sql, 't37_e2e'))
        self.assertIn('FROM `t37_e2e`.flyway_schema_history ORDER BY installed_rank', calls[0])
        self.assertNotIn('WHERE', calls[0].upper())
        with self.assertRaises(ValueError):
            contract.migrations_match(sql, 'not.a.schema')
        self.assertEqual(1, len(calls))

    def test_missing_reordered_failed_and_substituted_rows_do_not_pass(self):
        for rows in (self.rows[:13], self.rows[:-1], self.rows + [self.rows[-1]],
                     self.rows[::-1], [self.rows[0][:-1] + '0'] + self.rows[1:],
                     [self.rows[0].replace('catalog', 'other')] + self.rows[1:],
                     [self.rows[0].replace('SQL', 'BASELINE')] + self.rows[1:]):
            with self.subTest(row_count=len(rows)):
                self.assertFalse(contract.migrations_match(lambda _: '\n'.join(rows)))

    def test_new_source_migrations_are_required_and_bad_sequences_are_rejected(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            for name in self.names:
                (root / name).touch()
            n = len(self.names) + 1
            script = f'V{n}__new.sql'
            (root / script).touch()
            self.assertFalse(contract.migrations_match(lambda _: '\n'.join(self.rows), directory=root))
            self.assertTrue(contract.migrations_match(
                lambda _: '\n'.join(self.rows + [f'{n}\t{script}\tSQL\t1']), directory=root))
            (root / self.names[2]).unlink()
            with self.assertRaises(ValueError):
                contract.migration_scripts(root)
            (root / self.names[2]).touch()
            (root / 'V3__duplicate.sql').touch()
            with self.assertRaises(ValueError):
                contract.migration_scripts(root)


class MatrixChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = contract.DESIGN.read_bytes()
        routes = contract.designed_routes(source)
        rows = []
        for ident, (method, path) in routes.items():
            checks = [dict(axis='registration', result='PASS')]
            for axis in ('normal', 'validation', 'role', 'authentication', 'ownership'):
                status = {'normal': 200, 'validation': 400, 'authentication': 401, 'role': 403, 'ownership': 404}[axis]
                checks.append(dict(axis=axis, result='PASS',
                                   requests=[dict(expectedHttp=status, actualHttp=status)]))
            rows.append(dict(id=ident, method=method, path=path, checks=checks))
        cls.data = dict(items=rows, complete=True, failedChecks=0, endpoints=len(routes),
                        designSha256=sha256(source).hexdigest())

    def test_actual_design_and_repeated_checks(self):
        self.assertGreaterEqual(self.data['endpoints'], 115)
        self.assertIn(('U46', 'GET', '/api/v1/me/messages'),
                      [(r['id'], r['method'], r['path']) for r in self.data['items']])
        data = deepcopy(self.data)
        checks = data['items'][0]['checks']
        checks.append(deepcopy(checks[1]))
        checks[-2] = dict(axis='ownership', result='N/A', reason='未指定私有资源')
        self.assertTrue(contract.matrix_matches(data))

    def test_old_or_tampered_report_rejected(self):
        for change in (dict(endpoints=107), dict(endpoints=114), dict(complete=False),
                       dict(failedChecks=1), dict(designSha256='bad'),
                       dict(items=self.data['items'][:-1]), dict(items=[])):
            with self.subTest(field=next(iter(change))):
                self.assertFalse(contract.matrix_matches({**self.data, **change}))
        for change in (dict(id='U99'), dict(path='/wrong'), dict(method='WRONG')):
            data = deepcopy(self.data)
            data['items'][0].update(change)
            self.assertFalse(contract.matrix_matches(data))

    def test_every_axis_and_actual_http_result_are_checked(self):
        for change in (dict(axis='wrong'), dict(result='N/A', reason='skipped normal'),
                       dict(result='FAIL'), dict(requests=[]), dict(requests=[{}]),
                       dict(requests=[dict(actualHttp=500, expectedHttp=200)])):
            data = deepcopy(self.data)
            data['items'][0]['checks'][1].update(change)
            self.assertFalse(contract.matrix_matches(data))
        data = deepcopy(self.data)
        data['items'][0]['checks'][-1] = dict(axis='ownership', result='N/A', reason=' ')
        self.assertFalse(contract.matrix_matches(data))

    def test_contract_cannot_drop_an_existing_route_or_duplicate_one(self):
        lines = contract.DESIGN.read_bytes().splitlines()
        route = next(line for line in lines if line.startswith(b'| U46 |'))
        for rows in (lines + [route], [line for line in lines if line != route]):
            with self.assertRaises(ValueError):
                contract.designed_routes(b'\n'.join(rows))


if __name__ == '__main__':
    unittest.main()

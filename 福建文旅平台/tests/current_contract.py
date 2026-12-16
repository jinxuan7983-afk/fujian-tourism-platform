"""Read-only checks for current-source acceptance runs. Never rewrite historical reports."""
import hashlib
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / 'backend/src/main/resources/db/migration'
DESIGN = ROOT.parent / '开发文档/05_接口设计文档.md'
MIN_MIGRATION = 18
LAST_REQUIRED_ID = {'U': 46, 'A': 66, 'C': 3}
AXES = {'registration', 'normal', 'authentication', 'role', 'validation', 'ownership'}


def migration_scripts(directory=MIGRATIONS):
    """Require every numbered migration, including the current release floor."""
    scripts = {}
    for path in directory.glob('*.sql'):
        match = re.fullmatch(r'V([1-9][0-9]*)__.+\.sql', path.name)
        if not match or not path.is_file() or int(match[1]) in scripts:
            raise ValueError('迁移文件命名错误或版本重复')
        scripts[int(match[1])] = path.name
    if len(scripts) < MIN_MIGRATION or set(scripts) != set(range(1, len(scripts) + 1)):
        raise ValueError(f'迁移源码必须从 V1 连续覆盖到至少 V{MIN_MIGRATION}')
    return [scripts[n] for n in range(1, len(scripts) + 1)]


def migrations_match(sql, schema='', directory=MIGRATIONS):
    """Use each runner's own connection. Preserve failed and out-of-order rows."""
    if schema and not re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]{0,63}', schema):
        raise ValueError('隔离库名称无效')
    names = migration_scripts(directory)
    table = (f'`{schema}`.' if schema else '') + 'flyway_schema_history'
    rows = sql(f'SELECT version,script,type,success FROM {table} ORDER BY installed_rank;')
    return rows.splitlines() == [f'{n}\t{name}\tSQL\t1' for n, name in enumerate(names, 1)]


def designed_routes(source):
    """Use the same contract rows and /api/v1 prefix as M6ContractMatrixTest."""
    rows = re.findall(r'^\| ([UAC][0-9]{2}) \| (GET|POST|PUT|PATCH|DELETE) ([^ |]+) \|.*$',
                      source.decode('utf-8-sig'), re.MULTILINE)
    routes = {ident: (method, '/api/v1' + path) for ident, method, path in rows}
    if len(rows) != len(routes) or len(set(routes.values())) != len(rows):
        raise ValueError('设计文档含重复接口编号或路由')
    for prefix, minimum in LAST_REQUIRED_ID.items():
        numbers = {int(ident[1:]) for ident in routes if ident.startswith(prefix)}
        if len(numbers) < minimum or numbers != set(range(1, len(numbers) + 1)):
            raise ValueError(f'接口编号 {prefix} 缺失或不连续')
    return routes


def matrix_matches(data, design=DESIGN):
    source = design.read_bytes()
    routes = designed_routes(source)
    items = data.get('items')
    if (data.get('complete') is not True or data.get('failedChecks') != 0 or
            data.get('designSha256') != hashlib.sha256(source).hexdigest() or
            data.get('endpoints') != len(routes) or not isinstance(items, list) or len(items) != len(routes) or
            {row.get('id') for row in items} != set(routes)):
        return False
    for row in items:
        if routes[row['id']] != (row.get('method'), row.get('path')):
            return False
        if {check.get('axis') for check in row.get('checks', [])} != AXES:
            return False
        for check in row['checks']:
            if check.get('result') == 'N/A':
                if check['axis'] in {'registration', 'normal'} or not check.get('reason', '').strip():
                    return False
            elif check.get('result') != 'PASS' or (check['axis'] != 'registration' and not check.get('requests')):
                return False
            for req in check.get('requests', []):
                status = req.get('expectedHttp')
                if not isinstance(status, int) or not 100 <= status < 600 or req.get('actualHttp') != status:
                    return False
    return True

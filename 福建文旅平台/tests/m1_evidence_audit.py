"""只读核对原生闭环审计与M1数据库范围；不读取或输出微信标识和凭证。"""
import datetime as dt
import json
import re
from current_contract import migrations_match
from password_smoke import ROOT, sql

M1_TABLES = {'admin_user', 'app_user', 'auth_session', 'file_asset', 'scenic_category', 'resource_tag',
             'scenic_spot', 'scenic_tag', 'user_behavior', 'operation_log', 'article', 'activity'}


def main():
    reports = sorted((ROOT / '验收记录').glob('M1_原生闭环_*.json'), reverse=True)
    native = next(json.loads(path.read_text(encoding='utf-8')) for path in reports
                  if (lambda x: x.get('passed') == x.get('total') and x.get('total') == 19)(json.loads(path.read_text(encoding='utf-8'))))
    ids = native['fixtureIds']
    if len(ids) != 11 or any(not re.fullmatch(r'[1-9][0-9]*', value) for value in ids):
        raise RuntimeError('原生验收夹具编号不符合预期')
    joined = ','.join(ids)
    counts = dict(line.split('\t') for line in sql(f"SELECT action,COUNT(*) FROM operation_log WHERE target_type='SPOT' AND target_id IN ({joined}) GROUP BY action").splitlines())
    hidden = int(sql(f"SELECT COUNT(*) FROM scenic_spot WHERE id IN ({joined}) AND status='HIDDEN'"))
    traces = int(sql(f"SELECT COUNT(*) FROM operation_log WHERE target_type='SPOT' AND target_id IN ({joined}) AND (request_id IS NULL OR request_id='')"))
    tables = sql('SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() ORDER BY TABLE_NAME').splitlines()
    business = [name for name in tables if name != 'flyway_schema_history']
    migration = sql("SELECT version FROM flyway_schema_history WHERE success=1 ORDER BY installed_rank DESC LIMIT 1")
    checks = [
        {'name': '十一条原生测试景点创建与两次状态变更均有实际审计', 'pass': counts.get('SPOT_CREATE') == '11' and counts.get('SPOT_STATUS') == '22'},
        {'name': '管理审计均有实际HTTP追踪编号', 'pass': traces == 0},
        {'name': '本轮临时景点已全部下架保留历史', 'pass': hidden == 11},
        {'name': 'M1十二张业务表齐全且迁移历史与当前源码一致', 'pass': M1_TABLES.issubset(business) and migrations_match(sql)}
    ]
    report = {'time': dt.datetime.now(dt.timezone.utc).isoformat(), 'scope': '只读数据库核验；原生流程管理动作经真实HTTP完成', 'checks': checks,
              'tables': business, 'migration': migration, 'nativeFixtureIds': ids, 'actions': {name: int(value) for name, value in counts.items()},
              'passed': sum(row['pass'] for row in checks), 'total': len(checks)}
    stamp = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    file = ROOT / '验收记录' / ('M1_审计与数据库_' + stamp + '.json')
    file.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'total': report['total'], 'report': str(file)}, ensure_ascii=False))
    if report['passed'] != report['total']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()

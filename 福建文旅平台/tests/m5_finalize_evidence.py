"""核对已产生的分层证据并生成脱敏交付摘要；不代替实际业务测试。"""
import datetime as dt
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RECORDS = ROOT / '验收记录'


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def latest_complete(pattern):
    for path in sorted(RECORDS.glob(pattern), key=lambda p: p.stat().st_mtime, reverse=True):
        if load(path).get('complete'):
            return path
    raise AssertionError('缺少已完成报告：' + pattern)


def main():
    checks = []
    def check(name, ok):
        checks.append(dict(name=name, passed=bool(ok)))
        if not ok:
            raise AssertionError(name)
    http_path = latest_complete('M5_隔离全量与HTTP_*.json'); http = load(http_path)
    native_path = latest_complete('M5_原生社区与推荐_*.json'); native = load(native_path)
    browser_path = latest_complete('M5_后台界面验收*.json'); browser = load(browser_path)
    check('后端146项且无失败错误跳过', http['backend'] == dict(tests=146, failures=0, errors=0, skipped=0))
    check('M5社区9项与分析12项均实际执行', {r['name'].split('.')[-1]: r['tests'] for r in http['testClasses'] if 'M5' in r['name']} == dict(M5CommunityTest=9, M5AnalyticsTest=12))
    check('真实HTTP41项全部通过', len(http['checks']) == 41 and all(r['passed'] for r in http['checks']))
    check('最终隔离进程正常收尾', http.get('cleanup', {}).get('ownedProcessesStopped') is True)
    check('原生11项通过并恢复会话', len(native['checks']) == 11 and all(r['pass'] for r in native['checks']) and native.get('sessionRestored') is True)
    check('后台28项通过且控制台无错误', len(browser['checks']) == 28 and all(r['passed'] for r in browser['checks']) and not browser['consoleErrors'])
    check('四种页面四档宽度均已记录', len(browser['layouts']) == 16 and all(r['bodyWidth'] <= r['width'] + 1 for r in browser['layouts']))
    clients = (ROOT / '.local/logs/m5-client-final-20261021.txt').read_text(encoding='utf-8-sig')
    build = (ROOT / '.local/logs/m5-admin-final-build-20261021.txt').read_text(encoding='utf-8-sig')
    check('客户端97项通过', 'tests 97' in clients and 'pass 97' in clients and 'fail 0' in clients)
    check('后台生产构建通过', 'built in' in build and 'error during build' not in build)
    check('运行JAR与最终回归报告一致', hashlib.sha256((ROOT / 'backend/target/tourism-0.1.0.jar').read_bytes()).hexdigest() == http['jarSha256'])
    app = load(ROOT / 'miniprogram/app.json')
    m5_pages = [page for page in app['pages'] if page != 'pages/me/edit']
    check('M5原有19个页面、4个底部入口', len(m5_pages) == 19 and len(app['tabBar']['list']) == 4)
    docs = ROOT.parent / '开发文档'
    checklist = (docs / '08_开发任务与验收清单.md').read_text(encoding='utf-8').splitlines()
    record = (docs / '20_M5社区推荐与统计实现与验收记录.md').read_text(encoding='utf-8')
    check('任务T29至T35已同步且保留主库边界', all(any(line.startswith('| ' + key + ' |') and '已完成（隔离本机验收）' in line for line in checklist) for key in ['T29','T30','T31','T32','T33','T34','T35']) and '主库运行边界' in record and '重做日志' in record)
    evidence = [http_path, native_path, browser_path] + sorted(RECORDS.glob('M5_*20261021*.png'))
    sources = []
    for directory in ['backend/src', 'admin/src', 'miniprogram']:
        sources.extend(p for p in (ROOT / directory).rglob('*') if p.is_file() and p.name != 'project.private.config.json')
    sources += [ROOT / 'tests/m5_isolated.py', ROOT / 'tests/m5_miniprogram.cjs', ROOT / 'tests/m5_ui_fixture.py', Path(__file__), ROOT / 'scripts/Open-M5-Verification.ps1', docs / '20_M5社区推荐与统计实现与验收记录.md']
    def digest(path):
        return dict(path=path.relative_to(ROOT.parent).as_posix(), sha256=hashlib.sha256(path.read_bytes()).hexdigest())
    report = dict(at=dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(), complete=True,
        scope='M5 T29-T35 and TC32-TC41 verified in independent localhost environment; no production data modifications',
        productionDatabase='Existing 3307 redo mismatch remains; recovery and main-schema upgrade are separate work',
        counts=dict(backend=146, clients=97, http=41, native=11, browser=28), checks=checks,
        evidence=[digest(p) for p in evidence], sourceHashes=[digest(p) for p in sorted(set(sources))])
    target = RECORDS / 'M5_交付摘要_20261021.json'; target.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(dict(checks=len(checks), passed=len(checks), report=target.name), ensure_ascii=False))


if __name__ == '__main__':
    main()

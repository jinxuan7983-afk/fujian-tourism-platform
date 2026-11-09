"""核对M2已执行的分层证据并生成交付摘要；不把报告存在当作业务测试通过。"""
import datetime as dt
import hashlib
import json
import re
import socket
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT.parent / '开发文档'
OUT = ROOT / '验收记录'


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def record(path, relative_to=ROOT):
    return {'path': path.relative_to(relative_to).as_posix(), 'sha256': digest(path), 'bytes': path.stat().st_size}


def main():
    summary_path = OUT / 'M2_最终测试汇总_20261019.json'
    manifest_path = OUT / 'M2_交付清单与源码摘要_20261019.json'
    previous = read(summary_path)
    for path in [summary_path, manifest_path]:
        archive = path.with_name(path.stem + '_收尾前存档.json')
        if not archive.exists():
            archive.write_bytes(path.read_bytes())

    suites, methods = [], set()
    totals = dict.fromkeys(['tests', 'failures', 'errors', 'skipped'], 0)
    for path in sorted((ROOT / 'backend/target/surefire-reports').glob('TEST-*.xml')):
        node = ET.parse(path).getroot()
        row = {'suite': node.attrib['name'], **{k: int(node.attrib[k]) for k in totals}}
        for key in totals:
            totals[key] += row[key]
        suites.append(row)
        if row['suite'].endswith('.M2BookingTest'):
            methods = {n.attrib['name'] for n in node.findall('testcase')}
    assert totals == {'tests': 91, 'failures': 0, 'errors': 0, 'skipped': 0}, totals
    assert len(methods) == 27
    tc_methods = previous['tcTestMethods']
    assert set(tc_methods) == {f'TC{i}' for i in range(14, 24)}
    assert all(set(names) <= methods for names in tc_methods.values())

    client_log = ROOT / '.local/logs/m2-client-closeout-20261019.txt'
    client_text = re.sub(r'\x1b\[[0-9;]*m', '', client_log.read_text(encoding='utf-8-sig'))
    assert all(re.search(r'\b' + k + r'\s+' + str(v) + r'\b', client_text) for k, v in {'tests': 50, 'pass': 50, 'fail': 0, 'skipped': 0}.items())
    build_log = ROOT / '.local/logs/m2-admin-delivery-build-20261019.txt'
    assert 'built in' in build_log.read_text(encoding='utf-8-sig')
    jar = ROOT / 'backend/target/tourism-0.1.0.jar'

    runtime_path = OUT / 'M2_运行版本与数据库审计_20261019T134932Z.json'
    native_path = OUT / 'M2_当前原生闭环复测_20261019.json'
    restart_path = OUT / 'M2_定时过期与进程重启_20261019T134537Z.json'
    native, runtime, restart = map(read, [native_path, runtime_path, restart_path])
    for report, count in [(native, 16), (runtime, 14), (restart, 11)]:
        assert report.get('complete') and len(report['checks']) == count and all(c['pass'] for c in report['checks'])
    assert native['syntheticIdentityCleared'] and not (ROOT / '.local/m2-desktop-session-before-pagination.json').exists()
    assert restart['jarSha256'] == digest(jar) and all(restart['cleanup'].values())
    invariants = next(c['details'] for c in runtime['checks'] if '六项' in c['name'])
    assert len(invariants) == 6 and all(v == 0 for v in invariants.values())
    class_evidence = next(c['details'] for c in runtime['checks'] if '全部业务class' in c['name'])
    assert class_evidence['jarSha256'] == digest(jar)

    layout_path = OUT / 'M2_后台布局与查询_20261019.json'
    layout = read(layout_path)
    assert len(layout['layouts']) == 20 and all(c['pass'] for c in layout['layouts'])
    assert len(layout['phoneColumnRetest']) == 4 and all(c['pass'] for c in layout['phoneColumnRetest'])
    admin_path = OUT / 'M2_后台当前数据复核_20261019.json'
    admin = read(admin_path)
    assert len(admin['checks']) == 3 and all(c['pass'] for c in admin['checks'])
    assert admin['geometry']['documentWidth'] <= admin['geometry']['viewport']
    contract_path = OUT / 'M2_16接口注册与角色矩阵_20261019.json'
    contract = read(contract_path)
    assert len(contract['items']) == 16 and all(r['registered'] and r['authenticationChecksPassed'] for r in contract['items'])

    task_text = (DOCS / '08_开发任务与验收清单.md').read_text(encoding='utf-8')
    task_rows = {int(m.group(1)): m.group(2) for m in re.finditer(r'^\| T(\d+) \| (.+)$', task_text, re.M)}
    assert all(task_rows[i].endswith('已完成 |') for i in range(16, 23))
    # U41曾作为M1内容计数的依赖提前实现；T33保留原来的待验收，其完整M5阶段没有提前关闭。
    assert task_rows[33].endswith('待验收 |')
    assert all(task_rows[i].endswith('待开始 |') for i in range(23, 41) if i != 33)

    with urllib.request.urlopen('http://127.0.0.1:8081/actuator/health', timeout=5) as response:
        assert json.loads(response.read())['status'] == 'UP'
    with urllib.request.urlopen('http://127.0.0.1:5173/', timeout=5) as response:
        assert response.status == 200
    with socket.socket() as probe:
        probe.settimeout(1)
        assert probe.connect_ex(('127.0.0.1', 18082)) != 0

    documents = [ROOT / 'README.md', *sorted(DOCS.glob('*.md'))]
    for path in [ROOT / 'README.md', *(DOCS / n for n in ['00_文档导航与设计基线.md', '03_系统总体设计说明书.md', '08_开发任务与验收清单.md', '17_M2实现与验收跟进记录.md'])]:
        for link in re.findall(r'\[[^\]]*\]\(([^)]+)\)', path.read_text(encoding='utf-8-sig')):
            link = link.strip('<>').split('#', 1)[0]
            if not link or link.startswith(('http:', 'https:')):
                continue
            target = Path(link)
            assert (target if target.is_absolute() else path.parent / target).exists(), (path.name, link)

    task_evidence = {
        'T16': ['calendarBatchConflictsAndStockFloorRollbackEverything', 'ticketHttpValidationAndAlreadyOrderedParentCannotChange', layout_path.name],
        'T17': ['createWritesOneSnapshotEncryptedPhoneLineAndEvent', 'sameKeyReplaysAfterResponseLossAndTerminalStateDifferentPayloadConflicts', 'oneHundredUsersContendForTenTicketsAtOneBarrier', native_path.name],
        'T18': ['payAndCancelReplaysChangeCountersAndEventsOnlyOnce', 'concurrentPayAndCancelAlwaysHaveLegalSerializedOutcome', 'expiryBoundaryPayAndCancelCommitBeforeErrorAndAreReentrant', native_path.name],
        'T19': ['expiryScanIsBoundedToTenHundredRowBatchesAndResumesAcrossFailedOrders', 'sweepRecoversFailedOrderAndDoesNotStopOtherOrders', restart_path.name],
        'T20': [native_path.name, '50 client logic tests with explicit request/modal doubles', contract_path.name],
        'T21': ['completeAtExactTimeKeepsSoldAndHasReasonAndAudit', 'allTicketAndOrderHttpRoutesHaveNormalBusinessFlows', admin_path.name, layout_path.name],
        'T22': [*tc_methods, runtime_path.name, restart_path.name],
    }
    for evidence in task_evidence.values():
        for entry in evidence:
            if entry.endswith('.json'):
                assert (OUT / entry).exists()
            elif entry.startswith(('calendar', 'ticket', 'create', 'sameKey', 'oneHundred', 'payAnd', 'concurrent', 'expiry', 'sweep', 'completeAt', 'allTicket')):
                assert entry in methods

    logs = [ROOT / '.local/logs/m2-full-backend-recheck-20261019.txt', client_log, build_log]
    summary = {
        'at': dt.datetime.now(dt.timezone.utc).isoformat(),
        'scope': 'M2 T16-T22 / TC14-TC23; current local Windows environment',
        'backend': {'backend': totals, 'suites': suites, 'm2Methods': sorted(methods)},
        'client': {'tests': 50, 'passed': 50, 'failed': 0, 'skipped': 0, 'method': 'VM unit tests with explicit network/modal doubles'},
        'commands': [{'command': c, **record(p)} for c, p in zip(['scripts/Test-M2.ps1 -All', 'npm --prefix tests test', 'npm --prefix admin run build'], logs)],
        'evidence': {'nativeCurrent': native_path.name, 'adminCurrent': admin_path.name, 'layout': layout_path.name, 'schedulerCurrent': restart_path.name, 'runtimeCurrent': runtime_path.name, 'contract': contract_path.name},
        'tcTestMethods': tc_methods, 'taskRequirements': {f'T{i}': task_rows[i] for i in range(16, 23)},
        'taskEvidence': task_evidence, 'inventoryInvariants': invariants,
        'historicalFailuresRetained': ['M2_运行版本与数据库审计_20261019T133422Z.json', 'M2_收尾复核待验项_20261019.json', 'official SDK modal diagnostics and original failed test logs'],
        'cleanup': {'syntheticMiniIdentityCleared': True, 'originalSessionWasInvalid': native['originalSessionWasInvalid'], 'temporarySessionBackupRemoved': True, 'isolatedRecovery': restart['cleanup'], 'temporaryBrowserTabClosedAndViewportReset': True},
        'localDeployment': {'backend': '127.0.0.1:8081', 'admin': '127.0.0.1:5173', 'database': '127.0.0.1:3307', 'media': '.local/media', 'wechatIdentityExchange': 'official API, not a local mock'},
        'limitations': previous['limitations'], 'pass': True,
    }
    write(summary_path, summary)

    excluded = {'.local', 'node_modules', 'target', 'dist', '.git', '.idea', '__pycache__', '验收记录'}
    source = sorted(p for p in ROOT.rglob('*') if p.is_file() and not (set(p.relative_to(ROOT).parts) & excluded) and p.name != 'project.private.config.json')
    builds = [jar, *(p for p in sorted((ROOT / 'admin/dist').rglob('*')) if p.is_file())]
    evidence = sorted(p for p in OUT.glob('M2_*') if p.is_file() and p != manifest_path)
    manifest = {
        'at': dt.datetime.now(dt.timezone.utc).isoformat(), 'scope': summary['scope'],
        'sourceFiles': [record(p) for p in source],
        'documents': [record(p, ROOT.parent) for p in documents],
        'buildFiles': [record(p) for p in builds], 'evidenceFiles': [record(p) for p in evidence],
        'historicalFailures': 'Original failures and older passing captures retained with their original time and scope; current acceptance uses the current reports named in the final summary.',
        'excluded': sorted(excluded | {'project.private.config.json'}),
        'completionAudit': {'tasks': list(task_evidence), 'scenarios': sorted(tc_methods), 'backend91': True, 'client50': True, 'nativeCurrent16': True, 'nativePagination15': True, 'schedulerCurrent11': True, 'runtimeCurrent14': True, 'adminChecks': True, 'taskEvidence': task_evidence, 'pass': True},
    }
    write(manifest_path, manifest)
    print(json.dumps({'pass': True, 'backend': totals['tests'], 'client': 50, 'native': 16, 'runtime': 14, 'restart': 11, 'sourceFiles': len(source), 'evidenceFiles': len(evidence), 'manifest': manifest_path.name}, ensure_ascii=False))


if __name__ == '__main__':
    main()

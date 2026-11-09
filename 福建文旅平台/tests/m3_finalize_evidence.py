"""核对M3现有业务证据、构建与文档，生成公开交付摘要；不替代业务测试。"""
import datetime as dt
import hashlib
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT.parent / '开发文档'
EVIDENCE = ROOT / '验收记录'
checks = []
selected = []


def check(name, passed, detail=None):
    checks.append(dict(name=name, passed=bool(passed), **({'detail': detail} if detail is not None else {})))
    if not passed:
        raise AssertionError(name)


def load_report(name, expected):
    path = EVIDENCE / name
    data = json.loads(path.read_text(encoding='utf-8'))
    rows = data.get('checks', data.get('steps', []))
    check(name, data.get('complete', name == 'M3_小程序桌面操作.json') and len(rows) == expected and all(r.get('passed', r.get('pass', False)) for r in rows), dict(checks=len(rows)))
    selected.append(path)
    return data


def run():
    suites = [ET.parse(p).getroot() for p in (ROOT/'backend/target/surefire-reports').glob('TEST-*.xml')]
    totals = {key:sum(int(s.get(key, '0')) for s in suites) for key in ['tests','failures','errors','skipped']}
    hotel = [s for s in suites if s.get('name','').endswith('M3HotelTest')]
    check('完整后端115项含M3数据库24项，无失败或跳过', totals == dict(tests=115,failures=0,errors=0,skipped=0) and len(hotel)==1 and int(hotel[0].get('tests'))==24, totals)
    test_names = {t.get('name') for t in hotel[0].findall('testcase')}
    gates = {
      'TC24':'tc24ThreeDifferentNightsTwoRoomsLeaveCheckoutUntouched',
      'TC25':'tc25AvailabilityAndCreateIdentifyMiddleNightWithoutPartialHolds',
      'TC26':'tc26NightsQuantityAndLastNightWindowHaveExactBoundaries',
      'TC27':'tc27ConfirmedCancellationBeforeAtAndAfterDeadline',
      'multiNightConcurrency':'concurrentOverlappingThreeNightBookingsNeverPartiallyOversell',
      'auditRollback':'laterStockAndAdminAuditFailuresRollbackEarlierNights',
      'fourteenNightOrder':'fourteenNightsFiveRoomsCreateFourteenAtomicLines',
      'thirteenHttpRoutes':'allThirteenHotelHttpRoutesExecuteWithAuthenticationFirst'
    }
    check('TC24至TC27及关键事务/接口用例实际执行', set(gates.values()) <= test_names, gates)
    log = ROOT/'.local/logs/m3-final-clients-20261020-round2.txt'
    output = log.read_text(encoding='utf-8-sig')
    check('客户端64项通过，无失败跳过', all(re.search(r'\b'+word+r'\s+'+str(n)+r'\b',output) for word,n in [('tests',64),('pass',64),('fail',0),('skipped',0)]))
    client_sources = list((ROOT/'tests').glob('*.test.cjs'))+list((ROOT/'miniprogram').rglob('*.js'))
    check('客户端逻辑报告晚于相关源文件', log.stat().st_mtime>=max(p.stat().st_mtime for p in client_sources))
    build=ROOT/'.local/logs/m3-admin-final-build-20261020-round2.txt'
    check('最终后台生产构建通过且晚于所有后台源码', 'built in' in build.read_text(encoding='utf-8-sig') and build.stat().st_mtime>=max(p.stat().st_mtime for p in (ROOT/'admin/src').rglob('*') if p.is_file()))
    http=load_report('M3_真实HTTP验收_20261019T143719Z.json',95)
    recovery=load_report('M3_多晚定时过期与进程重启_20261019T144211Z.json',10)
    check('真实恢复专项自有进程、库、账号均已清理', all(recovery['cleanup'].values()))
    desktop=load_report('M3_小程序桌面操作.json',5)
    mini=load_report('M3_小程序列表与恢复_20261020T003502Z.json',8)
    check('原生列表补测恢复原会话', mini.get('sessionRestored') is True)
    audit=load_report('M3_运行包与全库库存审计_20261020T002327Z.json',22)
    jar=ROOT/'backend/target/tourism-0.1.0.jar'
    jar_hash=hashlib.sha256(jar.read_bytes()).hexdigest()
    check('恢复专项与当前运行审计对应同一JAR', recovery['jarSha256']==jar_hash and any(r.get('detail',{}).get('jarSha256')==jar_hash for r in audit['checks']))
    layout_path=EVIDENCE/'M3_后台响应式复核.json'; layout=json.loads(layout_path.read_text(encoding='utf-8'))
    rows=layout['observations']
    check('酒店及订单四档宽度无横向溢出，酒店按钮零重叠',layout['complete'] and len(rows)==9 and all(r['documentWidth']<=r['clientWidth'] and r.get('overlappingButtons',0)==0 for r in rows))
    selected.append(layout_path)
    screenshots=['M3_小程序三晚两间报价.png','M3_小程序变价刷新742元.png','M3_小程序取消后逐晚释放.png','M3_本人住宿订单筛选.png','M3_最终住宿查询按钮.png','M3_最终逐夜日历390.png','M3_最终酒店布局1440.png','M3_回归门票日历.png']
    check('关键实际页面截图存在且非空',all((EVIDENCE/n).stat().st_size>1000 for n in screenshots))
    task=(DOCS/'08_开发任务与验收清单.md').read_text(encoding='utf-8')
    check('清单T23至T26均以证据关闭', all(re.search(r'^\| '+t+r' \|[^\n]+\| 已完成 \|$',task,re.M) for t in ['T23','T24','T25','T26']))
    check('M4保持原定未完成范围',re.search(r'^\| T27 \|[^\n]+\| 待开始 \|$',task,re.M) is not None)
    docs=[DOCS/n for n in ['00_文档导航与设计基线.md','08_开发任务与验收清单.md','18_M3实现与验收跟进记录.md']]+[ROOT/'README.md']
    missing=[]
    for p in docs:
        content=p.read_text(encoding='utf-8')
        for target in re.findall(r'\]\(([^)]+)\)',content):
            if target.startswith(('http:','https:','#')):continue
            target=target.split('#')[0]
            if target and not (p.parent/target).exists():missing.append(str(p.name)+':'+target)
    check('当前导航、任务、M3记录和README本地链接可解析',not missing,missing)
    check('迁移前有效备份仍保留',(ROOT/'.local/m3-before/fujian_tourism-pre-V7-verified.sql').stat().st_size==531714)
    # 源码和公开证据只记录哈希；不递归读取.local、node_modules、运行凭证或数据库。
    files=[]
    for directory in ['backend/src','admin/src','miniprogram','scripts']:
        files += [p for p in (ROOT/directory).rglob('*') if p.is_file() and p.name!='project.private.config.json']
    files += [p for p in (ROOT/'tests').iterdir() if p.is_file() and p.suffix in ['.py','.cjs','.json']]
    files += [p for p in EVIDENCE.glob('M3_*') if p.is_file() and '交付摘要' not in p.name and '交付文件校验清单' not in p.name]
    files += docs+[ROOT/'backend/pom.xml',ROOT/'admin/package.json',ROOT/'admin/package-lock.json']
    manifest=[]
    for p in sorted(set(files)):
        manifest.append(dict(path=p.relative_to(ROOT.parent).as_posix(),bytes=p.stat().st_size,sha256=hashlib.sha256(p.read_bytes()).hexdigest()))
    check('交付清单排除私有配置与依赖目录',all('/.local/' not in r['path'] and '/node_modules/' not in r['path'] for r in manifest))
    index=EVIDENCE/'M3_交付文件校验清单_20261020.json'
    index.write_text(json.dumps(dict(at=dt.datetime.now(dt.timezone.utc).isoformat(),files=manifest),ensure_ascii=False,indent=2),encoding='utf-8')
    return dict(tasks=['T23','T24','T25','T26'],scenarios=['TC24','TC25','TC26','TC27'],scope='localhost / Windows WeChat simulator / MySQL 26.7 / JDK 21 target 17',
       backendTests=115,m3DatabaseTests=24,clientTests=64,realHttpChecks=95,recoveryChecks=10,desktopSteps=5,miniListChecks=8,runtimeAuditChecks=22,
       jarSha256=jar_hash,manifest=index.name,manifestSha256=hashlib.sha256(index.read_bytes()).hexdigest(),
       selectedEvidence=[p.name for p in selected],limitations=['Android/iOS真机及目标JDK17/MySQL8.4随M6','本轮订单使用明确合成身份，真实微信登录沿用M1证据','不含真实支付、供应商房量与入住核验','未完成M4至M6'])


if __name__=='__main__':
    summary=dict(at=dt.datetime.now(dt.timezone.utc).isoformat(),checks=checks)
    try:
        summary.update(run());summary['complete']=True
    except Exception as error:
        summary['failure']=str(error)[:300]
    suffix='20261020' if summary.get('complete') else '失败_'+dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    name='M3_交付摘要_'+suffix+'.json'
    (EVIDENCE/name).write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(dict(checks=len(checks),passed=sum(c['passed'] for c in checks),failure=summary.get('failure'),summary=name),ensure_ascii=False))
    raise SystemExit(0 if summary.get('complete') else 1)

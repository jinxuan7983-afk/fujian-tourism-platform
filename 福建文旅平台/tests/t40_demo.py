"""T40独立演示生命周期/HTTP验收。--keep留第二轮供真实界面操作，finish收尾。"""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t39_restore import main_state

STATE = ROOT / '.local/t40-state.json'


def write(path, value):
    demo.atomic(path, value)


def check(report, name, ok, evidence=None):
    report['checks'].append(dict(name=name, passed=bool(ok), evidence=evidence))
    bundle.require(ok, name)


def run(args, log):
    with log.open('ab') as stream:
        return subprocess.Popen([sys.executable, '-X','utf8',str(ROOT / 'scripts/demo_environment.py')] + args, stdout=stream, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)


def wait_ready(child, previous=None):
    for _ in range(480):
        bundle.require(child.poll() is None, '演示runner提前退出，私有日志保留')
        try:
            active = bundle.read_json(demo.BASE / 'active.json')
            status = bundle.read_json(demo.BASE / active['runId'] / 'status.json')
            if active['runId'] != previous and status['status'] == 'ready':
                return active['runId'], status
        except FileNotFoundError:
            pass
        time.sleep(.25)
    raise RuntimeError('演示ready超时')


def material(directory):
    profile = bundle.read_json(directory / 'database-private.json')
    demo.identify_mysql(profile['dbPort'], Path(profile['mysqlDataRoot']), bundle.read_json(directory / 'status.json')['launcherPid'])
    return bundle.Database(profile), bundle.read_json(directory / 'fixture-private.json'), bundle.read_json(directory / 'credentials-private.json')


def prepare(keep):
    report = dict(at=dt.datetime.now().astimezone().isoformat(), scope='isolated demo lifecycle and normal HTTP; UI evidence separately recorded; no Android/iOS claim', sourceSha256=bundle.sha(ROOT / 'scripts/demo_environment.py'), testSha256=bundle.sha(__file__), checks=[])
    stamp = dt.datetime.now().strftime('%Y%m%dT%H%M%S') + '-' + uuid.uuid4().hex[:6]
    out = ROOT / '验收记录' / ('T40_独立演示生命周期_' + stamp + '.json')
    private = ROOT / '.local' / ('t40-' + stamp); private.mkdir()
    demo.stop_current()
    before = main_state()
    write(private / 'main-before-private.json', before)
    previous = bundle.read_json(demo.BASE / 'active.json')['runId'] if (demo.BASE / 'active.json').exists() else None
    first = second = None
    try:
        # A real conflicting endpoint must be left untouched, without SQL setup.
        with socket.socket() as busy:
            busy.bind(('127.0.0.1', demo.API_PORT)); busy.listen()
            failed = run(['serve','--no-browser'], private / 'busy.log')
            check(report, '18095占用时拒绝启动且不终止占用者', failed.wait(timeout=20) == 1 and busy.getsockname()[1] == demo.API_PORT)
        first = run(['serve','--no-browser'], private / 'first.log')
        one, s1 = wait_ready(first, previous)
        one_dir = demo.BASE / one
        db1, fixture1, cfg1 = material(one_dir)
        check(report, '全新V1至V10迁移、两合成用户及零订单', db1.sql('SELECT COUNT(*) FROM flyway_schema_history WHERE success=1') == '10' and db1.sql('SELECT COUNT(*) FROM app_user') == '2' and db1.sql('SELECT COUNT(*) FROM booking_order') == '0')
        duplicate = run(['serve','--no-browser'], private / 'duplicate.log')
        check(report, '重复启动拒绝且原runner仍存活', duplicate.wait(timeout=20) == 1 and first.poll() is None)
        app = demo.Demo()  # request helpers only; no start, no new directories
        token = fixture1['sessions'][0]['token']
        order = app.api('/orders', 'POST', dict(clientRequestId=str(uuid.uuid4()), orderType='TICKET', ticketProductId=fixture1['ticketId'], useDate=fixture1['date'], quantity=1, contactName='合成演示联系人', contactPhone='13800001001', expectedAmountCents=1200), token)
        order = app.api('/me/orders/' + order['orderNo'] + '/demo-pay', 'POST', token=token)
        check(report, '旧演示正常API创建并模拟确认1200分订单', order['status'] == 'CONFIRMED' and order['amountCents'] == 1200 and db1.sql('SELECT SUM(sold_count) FROM ticket_inventory') == '1')
        media1 = bundle.tree(Path(db1.profile['mysqlDataRoot']).parent / 'media')
        key1 = bundle.sha(one_dir / 'credentials-private.json')
        second = run(['reset','--no-browser'], private / 'reset.log')
        two, s2 = wait_ready(second, one)
        check(report, 'reset正常停止旧runner及旧MySQL', first.wait(timeout=20) == 0 and bundle.read_json(one_dir / 'status.json')['status'] == 'stopped')
        with socket.socket() as sock:
            check(report, '旧数据库监听释放', sock.connect_ex(('127.0.0.1', s1['dbPort'])) != 0)
        two_dir = demo.BASE / two
        db2, fixture2, cfg2 = material(two_dir)
        check(report, '重置使用新MySQL端口和数据目录', db2.profile['dbPort'] != db1.profile['dbPort'] and db2.profile['mysqlDataRoot'] != db1.profile['mysqlDataRoot'])
        check(report, '新环境零订单且库存无占用已售', db2.sql('SELECT COUNT(*) FROM booking_order') == '0' and db2.sql('SELECT SUM(held_count)+SUM(sold_count) FROM ticket_inventory') == '0' and db2.sql('SELECT SUM(held_count)+SUM(sold_count) FROM room_inventory') == '0')
        check(report, '旧数据库目录/媒体/密钥保留', Path(db1.profile['mysqlDataRoot']).is_dir() and bundle.tree(Path(db1.profile['mysqlDataRoot']).parent / 'media') == media1 and bundle.sha(one_dir / 'credentials-private.json') == key1)
        check(report, '两轮密钥及客户端会话键分别独立', cfg1['phoneKey'] != cfg2['phoneKey'] and fixture1['storageKey'] != fixture2['storageKey'])
        mini = two_dir / 'miniprogram'
        check(report, '演示小程序只请求18095且会话不使用正式键', '127.0.0.1:18095' in (mini / 'app.js').read_text(encoding='utf-8') and 'fujian-tourism-user-session' not in (mini / 'utils/session.js').read_text(encoding='utf-8') and fixture2['storageKey'] in (mini / 'utils/session.js').read_text(encoding='utf-8'))
        demo_auth = (mini / 'pages/auth/index.wxml').read_text(encoding='utf-8')
        demo_account = (mini / 'pages/me/index.wxml').read_text(encoding='utf-8')
        regular_auth = (ROOT / 'miniprogram/pages/auth/index.js').read_text(encoding='utf-8')
        regular_account = (ROOT / 'miniprogram/pages/me/index.wxml').read_text(encoding='utf-8')
        check(report, '演示登录显示用途和合成身份，正式入口仍为微信登录',
              all(label in demo_auth for label in ('演示登录', '合成身份', '{{loginPurpose}}', '返回浏览'))
              and '演示登录' in demo_account and '微信登录' not in demo_account
              and 'await api.login' in regular_auth and '微信登录' in regular_account)
        admin_sources = '\n'.join(file.read_text(encoding='utf-8') for file in (two_dir / 'admin/src').rglob('*') if file.suffix in ('.js','.vue'))
        check(report, '后台演示标识及会话键隔离', '独立演示' in admin_sources and 'fujian.admin.token' not in admin_sources)
        check(report, '小程序预览提示明确指向独立副本和18095', str(mini).replace('\\','\\\\') in admin_sources and '后端127.0.0.1:18095' in admin_sources and '导入 miniprogram 目录' not in admin_sources)
        # Terminate ONLY the Popen runner created above, to exercise the real Job
        # crash boundary; no PID from a file is ever killed.
        second.kill(); second.wait(timeout=20)
        for _ in range(80):
            try:
                for port in [demo.API_PORT,demo.ADMIN_PORT,s2['dbPort']]:
                    demo.port_free(port)
                break
            except OSError:
                time.sleep(.25)
        else:
            raise RuntimeError('异常退出后Job未释放演示端口')
        check(report, '异常终止持有的runner后Job回收所有演示监听', True)
        demo.stop_current()
        check(report, '遗留记录安全识别为abandoned而非正常停机', bundle.read_json(two_dir / 'status.json')['status']=='abandoned')
        third = run(['reset','--no-browser'], private / 'after-crash.log')
        three, s3 = wait_ready(third, two)
        second = third
        three_dir = demo.BASE / three
        db3, fixture3, _ = material(three_dir)
        check(report, '异常退出后仍能重建新的零订单演示', db3.sql('SELECT COUNT(*) FROM booking_order')=='0' and three not in (one,two))
        check(report, '主库27表、四配置及全部媒体摘要保持', main_state() == before, dict(tableCount=len(before['tables']), configCount=len(before['configs']), mediaCount=len(before['media'])))
        report.update(runIds=[one,two,three], demoDirectory=str(three_dir), fixtureDate=fixture3['date'], keptForUI=keep)
        write(STATE, dict(report=str(out), private=str(private), runId=three))
        if not keep:
            demo.stop_current(); second.wait(timeout=30)
        write(out, report)
        print(json.dumps(dict(report=out.name, passed=len(report['checks']), keptForUI=keep),ensure_ascii=False))
    except Exception:
        report['failure']='生命周期验收失败，私有日志保留'
        write(out,report)
        demo.stop_current()
        raise


def finish():
    state = bundle.read_json(STATE); out = Path(state['report']); report = bundle.read_json(out)
    active = bundle.read_json(demo.BASE / 'active.json')
    bundle.require(active['runId'] == state['runId'], '当前演示不是本轮，不停止')
    directory = demo.BASE / active['runId']
    _, fixture, _ = material(directory)
    demo.stop_current()
    check(report, '界面操作后演示正常关闭', bundle.read_json(directory / 'status.json')['status']=='stopped')
    for port in [demo.API_PORT,demo.ADMIN_PORT,bundle.read_json(directory / 'status.json')['dbPort']]:
        with socket.socket() as sock:
            check(report, '本轮演示端口已释放 ' + str(port), sock.connect_ex(('127.0.0.1',port)) != 0)
    before = bundle.read_json(Path(state['private']) / 'main-before-private.json')
    check(report, '完整演示后正式27表/四配置/媒体全树保持', main_state()==before)
    report['keptForUI']=False; report['finishedAt']=dt.datetime.now().astimezone().isoformat()
    write(out,report)
    print(json.dumps(dict(report=out.name,passed=sum(c['passed'] for c in report['checks']),total=len(report['checks'])),ensure_ascii=False))


def attach():
    """Attach a live owned demo after a cross-turn interruption; no restart."""
    active=bundle.read_json(demo.BASE/'active.json');directory=demo.BASE/active['runId']
    db, fixture, _=material(directory)
    status=bundle.read_json(directory/'status.json')
    bundle.require(status['status']=='ready','当前独立演示尚未就绪')
    before=main_state()
    stamp=dt.datetime.now().strftime('%Y%m%dT%H%M%S')+'-'+uuid.uuid4().hex[:6]
    private=ROOT/'.local'/('t40-ui-'+stamp);private.mkdir()
    write(private/'main-before-private.json',before)
    out=ROOT/'验收记录'/('T40_界面轮次与主环境保护_'+stamp+'.json')
    report=dict(at=dt.datetime.now().astimezone().isoformat(),scope='attach to actual verified live isolated demo; UI actions separately recorded',runId=active['runId'],sourceSha256=bundle.sha(ROOT/'scripts/demo_environment.py'),testSha256=bundle.sha(__file__),checks=[],keptForUI=True)
    check(report,'实际MySQL监听归属及全新零订单已确认',db.sql('SELECT COUNT(*) FROM booking_order')=='0',dict(dbPort=db.profile['dbPort'],apiPort=demo.API_PORT,adminPort=demo.ADMIN_PORT))
    write(out,report);write(STATE,dict(report=str(out),private=str(private),runId=active['runId']))
    print(json.dumps(dict(report=out.name,runId=active['runId'],attached=True),ensure_ascii=False))


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('command',choices=['prepare','attach','finish']);parser.add_argument('--keep',action='store_true');args=parser.parse_args()
    if args.command=='prepare':prepare(args.keep)
    elif args.command=='attach':attach()
    else:finish()

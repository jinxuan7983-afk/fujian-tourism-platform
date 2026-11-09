"""只读复核TC31本机二次错误、离页释放与正常停机；不外推真机/自然流续播。"""
import datetime as dt
import hashlib
import http.client
import json
from pathlib import Path
import socket
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t39_restore import main_state
from t40_demo import material

active = bundle.read_json(ROOT / '.local/resilience-active.json')
private = Path(active['directory'])
cfg = bundle.read_json(private / 'runtime-private.json')
run = cfg['runId']
directory = Path(cfg['demoDirectory'])
output = ROOT / '验收记录' / ('M6_TC31_二次错误交付核对_' + run + '.json')
ui_file = ROOT / '验收记录' / ('M6_TC31_原生二次错误与释放_' + run + '_02.json')


def save(): demo.atomic(output, report)


def check(name, ok, evidence=None):
    report['checks'].append(dict(name=name, passed=bool(ok), evidence=evidence))
    save()
    bundle.require(ok, name)


if sys.argv[1] == 'live':
    bundle.require(not output.exists(), '拒绝覆盖既有交付复核')
    report = dict(at=dt.datetime.now().astimezone().isoformat(), runId=run,
                  sourceSha256=bundle.sha(__file__), checks=[],
                  limits=['Desktop synthetic identity only; no Android/iOS',
                          'Transport faults, not signature expiration in this round',
                          'Original natural cached stream and controlled old-descriptor recovery remain separate',
                          'Native duration/buffered unavailable during this round; not used to assert long-duration playback',
                          'Initial SDK observer race remains a diagnostic failure'], sources={})
    db, fixture, _ = material(directory)
    check('真实独立数据库归属与受保护端口排除', db.profile['dbPort'] not in (3306, 3307), dict(dbPort=db.profile['dbPort']))
    proof = db.sql('SELECT status FROM scenic_audio WHERE id=' + cfg['longAudio']['audioId'])
    check('实际讲解持久态为DISABLED', proof == 'DISABLED', proof)
    check('本轮未创建订单', db.sql('SELECT COUNT(*) FROM booking_order') == '0')
    u = bundle.read_json(ui_file)
    check('正式客户端14项通过且有结束时间', len(u['checks']) == 14 and all(c['passed'] for c in u['checks']) and bool(u.get('finishedAt')))
    diagnostic = bundle.read_json(ROOT / '验收记录' / ('M6_TC31_原生二次错误与释放_' + run + '.json'))
    check('初次观察器竞态失败原件保留', len(diagnostic['checks']) == 6 and sum(not c['passed'] for c in diagnostic['checks']) == 1)
    events = bundle.read_json(private / 'network.json')['events'][u['initialEventCount']:]
    resets = [e for e in events if e['kind'] == 'realAudioResponseReset']
    check('正式轮两个真实200零HTTP响应字节故障', len(resets) == 2 and all(e['upstreamStatus'] == 200 and e['upstreamBytes'] == 4201344 and e['downstreamResponseBytes'] == 0 for e in resets), resets)
    lists = [e for e in events if e['kind'] == 'audioListResponse']
    check('正式轮初次及恢复各取链一次其后仅停用空列表', len(lists) == 3 and [e['listCount'] for e in lists] == [1, 1, 0], lists)
    samples = [o['detail'] for o in u['observations'] if o['name'] == 'nativeSnapshot']
    errors = next(s for s in samples if len([e for e in s['events'] if e['type'] == 'error']) == 2)
    check('同一context两原生错误且已恢复标记保持', errors['sameContext'] and errors['recovered'])
    detached = [s for s in samples if not s['componentAlive'] and s['componentContextNull']]
    check('离页真实stop事件暂停和0进度保持', len(detached) == 2 and all(s['native']['paused'] and s['native']['currentTime'] == 0 for s in detached) and any(e['type'] == 'stop' for e in detached[-1]['events']))
    sources = ['tests/tc31_lifecycle_runtime.py', 'tests/tc31_lifecycle_ui.cjs', 'tests/tc31_lifecycle_finalize.py', 'tests/resilience_runtime.py', 'scripts/demo_environment.py', 'scripts/backup_bundle.py', 'tests/t39_restore.py', 'tests/t40_demo.py', 'tests/fixtures/media/demo-guide.mp3', 'backend/target/tourism-0.1.0.jar', '验收记录/脚本快照/TC31_初次观察驱动_20261024.cjs']
    for suffix in ['js', 'json', 'wxml', 'wxss']:
        source = 'miniprogram/components/audio-panel/index.' + suffix
        check('私有副本生产音频组件字节一致 ' + suffix, bundle.sha(ROOT / source) == bundle.sha(Path(cfg['projects']['TC31']['path']) / ('components/audio-panel/index.' + suffix)))
        sources.append(source)
    report['sources'] = {s: bundle.sha(ROOT / s) for s in sources}
    check('原生驱动及诊断执行版本有对应字节', u['driverSha256'] == report['sources']['tests/tc31_lifecycle_ui.cjs'] and diagnostic['driverSha256'] == report['sources']['验收记录/脚本快照/TC31_初次观察驱动_20261024.cjs'])
    save()
elif sys.argv[1] == 'finish':
    report = bundle.read_json(output)
    snapshot = ROOT / '验收记录/脚本快照/TC31_首次交付驱动_20261024.py'
    report.setdefault('phaseSources', []).append(dict(phase='finish', sha256=bundle.sha(__file__)))
    check('live及首次finish执行版本有对应快照', report['sourceSha256'] == bundle.sha(snapshot))
    report['sources'][str(snapshot.relative_to(ROOT)).replace('\\', '/')] = bundle.sha(snapshot)
    report['sources']['tests/tc31_lifecycle_finalize.py'] = bundle.sha(__file__)
    network = bundle.read_json(private / 'network.json')
    archived = ROOT / '验收记录' / ('M6_TC16_TC31_网络与隔离_' + run + '.json')
    check('正常停机完成且主环境保护检查通过', bool(network.get('finishedAt')) and len(network['checks']) == 1 and network['checks'][0]['passed'])
    check('正常停机网络归档与私有JSON内容完全一致', bundle.read_json(archived) == network)
    raw = ROOT / '验收记录' / ('M6_TC31_网络原字节_' + run + '.json')
    bundle.require(not raw.exists(), '拒绝覆盖原字节归档')
    shutil.copyfile(private / 'network.json', raw)
    check('另存网络原字节摘要相同', bundle.sha(raw) == bundle.sha(private / 'network.json'))
    state = bundle.read_json(directory / 'status.json')
    check('演示实例正常停止且无清理错误', state['status'] == 'stopped' and state.get('cleanupErrors') == [])
    for port in [state['dbPort'], 18095, 15179, 18099, 18100]:
        with socket.socket() as sock:
            check('本轮监听已释放 ' + str(port), sock.connect_ex(('127.0.0.1', port)) != 0)
    before = bundle.read_json(private / 'main-before-private.json')
    after = main_state()
    report['mainSnapshotSha256'] = hashlib.sha256(json.dumps(after, sort_keys=True).encode()).hexdigest()
    check('主27表四配置106媒体与开轮前完全一致', before == after, dict(tables=len(after['tables']), configs=len(after['configs']), media=len(after['media'])))
    for port, path in [(8081, '/actuator/health'), (5173, '/')]:
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
        try:
            conn.request('GET', path); response = conn.getresponse(); response.read()
            check('主服务HTTP正常 ' + str(port), response.status == 200)
        finally: conn.close()
    report['artifacts'] = {p.name: bundle.sha(p) for p in (ROOT / '验收记录').glob('*' + run + '*') if p != output}
    report['finishedAt'] = dt.datetime.now().astimezone().isoformat(); save()
else:
    raise SystemExit('仅支持live或finish')

print(json.dumps(dict(report=output.name, passed=sum(c['passed'] for c in report['checks']), total=len(report['checks'])), ensure_ascii=False))

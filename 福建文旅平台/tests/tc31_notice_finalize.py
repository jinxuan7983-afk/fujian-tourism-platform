"""Audit native recovery feedback, keeping interrupted and expiry cases separate."""
import argparse
import datetime as dt
import http.client
import json
from pathlib import Path
import socket
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t39_restore import main_state

OLD_RUN = '20261025T003521+0800-9f75b1f0'


def main(run):
    private = ROOT / '.local' / ('resilience-' + run)
    cfg = bundle.read_json(private / 'runtime-private.json')
    out = ROOT / '验收记录' / ('M6_TC31_恢复提示交付核对_' + run + '.json')
    bundle.require(cfg['runId'] == run and not out.exists(), '运行编号不符或拒绝覆盖已有核对')
    result = dict(runId=run, at=dt.datetime.now().astimezone().isoformat(), sourceSha256=bundle.sha(__file__),
        scope='native feedback after one genuine TCP reset; not natural expiry or phone acceptance',
        observedProcessExits={'runtime': 0, 'ui': 0, 'source': 'primary exec/write_stdin terminal observations'},
        checks=[], nativeNoticeVerified=False, naturalExpiryVerified=False, evidenceSha256={})

    def check(name, ok, evidence=None):
        result['checks'].append(dict(name=name, passed=bool(ok), evidence=evidence))
        demo.atomic(out, result)
        bundle.require(ok, name)

    def evidence(path):
        result['evidenceSha256'][str(path.relative_to(ROOT))] = bundle.sha(path)
        return bundle.read_json(path)

    ui = evidence(ROOT / '验收记录' / ('M6_TC31_恢复状态原生复测_' + run + '_03.json'))
    public_network = ROOT / '验收记录' / ('M6_TC16_TC31_网络与隔离_' + run + '.json')
    network = evidence(public_network)
    archive = ROOT / '验收记录' / ('M6_TC31_恢复提示网络原字节_' + run + '.json')
    with archive.open('xb') as stream:
        stream.write((private / 'network.json').read_bytes())
    evidence(archive)
    check('原生客户端完整收尾且每项检查通过', ui['runId'] == run and ui['complete'] is True
          and not ui.get('failure') and not ui.get('finalizationFailure') and bool(ui.get('finishedAt'))
          and len(ui['checks']) == 9 and all(c['passed'] for c in ui['checks']))
    check('执行驱动与当前字节相同', ui['sourceSha256'] == bundle.sha(ROOT / 'tests/tc31_notice_ui.cjs'))
    required_names = ['编译运行项目编号与本轮严格匹配', '本轮专属会话键确实由本轮演示入口写入',
                      '隔离业务会话保持', '正式小程序原会话键保持']
    check('运行项目及两套会话均有实际读回', all(any(c['name'] == name and c['passed'] for c in ui['checks'])
          for name in required_names))
    pending = next(c['evidence'] for c in ui['checks'] if c['name'] == '新链已到但未真实播放时保持等待提示')
    advanced = next(c['evidence'] for c in ui['checks'] if c['name'] == '收到真实onPlay后才宣称恢复且实际进度继续')
    first, second = advanced['first'], advanced['second']
    check('等待阶段没有播放事件或进度', pending['sameContext'] and pending['alive']
          and pending['notice'] == '正在恢复播放…' and pending['paused'] and not pending['playing']
          and pending['currentTime'] == 0 and any(e['type'] == 'error' for e in pending['events'])
          and not any(e['type'] == 'play' for e in pending['events']), pending)
    check('同一原生context真实播放后才成功且进度继续', all(s['sameContext'] and s['alive']
          and s['notice'] == '已恢复播放' and s['playing'] and s['paused'] is False
          and any(e['type'] == 'play' for e in s['events']) for s in [first, second])
          and pending['at'] < first['at'] < second['at'] and first['currentTime'] > 1
          and second['currentTime'] > first['currentTime'] + 2, advanced)
    check('原生报告中没有播放事件前的成功样本', all(s['notice'] != '已恢复播放'
          or any(e['type'] == 'play' for e in s['events']) for s in ui['samples']))
    events = network['events'][ui['initialEventCount']:]
    cuts = [e for e in events if e['kind'] == 'explicitAudioTransportCut']
    lists = [e for e in events if e['kind'] == 'audioListResponse']
    requests = [e for e in events if e['kind'] == 'audioRequest']
    check('确有一次部分字节真实断流且两条媒体均为到期前200', len(cuts) == 1
          and 0 < cuts[0]['bytesSent'] < requests[0]['bodyBytes'] and len(requests) == 2
          and all(e['upstreamStatus'] == 200 and e['requestAtEpoch'] < e['expiresAtEpoch'] for e in requests)
          and requests[0]['signedPathSha256'] != requests[1]['signedPathSha256'], dict(cuts=cuts, requests=requests))
    check('仅一次额外实时取链且无旧描述符或到期响应', len(lists) == 2
          and all(e['mode'] == 'live' for e in lists) and not any(e.get('code') == 'MEDIA_LINK_EXPIRED' for e in events))
    check('完整网络记录内容及原字节归档一致', network == bundle.read_json(private / 'network.json')
          and bundle.sha(archive) == bundle.sha(private / 'network.json') and bool(network.get('finishedAt'))
          and bool(network['checks']) and all(c['passed'] for c in network['checks']))
    marker = bundle.read_json(private / 'notice-project-marker-private.json')
    clone = Path(cfg['projects']['TC31']['path'])
    check('隔离编译marker来源字节保持', marker['runId'] == run and marker['appSha256'] == bundle.sha(clone / 'app.js'))
    sources = {}
    for suffix in ['js', 'json', 'wxml', 'wxss']:
        relative = 'components/audio-panel/index.' + suffix
        original = ROOT / 'miniprogram' / relative
        sources['miniprogram/' + relative] = bundle.sha(original)
        check('实际隔离副本与生产播放组件字节一致 ' + suffix, bundle.sha(original) == bundle.sha(clone / relative))
    directory = Path(cfg['demoDirectory'])
    status = bundle.read_json(directory / 'status.json')
    check('本轮独立服务正常收尾', status['status'] == 'stopped' and status.get('cleanupErrors') == [])
    check('生产JAR保持', status['jarSha256'] == bundle.sha(ROOT / 'backend/target/tourism-0.1.0.jar'))
    before, after = bundle.read_json(private / 'main-before-private.json'), main_state()
    old_private = ROOT / '.local' / ('resilience-' + OLD_RUN)
    check('两轮前后主27表四配置106媒体相同', before == after
          and before == bundle.read_json(old_private / 'main-before-private.json'),
          dict(tables=len(after['tables']), configs=len(after['configs']), media=len(after['media'])))
    old_ui = evidence(ROOT / '验收记录' / ('M6_TC31_恢复状态原生复测_' + OLD_RUN + '_02.json'))
    old_snapshot = ROOT / '验收记录/脚本快照/TC31_恢复状态驱动_连接中止_20261025.cjs'
    old_archive = ROOT / '验收记录' / ('M6_TC31_恢复前轮中止网络原字节_' + OLD_RUN + '.json')
    with old_archive.open('xb') as stream:
        stream.write((old_private / 'network.json').read_bytes())
    old_network = evidence(old_archive)
    old_cfg = bundle.read_json(old_private / 'runtime-private.json')
    old_status = bundle.read_json(Path(old_cfg['demoDirectory']) / 'status.json')
    check('中止轮失败原件与脚本快照匹配', old_ui['complete'] is False
          and old_ui['failure']['message'].startswith('Connection closed')
          and old_ui['sourceSha256'] == bundle.sha(old_snapshot)
          and not old_network.get('finishedAt') and old_status['status'] == 'ready')
    result['interruptedRun'] = dict(runId=OLD_RUN, uiComplete=False, runtimeExitCode=None,
        normalCleanupVerified=False, preservedStatus=old_status['status'],
        observation='At 08:33 primary found old exec handle unknown, no matching old process or listener; no normal stop claim')
    db_port = bundle.read_json(directory / 'database-private.json')['dbPort']
    old_db_port = bundle.read_json(Path(old_cfg['demoDirectory']) / 'database-private.json')['dbPort']
    for port in sorted(set([db_port, old_db_port, 18095, 15179, 18097, 18098])):
        with socket.socket() as sock:
            check('独立端口当前已释放 ' + str(port), sock.connect_ex(('127.0.0.1', port)) != 0)
    for port, path in [(8081, '/actuator/health'), (5173, '/')]:
        connection = http.client.HTTPConnection('127.0.0.1', port, timeout=8)
        try:
            connection.request('GET', path)
            response = connection.getresponse()
            response.read()
            check('主HTTP运行 ' + str(port), response.status == 200)
        finally:
            connection.close()
    result.update(nativeNoticeVerified=True, sources=sources,
        limits=['Controlled TCP reset and native notice feedback only; no natural expiry acceptance',
                'Previous 003521 runtime interrupted: no normal cleanup or terminal exit claim',
                'No Android/iOS, real identity or target deployment acceptance',
                'TC31 PARTIAL, 37 direct/7 partial classification and M6 incomplete unchanged'])
    demo.atomic(out, result)
    print(json.dumps(dict(nativeNoticeVerified=True, naturalExpiryVerified=False,
        checks=len(result['checks']), report=out.name), ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run-id', required=True)
    main(parser.parse_args().run_id)

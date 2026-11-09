"""Audit a failed native preload attempt without relabelling TC31 as passed."""
import argparse
import datetime as dt
import hashlib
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


def main(run):
    private = ROOT / '.local' / ('resilience-' + run)
    cfg = bundle.read_json(private / 'runtime-private.json')
    bundle.require(cfg['runId'] == run, '运行编号不符')
    network_path = ROOT / '验收记录' / ('M6_TC16_TC31_网络与隔离_' + run + '.json')
    ui_path = ROOT / '验收记录' / ('M6_TC31_限速自然到期_' + run + '.json')
    network, ui = bundle.read_json(network_path), bundle.read_json(ui_path)
    out = ROOT / '验收记录' / ('M6_TC31_限速前置失败核对_' + run + '.json')
    bundle.require(not out.exists(), '拒绝覆盖已有核对')
    result = dict(runId=run, at=dt.datetime.now().astimezone().isoformat(), checks=[], scenarioPassed=False,
        evidenceAuditComplete=False, sourceSha256=bundle.sha(__file__),
        scope='evidence audit of a genuine pre-expiry native preload failure, not TC31 success or device acceptance',
        observedProcessExits=dict(runtime=0, ui=1, source='primary exec/write_stdin observations'),
        originalEvidenceSha256={network_path.name: bundle.sha(network_path), ui_path.name: bundle.sha(ui_path)})
    def check(name, passed, evidence=None):
        result['checks'].append(dict(name=name, passed=bool(passed), evidence=evidence)); demo.atomic(out, result)
        bundle.require(passed, name)
    raw_archive = ROOT / '验收记录' / ('M6_TC31_限速网络原字节_' + run + '.json')
    with raw_archive.open('xb') as stream:
        stream.write((private / 'network.json').read_bytes())
    result['originalEvidenceSha256'][raw_archive.name] = bundle.sha(raw_archive)
    events = network['events']
    requests = [e for e in events if e['kind'] == 'audioRequest']
    samples = [s['value'] for s in ui['samples'] if s.get('value')]
    errors = [e for s in samples for e in s['events'] if e['type'] == 'error']
    check('客户端明确未完成并记录前置原生错误', ui['complete'] is False and bool(ui.get('failure')) and bool(errors))
    first = requests[0]; error_epoch = min(e['at'] for e in errors) / 1000
    result['nativeFailureTiming'] = dict(firstMediaAtEpoch=first['requestAtEpoch'], errorAtEpoch=error_epoch,
        secondsAfterFirstMedia=error_epoch - first['requestAtEpoch'], secondsBeforeSignatureExpiry=first['expiresAtEpoch'] - error_epoch)
    check('错误发生于原签名到期之前', error_epoch < first['expiresAtEpoch'], result['nativeFailureTiming'])
    check('全部已观察原生进度为0且从未到拖动阶段', samples and all(s['native']['currentTime'] == 0 for s in samples)
          and not ui.get('seek') and not any(e['type'] in ('play', 'time') for s in samples for e in s['events']))
    check('两次媒体请求均真实200且不是签名过期失败', len(requests) == 2 and all(e['upstreamStatus'] == 200
          and e['range'] is None and e['requestAtEpoch'] < e['expiresAtEpoch'] for e in requests)
          and not any(e.get('code') == 'MEDIA_LINK_EXPIRED' for e in requests), requests)
    lists = [e for e in events if e['kind'] == 'audioListResponse']
    check('仅原生错误触发一次额外实时取链，无旧描述符回放', len(lists) == 2 and all(e['mode'] == 'live' for e in lists)
          and requests[0]['signedPathSha256'] != requests[1]['signedPathSha256'])
    progress = [e for e in events if e['kind'] == 'audioStreamProgress']
    check('实际限速发送字节且没有显式强断流', progress and all(e['rateLimitBytesPerSecond'] == 6200 for e in progress)
          and not any(e['kind'] == 'explicitAudioTransportCut' for e in events), progress)
    check('网络记录内容及额外原字节归档具有正常收尾', network == bundle.read_json(private / 'network.json')
          and bundle.sha(raw_archive) == bundle.sha(private / 'network.json')
          and bool(network.get('finishedAt')) and all(c['passed'] for c in network['checks']))
    directory = Path(cfg['demoDirectory']); status = bundle.read_json(directory / 'status.json')
    check('独立服务按流程停止且没有清理错误', status['status'] == 'stopped' and status.get('cleanupErrors') == [])
    check('正式小程序原会话键读回保持', any(c['name'] == '正式小程序会话键保持' and c['passed'] for c in ui['checks']))
    sources = {}
    for suffix in ['js', 'json', 'wxml', 'wxss']:
        relative = 'components/audio-panel/index.' + suffix
        original, copied = ROOT / 'miniprogram' / relative, Path(cfg['projects']['TC31']['path']) / relative
        check('未修改生产播放组件 ' + suffix, bundle.sha(original) == bundle.sha(copied))
        sources['miniprogram/' + relative] = bundle.sha(original)
    check('本轮客户端执行字节一致', ui['sourceSha256'] == bundle.sha(ROOT / 'tests/tc31_natural_ui.cjs'))
    check('生产JAR未被替换', status['jarSha256'] == bundle.sha(ROOT / 'backend/target/tourism-0.1.0.jar'))
    before, after = bundle.read_json(private / 'main-before-private.json'), main_state()
    check('主27表四配置106媒体全树保持', before == after,
          dict(tables=len(after['tables']), configs=len(after['configs']), media=len(after['media'])))
    db_port = bundle.read_json(directory / 'database-private.json')['dbPort']
    for port in [db_port, 18095, 15179, 18097, 18098]:
        with socket.socket() as sock:
            check('独立端口释放 ' + str(port), sock.connect_ex(('127.0.0.1', port)) != 0)
    for port, path in [(8081, '/actuator/health'), (5173, '/')]:
        connection = http.client.HTTPConnection('127.0.0.1', port, timeout=8)
        try:
            connection.request('GET', path); response = connection.getresponse(); response.read()
            check('主HTTP仍可用 ' + str(port), response.status == 200)
        finally: connection.close()
    result.update(evidenceAuditComplete=True, sources=sources,
        limits=['Pre-expiry native loading failure; no successful >600s playback/seek/range401/recovery in this run',
                'Approx60s timing alone does not prove a fixed SDK timeout or whole-file download implementation',
                'Desktop shaped network only; no Android/iOS or real WeChat login claim',
                'No new TC closure; main M6 and previous37-direct/7-partial classification unchanged'])
    demo.atomic(out, result)
    print(json.dumps(dict(evidenceAuditComplete=True, scenarioPassed=False, checks=len(result['checks']), report=out.name), ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--run-id', required=True)
    main(parser.parse_args().run_id)

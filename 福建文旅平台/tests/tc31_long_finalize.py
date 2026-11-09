"""Read-only audit of a completed long-audio run; strict Range expiry stays open.

Terminal exits are supplied explicitly by the operator who observed the live
handles. This auditor does not invent process exits or rerun native playback.
"""
import argparse
import datetime as dt
import http.client
import json
from pathlib import Path
import re
import socket
import sys

import t39_restore as helper

ROOT, B = helper.ROOT, helper.bundle


def audit(args):
    B.require(re.fullmatch(r'\d{8}T\d{6}\+0800-[a-z0-9]{8}', args.run_id), '运行编号格式无效')
    B.require(not args.audit_label or re.fullmatch(r'[A-Za-z0-9_-]{1,32}', args.audit_label), '审计标签无效')
    B.require(not args.ui_attempt or re.fullmatch(r'[A-Za-z0-9_-]{1,24}', args.ui_attempt), '原生轮次标签无效')
    B.require(0 < len(args.terminal_source) <= 600, '需要实际观察退出码的来源说明')
    B.require(bool(args.cleanup_receipt) == (args.cleanup_exit_code is not None),
              '独立收尾收据与实际退出码必须同时提供')
    private = ROOT / '.local' / ('resilience-' + args.run_id)
    cfg = B.read_json(private / 'runtime-private.json')
    evidence_dir = ROOT / '验收记录'
    ui_suffix = '_' + args.ui_attempt if args.ui_attempt else ''
    ui_file = evidence_dir / ('M6_TC31_长音频自然等待与重试_' + args.run_id + ui_suffix + '.json')
    network_file = evidence_dir / ('M6_TC16_TC31_网络与隔离_' + args.run_id + '.json')
    p, n = B.read_json(ui_file), B.read_json(network_file)
    capture_continuation = args.ui_attempt == 'after_capture'
    B.require(not capture_continuation or not args.cleanup_receipt,
              '截图失败延续与独立收尾收据不能混用')
    B.require(capture_continuation or args.original_ui_exit_code is None,
              '原始失败退出码只用于明确的截图超时延续')
    status = B.read_json(Path(cfg['demoDirectory']) / 'status.json')
    suffix = '_' + args.audit_label if args.audit_label else ''
    output = evidence_dir / ('M6_TC31_长音频交付核对_' + args.run_id + suffix + '.json')
    B.require(not output.exists(), '拒绝覆盖已有审计')
    result = dict(runId=args.run_id, uiAttempt=args.ui_attempt, at=dt.datetime.now().astimezone().isoformat(),
                  complete=False, strictRangeScenarioPassed=False, checks=[],
                  scope='read-only artifact/SQL-state audit of Windows cached long playback and cold natural-expiry retry; not same-stream uncached Range or phone QA',
                  sourceSha256=B.sha(__file__), evidenceSha256={
                      ui_file.name: B.sha(ui_file), network_file.name: B.sha(network_file)},
                  terminalObservations=dict(runtimeExitCode=args.runtime_exit_code,
                                            uiExitCode=args.ui_exit_code,
                                            originalUiExitCode=args.original_ui_exit_code,
                                            cleanupExitCode=args.cleanup_exit_code,
                                            source=args.terminal_source))
    B.write_json(output, result)

    def save():
        output.write_bytes(json.dumps(result, ensure_ascii=False, indent=2).encode('utf-8'))

    def check(name, ok, evidence=None):
        result['checks'].append(dict(name=name, passed=bool(ok), evidence=evidence))
        save()
        B.require(ok, name)

    cleanup = None
    if args.cleanup_receipt:
        B.require(Path(args.cleanup_receipt).name == args.cleanup_receipt,
                  '独立收尾收据必须是验收记录中的文件名')
        cleanup_file = evidence_dir / args.cleanup_receipt
        cleanup = B.read_json(cleanup_file)
        result['evidenceSha256'][cleanup_file.name] = B.sha(cleanup_file)
        check('运行正常退出，原生脚本失败退出与独立收尾退出码分别保留',
              args.runtime_exit_code == 0 and args.ui_exit_code == 1 and
              args.cleanup_exit_code == 0,
              dict(runtimeExitCode=args.runtime_exit_code, uiExitCode=args.ui_exit_code,
                   cleanupExitCode=args.cleanup_exit_code))
        check('原始记录仅收尾失败，23项业务检查完整保留',
              p['complete'] is False and not p.get('failure') and
              p.get('finalizationFailure') == dict(type='Error', message='Uncaught [object Object]') and
              len(p['checks']) == 23 and all(c['passed'] is True for c in p['checks']) and
              p['strictRangeScenarioPassed'] is False)
        original = cleanup['original']
        check('独立收尾收据绑定未改写的失败原件及实际执行驱动',
              original['file'] == ui_file.name and original['sha256'] == B.sha(ui_file) and
              original['uiExitCode'] == args.ui_exit_code and
              original['driverSha256'] == p['driverSha256'] and
              original['finalizationFailure'] == p['finalizationFailure'])
        check('只读收尾脚本源码及运行编号匹配，已断开SDK',
              cleanup['runId'] == args.run_id and cleanup['complete'] is True and
              cleanup.get('disconnected') is True and not cleanup.get('failure') and
              not cleanup.get('finalizationFailure') and bool(cleanup.get('checks')) and
              all(c['passed'] is True for c in cleanup['checks']) and
              cleanup['driverSha256'] == B.sha(ROOT / 'tests/tc31_cleanup_ui.cjs'))
        state = cleanup['state']
        check('业务离页后同轮原生状态由独立只读观察确认',
              state['page'] == 'pages/index/index' and state['runId'] == args.run_id and
              state['alive'] is False and state['released'] is True and
              state['paused'] is True and state['currentTime'] == 0 and
              dt.datetime.fromisoformat(cleanup['at'].replace('Z', '+00:00')) >=
              dt.datetime.fromisoformat(p['finishedAt'].replace('Z', '+00:00')) and
              dt.datetime.fromisoformat(cleanup['finishedAt'].replace('Z', '+00:00')) >=
              dt.datetime.fromisoformat(cleanup['at'].replace('Z', '+00:00')), state)
        result['independentCleanup'] = dict(
            receipt=cleanup_file.name, originalComplete=False, originalUiExitCode=args.ui_exit_code,
            originalFinalizationFailure=p['finalizationFailure'],
            note='Original failed command and report remain failed; later read-only observation confirms released playback and SDK disconnect')
    elif capture_continuation:
        check('原始截图失败与延续及运行退出码分别保留',
              args.original_ui_exit_code == 1 and args.ui_exit_code == 0 and
              args.runtime_exit_code == 0,
              dict(originalUiExitCode=args.original_ui_exit_code,
                   continuedUiExitCode=args.ui_exit_code, runtimeExitCode=args.runtime_exit_code))
        check('延续业务检查完成但截图与严格Range仍未宣称通过',
              p['complete'] is True and p['attempt'] == 'after_capture' and
              bool(p.get('resumeOrigin')) and
              p.get('visualEvidenceComplete') is False and
              p['strictRangeScenarioPassed'] is False and not p.get('failure') and
              not p.get('finalizationFailure') and bool(p['checks']) and
              all(c['passed'] is True for c in p['checks']))
        result['scope'] += '; functional/provenance audit only; original capture timeout and missing visual evidence retained'
    else:
        check('实际观察的两层退出码均为0', args.runtime_exit_code == args.ui_exit_code == 0)
        check('原生完整完成且严格Range场景未冒称通过', p['complete'] is True and
              p['strictRangeScenarioPassed'] is False and not p.get('failure') and
              not p.get('finalizationFailure') and all(c['passed'] for c in p['checks']))
    check('三份报告运行号一致', p['runId'] == n['runId'] == cfg['runId'] == status['runId'] == args.run_id)
    driver = ROOT / 'tests/tc31_long_ui.cjs'
    snapshot = cleanup['original']['driverSourceSnapshot'] if cleanup else p.get('driverSourceSnapshot')
    if snapshot:
        B.require(Path(snapshot).name == snapshot, '执行源码快照名称无效')
        driver = ROOT / '验收记录/脚本快照' / snapshot
    check('原生驱动执行源码匹配', p['driverSha256'] == B.sha(driver))
    if p.get('resumeOrigin'):
        origin = p['resumeOrigin']
        B.require(Path(origin['file']).name == origin['file'], '原始记录名称无效')
        original_file = evidence_dir / origin['file']
        original = B.read_json(original_file)
        result['evidenceSha256'][original_file.name] = B.sha(original_file)
        if capture_continuation:
            check('截图超时失败原件及完整前缀保留，同一A实例延续来源匹配',
                  origin['sha256'] == B.sha(original_file) and original['runId'] == args.run_id and
                  original['complete'] is False and bool(original['checks']) and
                  all(c['passed'] is True for c in original['checks']) and
                  original.get('failure') == dict(type='Error', message='timeout waiting for automator response') and
                  origin['failure'] == original['failure'] and
                  origin['finalizationFailure'] == original.get('finalizationFailure') ==
                  dict(type='Error', message='Uncaught [object Object]') and
                  original['naturalWait'] == p['naturalWait'] and
                  original['at'] == p['at'] and
                  p['samples'][:len(original['samples'])] == original['samples'] and
                  p['checks'][:len(original['checks'])] == original['checks'] and
                  original['driverSha256'] == p['driverSha256'] and
                  p['continuationDriverSha256'] == B.sha(ROOT / 'tests/tc31_after_capture_ui.cjs') and
                  dt.datetime.fromisoformat(p['resumedAt'].replace('Z', '+00:00')) >=
                  dt.datetime.fromisoformat(original['finishedAt'].replace('Z', '+00:00')))
        else:
            check('记录器失败原件保留，延续驱动与原子写入器来源匹配',
                  origin['sha256'] == B.sha(original_file) and original['complete'] is False and
                  'UNKNOWN' in original.get('failure', {}).get('message', '') and
                  original['naturalWait'] == p['naturalWait'] and
                  p['continuationDriverSha256'] == B.sha(ROOT / 'tests/tc31_long_resume.cjs') and
                  p['evidenceWriterSha256'] == B.sha(ROOT / 'tests/evidence-file.cjs'))
        result['recorderRecovery'] = dict(originalFile=origin['file'],
                                         resumedAt=p['resumedAt'],
                                         note='Same live component continued; original recorder failure remains failed')
    check('运行源码及生产组件执行期间保持', bool(n['sourceFiles']) and
          all(B.sha(ROOT / path) == digest for path, digest in n['sourceFiles'].items()) and
          n['longEntrypointSha256'] == B.sha(ROOT / 'tests/tc31_long_runtime.py'))
    for source in sorted((ROOT / 'miniprogram/components/audio-panel').glob('index.*')):
        check('原生副本使用相同生产组件 ' + source.name,
              B.sha(source) == B.sha(Path(cfg['projects']['TC31']['path']) / 'components/audio-panel' / source.name))
    if cfg['projects']['TC31'].get('preparedPath'):
        gui_file = private / 'gui-execution-manifest.json'
        gui = B.read_json(gui_file)
        result['evidenceSha256'][gui_file.name] = B.sha(gui_file)
        check('复用用户已信任目录的执行来源明确', gui['runId'] == args.run_id and
              gui['preparedProject'] == cfg['projects']['TC31']['preparedPath'] and
              gui['executionProject'] == cfg['projects']['TC31']['path'] and
              gui['officialCliExitCode'] == 0 and gui['tcpListenerReady'] and gui['vendorUnchanged'])
        check('复用前源副本及实际执行目录全部文件逐字一致', bool(gui['sourceFiles']) and all(
            B.sha(Path(gui['preparedProject']) / name) == digest ==
            B.sha(Path(gui['executionProject']) / name) for name, digest in gui['sourceFiles'].items()))
    media = n['media']
    check('真实1200秒单次编码faststart并完整解码', media['durationSeconds'] == 1200 and
          media['encodeExitCode'] == media['fullDecodeExitCode'] == 0 and
          media['encodedSha256'] == B.sha(private / 'single-encoded-long-private.m4a') and
          media['bytes'] == (private / 'single-encoded-long-private.m4a').stat().st_size and
          next(x['offset'] for x in media['boxes'] if x['type'] == 'moov') <
          next(x['offset'] for x in media['boxes'] if x['type'] == 'mdat'))
    check('原始合成素材及实际编码器摘要保持',
          media['sourceSha256'] == B.sha(ROOT / 'tests/fixtures/media/demo-guide.mp3') and
          media['ffmpegSha256'] == B.sha(Path('D:/Program Files/oopz/ffmpeg.exe')))
    cases = n['longCases']
    check('同一景点三个独立真实媒体资产', set(cases) == {'A', 'B', 'C'} and
          len({c['assetId'] for c in cases.values()}) == 3 and
          len({c['spotId'] for c in cases.values()}) == 1 and
          all(c['durationSeconds'] == 1200 and c['fileBytes'] == media['bytes'] for c in cases.values()))
    start = dt.datetime.fromisoformat(p['at'].replace('Z', '+00:00')).timestamp()
    end = dt.datetime.fromisoformat(p['finishedAt'].replace('Z', '+00:00')).timestamp()
    # Preserve the full network artifact while auditing this native execution's
    # own time window; later supplementary UI probes are separate evidence.
    events = [event for event in n['events'] if start <=
              dt.datetime.fromisoformat(event['at']).timestamp() <= end]
    requests = [e for e in events if e['kind'] == 'longAudioRequest']
    lists = [e for e in events if e['kind'] == 'longListResponse']
    check('初始列表为真实实时响应并含三条安全描述符元数据', bool(lists) and
          lists[0]['mode'] == 'live' and lists[0]['upstreamStatus'] == 200 and
          len(lists[0]['descriptors']) == 3)
    descriptors = {d['audioId']: d for d in lists[0]['descriptors']}
    check('初始签名实际保持600秒而非缩短TTL', all(
        598 <= d['expiresAtEpoch'] - lists[0]['requestAtEpoch'] <= 602
        for d in descriptors.values()))
    for case in ('A', 'B', 'C'):
        first = next(e for e in requests if e['case'] == case)
        descriptor = descriptors[cases[case]['audioId']]
        check('初次媒体请求与初始描述符逐字摘要一致 ' + case,
              first['signedPathSha256'] == descriptor['signedPathSha256'] and
              first['expiresAtEpoch'] == descriptor['expiresAtEpoch'] and
              descriptor['assetId'] == cases[case]['assetId'])
    natural = p['naturalWait']
    a_samples = [s for s in p['samples'] if s['case'] == 'A' and s['at'] <= natural['wallEnd']]
    check('同一A原生context真实自然播放超过600秒',
          natural['wallEnd'] - natural['wallStart'] > 600000 and
          natural['monotonicElapsedSeconds'] > 600 and
          natural['native']['currentTime'] > 603 and natural['native']['paused'] is False and
          natural['wallEnd'] / 1000 > natural['originalExpiryEpoch'] and len(a_samples) >= 50 and
          all(s['sameContext'] and s['alive'] and not s['recovered'] and
              not any(e['type'] == 'error' for e in s['events']) for s in a_samples),
          dict(wallElapsedSeconds=(natural['wallEnd'] - natural['wallStart']) / 1000,
               monotonicElapsedSeconds=natural['monotonicElapsedSeconds'], samples=len(a_samples),
               nativeSeconds=natural['native']['currentTime']))
    a_ends = [e for e in events if e['kind'] == 'longResponseEnded' and e['case'] == 'A']
    check('A明确为完整下载缓存路径', any(e['upstreamStatus'] == 200 and
          e['completeBodyHandedToSocket'] and e['bytesSent'] == media['bytes'] for e in a_ends))
    a_after = [s for s in p['samples'] if s['case'] == 'A' and s['at'] > natural['wallEnd']]
    check('A自然过期后拖动至19分钟且真实推进', len(a_after) >= 2 and
          any(s['native']['currentTime'] >= 1138 and s['native']['paused'] is False for s in a_after) and
          all(s['sameContext'] and not s['recovered'] for s in a_after) and
          max(s['native']['currentTime'] for s in a_after) - min(
              s['native']['currentTime'] for s in a_after if s['native']['currentTime'] >= 1138) > 2)
    cold_summary = {}
    for case in ('B', 'C'):
        rows = [e for e in requests if e['case'] == case]
        old = rows[0]
        fresh = [e for e in rows if e['upstreamStatus'] in (200, 206)]
        check('未请求过的原始签名自然过期并取得真实401 ' + case,
              old['upstreamStatus'] == 401 and old['code'] == 'MEDIA_LINK_EXPIRED' and
              old['requestAtEpoch'] > old['expiresAtEpoch'] and
              old['requestAtEpoch'] * 1000 > natural['wallEnd'] and
              len([e for e in rows if e['upstreamStatus'] == 401]) == 1)
        check('真实新签名恢复成功且完整传输 ' + case, bool(fresh) and
              all(e['expiresAtEpoch'] > old['expiresAtEpoch'] and
                  e['signedPathSha256'] != old['signedPathSha256'] for e in fresh) and
              any(e['kind'] == 'longResponseEnded' and e['case'] == case and
                  e['upstreamStatus'] in (200, 206) and e['completeBodyHandedToSocket'] and
                  e['bytesSent'] == media['bytes'] for e in events))
        samples = [s for s in p['samples'] if s['case'] == case and
                   s['notice'] == '已恢复播放' and s['native']['paused'] is False]
        check('同一播放实例观察原生error/onPlay及恢复后推进 ' + case,
              len(samples) >= 2 and all(s['sameContext'] for s in samples) and
              any(e['type'] == 'error' for s in samples for e in s['events']) and
              any(e['type'] == 'play' for s in samples for e in s['events']) and
              max(s['native']['currentTime'] for s in samples) -
              min(s['native']['currentTime'] for s in samples) > 2)
        cold_summary[case] = dict(expiredRequestId=old['requestId'],
                                  secondsAfterExpiry=old['requestAtEpoch'] - old['expiresAtEpoch'],
                                  freshRequests=len(fresh), nativeRecoverySamples=len(samples))
    injected = [e for e in lists if e.get('injected')]
    check('一次列表503故障明确标为注入且不虚构上游响应', len(injected) == 1 and
          injected[0]['mode'] == 'injected_once_503' and injected[0]['upstreamStatus'] is None and
          injected[0]['downstreamStatus'] == 503 and
          any(s['case'] == 'C' and s['notice'] == '音频暂时无法播放，请稍后重试' and
              not s['recovering'] for s in p['samples']))
    check('除一次注入外所有列表均实时成功且没有旧描述符回放', len(lists) == 4 and
          all(e['mode'] == 'live' and e['upstreamStatus'] == 200 for e in lists if not e.get('injected')) and
          not any(e['kind'] == 'explicitAudioTransportCut' for e in events))
    left = [s for s in p['samples'] if s['case'] == 'C' and not s['alive'] and s['contextNull']]
    check('离页停止原生播放并释放组件引用', len(left) >= 2 and
          all(s['native']['paused'] is True and s['native']['currentTime'] == 0 for s in left) and
          any(e['type'] == 'stop' for s in left for e in s['events']))
    screenshots = p['screenshots']
    if capture_continuation:
        omitted = p.get('screenshotOmissions', [])
        expected = ['长音频拖动后真实进度', '自然过期自动恢复', '过期后取链失败提示',
                    '手动重试重新取链成功', '长音频离页首页']
        check('本轮截图缺失明确记录，不冒称六图齐备或视觉验收通过',
              screenshots == [] and len(omitted) == 5 and
              [s.get('label') for s in omitted] == expected and
              all(s.get('reason') == 'App.captureScreenshot timed out in original execution; no screenshot claimed'
                  for s in omitted) and original['screenshots'] == [])
        result['missingVisualEvidence'] = ['长音频自然超过十分钟', *expected]
    else:
        check('六张实际截图文件及摘要一致', len(screenshots) == 6 and all(
            Path(s['file']).name == s['file'] and B.sha(evidence_dir / s['file']) == s['sha256']
            for s in screenshots))
    check('正常收尾网络原件与私有记录相同', bool(n.get('finishedAt')) and
          n == B.read_json(private / 'network.json') and all(c['passed'] for c in n['checks']))
    check('独立业务服务均正常停止', status['status'] == 'stopped' and status['cleanupErrors'] == [])
    profile = B.read_json(Path(cfg['demoDirectory']) / 'database-private.json')
    for port in [profile['dbPort'], 18095, 15179, 18097, 18098]:
        with socket.socket() as sock:
            check('本轮监听释放 ' + str(port), sock.connect_ex(('127.0.0.1', port)) != 0)
    logs = list(Path(profile['mysqlDataRoot']).glob('*.err'))
    check('独立MySQL日志包含正常关闭', any(b'Shutdown complete' in path.read_bytes() for path in logs))
    current = helper.main_state()
    check('主27表四配置106媒体全树保持', current == B.read_json(private / 'main-before-private.json') and
          len(current['tables']) == 27 and len(current['configs']) == 4 and len(current['media']) == 106)
    check('主稳定运行包未替换', status['jarSha256'] == B.sha(ROOT / 'backend/target/tourism-0.1.0.jar') ==
          '9106b1ad97f1cfe6168fc04f5d28949767e8e32ad80bbb569be579325062f47d')
    for port, route in [(8081, '/actuator/health'), (5173, '/')]:
        connection = http.client.HTTPConnection('127.0.0.1', port, timeout=8)
        try:
            connection.request('GET', route)
            response = connection.getresponse()
            response.read()
            check('主服务实际HTTP200 ' + str(port), response.status == 200)
        finally:
            connection.close()
    result.update(complete=not capture_continuation, coldNaturalExpiry=cold_summary,
                  SDKVersion=p['SDKVersion'], nativeSamples=len(p['samples']),
                  limits=['Windows desktop full-transfer cached long playback only',
                          'Cold B/C natural expiry uses original descriptors but separate playback instances',
                          'One U14 HTTP503 is explicitly injected to test manual retry',
                          'No same-stream uncached Range-expiry or Android/iOS acceptance',
                          'Screenshot file/hash verification does not replace visual QA'])
    if capture_continuation:
        result.update(auditCompleted=True, functionalAuditPassed=True,
                      visualEvidenceComplete=False, overallObjectiveAchieved=False)
        result['limits'].append('Six screenshots missing after actual capture timeout; functional audit exit 0 does not close visual evidence or TC31')
    save()
    print(json.dumps(dict(complete=result['complete'], strictRangeScenarioPassed=False,
                          auditCompleted=True, functionalAuditPassed=True,
                          checks=len(result['checks']), report=output.name), ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run-id', required=True)
    parser.add_argument('--runtime-exit-code', type=int, required=True)
    parser.add_argument('--ui-exit-code', type=int, required=True)
    parser.add_argument('--original-ui-exit-code', type=int)
    parser.add_argument('--cleanup-exit-code', type=int)
    parser.add_argument('--cleanup-receipt', default='')
    parser.add_argument('--terminal-source', required=True)
    parser.add_argument('--audit-label', default='')
    parser.add_argument('--ui-attempt', default='')
    audit(parser.parse_args())

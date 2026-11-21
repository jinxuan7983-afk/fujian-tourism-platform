"""Record and verify T37's own desktop attempt and read-only main-project scope."""
import argparse
import datetime as dt
import hashlib
import json
from pathlib import Path
import re
import subprocess
import urllib.request

from t39_restore import main_state


ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / '.local'
RECORDS = ROOT / '验收记录'
GATEWAY = 'pages/t37-gateway/index'
NODE = Path('D:/Program Files/nodejs/node.exe')


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def write_new(path, value):
    with path.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2)
        stream.write('\n')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fingerprint():
    state = main_state()
    encoded = json.dumps(state, sort_keys=True, ensure_ascii=False).encode()
    return {
        'sha256': hashlib.sha256(encoded).hexdigest(),
        'tableCount': len(state['tables']),
        'configCount': len(state['configs']),
        'mediaCount': len(state['media']),
        'jarSha256': sha(ROOT / 'backend/target/tourism-0.1.0.jar'),
    }


def read_runtime():
    cfg = read(LOCAL / 't37-runtime.json')
    if (not re.fullmatch(r'[a-f0-9]{32}', cfg['runId'])
            or not re.fullmatch(r'\d{8}T\d{6}Z', cfg['stamp'])
            or cfg['schema'] != 't37_e2e' or cfg['backendPort'] != 18087):
        raise RuntimeError('需要本轮 T37 隔离就绪记录')
    return cfg


def verify(cfg, attempt):
    run_id, stamp = cfg['runId'], cfg['stamp']
    suffix = stamp + '-' + attempt
    audit = dict(at=dt.datetime.now().astimezone().isoformat(), runId=run_id,
                 attemptId=attempt, scope='T37 desktop source and read-only main protection', checks=[])

    def check(name, passed, evidence=None):
        audit['checks'].append(dict(name=name, passed=bool(passed), evidence=evidence))
        if not passed:
            raise RuntimeError(name)

    target = RECORDS / ('T37_最终源码与主项目保护_' + suffix + '.json')
    if target.exists():
        raise RuntimeError('本轮尝试已存在核对记录')
    try:
        before = read(LOCAL / ('t37-main-before-' + run_id + '.json'))
        after = fingerprint()
        check('主项目数据摘要及稳定运行包与本轮起点一致',
              before['runId'] == run_id and before['fingerprint'] == after,
              {k: after[k] for k in ('tableCount', 'configCount', 'mediaCount')})
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for address in ('http://127.0.0.1:8081/actuator/health', 'http://127.0.0.1:5173/'):
            with opener.open(address, timeout=10) as response:
                check('主项目服务保持就绪', response.status == 200,
                      {'address': address, 'status': response.status})

        desktop = read(RECORDS / ('T37_小程序桌面回归_' + suffix + '.json'))
        check('桌面记录属于本轮尝试且会话已读回复核',
              desktop['runId'] == run_id and desktop['attemptId'] == attempt
              and desktop['contextVerified'] and desktop['sessionRestored'])
        production = ROOT / 'miniprogram'
        prepared = LOCAL / ('t37-mini-' + suffix)
        manifest = read(prepared / 'app.json')
        expected = read(production / 'app.json')
        expected['pages'].insert(0, GATEWAY)
        check('隔离清单与本次准备记录及当前项目一致',
              manifest == expected and sha(prepared / 'app.json') == desktop['preparedManifestSha256'])
        check('隔离入口与本次准备记录一致',
              sha(prepared / 'app.js') == desktop['preparedAppSha256'])
        compare = ['app.json', 'app.js', 'utils/api.js', 'pages/map/index.js']
        check('准备时源码摘要与当前工作树一致',
              all(desktop['sourceHashes'][name] == sha(production / name) for name in compare))
        check('导览源码在隔离副本中一致',
              sha(production / 'pages/map/index.js') == sha(prepared / 'pages/map/index.js'))
        check('验证的桌面驱动与本次运行一致',
              desktop['driverSha256'] == sha(ROOT / 'tests/t37_miniprogram.cjs'))

        args = read(ROOT / 'tests/package.json')['scripts']['test'].split()
        result = subprocess.run([str(NODE), *args[1:2], '--test-reporter=tap', *args[2:]],
                                cwd=ROOT / 'tests', capture_output=True, encoding='utf-8', timeout=60)
        with (RECORDS / ('T37_客户端回归_' + suffix + '.txt')).open('x', encoding='utf-8') as stream:
            stream.write(result.stdout + result.stderr)
        counts = {key: int(value) for key, value in re.findall(
            r'^# (tests|pass|fail|cancelled|skipped) (\d+)$', result.stdout, re.M)}
        check('当前清单客户端回归全部通过',
              result.returncode == 0 and counts.get('tests', 0) > 0
              and counts.get('pass') == counts['tests']
              and all(counts.get(key) == 0 for key in ('fail', 'cancelled', 'skipped')),
              {'exitCode': result.returncode, 'tests': counts})
        audit['complete'] = True
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
        audit['complete'] = False
        audit['failure'] = str(error) if isinstance(error, RuntimeError) else type(error).__name__
    write_new(target, audit)
    print(json.dumps({'complete': audit['complete'], 'report': target.name,
                      'passed': sum(check['passed'] for check in audit['checks']),
                      'failure': audit.get('failure')}, ensure_ascii=False))
    return 0 if audit['complete'] else 1


def main():
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--record-before', action='store_true')
    group.add_argument('--attempt-id')
    args = parser.parse_args()
    cfg = read_runtime()
    if args.record_before:
        run_id = cfg['runId']
        write_new(LOCAL / ('t37-main-before-' + run_id + '.json'),
                  {'runId': run_id, 'fingerprint': fingerprint()})
        print(json.dumps({'runId': run_id, 'mainBaselineRecorded': True}))
        return 0
    if not re.fullmatch(r'[a-f0-9]{32}', args.attempt_id):
        parser.error('Invalid desktop attempt id')
    return verify(cfg, args.attempt_id)


if __name__ == '__main__':
    raise SystemExit(main())

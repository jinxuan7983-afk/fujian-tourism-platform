"""Read-only, bounded verification of the real Tencent path through the local app.

Makes one WALKING and one DRIVING request between public Fuzhou landmarks.
Does not call Tencent directly, authenticate, seed data, or retry failed routes.
"""
import datetime as dt
import hashlib
import json
import math
from pathlib import Path
import sys
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
BASE = 'http://127.0.0.1:8081'
STAMP = dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z')
OUTPUT = ROOT / '验收记录' / ('M6_腾讯主路径HTTP_' + STAMP + '.json')


def distance(a, b):
    lat1, lng1, lat2, lng2 = map(math.radians, (a['latitude'], a['longitude'], b['latitude'], b['longitude']))
    value = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    return 6371000 * 2 * math.asin(min(1, math.sqrt(value)))


def main():
    report = dict(at=dt.datetime.now().astimezone().isoformat(),
                  scope='real local application GET routes, public landmark coordinates; not GPS or phone acceptance',
                  scriptSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                  jarSha256=hashlib.sha256((ROOT / 'backend/target/tourism-0.1.0.jar').read_bytes()).hexdigest(),
                  routeRequestCount=0, checks=[], requests=[], complete=False)
    key = json.loads((ROOT / '.local/map.json').read_text(encoding='utf-8-sig'))['key']

    def save():
        OUTPUT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

    def check(name, ok):
        report['checks'].append(dict(name=name, passed=bool(ok)))
        save()
        if not ok:
            raise RuntimeError(name)

    def get(path):
        begin = time.monotonic()
        try:
            response = urllib.request.urlopen(BASE + path, timeout=20)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            body = response.read().decode('utf-8')
            status = response.status
        if key in body:
            raise RuntimeError('response exposed map key; body not saved')
        value = json.loads(body)
        report['requests'].append(dict(path=path, httpStatus=status,
                                       elapsedMs=round((time.monotonic() - begin) * 1000, 2), response=value))
        save()
        return value

    save()
    try:
        check('runtime JAR matches accepted build', report['jarSha256'] == '9106b1ad97f1cfe6168fc04f5d28949767e8e32ad80bbb569be579325062f47d')
        catalog = get('/api/v1/map/spots')
        check('real public markers loaded', catalog['code'] == 'OK' and len(catalog['data']['items']) == 11)
        target = next(item for item in catalog['data']['items'] if item['name'] == '福州西湖公园')
        start = dict(latitude=26.0806, longitude=119.2965)
        report.update(publicStart='三坊七巷公开坐标', fromCoordinate=start, target=target)
        for mode in ['WALKING', 'DRIVING']:
            report['routeRequestCount'] += 1
            save()
            envelope = get('/api/v1/routes?fromLatitude=26.0806&fromLongitude=119.2965&toSpotId=' + str(target['id']) + '&mode=' + mode)
            check(mode + ' application response OK', envelope['code'] == 'OK')
            route = envelope['data']
            check(mode + ' actual Tencent provider', route['provider'] == 'TENCENT')
            check(mode + ' requested mode and target preserved', route['mode'] == mode and route['target']['id'] == str(target['id']))
            check(mode + ' positive distance in meters and duration in seconds', route['distanceMeters'] > 0 and route['durationSeconds'] > 0)
            points = route['points']
            check(mode + ' decoded geographic polyline', len(points) > 2 and all(set(p) == {'latitude', 'longitude'} and 23 < p['latitude'] < 29 and 115 < p['longitude'] < 122 for p in points))
            check(mode + ' polyline ends near public endpoints', distance(start, points[0]) < 300 and distance(target, points[-1]) < 300)
            check(mode + ' nonempty navigation steps', bool(route['steps']) and all(isinstance(s.get('instruction'), str) and s['instruction'] and s.get('distanceMeters', -1) >= 0 for s in route['steps']))
            check(mode + ' public response contract', set(route) == {'provider', 'mode', 'distanceMeters', 'durationSeconds', 'points', 'steps', 'target'})
        report['complete'] = True
        report['finishedAt'] = dt.datetime.now().astimezone().isoformat()
        save()
        print(json.dumps(dict(report=str(OUTPUT), complete=True, checks=len(report['checks']), routeRequests=report['routeRequestCount'],
                              routes=[dict(mode=r['response']['data']['mode'], provider=r['response']['data']['provider'],
                                           distanceMeters=r['response']['data']['distanceMeters'], durationSeconds=r['response']['data']['durationSeconds'])
                                      for r in report['requests'] if r['path'].startswith('/api/v1/routes?')]), ensure_ascii=False))
        return 0
    except Exception as error:
        report['failure'] = type(error).__name__ + ': ' + str(error).replace(key, '[redacted]')
        report['finishedAt'] = dt.datetime.now().astimezone().isoformat()
        save()
        print(json.dumps(dict(report=str(OUTPUT), complete=False, failure=report['failure']), ensure_ascii=False))
        return 1


if __name__ == '__main__':
    sys.exit(main())

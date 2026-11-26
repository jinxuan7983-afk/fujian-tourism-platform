"""Owned demo BAT/data acceptance. prepare --keep leaves a verified run for UI.

finish resets that same run, checks fresh zero-business data, then stops it.
All credentials, raw responses and main fingerprints stay in ignored .local.
"""
import argparse
import datetime as dt
import hashlib
import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import backup_bundle as bundle
import demo_catalog as catalog
import demo_environment as demo
from t39_restore import main_state
from t40_demo import material

STATE = ROOT / '.local/demo-catalog-acceptance-active.json'


def save(path, value):
    demo.atomic(path, value)


def check(report, output, name, ok, evidence=None):
    report['checks'].append(dict(name=name, passed=bool(ok), evidence=evidence))
    save(output, report)
    bundle.require(ok, name)


def launch(file, private, label, extended=False):
    env = os.environ.copy()
    env.update(FUJIAN_NO_PAUSE='1', DEMO_PYTHON=sys.executable)
    args = ['cmd.exe', '/d', '/c', str(ROOT / file)]
    if file != '停止独立演示.bat':
        args += ['-NoBrowser'] + (['-Catalog'] if extended else [])
    with (private / (label + '.log')).open('ab') as stream:
        return subprocess.Popen(args, cwd=private, env=env, stdout=stream, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)


def ready(child, previous):
    for _ in range(600):
        bundle.require(child.poll() is None, '演示提前退出；保留私有日志')
        try:
            run = bundle.read_json(demo.BASE / 'active.json')['runId']
            status = bundle.read_json(demo.BASE / run / 'status.json')
            if run != previous and status['status'] == 'ready':
                return run, status
        except FileNotFoundError:
            pass
        time.sleep(.25)
    raise RuntimeError('演示未就绪；保留私有日志')


def stop_owned(run, private):
    bundle.require(bundle.read_json(demo.BASE / 'active.json')['runId'] == run, '当前演示已切换，不停止其他轮次')
    child = launch('停止独立演示.bat', private, 'stop-' + run)
    bundle.require(child.wait(timeout=90) == 0, '停止BAT失败')
    status = bundle.read_json(demo.BASE / run / 'status.json')
    bundle.require(status['status'] == 'stopped' and not status['cleanupErrors'], '演示未正常收尾')
    for port in [demo.API_PORT, demo.ADMIN_PORT, status['dbPort']]:
        demo.port_free(port)


def request(path, method='GET', body=None, token=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    connection = http.client.HTTPConnection('127.0.0.1', demo.API_PORT, timeout=20)
    try:
        connection.request(method, '/api/v1' + path, None if body is None else json.dumps(body).encode(), headers)
        response = connection.getresponse()
        return response.status, json.loads(response.read())
    finally:
        connection.close()


def cover_fingerprint(path):
    bundle.require(path.startswith('/api/v1/media/'), '封面须通过本地媒体接口提供')
    connection = http.client.HTTPConnection('127.0.0.1', demo.API_PORT, timeout=20)
    try:
        connection.request('GET', path)
        response = connection.getresponse()
        return response.status, response.getheader('Content-Type'), hashlib.sha256(response.read()).hexdigest()
    finally:
        connection.close()


def cover_failures(app, fixture, value):
    failures = []
    illustrations = {name: bundle.sha(catalog.DIRECTORY / name) for name in value['illustrations']}
    for collection in ('spots', 'hotels'):
        photos = value['photos'] if collection == 'spots' else value['hotelPhotos']
        for record in value[collection]:
            slug = record['slug']
            detail = app.api(f'/{collection}/' + fixture['catalog'][collection][slug])
            photo = photos.get(slug)
            if photo:
                mime = 'image/png' if photo['file'].endswith('.png') else 'image/jpeg'
                expected = (200, mime, photo['sha256'])
                terms = ('title', 'author', 'sourceUrl', 'license', 'licenseUrl', 'changes')
                labelled = all(photo[key] in detail['description'] for key in terms)
                if collection == 'spots':
                    labelled = labelled and detail['summary'].startswith('演示资料·实景照片。')
                else:
                    labelled = labelled and ('封面画面：' + photo['subject']) in detail['description']
            else:
                expected = (200, 'image/png', illustrations[record['illustration']])
                labelled = '封面为自制示意图' in detail['description']
            if not labelled or cover_fingerprint(detail['coverUrl']) != expected:
                failures.append(slug)
    return failures


def prepare(keep):
    for port in [demo.API_PORT, demo.ADMIN_PORT]:
        demo.port_free(port)
    bundle.require(demo.lock_free(), '另有演示占用运行锁')
    stamp = dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z') + '-' + uuid.uuid4().hex[:8]
    private = ROOT / '.local' / ('catalog-acceptance-' + stamp)
    private.mkdir()
    output = ROOT / '验收记录' / ('演示资料包_生命周期与HTTP_' + stamp + '.json')
    value = catalog.load()
    source_files = ['scripts/demo_environment.py', 'scripts/demo_catalog.py', 'scripts/Run-Demo.ps1', 'tests/demo_catalog_acceptance.py', 'data/demo_catalog/catalog.json'] + ['data/demo_catalog/' + n for n in value['illustrations']]
    if catalog.PHOTO_MANIFEST.is_file():
        source_files.append('data/demo_catalog/photos.json')
        source_files.extend('data/demo_catalog/' + photo['file']
                            for section in ('photos', 'hotelPhotos', 'activityPhotos')
                            for photo in value[section].values())
    report = dict(at=dt.datetime.now().astimezone().isoformat(), runId=stamp,
                  scope='actual BAT, fresh owned database and real HTTP; UI is recorded separately; NOT first-human or phone acceptance',
                  sourceSha256={n: bundle.sha(ROOT / n) for n in source_files}, checks=[], complete=False)
    before = main_state()
    save(private / 'main-before-private.json', before)
    save(output, report)
    owned = []
    try:
        previous = bundle.read_json(demo.BASE / 'active.json')['runId'] if (demo.BASE / 'active.json').exists() else None
        minimal = launch('启动独立演示.bat', private, 'default')
        one, _ = ready(minimal, previous)
        owned.append(one)
        db, fixture, _ = material(demo.BASE / one)
        check(report, output, '未传Catalog时原小演示保持2景点/1酒店/1房型和零订单', db.sql('SELECT (SELECT COUNT(*) FROM scenic_spot),(SELECT COUNT(*) FROM hotel),(SELECT COUNT(*) FROM room_type),(SELECT COUNT(*) FROM booking_order)') == '2\t1\t1\t0')
        quote = demo.Demo().api('/room-types/' + fixture['roomId'] + '/availability?checkIn=' + fixture['date'] + '&checkOut=' + fixture['checkOut'])
        check(report, output, '原小演示首两晚报价仍为4900分', quote['bookable'] and quote['amountCents'] == 4900)
        stop_owned(one, private)
        check(report, output, '原小演示BAT正常退出且监听释放', minimal.wait(timeout=20) == 0)
        expanded = launch('启动独立演示.bat', private, 'catalog', extended=True)
        two, status = ready(expanded, one)
        owned.append(two)
        directory = demo.BASE / two
        db, fixture, credentials = material(directory)
        app = demo.Demo(catalog=True)
        app.db, app.profile, app.data, app.verified = db, db.profile, Path(db.profile['mysqlDataRoot']), True
        counts = db.sql('SELECT (SELECT COUNT(*) FROM scenic_spot WHERE status=\'PUBLISHED\'),(SELECT COUNT(*) FROM hotel WHERE status=\'PUBLISHED\'),(SELECT COUNT(*) FROM room_type),(SELECT COUNT(DISTINCT city) FROM scenic_spot WHERE status=\'PUBLISHED\'),(SELECT COUNT(*) FROM booking_order)')
        check(report, output, '完整资料包20公开景点/5酒店/10房型/9城市/零订单', counts == '20\t5\t10\t9\t0', counts)
        check(report, output, '另含1草稿、1下架和1待审核游记，不计入20个公开景点', db.sql("SELECT (SELECT COUNT(*) FROM scenic_spot WHERE status='DRAFT'),(SELECT COUNT(*) FROM scenic_spot WHERE status='HIDDEN'),(SELECT COUNT(*) FROM travel_note WHERE status='PENDING')") == '1\t1\t1')
        check(report, output, '每家酒店分别有2种启用房型', db.sql("SELECT GROUP_CONCAT(n ORDER BY hotel_id) FROM (SELECT hotel_id,COUNT(*) n FROM room_type WHERE status='ENABLED' GROUP BY hotel_id) x") == '2,2,2,2,2')
        first, second = app.api('/spots?page=1&size=10'), app.api('/spots?page=2&size=10')
        listed = first['items'] + second['items']
        check(report, output, '公开接口两页各10且无重复或非公开景点', first['total'] == 20 and second['total'] == 20 and len(first['items']) == 10 and len(second['items']) == 10 and len({x['id'] for x in listed}) == 20 and {x['name'] for x in listed} == {x['name'] for x in value['spots']})
        failures = cover_failures(app, fixture, value)
        check(report, output, '公开景点和酒店封面匹配本地文件，实景封面带完整署名', not failures,
              dict(spotPhotoCount=len(value['photos']), hotelPhotoCount=len(value['hotelPhotos']), failedSlugs=failures))
        for key in ['hiddenSpotId']:
            code, _ = request('/spots/' + fixture[key])
            check(report, output, '未发布草稿公开详情返回404', code == 404)
        code, _ = request('/spots/' + fixture['catalog']['downSpotId'])
        check(report, output, '下架样本公开详情返回404', code == 404)
        day, shortage = fixture['date'], fixture['catalog']['shortageDate']
        end = (dt.date.fromisoformat(shortage) + dt.timedelta(days=1)).isoformat()
        quote = app.api('/room-types/' + fixture['roomId'] + '/availability?checkIn=' + day + '&checkOut=' + fixture['checkOut'])
        empty = app.api('/room-types/' + fixture['roomId'] + '/availability?checkIn=' + shortage + '&checkOut=' + end)
        check(report, output, '正常两晚房价4800分；缺房日不可订且金额为空', quote['bookable'] and quote['amountCents'] == 4800 and not empty['bookable'] and empty['amountCents'] is None and empty['unavailableDates'] == [shortage])
        code, response = request('/orders', 'POST', dict(clientRequestId=str(uuid.uuid4()), orderType='HOTEL', roomTypeId=fixture['roomId'], checkIn=shortage, checkOut=end, quantity=1, contactName='合成验收联系人', contactPhone='13800001001', expectedAmountCents=2400), fixture['sessions'][0]['token'])
        check(report, output, '实际缺房下单返回409/STOCK_INSUFFICIENT且订单仍为零', code == 409 and response.get('code') == 'STOCK_INSUFFICIENT' and db.sql('SELECT COUNT(*) FROM booking_order') == '0')
        calendar = app.api('/tickets/' + fixture['ticketId'] + '/calendar?startDate=' + day + '&endDate=' + shortage)
        check(report, output, '门票日历同时有可订20份和售罄0份样本', len(calendar) == 7 and calendar[0]['availableCount'] == 20 and calendar[0]['bookable'] and calendar[-1]['availableCount'] == 0 and not calendar[-1]['bookable'])
        rejected = False
        try:
            catalog.seed(app, 'unused-not-a-token', dt.date.fromisoformat(day))
        except RuntimeError as error:
            rejected = '目标已有资料或业务' in str(error)
        check(report, output, '重复导入在写入前拒绝且资源数未变', rejected and db.sql('SELECT COUNT(*) FROM scenic_spot') == '22')
        check(report, output, '启动记录绑定当前资料包和导入器摘要', status['catalogSha256'] == bundle.sha(catalog.MANIFEST) and status['catalogImporterSha256'] == bundle.sha(catalog.__file__))
        check(report, output, '启动记录绑定实景照片清单和数量', status['catalogPhotoCount'] == len(value['photos']) and status['catalogHotelPhotoCount'] == len(value['hotelPhotos']) and status.get('catalogPhotosSha256') == report['sourceSha256'].get('data/demo_catalog/photos.json'))
        check(report, output, '主27表/四配置/媒体树保持', main_state() == before)
        report.update(demoRunId=two, minimalRunId=one, keptForUI=keep, prepared=True)
        save(STATE, dict(report=str(output), private=str(private), runId=two))
        save(output, report)
        if not keep:
            finish()
            expanded.wait(timeout=30)
        print(json.dumps(dict(report=output.name, checks=len(report['checks']), keptForUI=keep, demoRunId=two), ensure_ascii=False))
    except Exception as error:
        report['failure'] = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        save(output, report)
        if (demo.BASE / 'active.json').exists() and bundle.read_json(demo.BASE / 'active.json')['runId'] in owned:
            stop_owned(bundle.read_json(demo.BASE / 'active.json')['runId'], private)
        raise


def finish():
    state = bundle.read_json(STATE)
    output, private = Path(state['report']), Path(state['private'])
    report = bundle.read_json(output)
    bundle.require(bundle.read_json(demo.BASE / 'active.json')['runId'] == state['runId'], '当前轮次不属于本次验收')
    db, _, _ = material(demo.BASE / state['runId'])
    old_media = bundle.tree(Path(db.profile['mysqlDataRoot']).parent / 'media')
    old_credentials = bundle.sha(demo.BASE / state['runId'] / 'credentials-private.json')
    reset = launch('重置独立演示.bat', private, 'catalog-reset', extended=True)
    fresh = None
    try:
        fresh, _ = ready(reset, state['runId'])
        db2, fixture2, _ = material(demo.BASE / fresh)
        check(report, output, 'Catalog重置另建MySQL与密钥和会话键', db2.profile['mysqlDataRoot'] != db.profile['mysqlDataRoot'] and fresh != state['runId'] and fixture2['storageKey'].endswith(fresh))
        check(report, output, '重置后20公开景点/5酒店/10房型且订单与占用归零', db2.sql("SELECT (SELECT COUNT(*) FROM scenic_spot WHERE status='PUBLISHED'),(SELECT COUNT(*) FROM hotel),(SELECT COUNT(*) FROM room_type),(SELECT COUNT(*) FROM booking_order),(SELECT SUM(held_count)+SUM(sold_count) FROM ticket_inventory),(SELECT SUM(held_count)+SUM(sold_count) FROM room_inventory)") == '20\t5\t10\t0\t0\t0')
        failures = cover_failures(demo.Demo(), fixture2, catalog.load())
        check(report, output, '重置后景点和酒店封面及摄影署名仍匹配资料包', not failures, failures)
        check(report, output, '旧媒体和凭证原样保留', old_media == bundle.tree(Path(db.profile['mysqlDataRoot']).parent / 'media') and old_credentials == bundle.sha(demo.BASE / state['runId'] / 'credentials-private.json'))
        stop_owned(fresh, private)
        check(report, output, '重置轮BAT正常退出且全部监听释放', reset.wait(timeout=20) == 0)
        before = bundle.read_json(private / 'main-before-private.json')
        check(report, output, '完整操作与重置后主27表/四配置/媒体全树保持', main_state() == before)
        report.update(resetRunId=fresh, complete=True, keptForUI=False, finishedAt=dt.datetime.now().astimezone().isoformat())
        save(output, report)
        print(json.dumps(dict(report=output.name, passed=sum(c['passed'] for c in report['checks']), total=len(report['checks'])), ensure_ascii=False))
    finally:
        if fresh and bundle.read_json(demo.BASE / 'active.json')['runId'] == fresh and bundle.read_json(demo.BASE / fresh / 'status.json')['status'] != 'stopped':
            stop_owned(fresh, private)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['prepare', 'finish'])
    parser.add_argument('--keep', action='store_true')
    args = parser.parse_args()
    if args.command == 'prepare':
        prepare(args.keep)
    else:
        finish()

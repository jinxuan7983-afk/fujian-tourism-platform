"""运行包酒店HTTP验收和明确标注的本机演示夹具；不代表真实微信登录或酒店库存。"""
import datetime as dt
import hashlib
import json
import secrets
import urllib.error
import urllib.request
import uuid
from password_smoke import CONFIG, ROOT, request, sql

checks = []
OUT = ROOT / '.local/m3-fixture.json'


def check(name, passed, detail=None):
    checks.append(dict(name=name, passed=bool(passed), **({'detail': detail} if detail is not None else {})))
    if not passed:
        raise AssertionError(name)


def api(method, path, body=None, token=None, expected=200, code='OK'):
    status, result = request(method, path, body, token)
    check(method + ' ' + path.split('?')[0], status == expected and result['code'] == code,
          dict(status=status, code=result['code'], requestId=result.get('requestId')))
    return result['data']


def image_status(url):
    try:
        with urllib.request.urlopen('http://127.0.0.1:8081' + url, timeout=10) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


def run():
    admin = api('POST', '/admin/auth/login', {'username': CONFIG['adminUser'], 'password': CONFIG['adminPassword']})['token']
    try:
        today = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()
        date = lambda n: (today + dt.timedelta(days=n)).isoformat()
        stamp = dt.datetime.now().strftime('%m%d%H%M%S')
        boundary = 'm3' + uuid.uuid4().hex
        image = (ROOT / 'tests/fixtures/media/valid.png').read_bytes()
        payload = (f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nRESOURCE_IMAGE\r\n--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="m3-demo.png"\r\nContent-Type: image/png\r\n\r\n').encode() + image + f'\r\n--{boundary}--\r\n'.encode()
        req = urllib.request.Request('http://127.0.0.1:8081/api/v1/assets', data=payload, headers={'Authorization': 'Bearer ' + admin, 'Content-Type': 'multipart/form-data; boundary=' + boundary}, method='POST')
        with urllib.request.urlopen(req, timeout=15) as response:
            asset = json.loads(response.read())['data']
        check('本机C01上传图片成功', bool(asset['id']))
        spot = json.loads((ROOT / '.local/m2-fixture.json').read_text(encoding='utf-8'))['spotId']
        hotel_body = dict(name='M3演示·山海客栈' + stamp, city='福州', scenicId=spot,
                          address='本机功能验收虚构地点，不用于实际出行', latitude=26, longitude=119,
                          description='酒店逐晚报价、房量、演示预订与订单功能验收数据，无真实住宿服务。', coverAssetId=asset['id'], galleryAssetIds=[asset['id']])
        hotel = api('POST', '/admin/hotels', hotel_body, admin, 201)
        hid = hotel['id']
        fixture = dict(createdAt=dt.datetime.now().isoformat(), identityMode='synthetic database fixture, not WeChat login',
                       hotelId=hid, hotelName=hotel['name'], scenicId=spot, checkIn=date(1), checkOut=date(4), quantity=2, rooms=[], orders=[])
        OUT.write_text(json.dumps(fixture, ensure_ascii=False, indent=2), encoding='utf-8')
        api('GET', '/hotels/' + hid, expected=404, code='NOT_FOUND')
        hotel = api('PUT', '/admin/hotels/' + hid, dict(hotel_body, version=hotel['version']), admin)
        api('PUT', '/admin/hotels/' + hid, dict(hotel_body, version=1), admin, 409, 'VERSION_CONFLICT')
        hotel = api('PATCH', '/admin/hotels/' + hid + '/status', dict(status='PUBLISHED', version=hotel['version']), admin)
        for index, name in enumerate(['演示双床房', '演示大床房']):
            body = dict(hotelId=hid, name=name, bedDescription='两张单人床' if index == 0 else '一张大床', maxGuests=2,
                        facilities='演示配置：空调、独立卫浴、无线网络', coverAssetId=asset['id'], status='ENABLED')
            room = api('POST', '/admin/room-types', body, admin, 201)
            room = api('PUT', '/admin/room-types/' + room['id'], dict(body, version=room['version']), admin)
            days = [dict(date=date(i), priceCents=({1: 10000, 2: 12000, 3: 15000}.get(i, 9000) if index == 0 else 8000), totalCount=60, saleStatus='OPEN') for i in range(15)]
            api('PUT', '/admin/room-types/' + room['id'] + '/calendar', dict(days=days), admin)
            calendar = api('GET', f'/admin/room-types/{room["id"]}/calendar?startDate={date(0)}&endDate={date(14)}', token=admin)
            check('逐日历15条配置已保存', len(calendar) == 15)
            fixture['rooms'].append(room)
        synthetic = 'm3_local_fixture_' + uuid.uuid4().hex
        sql(f"INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES ('{synthetic}','M3本地功能验收身份',NOW(),NOW());")
        user_id = sql(f"SELECT id FROM app_user WHERE openid='{synthetic}';")
        token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        sql(f"INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('{token_hash}','USER',{user_id},DATE_ADD(NOW(),INTERVAL 1 DAY),NOW(),NOW());")
        fixture.update(userId=user_id, session=dict(token=token, subjectType='USER', expiresAt=(dt.datetime.now(dt.timezone(dt.timedelta(hours=8))) + dt.timedelta(hours=23)).isoformat(), profile=dict(id=user_id, nickname='M3本地功能验收身份')))
        def save():
            OUT.write_text(json.dumps(fixture, ensure_ascii=False, indent=2), encoding='utf-8')
        save()
        public = api('GET', '/hotels/' + hid)
        check('酒店及房型图片由本机公开返回', image_status(public['coverUrl']) == 200 and image_status(public['roomTypes'][0]['coverUrl']) == 200)
        query = api('GET', '/hotels?scenicId=' + spot)
        check('关联景点查得已发布酒店', any(r['id'] == hid for r in query['items']))
        api('GET', '/admin/hotels?size=10', token=admin)
        api('GET', '/admin/hotels/' + hid, token=admin)
        api('GET', '/admin/room-types?hotelId=' + hid, token=admin)
        rid = fixture['rooms'][0]['id']
        quote = api('GET', f'/room-types/{rid}/availability?checkIn={date(1)}&checkOut={date(4)}&quantity=2')
        check('三晚异价乘两间合计740元且不计离店日', quote['bookable'] and quote['nightCount'] == 3 and quote['amountCents'] == 74000 and [d['date'] for d in quote['days']] == [date(1),date(2),date(3)])
        for a,b,q in [(1,1,1),(1,16,1),(1,2,0),(1,2,6)]:
            api('GET', f'/room-types/{rid}/availability?checkIn={date(a)}&checkOut={date(b)}&quantity={q}', expected=400, code='INVALID_ARGUMENT')
        api('GET', '/admin/hotels?page=bad', expected=401, code='UNAUTHENTICATED')
        api('GET', '/admin/hotels', token=token, expected=403, code='FORBIDDEN')
        api('GET', '/me/orders', token=admin, expected=403, code='FORBIDDEN')
        body = dict(clientRequestId=str(uuid.uuid4()), orderType='HOTEL', roomTypeId=rid, checkIn=date(1), checkOut=date(4), quantity=2, contactName='M3接口验收虚构联系人', contactPhone='13800001234', expectedAmountCents=74000)
        order = api('POST', '/orders', body, token, 201)
        replay = api('POST', '/orders', body, token, 200)
        check('酒店相同请求幂等且三晚六间占用一次', replay['orderNo'] == order['orderNo'] and len(order['inventoryLines']) == 3 and all(r['quantity'] == 2 and r['state'] == 'HELD' for r in order['inventoryLines']))
        api('POST', '/orders', dict(body, quantity=1), token, 409, 'IDEMPOTENCY_CONFLICT')
        api('POST', '/orders', dict(body, clientRequestId=str(uuid.uuid4()), expectedAmountCents=1), token, 409, 'PRICE_CHANGED')
        api('POST', '/me/orders/' + order['orderNo'] + '/demo-pay', None, token)
        hotel = api('PATCH', '/admin/hotels/' + hid + '/status', dict(status='HIDDEN', version=hotel['version']), admin)
        check('下架立即撤销原公开图片链接', image_status(public['coverUrl']) == 404 and image_status(public['roomTypes'][0]['coverUrl']) == 404)
        api('GET', '/hotels/' + hid, expected=404, code='NOT_FOUND')
        cancelled = api('POST', '/me/orders/' + order['orderNo'] + '/cancel', {}, token)
        check('下架后原订单仍可取消并逐晚释放', cancelled['status'] == 'CANCELLED' and all(r['state'] == 'RELEASED' for r in cancelled['inventoryLines']))
        api('POST', '/me/orders/' + order['orderNo'] + '/cancel', {}, token)
        api('PATCH', '/admin/hotels/' + hid + '/status', dict(status='PUBLISHED', version=hotel['version']), admin)
        fixture['orders'].append(order['orderNo'])
        for i in range(11):
            o = api('POST', '/orders', dict(body, clientRequestId=str(uuid.uuid4()), contactName='M3分页验收虚构联系人'), token, 201)
            api('POST', '/me/orders/' + o['orderNo'] + '/cancel', {}, token)
            fixture['orders'].append(o['orderNo'])
        first = api('GET', '/me/orders?type=HOTEL&size=10', token=token)
        second = api('GET', '/me/orders?type=HOTEL&size=10&page=2', token=token)
        check('酒店本人列表翻页与脱敏', len(first['items']) == 10 and len(second['items']) == 2 and all('contactPhone' not in r and r['nightCount'] == 3 for r in first['items'] + second['items']))
        # 仅本次专用订单通过SQL构造历史入住日期，为实际后台完成按钮提供合法时点。
        br = fixture['rooms'][1]['id']
        due = api('POST', '/orders', dict(body, clientRequestId=str(uuid.uuid4()), roomTypeId=br, checkOut=date(2), quantity=1, expectedAmountCents=8000, contactName='M3历史离店虚构夹具'), token, 201)
        api('POST', '/me/orders/' + due['orderNo'] + '/demo-pay', None, token)
        sql(f"""START TRANSACTION;
          SELECT id INTO @m3_o FROM booking_order WHERE order_no='{due['orderNo']}' AND user_id={user_id} FOR UPDATE;
          SELECT room_inventory_id INTO @m3_s FROM order_inventory WHERE order_id=@m3_o FOR UPDATE;
          UPDATE room_inventory SET sold_count=sold_count-1,version=version+1 WHERE id=@m3_s;
          INSERT INTO room_inventory(room_type_id,stay_date,price_cents,total_count,sold_count,sale_status,created_at,updated_at)
          VALUES ({br},'{date(-2)}',8000,60,1,'CLOSED',NOW(),NOW())
          ON DUPLICATE KEY UPDATE sold_count=sold_count+1,version=version+1;
          SELECT id INTO @m3_past FROM room_inventory WHERE room_type_id={br} AND stay_date='{date(-2)}';
          UPDATE order_inventory SET room_inventory_id=@m3_past,inventory_date='{date(-2)}',version=version+1 WHERE order_id=@m3_o;
          UPDATE booking_order SET check_in='{date(-2)}',check_out='{date(-1)}',cancel_deadline='{date(-2)} 14:00:00',version=version+1,
          product_snapshot=JSON_SET(product_snapshot,'$.productName','M3历史离店验收夹具（非真实住宿）') WHERE id=@m3_o;
          COMMIT;""")
        fixture['adminDueOrder'] = due['orderNo']
        # 明确标注的草稿和停用房型用于实际分页，不进入游客发布列表。
        for i in range(10):
            api('POST', '/admin/hotels', dict(hotel_body, name=f'M3演示分页草稿{i+1:02d}·{stamp}'), admin, 201)
            api('POST', '/admin/room-types', dict(hotelId=hid, name=f'M3演示停用房型{i+1:02d}', bedDescription='分页测试', maxGuests=1, facilities='虚构分页夹具', status='DISABLED'), admin, 201)
        save()
        check('专用演示身份及历史完成夹具已保存', bool(fixture['adminDueOrder']))
        return {'hotelId': hid, 'roomTypeId': rid, 'fixtureOrders': len(fixture['orders']), 'identity': fixture['identityMode']}
    finally:
        api('POST', '/admin/auth/logout', token=admin)


if __name__ == '__main__':
    report = dict(at=dt.datetime.now(dt.timezone.utc).isoformat(), method='real HTTP / local packaged service / explicitly synthetic identities', checks=checks)
    try:
        report['fixture'] = run()
        report['complete'] = True
    except Exception as error:
        report['failure'] = str(error)[:300]
    name = 'M3_真实HTTP验收_' + dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '.json'
    (ROOT / '验收记录' / name).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(dict(checks=len(checks), passed=sum(c['passed'] for c in checks), failure=report.get('failure'), report=name), ensure_ascii=False))
    raise SystemExit(0 if report.get('complete') else 1)

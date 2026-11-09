"""建立明确标注的本地M2演示数据。专用身份通过数据库创建，不冒充真实微信登录。"""
import datetime as dt
import hashlib
import json
import secrets
import uuid
from pathlib import Path
from password_smoke import CONFIG, request, sql

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / '.local/m2-fixture.json'

def api(method, path, body=None, token=None, expected=200):
    status, response = request(method, path, body, token)
    if status != expected:
        raise RuntimeError(f'{method} {path.split("?")[0]}: {status} {response.get("code")}')
    return response['data']

def main():
    import urllib.request
    admin = api('POST', '/admin/auth/login', {'username': CONFIG['adminUser'], 'password': CONFIG['adminPassword']})['token']
    stamp = dt.datetime.now().strftime('%m%d%H%M%S')
    category = api('POST', '/admin/categories', {'name': 'M2演示验收' + stamp, 'sortOrder': -90, 'status': 'ENABLED'}, admin, 201)
    boundary = 'm2' + uuid.uuid4().hex
    image = (ROOT / 'tests/fixtures/media/valid.png').read_bytes()
    payload = (f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nRESOURCE_IMAGE\r\n--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="m2-fixture.png"\r\nContent-Type: image/png\r\n\r\n').encode() + image + f'\r\n--{boundary}--\r\n'.encode()
    req = urllib.request.Request('http://127.0.0.1:8081/api/v1/assets', data=payload, headers={'Authorization': 'Bearer ' + admin, 'Content-Type': 'multipart/form-data; boundary=' + boundary}, method='POST')
    with urllib.request.urlopen(req, timeout=20) as response:
        asset = json.loads(response.read())['data']
    spot = api('POST', '/admin/spots', {'categoryId': category['id'], 'name': 'M2演示·山海门票' + stamp, 'city': '福州', 'address': '本地功能验收虚构地点，不用于实际出行', 'latitude': 26, 'longitude': 119, 'summary': '门票预订功能演示数据，不是真实景点、票价或供应商库存。', 'description': '用于验证选票、日期库存、订单、模拟支付和取消。', 'openHours': '仅功能测试', 'foodIntro': '', 'coverAssetId': asset['id'], 'galleryAssetIds': [], 'tagIds': []}, admin, 201)
    spot = api('PATCH', '/admin/spots/' + spot['id'] + '/status', {'status': 'PUBLISHED', 'version': spot['version']}, admin)
    products = []
    today = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()
    for name, price in [('演示成人票', 1200), ('演示学生票', 800)]:
        product = api('POST', '/admin/tickets', {'scenicId': spot['id'], 'name': name, 'bookingNotice': '演示票种，无真实票务或资格核验效力。使用日00:00前可取消演示订单。', 'status': 'ENABLED'}, admin, 201)
        days = [{'date': (today + dt.timedelta(days=i)).isoformat(), 'priceCents': price, 'totalCount': 60, 'saleStatus': 'OPEN'} for i in range(15)]
        api('PUT', f'/admin/tickets/{product["id"]}/calendar', {'days': days}, admin)
        products.append(product)
    synthetic = 'm2_local_fixture_' + uuid.uuid4().hex
    sql(f"INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES ('{synthetic}','M2本地功能验收身份',NOW(),NOW());")
    user_id = sql(f"SELECT id FROM app_user WHERE openid='{synthetic}';")
    token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    sql(f"INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('{token_hash}','USER',{user_id},DATE_ADD(NOW(),INTERVAL 1 DAY),NOW(),NOW());")
    # 本文件在.local中，只供本机官方小程序SDK的真实接口联调，不进入验收正文。
    fixture = {'createdAt': dt.datetime.now().isoformat(), 'identityMode': 'synthetic database fixture, not WeChat login', 'userId': user_id, 'session': {'token': token, 'subjectType': 'USER', 'expiresAt': (dt.datetime.now(dt.timezone(dt.timedelta(hours=8))) + dt.timedelta(hours=23)).isoformat(), 'profile': {'id': user_id, 'nickname': 'M2本地功能验收身份'}}, 'spotId': spot['id'], 'spotName': spot['name'], 'products': products, 'date': (today + dt.timedelta(days=2)).isoformat(), 'orders': []}
    for i in range(12):
        order = api('POST', '/orders', {'clientRequestId': str(uuid.uuid4()), 'orderType': 'TICKET', 'ticketProductId': products[0]['id'], 'useDate': fixture['date'], 'quantity': 1, 'contactName': '分页验收虚构联系人', 'contactPhone': '13800001234', 'expectedAmountCents': 1200}, token, 201)
        api('POST', '/me/orders/' + order['orderNo'] + '/cancel', {}, token)
        fixture['orders'].append(order['orderNo'])
    OUT.write_text(json.dumps(fixture, ensure_ascii=False, indent=2), encoding='utf-8')
    api('POST', '/admin/auth/logout', None, admin)
    print(json.dumps({'prepared': True, 'spotId': spot['id'], 'spotName': spot['name'], 'ticketCount': len(products), 'cancelledPaginationFixtures': 12, 'credentials': '仅保存于.local/m2-fixture.json'}, ensure_ascii=False))

if __name__ == '__main__':
    main()

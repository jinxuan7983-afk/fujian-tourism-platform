"""T39真实双实例成套恢复；全部合成业务只写独立源库和恢复库。"""
import base64
import datetime as dt
import hashlib
import http.client
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import backup_bundle as bundle
from t38_mysql_metrics import identify as identify_mysql

MYSQL = Path('D:/Program Files/MySQL/MySQL Server 26.7')
JAVA = Path('D:/Program Files/Java/jdk-21.0.12/bin/java.exe')
STAMP = dt.datetime.now().astimezone().strftime('%Y%m%dT%H%M%S%z') + '-' + uuid.uuid4().hex[:6]
PRIVATE = ROOT / '.local' / ('t39-' + STAMP)
RUNTIME = Path(os.environ['TEMP']) / 'FujianTourismDev' / ('t39-' + STAMP)
OUTPUT = ROOT / '验收记录' / ('T39_非空订单成套恢复_' + STAMP + '.json')
REPORT = dict(at=dt.datetime.now().astimezone().isoformat(), scope='two isolated MySQL instances; no business writes to3306/3307/8081', checks=[], failures=[], scriptSha256=bundle.sha(__file__), toolSha256=bundle.sha(ROOT / 'scripts/backup_bundle.py'), identityHelperSha256=bundle.sha(ROOT / 'tests/t38_mysql_metrics.py'), jarSha256=bundle.sha(ROOT / 'backend/target/tourism-0.1.0.jar'))
INSTANCES = []
MAIN_BEFORE = None


def save():
    OUTPUT.write_text(json.dumps(REPORT, ensure_ascii=False, indent=2), encoding='utf-8')


def check(name, ok, evidence=None):
    REPORT['checks'].append(dict(name=name, passed=bool(ok), evidence=evidence))
    save()
    bundle.require(ok, name)


def main_state():
    cfg = bundle.read_json(ROOT / '.local/runtime.json')
    profile = dict(dbPort=3307, schema='fujian_tourism', mysqlHome=cfg['mysqlHome'], mysqlDataRoot=cfg['mysqlDataRoot'], dbUser='fujian_app', dbPassword=cfg['dbPassword'])
    db = bundle.Database(profile)
    db.identity()
    return dict(tables=db.fingerprint(), configs={name: bundle.sha(ROOT / '.local' / name) for name in bundle.CONFIGS}, media=bundle.tree(ROOT / '.local/media'))


class Instance:
    def __init__(self, label, api_port):
        self.label, self.api_port, self.backend = label, api_port, None
        self.logs = []
        self.mysql = None
        self.listener_verified = False
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', api_port))
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            port = probe.getsockname()[1]
        bundle.require(port not in (3306, 3307), '实例端口不隔离')
        self.data = RUNTIME / (label + '-data')
        self.profile = dict(dbPort=port, dbUser='root', dbPassword=secrets.token_hex(24), schema='t39_' + label, mysqlHome=str(MYSQL), mysqlDataRoot=str(self.data), backendPort=api_port)
        self.db = bundle.Database(self.profile)
        INSTANCES.append(self)

    def launch(self, args, label, env=None):
        log = (RUNTIME / (self.label + '-' + label + '.log')).open('ab')
        self.logs.append(log)
        return subprocess.Popen(args, cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)

    def initialize(self):
        self.data.mkdir()
        done = subprocess.run([str(MYSQL / 'bin/mysqld.exe'), '--no-defaults', '--initialize-insecure', '--basedir=' + str(MYSQL), '--datadir=' + str(self.data)], capture_output=True, timeout=90, creationflags=subprocess.CREATE_NO_WINDOW)
        bundle.require(done.returncode == 0, '隔离MySQL初始化失败')
        self.mysql = self.launch([str(MYSQL / 'bin/mysqld.exe'), '--no-defaults', '--basedir=' + str(MYSQL), '--datadir=' + str(self.data), '--port=' + str(self.profile['dbPort']), '--bind-address=127.0.0.1', '--mysqlx=0', '--innodb-buffer-pool-size=134217728', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_unicode_ci'], 'mysql')
        for _ in range(30):
            bundle.require(self.mysql.poll() is None, '隔离MySQL提前退出，不连接其他进程')
            try:
                server, launcher = identify_mysql(self.profile['dbPort'], self.data)
                bundle.require(launcher == self.mysql.pid, '监听进程不属于本轮，拒绝SQL')
                self.listener_verified = True
                break
            except RuntimeError:
                time.sleep(.2)
        else:
            raise RuntimeError('未验证本轮MySQL监听身份，拒绝SQL')
        bundle.write_json(PRIVATE / (self.label + '-connection-private.json'), self.profile)
        self.db.env['MYSQL_PWD'] = ''
        self.db.sql('SELECT 1', False)
        self.db.sql("ALTER USER 'root'@'localhost' IDENTIFIED BY '" + self.profile['dbPassword'] + "'", False)
        self.db.env['MYSQL_PWD'] = self.profile['dbPassword']
        check(self.label + '实际监听PID及独立数据目录已确认', launcher == self.mysql.pid, dict(serverPid=server, launcherPid=launcher, dbPort=self.profile['dbPort'], backendPort=self.api_port))

    def start(self, profile, wrong_key=False):
        cfg = bundle.read_json(profile['configFiles']['runtime.json'])
        key = base64.b64encode(secrets.token_bytes(32)).decode() if wrong_key else bundle.read_json(profile['configFiles']['order-keys.json'])['phoneKey']
        env = os.environ.copy()
        for name in ['WECHAT_APP_ID', 'WECHAT_APP_SECRET', 'TENCENT_MAP_KEY']:
            env.pop(name, None)
        env.update(DB_URL=f"jdbc:mysql://127.0.0.1:{profile['dbPort']}/{profile['schema']}?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8", DB_USER=profile['dbUser'], DB_PASSWORD=profile['dbPassword'], SERVER_ADDRESS='127.0.0.1', SERVER_PORT=str(self.api_port), MEDIA_DIR=profile['mediaDir'], MEDIA_SECRET=cfg['mediaSecret'], ORDER_PHONE_KEY=key, BOOTSTRAP_ADMIN=cfg['adminUser'], BOOTSTRAP_PASSWORD=cfg['adminPassword'], DEMO_PAYMENT_ENABLED='true', ORDER_EXPIRY_ENABLED='false', MEDIA_CLEANUP_ENABLED='false')
        self.backend = self.launch([str(JAVA), '-XX:ActiveProcessorCount=4', '-Xmx512m', '-jar', str(ROOT / 'backend/target/tourism-0.1.0.jar'), '--app.booking-hold-minutes=60'], 'backend-' + uuid.uuid4().hex[:6], env)
        for _ in range(240):
            bundle.require(self.backend.poll() is None, '隔离后端启动失败，私有日志保留')
            try:
                status, _ = self.raw('/actuator/health')
                if status == 200:
                    return
            except OSError:
                pass
            time.sleep(.25)
        raise RuntimeError('隔离后端就绪超时')

    def stop_backend(self):
        if self.backend and self.backend.poll() is None:
            self.backend.terminate()
            self.backend.wait(timeout=25)

    def raw(self, path, method='GET', body=None, token=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.api_port, timeout=20)
        headers = {'Content-Type': 'application/json'}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        try:
            conn.request(method, path, body=None if body is None else json.dumps(body).encode(), headers=headers)
            response = conn.getresponse()
            return response.status, response.read()
        finally:
            conn.close()

    def api(self, path, method='GET', body=None, token=None, expected=None):
        status, data = self.raw('/api/v1' + path, method, body, token)
        value = json.loads(data)
        if expected is not None:
            bundle.require(status == expected, 'HTTP负例状态不符 ' + path.split('?')[0])
            return value
        bundle.require(status in (200, 201) and value.get('code') == 'OK', 'HTTP失败 ' + method + ' ' + path.split('?')[0] + ' ' + str(status))
        return value['data']

    def upload(self, purpose, token):
        boundary = 't39' + uuid.uuid4().hex
        data = (f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\n{purpose}\r\n--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="fixture.png"\r\nContent-Type: image/png\r\n\r\n').encode() + (ROOT / 'tests/fixtures/media/valid.png').read_bytes() + f'\r\n--{boundary}--\r\n'.encode()
        conn = http.client.HTTPConnection('127.0.0.1', self.api_port, timeout=20)
        try:
            conn.request('POST', '/api/v1/assets', body=data, headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'multipart/form-data; boundary=' + boundary})
            response = conn.getresponse()
            result = json.loads(response.read())
            bundle.require(response.status == 201, '隔离素材上传失败')
            return result['data']['id']
        finally:
            conn.close()

    def shutdown(self):
        self.stop_backend()
        if self.mysql and self.mysql.poll() is None:
            bundle.require(self.listener_verified, '监听归属未验证，拒绝发送数据库关闭命令')
            _, launcher = identify_mysql(self.profile['dbPort'], self.data)
            bundle.require(launcher == self.mysql.pid, '关闭前监听归属变化，保留现场')
            done = subprocess.run([str(MYSQL / 'bin/mysqladmin.exe')] + self.db.options + ['shutdown'], env=self.db.env, capture_output=True, timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
            bundle.require(done.returncode == 0, '本轮独立MySQL未确认正常关闭')
            self.mysql.wait(timeout=30)
        for log in self.logs:
            log.close()


def configure(source):
    config = PRIVATE / 'source-config'
    config.mkdir()
    runtime = dict(mediaSecret=secrets.token_hex(32), adminUser='admin', adminPassword=secrets.token_hex(24), dbPort=source.profile['dbPort'], dbPassword=source.profile['dbPassword'], mysqlDataRoot=str(source.data), mysqlHome=str(MYSQL))
    values = {'runtime.json': runtime, 'order-keys.json': dict(version='v1', phoneKey=base64.b64encode(secrets.token_bytes(32)).decode()), 'wechat.json': dict(appId='', appSecret=''), 'map.json': dict(key='')}
    for name, value in values.items():
        bundle.write_json(config / name, value)
    media = RUNTIME / 'source-media'
    media.mkdir()
    source.profile.update(mediaDir=str(media), configFiles={name: str(config / name) for name in bundle.CONFIGS})
    bundle.write_json(PRIVATE / 'source-profile.json', source.profile)
    return runtime


def fixture(source, cfg):
    db, api = source.db, source.api
    admin = api('/admin/auth/login', 'POST', dict(username='admin', password=cfg['adminPassword']))['token']
    users = []
    for ident in (1, 2):
        token = secrets.token_urlsafe(32)
        db.sql(f"INSERT INTO app_user(id,openid,nickname,created_at,updated_at) VALUES ({ident},'t39_synthetic_{ident}','恢复验收{ident}',NOW(),NOW());INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('{hashlib.sha256(token.encode()).hexdigest()}','USER',{ident},DATE_ADD(NOW(),INTERVAL 2 DAY),NOW(),NOW())")
        users.append(token)
    cover = source.upload('RESOURCE_IMAGE', admin)
    avatar, public_image, private_image = [source.upload(purpose, users[0]) for purpose in ['AVATAR', 'NOTE_IMAGE', 'NOTE_IMAGE']]
    api('/me', 'PATCH', dict(nickname='恢复验收用户', avatarAssetId=avatar), users[0])
    spot = api('/admin/spots', 'POST', dict(categoryId='1', name='T39隔离景点', city='福州', address='合成地址', latitude=26.081, longitude=119.297, summary='仅用于恢复验证', description='含中文、换行\n制表\t引号\"与NULL字样。', openHours='演示', coverAssetId=cover, galleryAssetIds=[], tagIds=[]), admin)
    api('/admin/spots/' + spot['id'] + '/status', 'PATCH', dict(version=spot['version'], status='PUBLISHED'), admin)
    note = api('/me/notes', 'POST', dict(title='T39已审合成游记', content='中文\n换行\t制表与\"引号\"，非真实出行内容。', scenicId=spot['id'], imageAssetIds=[public_image]), users[0])
    note = api('/me/notes/' + note['id'] + '/submit', 'POST', dict(version=note['version']), users[0])
    api('/admin/notes/' + note['id'] + '/review', 'POST', dict(version=note['version'], decision='APPROVE'), admin)
    draft = api('/me/notes', 'POST', dict(title='T39私有草稿', content='未审核图片不应公开。', scenicId=spot['id'], imageAssetIds=[private_image]), users[0])
    day = (dt.datetime.now().astimezone().date() + dt.timedelta(days=2)).isoformat()
    ticket = api('/admin/tickets', 'POST', dict(scenicId=spot['id'], name='T39合成门票', bookingNotice='演示订单', status='ENABLED'), admin)
    api('/admin/tickets/' + ticket['id'] + '/calendar', 'PUT', dict(days=[dict(date=day, priceCents=1200, totalCount=20, saleStatus='OPEN')]), admin)
    hotel = api('/admin/hotels', 'POST', dict(name='T39合成酒店', city='福州', scenicId=spot['id'], address='合成住宿地址', latitude=26.08, longitude=119.29, description='仅用于恢复', coverAssetId=cover, galleryAssetIds=[]), admin)
    api('/admin/hotels/' + hotel['id'] + '/status', 'PATCH', dict(version=hotel['version'], status='PUBLISHED'), admin)
    room = api('/admin/room-types', 'POST', dict(hotelId=hotel['id'], name='T39双床房', bedDescription='演示', maxGuests=2, facilities='演示', status='ENABLED'), admin)
    first = dt.date.fromisoformat(day)
    checkout = (first + dt.timedelta(days=3)).isoformat()
    api('/admin/room-types/' + room['id'] + '/calendar', 'PUT', dict(days=[dict(date=(first + dt.timedelta(days=i)).isoformat(), priceCents=2000 + 100 * i, totalCount=20, saleStatus='OPEN') for i in range(3)]), admin)
    orders = []
    for kind in ['TICKET', 'HOTEL']:
        for state, qty in [('PENDING_PAYMENT', 2), ('CONFIRMED', 1), ('CANCELLED', 2)]:
            index = len(orders)
            owner = index % 2
            phone = '1380000' + str(1000 + index)
            body = dict(clientRequestId=str(uuid.uuid4()), orderType=kind, quantity=qty, contactName='合成联系人', contactPhone=phone, expectedAmountCents=qty * (1200 if kind == 'TICKET' else 6300))
            body.update(dict(ticketProductId=ticket['id'], useDate=day) if kind == 'TICKET' else dict(roomTypeId=room['id'], checkIn=day, checkOut=checkout))
            order = api('/orders', 'POST', body, users[owner])
            if state == 'CONFIRMED':
                order = api('/me/orders/' + order['orderNo'] + '/demo-pay', 'POST', token=users[owner])
            elif state == 'CANCELLED':
                order = api('/me/orders/' + order['orderNo'] + '/cancel', 'POST', dict(reason='合成恢复验收取消'), users[owner])
            bundle.require(order['status'] == state and order['contactPhone'] == phone, '源订单状态或联系人不符')
            orders.append(dict(orderNo=order['orderNo'], owner=owner, state=state, phone=phone, kind=kind, amount=body['expectedAmountCents']))
    api('/admin/auth/logout', 'POST', token=admin)
    check('六笔门票/多晚住宿订单通过正常API形成三种状态，四媒体与双用户已准备', len(orders) == 6 and db.sql('SELECT COUNT(*) FROM file_asset') == '4')
    return dict(users=users, orders=orders, spot=spot['id'], note=note['id'], draft=draft['id'], privateImage=private_image, publicImage=public_image, ticket=ticket['id'], room=room['id'], day=day, checkout=checkout)


def business(db, label):
    # SQL contains no plaintext contact data and checks every order and date line.
    rows = db.sql("""SELECT o.order_no,o.order_type,o.status,o.quantity,o.amount_cents,
        COALESCE(SUM(i.quantity*i.unit_price_cents),0),COUNT(i.id),
        SUM(i.state=CASE o.status WHEN 'PENDING_PAYMENT' THEN 'HELD' WHEN 'CONFIRMED' THEN 'SOLD' ELSE 'RELEASED' END),
        SUM(i.quantity=o.quantity),COALESCE(DATEDIFF(MAX(i.inventory_date),MIN(i.inventory_date))+1,0),
        MIN(i.inventory_date)=COALESCE(o.use_date,o.check_in),
        MAX(i.inventory_date)=COALESCE(o.use_date,DATE_SUB(o.check_out,INTERVAL 1 DAY)),
        SUM(CASE WHEN o.order_type='TICKET' AND t.ticket_product_id=o.ticket_product_id AND i.room_inventory_id IS NULL
            AND i.inventory_date=t.use_date AND i.inventory_date=o.use_date AND i.unit_price_cents=t.price_cents THEN 1
          WHEN o.order_type='HOTEL' AND r.room_type_id=o.room_type_id AND i.ticket_inventory_id IS NULL
            AND i.inventory_date=r.stay_date AND i.inventory_date>=o.check_in AND i.inventory_date<o.check_out
            AND i.unit_price_cents=r.price_cents THEN 1 ELSE 0 END)
        FROM booking_order o LEFT JOIN order_inventory i ON i.order_id=o.id
        LEFT JOIN ticket_inventory t ON t.id=i.ticket_inventory_id LEFT JOIN room_inventory r ON r.id=i.room_inventory_id
        GROUP BY o.id ORDER BY o.id""").splitlines()
    states = {}
    details = []
    for line in rows:
        r = line.split('\t'); count = 1 if r[1] == 'TICKET' else 3
        valid = int(r[4]) == int(r[5]) and int(r[6]) == int(r[7]) == int(r[8]) == int(r[12]) == count and int(r[9]) == count and r[10:12] == ['1', '1']
        check(label + '逐单金额、数量、状态及连续夜明细 ' + r[0], valid)
        details.append(dict(orderNo=r[0], orderType=r[1], status=r[2], quantity=int(r[3]), amountCents=int(r[4]), lineAmountCents=int(r[5]), lines=int(r[6]), validStateLines=int(r[7]), validQuantityLines=int(r[8]), dateSpan=int(r[9]), firstDateMatchesOrder=r[10]=='1', lastDateMatchesOrder=r[11]=='1', validProductDatePriceLines=int(r[12])))
        states[r[2]] = states.get(r[2], 0) + 1
    for table, key in [('ticket_inventory', 'ticket_inventory_id'), ('room_inventory', 'room_inventory_id')]:
        violations = db.sql("SELECT COUNT(*) FROM " + table + " s WHERE s.held_count<>(SELECT COALESCE(SUM(l.quantity),0) FROM order_inventory l WHERE l." + key + "=s.id AND l.state='HELD') OR s.sold_count<>(SELECT COALESCE(SUM(l.quantity),0) FROM order_inventory l WHERE l." + key + "=s.id AND l.state='SOLD') OR s.held_count+s.sold_count>s.total_count")
        check(label + table + '库存计数与明细汇总一致且不超卖', violations == '0')
    events = db.sql("SELECT o.order_no,o.status,o.user_id,GROUP_CONCAT(CONCAT(COALESCE(e.from_status,'NULL'),'>',e.to_status,':',e.action,':',e.actor_type,':',COALESCE(e.actor_id,0)) ORDER BY e.id SEPARATOR '|') FROM booking_order o JOIN order_event e ON e.order_id=o.id GROUP BY o.id ORDER BY o.id").splitlines()
    chains = []
    for row in events:
        number, state, user, chain = row.split('\t')
        expected = 'NULL>PENDING_PAYMENT:CREATE:USER:' + user + ('|PENDING_PAYMENT>CONFIRMED:DEMO_PAY:USER:' + user if state == 'CONFIRMED' else '|PENDING_PAYMENT>CANCELLED:CANCEL:USER:' + user if state == 'CANCELLED' else '')
        check(label + '逐单事件链完整 ' + number, chain == expected)
        chains.append(dict(orderNo=number, status=state, chain=chain))
    check(label + '状态分布及用户/订单/明细数量', states == {'PENDING_PAYMENT': 2, 'CONFIRMED': 2, 'CANCELLED': 2} and db.sql('SELECT (SELECT COUNT(*) FROM app_user),(SELECT COUNT(*) FROM booking_order),(SELECT COUNT(*) FROM order_inventory),(SELECT COUNT(*) FROM order_event)') == '2\t6\t12\t10')
    total, confirmed = int(db.sql('SELECT SUM(amount_cents) FROM booking_order')), int(db.sql("SELECT SUM(amount_cents) FROM booking_order WHERE status='CONFIRMED'"))
    check(label + '六单演示总额37500分/当前确认7500分', total == 37500 and confirmed == 7500)
    return dict(users=2, orders=6, inventoryLines=12, events=10, states=states, totalAmountCents=total, confirmedAmountCents=confirmed, orderDetails=details, eventChains=chains)


def rejected(name, operation, expected, untouched=None):
    try:
        operation()
    except Exception as error:
        code = bundle.reason(error)
        REPORT['failures'].append(dict(name=name, expected=True, reasonCode=code, stage=getattr(error, 'stage', 'PREFLIGHT')))
        check(name, code == expected and (untouched is None or untouched()), dict(reasonCode=code))
    else:
        check(name, False)


def clone(good, name, omit=None):
    path = PRIVATE / name
    shutil.copytree(good, path, ignore=(lambda directory, names: [omit] if omit in names else []) if omit else None)
    return path


def refresh_manifest(path):
    manifest = bundle.read_json(path / 'manifest.json')
    files = bundle.tree(path)
    files.pop('manifest.json'); files.pop('COMPLETE.json')
    manifest['files'] = files
    (path / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    (path / 'COMPLETE.json').write_text(json.dumps(dict(format=bundle.FORMAT, manifestSha256=bundle.sha(path / 'manifest.json'))), encoding='utf-8')


def restored_api(target, connection, data):
    target.start(connection)
    check('恢复应用真实datasource连接独立库且媒体/key均指向新目录', target.db.identity()['dbPort'] == connection['dbPort'] and Path(connection['mediaDir']).is_relative_to(PRIVATE / 'restored') and all(Path(p).is_relative_to(PRIVATE / 'restored/config-original') for p in connection['configFiles'].values()))
    for order in data['orders']:
        detail = target.api('/me/orders/' + order['orderNo'], token=data['users'][order['owner']])
        check('正常本人详情接口恢复完整联系人/状态/金额 ' + order['orderNo'], detail['contactPhone'] == order['phone'] and detail['status'] == order['state'] and detail['amountCents'] == order['amount'])
        target.api('/me/orders/' + order['orderNo'], token=data['users'][1-order['owner']], expected=404)
    paths = [target.api('/spots/' + data['spot'])['coverUrl'], target.api('/me', token=data['users'][0])['avatarUrl'], target.api('/notes/' + data['note'])['imageUrls'][0], target.api('/me/notes/' + data['draft'], token=data['users'][0])['imageUrls'][0]]
    expected_hash = bundle.sha(ROOT / 'tests/fixtures/media/valid.png')
    for index, path in enumerate(paths):
        status, raw = target.raw(path)
        check('恢复媒体实际字节一致 ' + str(index), status == 200 and hashlib.sha256(raw).hexdigest() == expected_hash)
    target.api('/notes/' + data['draft'], expected=404)
    target.api('/assets/' + data['privateImage'] + '/access', expected=404)
    target.api('/assets/' + data['privateImage'] + '/access', token=data['users'][1], expected=404)
    forged = paths[0].replace('signature=', 'signature=0')
    status, _ = target.raw(forged)
    check('草稿/他人私图拒绝发链且伪造签名拒绝', status == 403)
    cfg = bundle.read_json(connection['configFiles']['runtime.json'])
    admin = target.api('/admin/auth/login', 'POST', dict(username=cfg['adminUser'], password=cfg['adminPassword']))['token']
    for order in data['orders']:
        detail = target.api('/admin/orders/' + order['orderNo'] + '?revealPhone=true', token=admin)
        check('管理员授权详情解密一致 ' + order['orderNo'], detail['contactPhone'] == order['phone'])
    target.api('/admin/auth/logout', 'POST', token=admin)
    target.stop_backend()


def main():
    global MAIN_BEFORE
    PRIVATE.mkdir(parents=True); RUNTIME.mkdir(parents=True)
    MAIN_BEFORE = main_state()
    source, target = Instance('source', 18091), Instance('restore', 18093)
    source.initialize(); target.initialize()
    REPORT['environment'] = dict(source=source.db.identity(), restored=target.db.identity(), mysqldSha256=bundle.sha(MYSQL / 'bin/mysqld.exe'), mysqldumpSha256=bundle.sha(MYSQL / 'bin/mysqldump.exe'), mysqlClientSha256=bundle.sha(MYSQL / 'bin/mysql.exe'), transport='loopback HTTP; separate MySQL processes/data directories on one Windows host')
    cfg = configure(source)
    source.db.sql('CREATE DATABASE t39_source CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', False)
    source.start(source.profile)
    data = fixture(source, cfg)
    REPORT['sourceBusiness'] = business(source.db, '源库')
    rejected('源应用运行时拒绝备份', lambda: bundle.backup(source.profile, PRIVATE / 'running-backup'), 'APPLICATION_RUNNING', lambda: not (PRIVATE / 'running-backup').exists())
    source.stop_backend()
    print(json.dumps(dict(phase='backup', report=OUTPUT.name), ensure_ascii=False), flush=True)
    good = ROOT / '.local/backup' / ('t39-' + STAMP)
    result = bundle.backup(source.profile, good)
    manifest = bundle.verify(good)
    check('停止写入后同批备份27表、四配置、四媒体与六联系人', result == dict(complete=True, tables=27, contacts=6, mediaFiles=4))
    REPORT['backup'] = dict(privatePath=str(good.relative_to(ROOT)), manifestSha256=bundle.sha(good / 'manifest.json'), **result)
    for name, omitted in [('缺订单key', 'order-keys.json'), ('缺媒体', next(iter(bundle.tree(good / 'media'))))]:
        bad = clone(good, 'missing-' + uuid.uuid4().hex[:5], omitted)
        rejected(name + '不能通过校验', lambda bad=bad: bundle.verify(bad), 'FILESET_MISMATCH')
    bad = clone(good, 'corrupt-sql')
    with (bad / 'database.sql').open('ab') as stream:
        stream.write(b'\nCORRUPTED;\n')
    rejected('SQL损坏不能通过校验', lambda: bundle.verify(bad), 'FILESET_MISMATCH')
    bad_key = clone(good, 'wrong-key')
    (bad_key / 'config-original/order-keys.json').write_text(json.dumps(dict(version='v1', phoneKey=base64.b64encode(secrets.token_bytes(32)).decode())), encoding='utf-8')
    refresh_manifest(bad_key)  # Preserve original AEAD probe; test more than a hash mismatch.
    rejected('有效长度错误key即使更新文件摘要也被AEAD探针拒绝', lambda: bundle.verify(bad_key), 'CONTACT_DECRYPT_FAILED')
    rejected('恢复拒绝正式3307且不连接或创建目录', lambda: bundle.restore(good, {**target.profile, 'dbPort': 3307}, PRIVATE / 'protected-restore'), 'PROTECTED_PORT', lambda: not (PRIVATE / 'protected-restore').exists())
    rejected('恢复目录拒绝源媒体树内写入', lambda: bundle.restore(good, target.profile, Path(source.profile['mediaDir']) / 'must-not-create'), 'PATH_OVERLAP', lambda: not (Path(source.profile['mediaDir']) / 'must-not-create').exists())
    broken = clone(good, 'invalid-import')
    with (broken / 'database.sql').open('ab') as stream:
        stream.write(b'\nT39_INVALID_SQL;\n')
    refresh_manifest(broken)
    bad_profile = {**target.profile, 'schema': 't39_failed_import'}
    bad_destination = PRIVATE / 'failed-import-target'
    rejected('有效文件摘要但SQL导入失败留下阶段与失败状态', lambda: bundle.restore(broken, bad_profile, bad_destination), 'IMPORT_FAILED', lambda: bundle.read_json(bad_destination / 'restore-status.json') == dict(status='FAILED', stage='IMPORT', sourceManifestSha256=bundle.sha(broken / 'manifest.json'), targetSchema='t39_failed_import', targetPort=target.profile['dbPort'], reasonCode='IMPORT_FAILED'))
    print(json.dumps(dict(phase='restore', report=OUTPUT.name), ensure_ascii=False), flush=True)
    destination = PRIVATE / 'restored'
    status = bundle.restore(good, target.profile, destination)
    check('恢复应用启动前全部27表行数/规范摘要/DDL与原备份一致', status['status'] == 'VERIFIED' and target.db.fingerprint() == manifest['tables'])
    REPORT['tableVerification'] = dict(algorithm=manifest['fingerprintAlgorithm'], tables=manifest['tables'], equivalentDdlPresentationDifferences=status['equivalentDdlPresentationDifferences'])
    REPORT['restoredBusiness'] = business(target.db, '恢复库')
    check('源/恢复用户数、订单金额、状态与逐夜明细全部一致', REPORT['sourceBusiness'] == REPORT['restoredBusiness'])
    original_target = target.db.fingerprint()
    rejected('已有非空目标schema拒绝覆盖', lambda: bundle.restore(good, target.profile, PRIVATE / 'duplicate-restore'), 'SCHEMA_EXISTS', lambda: target.db.fingerprint() == original_target and not (PRIVATE / 'duplicate-restore').exists())
    check('恢复应用启动前源库仍与原备份一致', source.db.fingerprint() == manifest['tables'])
    source.shutdown()
    frozen_source_files = bundle.tree(source.data)
    with socket.socket() as probe:
        probe.settimeout(1)
        check('源应用及源MySQL完全关闭，恢复API不可能依赖源实例', probe.connect_ex(('127.0.0.1', source.profile['dbPort'])) != 0)
    connection = bundle.read_json(destination / 'recovery-connection.json')
    target.start(connection, wrong_key=True)
    result = target.api('/me/orders/' + data['orders'][0]['orderNo'], token=data['users'][data['orders'][0]['owner']], expected=500)
    check('恢复应用错key真实详情失败且响应不泄露联系人', result['code'] != 'OK' and data['orders'][0]['phone'] not in json.dumps(result))
    target.stop_backend()
    restored_api(target, connection, data)
    check('恢复验收期间已关闭源库物理文件、源媒体与原四配置未变', frozen_source_files == bundle.tree(source.data) and bundle.tree(Path(source.profile['mediaDir'])) == bundle.tree(destination / 'media') and all(bundle.sha(source.profile['configFiles'][name]) == bundle.sha(destination / 'config-original' / name) for name in bundle.CONFIGS))
    REPORT.update(complete=True, scopeAccepted='NFR06/TC43 local non-empty bundle recovery only', targetDeploymentAccepted=False, limitations=['两实例在同一Windows主机/MySQL26.7运行，不等同异机或MySQL8.4恢复认证', '源应用已停止且无其他SQL/DDL写者；不声称在线媒体与数据库一致快照', '合成身份与演示订单不等同微信真实登录或真实支付', '域名、HTTPS及Android/iOS仍随对应任务待验'])


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        REPORT.update(complete=False, failure=dict(reasonCode=bundle.reason(error), stage=getattr(error, 'stage', 'DRIVER'), message=str(error)[:180]))
    finally:
        cleanup = []
        for instance in reversed(INSTANCES):
            try:
                instance.shutdown()
                cleanup.append(dict(instance=instance.label, stopped=True))
            except Exception:
                cleanup.append(dict(instance=instance.label, stopped=False))
        REPORT['ownedProcessesStopped'] = all(item['stopped'] for item in cleanup)
        REPORT['cleanup'] = cleanup
        if MAIN_BEFORE is not None:
            try:
                check('成功/失败路径正式主库27表、四配置与媒体摘要不变', MAIN_BEFORE == main_state(), dict(tables=len(MAIN_BEFORE['tables']), configs=4, mediaFiles=len(MAIN_BEFORE['media'])))
            except Exception:
                REPORT['complete'] = False
        if not REPORT['ownedProcessesStopped']:
            REPORT['complete'] = False
        save()
        print(json.dumps(dict(complete=REPORT.get('complete', False), checks=len(REPORT['checks']), passed=sum(item['passed'] for item in REPORT['checks']), failure=REPORT.get('failure'), report=OUTPUT.name), ensure_ascii=False), flush=True)
    raise SystemExit(0 if REPORT.get('complete') else 1)

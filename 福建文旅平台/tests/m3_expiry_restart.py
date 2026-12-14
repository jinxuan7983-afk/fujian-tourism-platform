"""酒店多晚订单真实进程中断、重启和定时释放；复用M2隔离进程辅助函数。"""
import base64
import datetime as dt
import hashlib
import json
import os
import secrets
import socket
import subprocess
import time
import uuid
import m2_expiry_restart as h

h.SCHEMA = 'm3_recovery_' + h.IDENTIFIER
h.DBUSER = 'm3r_' + h.IDENTIFIER
h.REPORT['scope'] = 'M3 multi-night hotel recovery; fresh isolated schema and owned child processes'


def run():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', h.PORT))
    h.sql(f'CREATE DATABASE `{h.SCHEMA}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;', True, False)
    h.created_schema = True
    h.sql(f"CREATE USER '{h.DBUSER}'@'127.0.0.1' IDENTIFIED BY '{h.DBPASS}'; GRANT ALL ON `{h.SCHEMA}`.* TO '{h.DBUSER}'@'127.0.0.1';", True, False)
    h.created_user = True
    env = os.environ.copy()
    env.update(DB_URL=f'jdbc:mysql://127.0.0.1:{h.CONFIG["dbPort"]}/{h.SCHEMA}?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8',
               DB_USER=h.DBUSER, DB_PASSWORD=h.DBPASS, SERVER_PORT=str(h.PORT), SERVER_ADDRESS='127.0.0.1',
               MEDIA_SECRET=secrets.token_hex(32), MEDIA_DIR=str(h.ROOT / f'.local/m3-recovery-{h.IDENTIFIER}/media'),
               BOOTSTRAP_ADMIN='m3_recovery_admin', BOOTSTRAP_PASSWORD=h.ADMINPASS,
               DEMO_PAYMENT_ENABLED='true', MEDIA_CLEANUP_ENABLED='false', ORDER_PHONE_KEY=base64.b64encode(secrets.token_bytes(32)).decode())
    first = h.start('m3-before-interruption', False, env)
    h.check('空隔离库由运行JAR真实执行V1至V7迁移', h.sql('SELECT COUNT(*) FROM flyway_schema_history WHERE success=1;') == '7')
    admin = h.api('POST', '/admin/auth/login', dict(username='m3_recovery_admin', password=h.ADMINPASS))['token']
    h.sql("""INSERT INTO file_asset(owner_type,owner_admin_id,purpose,storage_key,original_name,mime_type,size_bytes,sha256,status,created_at,updated_at)
        SELECT 'ADMIN',id,'RESOURCE_IMAGE','m3-isolated.png','fixture.png','image/png',1,REPEAT('0',64),'ACTIVE',NOW(),NOW() FROM admin_user LIMIT 1;
        INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES ('m3_isolated_identity','M3恢复虚构身份',NOW(),NOW());""")
    token = secrets.token_urlsafe(32)
    h.sql(f"INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES ('{hashlib.sha256(token.encode()).hexdigest()}','USER',1,DATE_ADD(NOW(),INTERVAL 1 DAY),NOW(),NOW());")
    hotel = h.api('POST', '/admin/hotels', dict(name='M3隔离恢复虚构客栈', city='福州', address='隔离测试虚构地址', latitude=26, longitude=119,
                    description='隔离测试，不提供住宿', coverAssetId='1', galleryAssetIds=[]), admin, 201)
    h.api('PATCH', '/admin/hotels/' + hotel['id'] + '/status', dict(status='PUBLISHED', version=hotel['version']), admin)
    room = h.api('POST', '/admin/room-types', dict(hotelId=hotel['id'], name='恢复虚构房型', bedDescription='测试床型', maxGuests=2, facilities='测试设施', status='ENABLED'), admin, 201)
    day = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date() + dt.timedelta(days=2)
    date = lambda n: (day + dt.timedelta(days=n)).isoformat()
    h.api('PUT', '/admin/room-types/' + room['id'] + '/calendar', dict(days=[dict(date=date(i), priceCents=1000 + i * 100, totalCount=4, saleStatus='OPEN') for i in range(6)]), admin)
    orders = [h.api('POST', '/orders', dict(clientRequestId=str(uuid.uuid4()), orderType='HOTEL', roomTypeId=room['id'], checkIn=date(i), checkOut=date(i+3),
                 quantity=2, contactName='M3恢复虚构联系人', contactPhone='13800001234', expectedAmountCents=sum(1000+n*100 for n in range(i,i+3))*2), token, 201) for i in [0,3]]
    numbers = [o['orderNo'] for o in orders]
    h.check('两笔真实HTTP订单各三晚两间，共六条库存和12间占用', h.sql('SELECT SUM(held_count) FROM room_inventory;') == '12' and h.sql("SELECT COUNT(*) FROM order_inventory WHERE state='HELD';") == '6')
    # 仅推进隔离夹具的过期字段，应用真实BusinessClock和@Scheduled保持不变。
    h.sql('UPDATE booking_order SET expires_at=DATE_SUB(NOW(),INTERVAL 1 SECOND);')
    h.stop_owned(first)
    h.check('进程中断后六晚HELD仍持久保存', h.sql("SELECT COUNT(*) FROM order_inventory WHERE state='HELD';") == '6')
    # 锁住第一单的中间一晚，验证前一晚更新也回滚；第二单不受影响。
    h.lock = subprocess.Popen(h.mysql_command() + ['-e', 'START TRANSACTION; SELECT id FROM room_inventory WHERE id=2 FOR UPDATE; SELECT SLEEP(45); COMMIT;'],
        env=h.db_env(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding='utf-8', creationflags=subprocess.CREATE_NO_WINDOW)
    h.check('真实连接持有第一单中间一晚库存锁', h.lock.stdout.readline().strip() == '2')
    second = h.start('m3-after-restart', True, env)
    h.check('后端实际更换进程并连接原隔离库', second.pid != first.pid and first.poll() is not None)
    h.wait_for('第一单中间夜锁冲突时，扫描继续过期第二笔三晚订单', lambda: h.sql(f"SELECT status FROM booking_order WHERE order_no='{numbers[1]}';") == 'EXPIRED')
    h.check('故障单三晚保持原子HELD，没有提前释放第一夜', h.sql(f"SELECT status FROM booking_order WHERE order_no='{numbers[0]}';") == 'PENDING_PAYMENT'
            and h.sql('SELECT GROUP_CONCAT(held_count ORDER BY id) FROM room_inventory WHERE id<=3;') == '2,2,2')
    h.stop_owned(h.lock)
    h.wait_for('释放中间夜锁后实际下一轮扫描恢复第一单', lambda: h.sql("SELECT COUNT(*) FROM booking_order WHERE status='EXPIRED';") == '2')
    time.sleep(1.6)
    h.check('六晚全部释放一次且过期事件各一条SYSTEM来源', h.sql('SELECT SUM(held_count)+SUM(sold_count) FROM room_inventory;') == '0'
            and h.sql("SELECT COUNT(*) FROM order_inventory WHERE state='RELEASED';") == '6'
            and h.sql("SELECT COUNT(*) FROM order_event WHERE action='EXPIRE' AND actor_type='SYSTEM';") == '2'
            and h.sql('SELECT COUNT(*) FROM order_event;') == '4')
    final = h.api('GET', '/admin/orders/' + numbers[0] + '?revealPhone=true', token=admin)
    h.check('重启后多晚价格快照与加密联系人可授权恢复', final['amountCents'] == 6600 and len(final['inventoryLines']) == 3 and final['contactPhone'] == '13800001234')
    h.REPORT['complete'] = True


if __name__ == '__main__':
    try:
        run()
    except Exception as error:
        h.REPORT['failure'] = str(error)[:300]
    finally:
        h.stop_owned(h.lock)
        for child in reversed(h.processes):
            h.stop_owned(child)
        for stream in h.streams:
            stream.close()
        if h.created_schema:
            h.sql(f'DROP DATABASE `{h.SCHEMA}`;', True, False)
        if h.created_user:
            h.sql(f"DROP USER '{h.DBUSER}'@'127.0.0.1';", True, False)
        h.REPORT['cleanup'] = dict(ownedProcessesStopped=all(p.poll() is not None for p in h.processes), isolatedSchemaRemoved=h.created_schema, temporaryDbUserRemoved=h.created_user)
        name = f'M3_多晚定时过期与进程重启_{h.STAMP}.json'
        (h.ROOT / '验收记录' / name).write_text(json.dumps(h.REPORT, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps(dict(checks=len(h.REPORT['checks']), passed=sum(c['pass'] for c in h.REPORT['checks']), failure=h.REPORT.get('failure'), report=name), ensure_ascii=False))
    raise SystemExit(0 if h.REPORT.get('complete') else 1)

"""当前运行版本、真实HTTP权限和数据库不变量复核；报告不保存会话、手机号或密钥。"""
import datetime as dt
import hashlib
import json
from pathlib import Path
import urllib.request
import zipfile
from password_smoke import CONFIG, ROOT, request, sql

checks = []


def check(name, passed, details=None):
    item = {'name': name, 'pass': bool(passed)}
    if details is not None:
        item['details'] = details
    checks.append(item)
    if not passed:
        raise AssertionError(name)


def api(method, route, body=None, token=None, expected=200):
    status, result = request(method, route, body, token)
    if status != expected:
        raise AssertionError(f'{method} {route.split("?")[0]}: {status} {result.get("code")}')
    return result


def run():
    with urllib.request.urlopen('http://127.0.0.1:8081/actuator/health', timeout=5) as response:
        check('当前8081后端及数据库健康', json.loads(response.read())['status'] == 'UP')
    fixture = json.loads((ROOT / '.local/m2-fixture.json').read_text(encoding='utf-8'))
    admin = api('POST', '/admin/auth/login', {'username': CONFIG['adminUser'], 'password': CONFIG['adminPassword']})['data']['token']
    try:
        today = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()
        product = fixture['products'][0]['id']
        public = api('GET', f'/spots/{fixture["spotId"]}/tickets')
        check('运行中U17公开读取两种票种与统一响应', len(public['data']) == 2 and public['serverTime'].endswith('+08:00') and bool(public['requestId']) and public['errorDetails'] is None)
        calendar = api('GET', f'/tickets/{product}/calendar?startDate={today}&endDate={today + dt.timedelta(days=89)}')['data']
        check('运行中U18返回90个日期及可订标记', len(calendar) == 90 and all('bookable' in d for d in calendar))
        check('私有查询先认证、角色隔离及无效会话拒绝', api('GET', '/me/orders?page=bad', expected=401)['code'] == 'UNAUTHENTICATED'
              and api('GET', '/me/orders', token=admin, expected=403)['code'] == 'FORBIDDEN'
              and api('GET', '/admin/orders', token=fixture['session']['token'], expected=403)['code'] == 'FORBIDDEN'
              and api('GET', f'/spots/{fixture["spotId"]}/tickets', token='invalid', expected=401)['code'] == 'UNAUTHENTICATED')
        first = api('GET', '/me/orders?size=10', token=fixture['session']['token'])['data']
        second = api('GET', '/me/orders?size=10&page=2', token=fixture['session']['token'])['data']
        numbers = [r['orderNo'] for r in first['items'] + second['items']]
        check('运行中本人订单两页完整且无重复', len(first['items']) == 10 and len(numbers) == first['total'] and len(set(numbers)) == len(numbers), {'total': first['total'], 'pages': 2})
        filtered = api('GET', '/me/orders?status=CANCELLED&type=TICKET', token=fixture['session']['token'])['data']
        check('本人订单状态与类型过滤且列表脱敏', bool(filtered['items']) and all(r['status'] == 'CANCELLED' and r['orderType'] == 'TICKET' and 'contactPhone' not in r and 'productSnapshot' not in r and r['contactPhoneMasked'] == '*******1234' for r in filtered['items']))
        desktop_number = sql("SELECT order_no FROM booking_order WHERE contact_name='M2桌面验收' ORDER BY id DESC LIMIT 1;")
        detail = api('GET', '/admin/orders/' + desktop_number + '?revealPhone=true', token=admin)['data']
        check('桌面原生流程实单状态金额与三事件一致', detail['status'] == 'CANCELLED' and detail['quantity'] == 2 and detail['amountCents'] == 2600
              and detail['inventoryLines'][0]['state'] == 'RELEASED' and [e['action'] for e in detail['events']] == ['CREATE', 'DEMO_PAY', 'CANCEL'])
        # 桌面重测使用同一专用身份时，跨用户检查必须使用另一个真实数据库测试身份。
        other_file = ROOT / '.local/m2-other-fixture.json'
        other = json.loads(other_file.read_text(encoding='utf-8')) if other_file.exists() else fixture
        check('详情解密成功而跨用户同订单统一404', detail['contactPhone'] == '13800001234'
              and api('GET', '/me/orders/' + desktop_number, token=other['session']['token'], expected=404)['code'] == 'NOT_FOUND')
        check('运行包不存在任意修改订单金额与状态的接口', api('PUT', '/admin/orders/' + desktop_number, {'amountCents': 1, 'status': 'COMPLETED'}, admin, 404)['code'] == 'NOT_FOUND')
        listing = api('GET', '/admin/orders?size=50', token=admin)['data']['items']
        check('后台列表不返回完整手机号、密文或微信标识', all(not ({'contactPhone', 'contact_phone_cipher', 'openid', 'session_key'} & set(row)) for row in listing))
        invariants = {
            'stockCountsEqualHeldAndSoldLines': "SELECT COUNT(*) FROM ticket_inventory s WHERE s.held_count<>(SELECT COALESCE(SUM(i.quantity),0) FROM order_inventory i WHERE i.ticket_inventory_id=s.id AND i.state='HELD') OR s.sold_count<>(SELECT COALESCE(SUM(i.quantity),0) FROM order_inventory i WHERE i.ticket_inventory_id=s.id AND i.state='SOLD')",
            'amountEqualsLineSum': 'SELECT COUNT(*) FROM booking_order o WHERE o.amount_cents<>(SELECT COALESCE(SUM(i.unit_price_cents*i.quantity),0) FROM order_inventory i WHERE i.order_id=o.id)',
            'statusMatchesInventoryState': "SELECT COUNT(*) FROM order_inventory i JOIN booking_order o ON o.id=i.order_id WHERE i.state<>CASE WHEN o.status='PENDING_PAYMENT' THEN 'HELD' WHEN o.status IN ('CONFIRMED','COMPLETED') THEN 'SOLD' ELSE 'RELEASED' END",
            'currentStatusHasSingleEvent': 'SELECT COUNT(*) FROM booking_order o WHERE (SELECT COUNT(*) FROM order_event e WHERE e.order_id=o.id AND e.to_status=o.status)<>1',
            'exactlyOneTicketLinePerOrder': "SELECT COUNT(*) FROM booking_order o WHERE o.order_type='TICKET' AND ((SELECT COUNT(*) FROM order_inventory i WHERE i.order_id=o.id)<>1 OR (SELECT SUM(i.quantity) FROM order_inventory i WHERE i.order_id=o.id)<>o.quantity)",
            'noNegativeOrOversoldStock': 'SELECT COUNT(*) FROM ticket_inventory WHERE total_count<held_count+sold_count OR total_count>1000000',
        }
        invariant_values = {name: int(sql(statement + ';')) for name, statement in invariants.items()}
        check('全库六项订单和库存不变量均无违例', all(n == 0 for n in invariant_values.values()), invariant_values)
        check('V1至V6已应用且M2新增五张表齐全', sql('SELECT COUNT(*) FROM flyway_schema_history WHERE success=1;') == '6'
              and sql("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('ticket_product','ticket_inventory','booking_order','order_inventory','order_event');") == '5')
        jar = ROOT / 'backend/target/tourism-0.1.0.jar'
        with zipfile.ZipFile(jar) as archive:
            classes = list((ROOT / 'backend/target/classes').rglob('*.class'))
            check('最终JAR包含与本次编译相同的全部业务class', all(archive.read('BOOT-INF/classes/' + p.relative_to(ROOT / 'backend/target/classes').as_posix()) == p.read_bytes() for p in classes), {'classCount': len(classes), 'jarSha256': hashlib.sha256(jar.read_bytes()).hexdigest()})
        check('运行JAR晚于全部后端源码及配置', jar.stat().st_mtime >= max(p.stat().st_mtime for p in (ROOT / 'backend/src/main').rglob('*') if p.is_file()))
        return desktop_number
    finally:
        api('POST', '/admin/auth/logout', token=admin)


if __name__ == '__main__':
    report = {'at': dt.datetime.now(dt.timezone.utc).isoformat(), 'method': 'real HTTP / current project MySQL / packaged class comparison', 'checks': checks}
    try:
        report['desktopOrderNo'] = run()
        report['complete'] = True
    except Exception as error:
        report['failure'] = str(error)[:300]
    name = 'M2_运行版本与数据库审计_' + dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '.json'
    (ROOT / '验收记录' / name).write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'checks': len(checks), 'passed': sum(c['pass'] for c in checks), 'failure': report.get('failure'), 'report': name}, ensure_ascii=False))
    raise SystemExit(0 if report.get('complete') else 1)

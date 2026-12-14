"""本机M3最终版本、跨用户隔离、逐晚库存与前序门票回归审计；公开报告不含秘密。"""
import datetime as dt
import hashlib
import json
import urllib.request
import zipfile
from password_smoke import ROOT, CONFIG, request, sql

checks = []


def check(name, passed, detail=None):
    checks.append(dict(name=name, passed=bool(passed), **({'detail': detail} if detail is not None else {})))
    if not passed:
        raise AssertionError(name)


def api(method, route, body=None, token=None, expected=200):
    status, result = request(method, route, body, token)
    check(method + ' ' + route.split('?')[0], status == expected, dict(status=status, code=result['code'], requestId=result.get('requestId')))
    return result['data']


def run():
    with urllib.request.urlopen('http://127.0.0.1:8081/actuator/health', timeout=5) as r:
        check('当前本机8081后端和数据库健康', json.loads(r.read())['status'] == 'UP')
    fixture = json.loads((ROOT / '.local/m3-fixture.json').read_text(encoding='utf-8'))
    old = json.loads((ROOT / '.local/m2-fixture.json').read_text(encoding='utf-8'))
    admin = api('POST', '/admin/auth/login', dict(username=CONFIG['adminUser'], password=CONFIG['adminPassword']))['token']
    try:
        number = sql("SELECT order_no FROM booking_order WHERE contact_name='M3桌面验收' ORDER BY id DESC LIMIT 1;")
        detail = api('GET', '/admin/orders/' + number, token=admin)
        check('桌面实单三晚两间742元，三行释放且事件连续', detail['orderType'] == 'HOTEL' and detail['status'] == 'CANCELLED' and detail['amountCents'] == 74200
              and detail['quantity'] == 2 and len(detail['inventoryLines']) == 3 and all(x['state'] == 'RELEASED' and x['quantity'] == 2 for x in detail['inventoryLines'])
              and [e['action'] for e in detail['events']] == ['CREATE','DEMO_PAY','CANCEL'], dict(orderNo=number, amountCents=74200, lineCount=3))
        own = api('GET', '/me/orders/' + number, token=fixture['session']['token'])
        check('本机独立密钥可解密专用联系人', own['contactPhone'] == '13800001234')
        api('GET', '/me/orders/' + number, token=old['session']['token'], expected=404)
        api('PUT', '/admin/orders/' + number, dict(amountCents=1,status='COMPLETED'), admin, 404)
        complete = api('GET', '/admin/orders/' + fixture['adminDueOrder'], token=admin)
        check('后台历史夹具完成留有ADMIN来源事件且保持SOLD', complete['status'] == 'COMPLETED' and complete['inventoryLines'][0]['state'] == 'SOLD'
              and complete['events'][-1]['action'] == 'COMPLETE' and complete['events'][-1]['actorType'] == 'ADMIN')
        check('后台完成审计含明确虚构夹具原因', 'M3后台历史离店夹具完成验收' in sql(f"SELECT reason FROM operation_log WHERE target_id='{fixture['adminDueOrder']}' AND action='ORDER_COMPLETE';"))
        listing = api('GET', '/me/orders?type=HOTEL&size=50', token=fixture['session']['token'])
        check('HOTEL过滤列表含晚数间数且手机号脱敏', all(r['orderType']=='HOTEL' and r['nightCount'] >= 1 and r['contactPhoneMasked']=='*******1234'
              and not {'contactPhone','productSnapshot','contact_phone_cipher','openid'} & set(r) for r in listing['items']))
        check('前序M2门票仍可公开读取', len(api('GET', '/spots/' + old['spotId'] + '/tickets')) == 2)
        old_no = sql("SELECT order_no FROM booking_order WHERE contact_name='M2桌面验收' ORDER BY id DESC LIMIT 1;")
        prior = api('GET', '/admin/orders/' + old_no + '?revealPhone=true', token=admin)
        check('旧M2订单金额和独立加密密钥未丢失', prior['amountCents'] == 2600 and prior['status']=='CANCELLED' and prior['contactPhone']=='13800001234')
        invariants = {
          'ticketCountersEqualLines': "SELECT COUNT(*) FROM ticket_inventory s WHERE s.held_count<>(SELECT COALESCE(SUM(i.quantity),0) FROM order_inventory i WHERE i.ticket_inventory_id=s.id AND i.state='HELD') OR s.sold_count<>(SELECT COALESCE(SUM(i.quantity),0) FROM order_inventory i WHERE i.ticket_inventory_id=s.id AND i.state='SOLD')",
          'roomCountersEqualLines': "SELECT COUNT(*) FROM room_inventory s WHERE s.held_count<>(SELECT COALESCE(SUM(i.quantity),0) FROM order_inventory i WHERE i.room_inventory_id=s.id AND i.state='HELD') OR s.sold_count<>(SELECT COALESCE(SUM(i.quantity),0) FROM order_inventory i WHERE i.room_inventory_id=s.id AND i.state='SOLD')",
          'amountEqualsAllNightLines': 'SELECT COUNT(*) FROM booking_order o WHERE o.amount_cents<>(SELECT COALESCE(SUM(i.unit_price_cents*i.quantity),0) FROM order_inventory i WHERE i.order_id=o.id)',
          'lineStateMatchesOrder': "SELECT COUNT(*) FROM order_inventory i JOIN booking_order o ON o.id=i.order_id WHERE i.state<>CASE WHEN o.status='PENDING_PAYMENT' THEN 'HELD' WHEN o.status IN ('CONFIRMED','COMPLETED') THEN 'SOLD' ELSE 'RELEASED' END",
          'exactTicketSingleLine': "SELECT COUNT(*) FROM booking_order o WHERE o.order_type='TICKET' AND ((SELECT COUNT(*) FROM order_inventory i WHERE i.order_id=o.id)<>1 OR (SELECT SUM(i.quantity) FROM order_inventory i WHERE i.order_id=o.id)<>o.quantity)",
          'hotelNightLineCount': "SELECT COUNT(*) FROM booking_order o WHERE o.order_type='HOTEL' AND ((SELECT COUNT(*) FROM order_inventory i WHERE i.order_id=o.id)<>DATEDIFF(o.check_out,o.check_in) OR (SELECT COUNT(DISTINCT i.inventory_date) FROM order_inventory i WHERE i.order_id=o.id)<>DATEDIFF(o.check_out,o.check_in))",
          'hotelEachDateAndRoomCorrect': "SELECT COUNT(*) FROM order_inventory i JOIN booking_order o ON o.id=i.order_id LEFT JOIN room_inventory s ON s.id=i.room_inventory_id WHERE o.order_type='HOTEL' AND (s.id IS NULL OR s.room_type_id<>o.room_type_id OR i.ticket_inventory_id IS NOT NULL OR i.inventory_date<>s.stay_date OR i.inventory_date<o.check_in OR i.inventory_date>=o.check_out OR i.quantity<>o.quantity)",
          'singleCurrentStatusEvent': 'SELECT COUNT(*) FROM booking_order o WHERE (SELECT COUNT(*) FROM order_event e WHERE e.order_id=o.id AND e.to_status=o.status)<>1',
          'roomNoOversell': 'SELECT COUNT(*) FROM room_inventory WHERE total_count<held_count+sold_count OR held_count<0 OR sold_count<0',
          'ticketNoOversell': 'SELECT COUNT(*) FROM ticket_inventory WHERE total_count<held_count+sold_count OR held_count<0 OR sold_count<0'
        }
        values = {name:int(sql(q+';')) for name,q in invariants.items()}
        check('全库十项门票酒店订单与库存不变量零违例', all(n==0 for n in values.values()), values)
        check('V1至V7均成功且三张酒店业务表齐全', sql('SELECT COUNT(*) FROM flyway_schema_history WHERE success=1;')=='7'
              and sql("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('hotel','room_type','room_inventory');")=='3')
        jar = ROOT / 'backend/target/tourism-0.1.0.jar'
        with zipfile.ZipFile(jar) as z:
            classes=list((ROOT/'backend/target/classes').rglob('*.class'))
            check('当前JAR与已测编译class逐字节一致', all(z.read('BOOT-INF/classes/'+p.relative_to(ROOT/'backend/target/classes').as_posix())==p.read_bytes() for p in classes), dict(classCount=len(classes),jarSha256=hashlib.sha256(jar.read_bytes()).hexdigest()))
        check('JAR生成时间晚于所有后端源码配置', jar.stat().st_mtime>=max(p.stat().st_mtime for p in (ROOT/'backend/src/main').rglob('*') if p.is_file()))
        return number
    finally:
        api('POST','/admin/auth/logout',token=admin)


if __name__ == '__main__':
    report=dict(at=dt.datetime.now(dt.timezone.utc).isoformat(),method='current packaged localhost service / all-database invariants / actual desktop fixture',checks=checks)
    try:
        report['desktopOrderNo']=run()
        report['complete']=True
    except Exception as error:
        report['failure']=str(error)[:300]
    name='M3_运行包与全库库存审计_'+dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'.json'
    (ROOT/'验收记录'/name).write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(dict(checks=len(checks),passed=sum(c['passed'] for c in checks),failure=report.get('failure'),report=name),ensure_ascii=False))
    raise SystemExit(0 if report.get('complete') else 1)

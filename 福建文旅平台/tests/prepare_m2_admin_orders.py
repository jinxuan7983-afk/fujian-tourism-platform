"""为后台按钮验收建立专用待支付单与到时的历史测试夹具；不修改真实订单。"""
import datetime as dt
import json
import uuid
from prepare_m2_demo import api, OUT
from password_smoke import sql

fixture = json.loads(OUT.read_text(encoding='utf-8'))
token = fixture['session']['token']
product = fixture['products'][0]['id']
date = fixture['date']
price = api('GET', f'/tickets/{product}/calendar?startDate={date}&endDate={date}')[0]['priceCents']
def create(name):
    return api('POST', '/orders', {'clientRequestId': str(uuid.uuid4()), 'orderType': 'TICKET', 'ticketProductId': product, 'useDate': date, 'quantity': 1, 'contactName': name, 'contactPhone': '13800001234', 'expectedAmountCents': price}, token, 201)

pending = create('后台取消验收虚构联系人')
due = create('历史完成验收虚构联系人')
api('POST', '/me/orders/' + due['orderNo'] + '/demo-pay', None, token)
yesterday = (dt.date.today() - dt.timedelta(days=1)).isoformat()
number = due['orderNo']
# 仅变换本脚本刚建立的专用夹具。过去日期配额为测试数据，事件保留真实创建与模拟确认来源。
sql(f"""START TRANSACTION;
SELECT id INTO @m2_order_id FROM booking_order WHERE order_no='{number}' AND user_id={fixture['userId']} FOR UPDATE;
SELECT ticket_inventory_id INTO @m2_old_inventory FROM order_inventory WHERE order_id=@m2_order_id FOR UPDATE;
UPDATE ticket_inventory SET sold_count=sold_count-1,version=version+1 WHERE id=@m2_old_inventory;
INSERT INTO ticket_inventory(ticket_product_id,use_date,price_cents,total_count,sold_count,sale_status,created_at,updated_at)
VALUES ({product},'{yesterday}',{price},100,1,'CLOSED',NOW(),NOW())
ON DUPLICATE KEY UPDATE sold_count=sold_count+1,version=version+1;
SELECT id INTO @m2_past_inventory FROM ticket_inventory WHERE ticket_product_id={product} AND use_date='{yesterday}';
UPDATE order_inventory SET ticket_inventory_id=@m2_past_inventory,inventory_date='{yesterday}',version=version+1 WHERE order_id=@m2_order_id;
UPDATE booking_order SET use_date='{yesterday}',cancel_deadline='{yesterday} 00:00:00',version=version+1,
product_snapshot=JSON_SET(product_snapshot,'$.productName','历史时点完成验收夹具（非真实门票）') WHERE id=@m2_order_id;
COMMIT;""")
fixture['adminPendingOrder'] = pending['orderNo']
fixture['adminDueOrder'] = due['orderNo']
OUT.write_text(json.dumps(fixture, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({'pendingOrder': pending['orderNo'], 'dueOrder': due['orderNo'], 'scope': '专用本机测试夹具；历史时点通过SQL构造，按钮操作仍走真实API'}, ensure_ascii=False))

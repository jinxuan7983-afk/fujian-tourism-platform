"""只读复算T40本轮UI形成的业务结果；不创建/修改订单或用户。"""
import datetime as dt
import hashlib
import json
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t40_demo import material

active=bundle.read_json(demo.BASE/'active.json')
db,fixture,_=material(demo.BASE/active['runId'])
report=dict(at=dt.datetime.now().astimezone().isoformat(),runId=active['runId'],scope='read-only SQL recomputation after actual UI operations; isolated database only',sourceSha256=bundle.sha(__file__),checks=[])

def check(name,sql,expected):
    actual=db.sql(sql)
    report['checks'].append(dict(name=name,passed=actual==expected,actual=actual,expected=expected))

check('两张订单均已取消且总演示额6100分',"SELECT COUNT(*),SUM(status='CANCELLED'),SUM(amount_cents) FROM booking_order",'2\t2\t6100')
check('门票1200分/住宿4900分两晚快照',"SELECT GROUP_CONCAT(CONCAT(order_type,':',amount_cents,':',quantity,':',COALESCE(DATEDIFF(check_out,check_in),0)) ORDER BY order_type SEPARATOR '|') FROM booking_order",'HOTEL:4900:1:2|TICKET:1200:1:0')
check('三条库存明细均释放且逐单金额一致',"SELECT COUNT(*),SUM(state='RELEASED'),SUM(quantity*unit_price_cents) FROM order_inventory",'3\t3\t6100')
check('两类全部日历无残留占用和已售',"SELECT (SELECT SUM(held_count)+SUM(sold_count) FROM ticket_inventory),(SELECT SUM(held_count)+SUM(sold_count) FROM room_inventory)",'0\t0')
check('五条事件含后台取消及用户取消',"SELECT COUNT(*),SUM(action='CREATE'),SUM(action='DEMO_PAY'),SUM(action='CANCEL' AND actor_type='USER'),SUM(action='CANCEL' AND actor_type='ADMIN') FROM order_event",'5\t2\t1\t1\t1')
check('曾确认1200分/当前有效0分与看板一致',"SELECT SUM(CASE WHEN confirmed_at IS NOT NULL THEN amount_cents ELSE 0 END),SUM(CASE WHEN status IN ('CONFIRMED','COMPLETED') THEN amount_cents ELSE 0 END) FROM booking_order",'1200\t0')
check('游客A新游记发布v3而游客B预置稿待审v2',"SELECT GROUP_CONCAT(CONCAT(user_id,':',status,':',version) ORDER BY user_id SEPARATOR '|') FROM travel_note",'1:PUBLISHED:3|2:PENDING:2')
check('审核与后台取消写入管理审计',"SELECT SUM(action='NOTE_REVIEW'),SUM(action='ORDER_CANCEL') FROM operation_log",'1\t1')
output=ROOT/'验收记录'/('T40_界面业务SQL复算_'+active['runId']+'.json')
output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(dict(report=output.name,passed=sum(c['passed'] for c in report['checks']),total=len(report['checks'])),ensure_ascii=False))
if not all(c['passed'] for c in report['checks']):sys.exit(1)

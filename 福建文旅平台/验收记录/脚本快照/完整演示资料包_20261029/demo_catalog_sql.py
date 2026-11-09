"""Read-only business recomputation after UI; explicit owned-session cleanup."""
import datetime as dt
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import backup_bundle as bundle
import demo_environment as demo
from t40_demo import material

state = bundle.read_json(ROOT / '.local/demo-catalog-acceptance-active.json')
bundle.require(bundle.read_json(demo.BASE / 'active.json')['runId'] == state['runId'], '拒绝其他演示轮次')
db, fixture, _ = material(demo.BASE / state['runId'])
bundle.require(bool(fixture.get('catalog')), '必须是本轮完整资料包')
report = dict(at=dt.datetime.now().astimezone().isoformat(), demoRunId=state['runId'],
              scope='SQL aggregates recomputed from actual UI transactions in verified isolated DB; no main writes',
              scriptSha256=bundle.sha(__file__), checks=[])
output = ROOT / '验收记录' / ('演示资料包_实际界面业务SQL_' + state['runId'] + '.json')
bundle.require(not output.exists(), '保留已有验收原件，不覆盖重跑')


def check(name, sql, expected):
    actual = db.sql(sql)
    report['checks'].append(dict(name=name, sql=sql, actual=actual, expected=expected, passed=actual == expected))
    demo.atomic(output, report)
    bundle.require(actual == expected, name)


check('实际两单已取消，总演示金额6000分', "SELECT COUNT(*),SUM(status='CANCELLED'),SUM(amount_cents) FROM booking_order", '2\t2\t6000')
check('门票1200分和住宿4800分两晚快照', "SELECT GROUP_CONCAT(CONCAT(order_type,':',amount_cents,':',quantity,':',COALESCE(DATEDIFF(check_out,check_in),0)) ORDER BY order_type SEPARATOR '|') FROM booking_order", 'HOTEL:4800:1:2|TICKET:1200:1:0')
check('三条库存明细均释放且总价一致', "SELECT COUNT(*),SUM(state='RELEASED'),SUM(quantity*unit_price_cents) FROM order_inventory", '3\t3\t6000')
check('票房日历均无残留占用与已售', 'SELECT (SELECT SUM(held_count)+SUM(sold_count) FROM ticket_inventory),(SELECT SUM(held_count)+SUM(sold_count) FROM room_inventory)', '0\t0')
check('五条事件对应创建两次、支付一次、游客和后台各取消一次', "SELECT COUNT(*),SUM(action='CREATE'),SUM(action='DEMO_PAY'),SUM(action='CANCEL' AND actor_type='USER'),SUM(action='CANCEL' AND actor_type='ADMIN') FROM order_event", '5\t2\t1\t1\t1')
check('曾确认1200分而当前有效金额为零', "SELECT SUM(CASE WHEN confirmed_at IS NOT NULL THEN amount_cents ELSE 0 END),SUM(CASE WHEN status IN ('CONFIRMED','COMPLETED') THEN amount_cents ELSE 0 END) FROM booking_order", '1200\t0')
check('游客A新稿和游客B预置稿均审核发布v3', "SELECT GROUP_CONCAT(CONCAT(user_id,':',status,':',version) ORDER BY user_id SEPARATOR '|') FROM travel_note", '1:PUBLISHED:3|2:PUBLISHED:3')
check('两次审核与一次后台取消均留审计', "SELECT SUM(action='NOTE_REVIEW'),SUM(action='ORDER_CANCEL') FROM operation_log", '2\t1')
check('实际点赞只形成一条关系', 'SELECT COUNT(*) FROM note_like', '1')

# Only fixture B remains unused; A and the final browser exited through the UI.
demo.Demo().api('/auth/logout', 'POST', token=fixture['sessions'][1]['token'])
# Earlier failed browser attempts closed their contexts before UI logout.
# Revoke the remaining test sessions in this already-identified owned DB only.
db.sql('UPDATE auth_session SET expires_at=LEAST(expires_at,NOW()),updated_at=NOW() WHERE expires_at>NOW()')
report['sessionCleanup'] = 'Unused synthetic B normal logout; remaining owned test sessions expired in isolated DB, including failed browser contexts.'
check('收尾后无未撤销且未过期的演示会话', 'SELECT COUNT(*) FROM auth_session WHERE revoked_at IS NULL AND expires_at>NOW()', '0')
report['complete'] = True
demo.atomic(output, report)
print(json.dumps(dict(report=output.name, passed=len(report['checks'])), ensure_ascii=False))

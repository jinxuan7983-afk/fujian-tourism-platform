"""T37 可选验收样本。只供 t37_isolated.py 在启动期间使用。

预订、支付、入住和退款申请均走 HTTP。为在同一天验收管理员核销和办结，
仅将两笔合成订单及各自的库存、事件同步回拨，不改系统时间或服务端业务规则。
"""
import datetime as dt
import hashlib
import json
from pathlib import Path
import re
import uuid


DAY = dt.timedelta(days=1)
CHINA = dt.timezone(dt.timedelta(hours=8))


def require_empty_instance(sql, port, datadir, today):
    path = Path(datadir)
    if (not 1024 <= port <= 65535 or port in (3306, 3307) or path.name != 'data'
            or not re.fullmatch(r't37-\d{8}T\d{6}Z-[a-f0-9]{8}', path.parent.name)):
        raise RuntimeError('拒绝非 T37 临时数据库')
    result = sql('SELECT @@port, @@datadir, DATE(UTC_TIMESTAMP() + INTERVAL 8 HOUR), '
                 '(SELECT COUNT(*) FROM t37_e2e.booking_order);').split('\t')
    if (len(result) != 4 or result[0] != str(port) or Path(result[1]).resolve() != path.resolve()
            or result[2:] != [today.isoformat(), '0']):
        raise RuntimeError('T37 临时实例身份、日期或空订单前提不符')


def seed_links(api, check, fixture, admin, guest):
    spot = fixture['spotId']
    draft = api('/me/notes', 'POST', dict(title='隔离验收·坊巷慢走记',
                content='沿着南后街走进老巷，看看白墙、马鞍墙和老宅。仅用于核对隔离环境的关联推荐。',
                scenicId=spot, imageAssetIds=[]), guest)
    note_id = draft['id']
    pending = api('/me/notes/' + note_id + '/submit', 'POST', dict(version=draft['version']), guest)
    api('/admin/notes/' + note_id + '/review', 'POST', dict(version=pending['version'], decision='APPROVE'), admin)
    name = api('/spots/' + spot)['name']
    for kind, target in [('hotels', fixture['hotelId']), ('articles', fixture['articleId']), ('notes', note_id)]:
        category = '&category=GUIDE' if kind == 'articles' else ''
        query = f'/{kind}?page=1&size=2{category}&scenicId='
        items = api(query + spot)['items']
        card = next((item for item in items if item['id'] == target), None)
        detail = api(f'/{kind}/{target}')
        # 住宿、游记关联字段只在详情中返回。攻略按完整景点名称关联。
        linked = (all(item.get('category') == 'GUIDE' and name in item.get('summary', '')
                      for item in (card or {}, detail)) if kind == 'articles' else detail.get('scenicId') == spot)
        check('关联推荐列表及公开详情可用 ' + kind, card and detail['id'] == target and linked)
        if 'routeFixture' in fixture:
            others = api(query + fixture['routeFixture']['destinationSpotId'])['items']
            check('另一景点不返回本景点推荐 ' + kind, not others)
    return note_id


def shift_sample(sql, number, order):
    ticket = order['orderType'] == 'TICKET'
    if (order['orderType'] not in ('TICKET', 'HOTEL')
            or not re.fullmatch(('T' if ticket else 'H') + r'[a-f0-9]{32}', number)):
        raise RuntimeError('隔离订单标识不符')
    request_id = str(uuid.UUID(order['clientRequestId']))
    inventory, date, state = (('ticket_inventory', 'use_date', 'CONFIRMED') if ticket
                              else ('room_inventory', 'stay_date', 'CHECKED_IN'))
    days = 1 if ticket else 2
    original = dt.date.fromisoformat(order['useDate' if ticket else 'checkIn'])
    target = original - DAY * days
    # 保持订单幂等键与变更后的日期一致，重放同一请求时仍应返回原订单。
    fields = [order['orderType'], order['ticketProductId' if ticket else 'roomTypeId'], target.isoformat()]
    if not ticket:
        fields.append((target + DAY).isoformat())
    fields += [order[k] for k in ('quantity', 'contactName', 'contactPhone', 'expectedAmountCents')]
    digest = hashlib.sha256(json.dumps(fields, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
    dates = ('use_date',) if ticket else ('check_in', 'check_out', 'checked_in_at')
    columns = dates + ('confirmed_at', 'expires_at', 'cancel_deadline', 'created_at', 'updated_at')
    changes = ', '.join(f'{col}={col}-INTERVAL {days} DAY' for col in columns)
    # 限定为本轮合成游客 A、特定请求、单晚或单张、独占一条库存的已支付订单。
    rows = sql(f"""
        USE t37_e2e;
        START TRANSACTION;
        SET @oid=NULL, @sid=NULL;
        SELECT o.id, s.id INTO @oid, @sid FROM booking_order o
          JOIN app_user u ON u.id=o.user_id JOIN order_inventory l ON l.order_id=o.id
          JOIN {inventory} s ON s.id=l.{inventory}_id
         WHERE o.order_no='{number}' AND o.client_request_id='{request_id}' AND o.status='{state}'
           AND u.openid REGEXP '^t37_[0-9]{{8}}T[0-9]{{6}}Z_a$' AND o.quantity=1
           AND (SELECT COUNT(*) FROM order_inventory WHERE order_id=o.id)=1
           AND (SELECT COUNT(*) FROM order_event WHERE order_id=o.id)={2 if ticket else 3}
           AND l.state='SOLD' AND l.inventory_date='{original}' AND s.{date}=l.inventory_date
           AND s.sold_count=1 AND s.held_count=0 AND s.total_count=1 FOR UPDATE;
        UPDATE booking_order SET {changes}, request_hash='{digest}' WHERE id=@oid;
        SELECT ROW_COUNT();
        UPDATE {inventory} SET {date}='{target}', created_at=created_at-INTERVAL {days} DAY,
          updated_at=updated_at-INTERVAL {days} DAY WHERE id=@sid;
        SELECT ROW_COUNT();
        UPDATE order_inventory SET inventory_date='{target}', created_at=created_at-INTERVAL {days} DAY,
          updated_at=updated_at-INTERVAL {days} DAY WHERE order_id=@oid AND {inventory}_id=@sid;
        SELECT ROW_COUNT();
        UPDATE order_event SET created_at=created_at-INTERVAL {days} DAY WHERE order_id=@oid;
        SELECT ROW_COUNT();
        COMMIT;
    """)
    if rows.splitlines() != ['1', '1', '1', '2' if ticket else '3']:
        raise RuntimeError('隔离样本日期调整未命中预期订单、库存、明细或事件')
    adjusted = dict(useDate=target.isoformat()) if ticket else dict(
        checkIn=target.isoformat(), checkOut=(target + DAY).isoformat())
    return {**order, **adjusted}


def seed_workflows(api, sql, check, fixture, admin, port, datadir):
    today = dt.datetime.now(CHINA).date()
    if fixture['date'] != (today + 2 * DAY).isoformat():
        raise RuntimeError('T37 验收准备已跨日，请重新启动')
    require_empty_instance(sql, port, datadir, today)
    guest = fixture['sessions'][0]['token']
    note = seed_links(api, check, fixture, admin, guest)
    tomorrow = today + DAY

    def stock(resource, date, price, count):
        day = dict(date=date.isoformat(), priceCents=price, totalCount=count, saleStatus='OPEN')
        api('/admin/' + resource + '/calendar', 'PUT', dict(days=[day]), admin)

    def paid(**details):
        order = dict(clientRequestId=str(uuid.uuid4()), quantity=1, contactName='隔离游客甲',
                     contactPhone='138' + '0' * 8, **details)
        number = api('/orders', 'POST', order, guest)['orderNo']
        result = api('/me/orders/' + number + '/demo-pay', 'POST', token=guest)
        check('合成订单模拟支付 ' + details['orderType'], result['status'] == 'CONFIRMED')
        return number, order

    ticket = dict(orderType='TICKET', ticketProductId=fixture['ticketId'], expectedAmountCents=1200)
    room = dict(orderType='HOTEL', roomTypeId=fixture['roomId'], expectedAmountCents=2400,
                checkIn=today.isoformat(), checkOut=tomorrow.isoformat())
    stock('tickets/' + fixture['ticketId'], tomorrow, 1200, 1)
    redeem, request = paid(**ticket, useDate=tomorrow.isoformat())
    replay = shift_sample(sql, redeem, request)
    check('校正日期后重试不重复出门票', api('/orders', 'POST', replay, guest)['orderNo'] == redeem)
    resource = 'room-types/' + fixture['roomId']
    stock(resource, today, 2400, 1)
    finish, request = paid(**room)
    api('/me/orders/' + finish + '/check-in', 'POST', token=guest)
    replay = shift_sample(sql, finish, request)
    check('校正日期后重试不重复订房', api('/orders', 'POST', replay, guest)['orderNo'] == finish)
    stock(resource, today, 2400, 5)
    arrival, _ = paid(**room)
    refund, _ = paid(**ticket, useDate=fixture['date'])
    path = '/me/orders/' + refund
    api(path + '/cancel', 'POST', dict(reason='隔离验收取消'), guest)
    api(path + '/request-refund', 'POST', dict(reason='隔离验收申请退款', attempt=0), guest)
    for number, action, label in [(redeem, 'complete', '今日门票核销'), (finish, 'complete', '已过离店日办结'),
                                  (arrival, 'checkIn', '今日入住'), (refund, 'refund', '退款审核')]:
        detail = api('/admin/orders/' + number, token=admin)
        check('隔离样本具备管理员操作条件 ' + label, detail['allowedActions'][action] is True)
    check('合成游客可自行入住', api('/me/orders/' + arrival, token=guest)['allowedActions']['checkIn'] is True)
    return dict(date=today.isoformat(), noteId=note, redeem=redeem, finish=finish, arrival=arrival, refund=refund)


def exercise_workflows(api, sql, check, fixture, admin):
    """仅供自动回归的新实例使用，交互式验收保留待操作样本。"""
    samples = fixture['workflows']
    guest, other = [session['token'] for session in fixture['sessions']]
    arrival = samples['arrival']
    reason = dict(reason='隔离回归核对订单')
    api('/me/orders/' + arrival + '/check-in', 'POST', token=other, expected_error=(404, 'NOT_FOUND'))
    check('其他游客不能代办入住', api('/me/orders/' + arrival, token=guest)['status'] == 'CONFIRMED')
    for key, label in [('redeem', '门票核销'), ('finish', '住宿办结'), ('arrival', '游客入住')]:
        number = samples[key]
        own = '/me/orders/' + number
        if key == 'arrival':
            path, body, token, expected = own + '/check-in', None, guest, 'CHECKED_IN'
        else:
            path, body, token, expected = '/admin/orders/' + number + '/complete', reason, admin, 'COMPLETED'
        for _ in range(2):
            check(label + '与重复提交返回正确状态', api(path, 'POST', body, token)['status'] == expected)
        check(label + '后游客订单一致', api(own, token=guest)['status'] == expected)
    path = '/admin/orders/' + samples['refund']
    own = '/me/orders/' + samples['refund']
    first = dict(attempt=1, reason='隔离回归请补充说明')
    rejected = api(path + '/reject-refund', 'POST', first, admin)
    check('管理员驳回后可再次申请', rejected['refundStatus'] == 'REJECTED'
          and api(own, token=guest)['allowedActions']['requestRefund'] is True)
    second = api(own + '/request-refund', 'POST', dict(attempt=1, reason='隔离回归补充说明'), guest)
    check('再次申请生成新轮次', second['refundAttempt'] == 2 and second['refundStatus'] == 'PENDING')
    api(path + '/refund', 'POST', first, admin, expected_error=(409, 'VERSION_CONFLICT'))
    check('旧轮次审批被拒绝', api(path, token=admin)['refundStatus'] == 'PENDING')
    for _ in range(2):
        result = api(path + '/refund', 'POST', dict(attempt=2, **reason), admin)
        check('同意退款与重复提交均返回已退款', result['refundStatus'] == 'REFUNDED')
    check('退款后游客订单一致', api(own, token=guest)['refundStatus'] == 'REFUNDED')
    counts = sql("""USE t37_e2e;
        SELECT COUNT(*) FROM booking_order;
        SELECT COUNT(*) FROM order_event;
        SELECT SUM(state='SOLD'), SUM(state='RELEASED') FROM order_inventory;
        SELECT SUM(held_count), SUM(sold_count) FROM ticket_inventory;
        SELECT SUM(held_count), SUM(sold_count) FROM room_inventory;
    """)
    check('四笔订单合计 17 个事件，重复操作不重复售卖或释放库存',
          counts.splitlines() == ['4', '17', '3\t1', '0\t1', '0\t2'])

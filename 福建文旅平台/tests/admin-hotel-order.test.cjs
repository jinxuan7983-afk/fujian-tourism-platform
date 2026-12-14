const { test } = require('node:test')
const assert = require('node:assert/strict')
test('后台酒店订单显示入住离店和间数，详情没有门票专用字段',async()=>{const f=await import('../admin/src/booking.js');const row={orderType:'HOTEL',resourceName:'演示酒店',productName:'双床房',checkIn:'2026-10-21',checkOut:'2026-10-24',nightCount:3,quantity:2,amountCents:12000};assert.match(f.orderDates(row),/2026-10-21 入住.*2026-10-24 离店.*3晚/);assert.equal(f.orderQuantity(row),'2间');const info=f.orderInformation(row);assert.equal(info.住宿晚数,3);assert.equal(info.每晚间数,2);assert.equal('票种' in info,false);assert.equal('使用日期' in info,false);})
test('后台门票日期及份数保持原显示语义',async()=>{const f=await import('../admin/src/booking.js');const row={orderType:'TICKET',useDate:'2026-10-21',quantity:2};assert.equal(f.orderDates(row),'2026-10-21');assert.equal(f.orderQuantity(row),'2份');assert.equal(f.orderInformation(row).份数,2);})

test('酒店后台明确区分已入住、已离店、未入住结束与历史未登记', async () => {
  const { orderInformation, orderStates } = await import('../admin/src/booking.js')
  const hotel = { orderType: 'HOTEL', confirmedAt: '2026-12-12T18:00:00+08:00' }
  const checkedInAt = '2026-12-13T12:00:00+08:00'
  const noShowAt = '2026-12-14T12:00:00+08:00'
  assert.equal(orderStates.CHECKED_IN, '已入住')
  const checkedIn = orderInformation({ ...hotel, status: 'CHECKED_IN', checkedInAt })
  assert.equal(checkedIn.入住状态, '已入住')
  assert.equal(checkedIn.办理入住时间, checkedInAt)
  assert.equal(checkedIn.模拟支付, '已支付')
  assert.equal(orderInformation({ ...hotel, status: 'COMPLETED', checkedInAt }).入住状态, '已离店')
  assert.equal(orderInformation({ ...hotel, status: 'COMPLETED' }).入住状态, '未登记入住')
  assert.equal(orderStates.NO_SHOW, '未入住结束')
  const noShow = orderInformation({ ...hotel, status: 'NO_SHOW', noShowAt })
  assert.equal(noShow.入住状态, '未入住')
  assert.equal(noShow.未入住结束时间, noShowAt)
})

test('酒店支付和模拟退款分别显示', async () => {
  const { orderInformation, orderRefundInformation, refundLabel, refundStates } = await import('../admin/src/booking.js')
  const hotel = { orderType: 'HOTEL', status: 'CANCELLED' }
  const refundRequestedAt = '2026-12-13T11:00:00+08:00'
  const refundedAt = '2026-12-13T12:00:00+08:00'
  const notRequested = { ...hotel, refundStatus: 'NOT_REQUESTED', confirmedAt: refundRequestedAt }
  const pending = { ...notRequested, refundStatus: 'PENDING', refundRequestedAt }
  assert.equal(orderInformation(hotel).模拟支付, '未支付')
  assert.equal(refundLabel(hotel), '无退款')
  assert.deepEqual(Object.keys(refundStates), ['NOT_REQUESTED', 'PENDING', 'REJECTED', 'REFUNDED'])
  assert.equal(refundLabel(notRequested), '未申请退款')
  assert.equal('退款申请时间' in orderRefundInformation(notRequested), false)
  assert.equal(refundLabel(pending), '退款申请已提交')
  assert.equal(orderRefundInformation(pending).退款申请时间, refundRequestedAt)
  const refunded = { ...pending, refundStatus: 'REFUNDED', refundedAt }
  assert.equal(orderInformation(refunded).模拟支付, '已支付')
  assert.equal(orderRefundInformation(refunded).退款状态, '已模拟退款')
  assert.equal(orderRefundInformation(refunded).模拟退款时间, refundedAt)
})

test('门票和酒店退款审核显示本次申请的原因，保留驳回时间和原因', async () => {
  const { orderRefundInformation, refundLabel } = await import('../admin/src/booking.js')
  const order = {
    orderType: 'HOTEL', refundStatus: 'REJECTED', refundAttempt: 2,
    refundRequestedAt: '2026-12-13T11:00:00+08:00', refundRequestReason: '入住人信息有误',
    refundRejectedAt: '2026-12-13T12:00:00+08:00', refundRejectionReason: '请补充更正信息',
    events: [{ action: 'REFUND_REQUEST', refundAttempt: 1, reason: '旧申请原因' }]
  }
  assert.equal(refundLabel(order), '退款申请已拒绝')
  const expected = {
    退款状态: '退款申请已拒绝', 申请批次: '第 2 次', 退款申请时间: order.refundRequestedAt,
    游客申请原因: '入住人信息有误', 拒绝退款时间: order.refundRejectedAt, 拒绝原因: '请补充更正信息'
  }
  assert.deepEqual(orderRefundInformation(order), expected)
  assert.deepEqual(orderRefundInformation({ ...order, orderType: 'TICKET' }), expected)
  const refunded = { ...order, orderType: 'TICKET', refundStatus: 'REFUNDED', refundedAmountCents: 0 }
  assert.equal(orderRefundInformation(refunded).模拟退款金额, '¥0.00')
})

test('只有带有效申请批次的待审核门票和酒店退款可以操作', async () => {
  const { canReviewRefund } = await import('../admin/src/booking.js')
  for (const orderType of ['HOTEL', 'TICKET']) {
    const pending = { orderType, refundStatus: 'PENDING', refundAttempt: 2 }
    assert.equal(canReviewRefund(pending), true)
    for (const refundStatus of ['NONE', 'NOT_REQUESTED', 'REJECTED', 'REFUNDED']) {
      assert.equal(canReviewRefund({ ...pending, refundStatus }), false)
    }
    for (const refundAttempt of [0, null, undefined, '2', 1.5, -1]) {
      assert.equal(canReviewRefund({ ...pending, refundAttempt }), false)
    }
  }
  assert.equal(canReviewRefund(null), false)
})

test('门票详情与筛选区分已核销和未使用，酒店保留入住状态', async () => {
  const { orderInformation, orderStatusFilters } = await import('../admin/src/booking.js')
  const completedAt = '2026-12-14T11:10:00+08:00'
  const unusedAt = '2026-12-15T00:00:00+08:00'
  const ticket = { orderType: 'TICKET', useDate: '2026-12-14' }
  assert.equal(orderInformation({ ...ticket, status: 'COMPLETED', completedAt }).核销时间, completedAt)
  assert.equal(orderInformation({ ...ticket, status: 'UNUSED', unusedAt }).标记未使用时间, unusedAt)
  assert.equal(orderInformation({ ...ticket, status: 'UNUSED', unusedAt }).核销时间, undefined)
  assert.equal(orderStatusFilters('TICKET').UNUSED, '已过期未使用')
  assert.equal(orderStatusFilters('TICKET').NO_SHOW, undefined)
  assert.equal(orderStatusFilters('HOTEL').UNUSED, undefined)
  assert.equal(orderStatusFilters('HOTEL').NO_SHOW, '未入住结束')
  assert.equal(orderStatusFilters().UNUSED, '未使用')
})

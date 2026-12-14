// 页面逻辑单元测试；网络和系统弹窗在本文件中为替身，真实桌面流程另行验收。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const booking = require('../miniprogram/utils/booking')
function harness(previous) {
  let definition, currentTime = Date.parse('2026-10-19T10:00:00+08:00'), resolveConfirm
  let responder = async () => structuredClone(order), identity = { profile: { id: '7' } }, confirmations = 0
  const calls = [], intervals = new Set(), scrolls = [], logins = [], navigation = []
  const order = { orderNo: 'T' + '1'.repeat(32), status: 'PENDING_PAYMENT', expiresAt: '2026-10-19T10:00:01+08:00', allowedActions: { demoPay: true, cancel: true }, contactPhone: '13800001234', amountText: '¥12.00' }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/orders/detail.js'), 'utf8'), {
    Page: value => { definition = value },
    getCurrentPages: () => previous ? [previous, page] : [page],
    require: name => ({ '../../utils/hotel': require('../miniprogram/utils/hotel'), '../../utils/api': { request: async (...args) => { calls.push(args); return responder(...args) }, serverNow: () => currentTime }, '../../utils/session': { get: () => identity }, '../../utils/login-flow': { open(target) { if (!identity) logins.push(target); return Boolean(identity) } }, '../../utils/booking': { ...booking, day: () => new Date(currentTime + 8 * 3600000).toISOString().slice(0, 10), order: value => value, actionPrompt: () => ({}), confirm: () => { confirmations++; return new Promise(resolve => { resolveConfirm = resolve }) } } })[name],
    wx: { pageScrollTo: value => scrolls.push(value), navigateTo: value => navigation.push({ ...value }), navigateBack: value => navigation.push({ ...value }) }, setInterval: fn => { intervals.add(fn); return fn }, clearInterval: fn => intervals.delete(fn), console
  })
  const page = { ...definition, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value) } }
  page.onLoad({ orderNo: order.orderNo }); page._visible = true
  return { page, order, calls, intervals, scrolls, logins, navigation, time: value => { currentTime = value }, respond: fn => { responder = fn }, identity: value => { identity = value }, accept: () => resolveConfirm(true), confirmations: () => confirmations }
}

test('从订单列表点进来的详情关闭原页，其余来源继续可以打开全部订单', () => {
  const opened = { route: 'pages/orders/index', _openedOrder: 'T' + '1'.repeat(32) }
  const h = harness(opened)
  assert.equal(h.page.data.returnToList, true)
  h.page.allOrders()
  assert.deepEqual(h.navigation, [{ delta: 1 }])

  for (const previous of [undefined, { route: 'pages/hotel/booking' }, { ...opened, _openedOrder: 'H' + '2'.repeat(32) }]) {
    const direct = harness(previous)
    assert.equal(direct.page.data.returnToList, false)
    direct.page.allOrders()
    assert.deepEqual(direct.navigation, [{ url: '/pages/orders/index' }])
  }
})

test('游客直接打开详情后可自主登录，返回并重显也没有第二次跳转', async () => {
  const h = harness()
  h.identity(null)
  await h.page.onShow()
  assert.equal(h.page.data.loggedIn, false)
  assert.equal(h.page.data.order, null)
  assert.equal(h.calls.length, 0)
  assert.equal(h.logins.length, 0)
  h.page.login()
  h.page.onHide()
  await h.page.onShow()
  assert.deepEqual(h.logins, ['/pages/orders/detail?orderNo=' + h.order.orderNo])
  assert.equal(h.calls.length, 0)
  h.identity({ profile: { id: '7' } })
  await h.page.onShow()
  assert.equal(h.page.data.loggedIn, true)
  assert.equal(h.page.data.order.orderNo, h.order.orderNo)
})
test('服务端时间到达截止时禁用支付并刷新，终态不再显示倒计时', async () => { const h = harness(); await h.page.load(); assert.equal(h.page.data.payEnabled, true); h.time(Date.parse(h.order.expiresAt)); h.respond(async () => ({ ...h.order, status: 'EXPIRED', allowedActions: { demoPay: false, cancel: false } })); h.page.tick(); await new Promise(resolve => setImmediate(resolve)); assert.equal(h.page.data.payEnabled, false); assert.equal(h.page.data.order.status, 'EXPIRED'); h.page.tick(); assert.equal(h.page.data.remaining, '') })
test('离开详情后，迟到的过期刷新不能重新填回联系人', async () => { const h = harness(); await h.page.load(); let finish; h.respond(() => new Promise(resolve => { finish = resolve })); const request = h.page.refreshStatus('expiry'); h.page.onHide(); finish(h.order); await request; assert.equal(h.page.data.order, null); assert.equal(h.page.data.remaining, ''); assert.equal(h.intervals.size, 0) })
test('新一轮详情结果不能被上一轮过期刷新覆盖', async () => { const h = harness(); await h.page.load(); let finish; h.respond(() => new Promise(resolve => { finish = resolve })); const old = h.page.refreshStatus('expiry'); h.respond(async () => ({ ...h.order, status: 'CANCELLED', allowedActions: { demoPay: false, cancel: false } })); await h.page.load(); finish(h.order); await old; assert.equal(h.page.data.order.status, 'CANCELLED') })
test('切换身份后，旧身份详情响应不能显示', async () => { const h = harness(); let finish; h.respond(() => new Promise(resolve => { finish = resolve })); const request = h.page.load(); h.identity({ profile: { id: '8' } }); finish(h.order); await request; assert.equal(h.page.data.order, null) })
test('确认框期间重复支付只打开一次，离开后迟到确认不能发起支付', async () => { const h = harness(); await h.page.load(); h.calls.length = 0; const first = h.page.pay(); await h.page.pay(); assert.equal(h.confirmations(), 1); h.page.onHide(); h.accept(); await first; assert.equal(h.calls.length, 0) })
test('支付响应在页面离开后到达，不重新加载隐藏页面', async () => { const h = harness(); await h.page.load(); h.calls.length = 0; let finish; h.respond(() => new Promise(resolve => { finish = resolve })); const action = h.page.act('demo-pay'); h.page.onHide(); finish({}); await action; assert.equal(h.calls.length, 1); assert.equal(h.page.data.order, null); assert.equal(h.page.data.busy, false) })

test('订单操作成功后刷新并回到状态区，隐藏页面的迟到结果不触发滚动', async () => { const h = harness(); await h.page.load(); h.respond(async () => ({ ...h.order, status: 'CONFIRMED', allowedActions: { demoPay: false, cancel: true } })); await h.page.act('demo-pay'); assert.equal(h.page.data.order.status, 'CONFIRMED'); assert.equal(h.scrolls.length, 1); assert.equal(h.scrolls[0].scrollTop, 0); let finish; h.respond(() => new Promise(resolve => { finish = resolve })); const pending = h.page.act('cancel'); h.page.onHide(); finish({}); await pending; assert.equal(h.scrolls.length, 1); assert.equal(h.page.data.order, null) })

test('详情操作响应丢失后按原订单的实际状态恢复', async t => {
  for (const [action, status, handler] of [
    ['cancel', 'CANCELLED', 'cancel'],
    ['demo-pay', 'CONFIRMED', 'pay'],
    ['demo-pay', 'CHECKED_IN', 'pay'],
    ['demo-pay', 'COMPLETED', 'pay'],
    ['demo-pay', 'NO_SHOW', 'pay']
  ]) {
    await t.test(status, async () => {
      const h = harness()
      await h.page.load()
      h.calls.length = 0
      h.respond(async (url, options) => {
        if (options?.method === 'POST') throw Object.assign(new Error('响应丢失'), { requestId: 'action-trace' })
        return { ...h.order, status, allowedActions: { demoPay: false, cancel: status === 'CONFIRMED' } }
      })

      const operation = h.page[handler]()
      h.accept()
      await operation

      const endpoint = '/me/orders/' + h.order.orderNo
      assert.deepEqual(h.calls.map(([url, options]) => [url, options?.method || 'GET']), [[endpoint + '/' + action, 'POST'], [endpoint, 'GET']])
      assert.equal(h.page.data.order.status, status)
      assert.equal(h.page.data.error, '')
      assert.equal(h.page.data.requestId, '')
      assert.equal(h.page.data.busy, false)
    })
  }
})

test('取消已支付住宿后若刷新失败，继续展示服务端已确认的待申请退款状态', async () => {
  const h = harness()
  h.order.orderNo = 'H' + '1'.repeat(32)
  h.page.onLoad({ orderNo: h.order.orderNo })
  h.order.orderType = 'HOTEL'
  h.order.status = 'CONFIRMED'
  h.page._visible = true
  await h.page.load()
  h.respond(async (url, options) => {
    if (options?.method === 'POST') return { ...h.order, status: 'CANCELLED', refundStatus: 'NOT_REQUESTED', allowedActions: { demoPay: false, cancel: false, requestRefund: true } }
    throw new Error('网络暂时不可用')
  })
  const pending = h.page.cancel()
  h.accept()
  await pending
  assert.equal(h.page.data.order?.status, 'CANCELLED')
  assert.equal(h.page.data.order.refundStatus, 'NOT_REQUESTED')
  assert.equal(h.page.data.order.allowedActions.requestRefund, true)
  assert.equal(h.page.data.order.allowedActions.cancel, false)
  assert.equal(h.page.data.error, '网络暂时不可用')
})

async function loadRefundableOrder(overrides = {}) {
  const h = harness()
  Object.assign(h.order, {
    orderNo: 'H' + '1'.repeat(32), orderType: 'HOTEL', status: 'CANCELLED', refundStatus: 'NOT_REQUESTED', refundAttempt: 0,
    allowedActions: { demoPay: false, cancel: false, requestRefund: true }, ...overrides
  })
  h.page.onLoad({ orderNo: h.order.orderNo })
  await h.page.onShow()
  h.calls.length = 0
  return h
}

test('仅同一登录用户可填写有效原因并提交取消住宿的退款申请', async () => {
  const h = await loadRefundableOrder()
  await h.page.requestRefund()
  assert.match(h.page.data.refundReasonError, /退款原因/)
  h.page.refundReasonChanged({ detail: { value: '多'.repeat(256) } })
  await h.page.requestRefund()
  assert.equal(h.calls.length, 0)

  h.page.refundReasonChanged({ detail: { value: ' 行程调整\n无法入住 ' } })
  h.identity({ profile: { id: '8' } })
  await h.page.requestRefund()
  assert.equal(h.calls.length, 0)
  h.page.onHide()
  assert.equal(h.page.data.refundReason, '')
})

test('退款申请响应丢失时按订单实际状态恢复，重复点击不会重复提交', async () => {
  const h = await loadRefundableOrder()
  const pending = { ...h.order, refundStatus: 'PENDING', refundAttempt: 1, refundRequestReason: '行程调整 无法入住', allowedActions: { requestRefund: false } }
  let loseResponse
  h.respond(async (url, options) => {
    if (options?.method === 'POST') return new Promise((resolve, reject) => { loseResponse = reject })
    return pending
  })
  h.page.refundReasonChanged({ detail: { value: ' 行程调整\n无法入住 ' } })
  const action = h.page.requestRefund()
  await h.page.requestRefund()
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0][0], `/me/orders/${h.order.orderNo}/request-refund`)
  assert.equal(h.calls[0][1].data.reason, '行程调整 无法入住')
  assert.equal(h.calls[0][1].data.attempt, 0)
  loseResponse(new Error('响应丢失'))
  await action
  assert.equal(h.page.data.order.refundStatus, 'PENDING')
  assert.equal(h.page.data.refundReason, '')
  assert.equal(h.page.data.error, '')
  assert.equal(h.page.data.busyAction, '')
})

test('退款申请失败后保留原因并显示服务端错误', async () => {
  const h = await loadRefundableOrder()
  h.respond(async (url, options) => {
    if (options?.method === 'POST') throw Object.assign(new Error('暂时无法提交'), { requestId: 'refund-trace' })
    return h.order
  })
  h.page.refundReasonChanged({ detail: { value: '行程调整' } })
  await h.page.requestRefund()
  assert.equal(h.page.data.order.refundStatus, 'NOT_REQUESTED')
  assert.equal(h.page.data.refundReason, '行程调整')
  assert.equal(h.page.data.error, '暂时无法提交')
  assert.equal(h.page.data.requestId, 'refund-trace')
})

test('已支付取消的门票可以申请和重提，断网读回按门票当前批次核对', async () => {
  const orderNo = 'T' + '1'.repeat(32)
  const h = await loadRefundableOrder({ orderNo, orderType: 'TICKET' })
  let latest = { ...h.order, refundStatus: 'PENDING', refundAttempt: 1, refundRequestReason: '天气原因取消行程', allowedActions: { requestRefund: false } }
  h.respond(async (url, options) => {
    if (options?.method === 'POST') throw new Error('请求结果未收到')
    return latest
  })
  h.page.refundReasonChanged({ detail: { value: '天气原因取消行程' } })
  await h.page.requestRefund()
  assert.equal(h.calls[0][0], `/me/orders/${orderNo}/request-refund`)
  assert.equal(h.calls[0][1].data.attempt, 0)
  assert.equal(h.page.data.order.refundStatus, 'PENDING')
  assert.equal(h.page.data.error, '')

  latest = { ...latest, refundStatus: 'REJECTED', refundRejectionReason: '请补充调整说明', allowedActions: { requestRefund: true } }
  await h.page.load()
  assert.equal(h.page.data.refundReason, '天气原因取消行程')
  assert.equal(h.page.data.order.refundRejectionReason, '请补充调整说明')
  h.page.refundReasonChanged({ detail: { value: '列车停运，已改期' } })
  latest = { ...latest, refundStatus: 'REFUNDED', refundAttempt: 2, refundRequestReason: '列车停运，已改期', allowedActions: { requestRefund: false } }
  h.calls.length = 0
  await h.page.requestRefund()
  assert.equal(h.calls[0][1].data.attempt, 1)
  assert.equal(h.calls[0][1].data.reason, '列车停运，已改期')
  assert.equal(h.page.data.order.refundStatus, 'REFUNDED')
  assert.equal(h.page.data.refundReason, '')
  assert.equal(h.page.data.error, '')
  await h.page.requestRefund()
  assert.equal(h.calls.length, 2)
})

test('退款被拒后可修改再提交，旧拒绝结果保留可重试的申请', async () => {
  const h = await loadRefundableOrder({ refundStatus: 'REJECTED', refundAttempt: 1, refundRequestReason: '原申请', refundRejectionReason: '请补充说明' })
  assert.equal(h.page.data.refundReason, '原申请')
  let latest = h.order
  h.respond(async (url, options) => {
    if (options?.method === 'POST') throw new Error('响应丢失')
    return latest
  })
  h.page.refundReasonChanged({ detail: { value: '新的申请说明' } })
  await h.page.requestRefund()
  assert.equal(h.calls[0][1].data.attempt, 1)
  assert.equal(h.page.data.order.refundRejectionReason, '请补充说明')
  assert.equal(h.page.data.refundReason, '新的申请说明')
  assert.equal(h.page.data.error, '响应丢失')

  latest = { ...h.order, refundAttempt: 2, refundRequestReason: '新的申请说明', refundRejectionReason: '仍需补充信息' }
  await h.page.requestRefund()
  assert.equal(h.calls[2][1].data.attempt, 1)
  assert.equal(h.page.data.order.refundAttempt, 2)
  assert.equal(h.page.data.order.refundRejectionReason, '仍需补充信息')
  assert.equal(h.page.data.refundReason, '新的申请说明')
  assert.equal(h.page.data.error, '')
})

test('其他设备提交的同次退款申请不能掩盖当前申请的错误', async () => {
  const h = await loadRefundableOrder({ refundStatus: 'REJECTED', refundAttempt: 1 })
  h.respond(async (url, options) => {
    if (options?.method === 'POST') throw new Error('退款申请已变更')
    return { ...h.order, refundStatus: 'PENDING', refundAttempt: 2, refundRequestReason: '其他设备提交', allowedActions: { requestRefund: false } }
  })
  h.page.refundReasonChanged({ detail: { value: '本次申请' } })
  await h.page.requestRefund()
  assert.equal(h.page.data.order.refundRequestReason, '其他设备提交')
  assert.equal(h.page.data.refundReason, '')
  assert.equal(h.page.data.error, '退款申请已变更')
})

test('页面重开并登录新会话后，上一会话迟到的退款提交不能覆盖新状态', async () => {
  const h = await loadRefundableOrder()
  let finishOldAction
  h.respond(async (url, options) => {
    if (options?.method === 'POST') return new Promise(resolve => { finishOldAction = resolve })
    return { ...h.order, refundStatus: 'REFUNDED', refundAttempt: 2, allowedActions: { requestRefund: false } }
  })
  h.page.refundReasonChanged({ detail: { value: '旧会话的申请' } })
  const oldAction = h.page.requestRefund()
  h.page.onHide()
  h.identity({ profile: { id: '7' }, token: 'new-session' })
  await h.page.onShow()
  finishOldAction({ ...h.order, refundStatus: 'PENDING', refundAttempt: 1 })
  await oldAction
  assert.equal(h.calls.length, 2)
  assert.equal(h.page.data.order.refundStatus, 'REFUNDED')
  assert.equal(h.page.data.refundReason, '')
  assert.equal(h.scrolls.length, 0)
})

test('详情不能用其他订单的终态抹去操作错误', async () => {
  const h = harness()
  await h.page.load()
  h.respond(async (url, options) => {
    if (options?.method === 'POST') throw Object.assign(new Error('响应丢失'), { requestId: 'action-trace' })
    return { ...h.order, orderNo: 'H' + '9'.repeat(32), status: 'CONFIRMED' }
  })

  await h.page.act('demo-pay')

  assert.equal(h.page.data.order, null)
  assert.equal(h.page.data.error, '响应丢失')
  assert.equal(h.page.data.requestId, 'action-trace')
})

test('截止后先返回待支付，隔五秒重查，状态收敛后停止计时', async () => {
  const h = harness()
  await h.page.load()
  const deadline = Date.parse(h.order.expiresAt)
  h.time(deadline)
  await h.page.tick()
  assert.equal(h.page.data.payEnabled, false)
  assert.match(h.page.data.syncNotice, /核对/)
  assert.equal(h.calls.length, 2)
  h.time(deadline + 4000)
  await h.page.tick()
  assert.equal(h.calls.length, 2)
  h.time(deadline + 5000)
  h.respond(async () => ({ ...h.order, status: 'EXPIRED', allowedActions: {} }))
  await h.page.tick()
  assert.equal(h.page.data.order.status, 'EXPIRED')
  assert.equal(h.page.data.syncNotice, '')
  assert.equal(h.intervals.size, 0)
})

test('退款审核变化时更新状态，已退款订单不再轮询', async () => {
  const h = harness()
  h.respond(async () => ({ ...h.order, status: 'CANCELLED', refundStatus: 'PENDING', allowedActions: {} }))
  await h.page.load()
  assert.equal(h.intervals.size, 1)
  h.respond(async () => ({ ...h.order, status: 'CANCELLED', refundStatus: 'REFUNDED', allowedActions: {} }))
  await [...h.intervals][0]()
  assert.equal(h.page.data.order.refundStatus, 'REFUNDED')
  assert.equal(h.intervals.size, 0)
})

test('退款待审连续十二次未变化后停止，提供手动刷新提示', async () => {
  const h = harness()
  h.respond(async () => ({ ...h.order, status: 'CANCELLED', refundStatus: 'PENDING', allowedActions: {} }))
  await h.page.load()
  for (let i = 0; i < 12; i++) await [...h.intervals][0]()
  assert.equal(h.intervals.size, 0)
  assert.match(h.page.data.syncNotice, /刷新/)
})

function ticketFixture(useDate = '2026-10-19') {
  const h = harness()
  Object.assign(h.order, { orderType: 'TICKET', status: 'CONFIRMED', useDate, allowedActions: {} })
  return h
}

test('同一使用日后台核销后更新游客状态、收起二维码并停止查询', async () => {
  const h = ticketFixture()
  await h.page.onShow()
  assert.equal(h.page.data.ticketVisible, true)
  assert.match(h.page.data.ticketHint, /今天可用/)
  h.order.status = 'COMPLETED'
  h.order.completedAt = '2026-10-19T10:00:05+08:00'
  await [...h.intervals][0]()
  assert.equal(h.page.data.order.status, 'COMPLETED')
  assert.equal(h.page.data.ticketVisible, false)
  assert.equal(h.page.data.ticketHint, '')
  assert.equal(h.page.data.timeline[0].label, '门票已核销')
  assert.equal(h.intervals.size, 0)
  assert.ok(h.calls.every(([, options]) => !options?.method))
})

test('提前预览不轮询接口，使用日开始核对，过了使用日即使后端未标记未使用也收起二维码', async () => {
  const h = ticketFixture('2026-10-20')
  await h.page.load()
  await [...h.intervals][0]()
  assert.equal(h.calls.length, 1)
  assert.match(h.page.data.ticketHint, /明天可用/)
  h.time(Date.parse('2026-10-20T00:00:00+08:00'))
  await [...h.intervals][0]()
  assert.equal(h.calls.length, 2)
  assert.match(h.page.data.ticketHint, /今天可用/)
  h.time(Date.parse('2026-10-21T00:00:00+08:00'))
  await [...h.intervals][0]()
  assert.equal(h.intervals.size, 0)
  assert.equal(h.page.data.ticketVisible, false)
  assert.equal(h.page.data.ticketHint, '')
  assert.match(h.page.data.syncNotice, /使用日/)
  await h.page.load()
  assert.equal(h.page.data.ticketVisible, false)
})

test('再次预订只导航到重新查价的商品页，门票和酒店都不透传旧价格、日期、联系人或订单号', async () => {
  for (const [type, status, snapshot, extra, expected] of [
    ['TICKET', 'COMPLETED', { scenicId: '33' }, { ticketProductId: '8' }, '/pages/booking/index?scenicId=33&ticketProductId=8'],
    ['TICKET', 'UNUSED', { scenicId: '33' }, {}, '/pages/spot/detail?id=33'],
    ['TICKET', 'CANCELLED', { scenicId: '33' }, { ticketProductId: '2&price=2' }, '/pages/spot/detail?id=33'],
    ['HOTEL', 'NO_SHOW', { hotelId: '91', roomTypeId: '6' }, { roomTypeId: '7' }, '/pages/hotel/detail?id=91&edit=1&roomTypeId=7'],
    ['HOTEL', 'EXPIRED', { hotelId: '91', roomTypeId: '6' }, {}, '/pages/hotel/detail?id=91&edit=1&roomTypeId=6'],
    ['HOTEL', 'COMPLETED', { hotelId: '91' }, {}, '/pages/hotel/detail?id=91&edit=1']
  ]) {
    const h = harness()
    Object.assign(h.order, { orderType: type, status, productSnapshot: snapshot, ...extra, useDate: '2026-10-01', contactName: '隔离夹具', allowedActions: {} })
    await h.page.load()
    assert.equal(h.page.data.canRebook, true)
    h.page.rebook()
    h.page.rebook()
    assert.equal(h.navigation.length, 1)
    assert.equal(h.navigation[0].url, expected)
    assert.equal(h.calls.length, 1)
    assert.equal(h.confirmations(), 0)
  }
})

test('不可重复订购进行中的订单，资源编号缺失或换号后不跳转', async () => {
  const h = ticketFixture()
  h.order.productSnapshot = { scenicId: '12' }
  await h.page.load()
  h.page.rebook()
  assert.equal(h.page.data.canRebook, false)
  h.order.status = 'EXPIRED'
  h.order.productSnapshot.scenicId = '12&name=bad'
  await h.page.load()
  h.page.rebook()
  assert.equal(h.page.data.canRebook, false)
  h.order.productSnapshot.scenicId = '12'
  await h.page.load()
  h.identity({ profile: { id: '8' } })
  h.page.rebook()
  assert.equal(h.navigation.length, 0)
})

test('时间轴按北京时间倒序，仅展示服务端实际发生的事件，忽略到期计划与异常时间', async () => {
  const h = await loadRefundableOrder({ createdAt: '2026-10-16T23:55:32Z', confirmedAt: '2026-10-17T08:32:30+08:00',
    cancelledAt: '2026-10-17T08:35:00+08:00', refundRequestedAt: '2026-10-18T10:00:00+08:00',
    refundedAt: '2026-10-18T10:00:00+08:00', refundStatus: 'REFUNDED', refundAttempt: 2, checkedInAt: 'unknown' })
  assert.deepEqual(Array.from(h.page.data.timeline, item => item.label),
    ['模拟退款成功', '重新申请退款', '取消订单', '模拟支付成功', '提交预订'])
  assert.equal(h.page.data.timeline.at(-1).time, '2026年10月17日 07:55')
  h.page.onHide()
  assert.equal(h.page.data.timeline.length, 0)
})

test('提前预览票码时切换身份立即清空旧码，跨日及新请求不能被旧定时器覆盖', async () => {
  const h = ticketFixture('2026-10-25')
  await h.page.load()
  assert.match(h.page.data.ticketHint, /还有 6 天/)
  const old = [...h.intervals][0]
  h.order.useDate = '2026-10-19'
  await h.page.load()
  await old()
  assert.equal(h.calls.length, 2)
  h.identity(null)
  await [...h.intervals][0]()
  assert.equal(h.page.data.ticketVisible, false)
  assert.equal(h.page.data.order, null)
  assert.equal(h.intervals.size, 0)
})

test('亮码核对有上限，手动重试后离页丢弃迟到回复', async () => {
  const h = ticketFixture()
  await h.page.load()
  for (let i = 0; i < 24; i++) await [...h.intervals][0]()
  assert.equal(h.intervals.size, 0)
  assert.equal(h.page.data.ticketVisible, false)
  assert.match(h.page.data.syncNotice, /刷新/)
  await h.page.load()
  assert.equal(h.page.data.ticketVisible, true)
  let resolve
  h.respond(() => new Promise(done => { resolve = done }))
  const waiting = [...h.intervals][0]()
  const count = h.calls.length
  await [...h.intervals][0]()
  assert.equal(h.calls.length, count)
  h.page.onHide()
  resolve({ ...h.order, status: 'COMPLETED' })
  await waiting
  assert.equal(h.page.data.order, null)
  assert.equal(h.page.data.ticketVisible, false)
  assert.equal(h.intervals.size, 0)
})

test('退款查询按连续失败计数，恢复后清空错误和追踪号，不重复提交', async () => {
  const h = harness()
  Object.assign(h.order, { status: 'CANCELLED', refundStatus: 'PENDING', allowedActions: {} })
  await h.page.load()
  const poll = [...h.intervals][0]
  const fail = async () => { throw Object.assign(new Error('网络中断'), { requestId: 'offline-check' }) }
  h.respond(fail)
  await poll()
  await poll()
  h.respond(async () => h.order)
  await poll()
  h.respond(fail)
  await poll()
  assert.equal(h.page.data.error, '')
  await poll()
  await poll()
  assert.equal(h.page.data.requestId, 'offline-check')
  assert.match(h.page.data.error, /网络中断/)
  h.respond(async () => ({ ...h.order, refundStatus: 'REFUNDED' }))
  await poll()
  assert.equal(h.page.data.order.refundStatus, 'REFUNDED')
  assert.equal(h.page.data.error, '')
  assert.equal(h.page.data.requestId, '')
  assert.equal(h.intervals.size, 0)
  assert.ok(h.calls.every(([, options]) => !options?.method))
})

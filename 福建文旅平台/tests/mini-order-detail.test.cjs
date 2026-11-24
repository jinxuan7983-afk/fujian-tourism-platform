// 页面逻辑单元测试；网络和系统弹窗在本文件中为替身，真实桌面流程另行验收。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
function harness(previous) {
  let definition, currentTime = Date.parse('2026-10-19T10:00:00+08:00'), resolveConfirm
  let responder = async () => structuredClone(order), identity = { profile: { id: '7' } }, confirmations = 0
  const calls = [], intervals = new Set(), scrolls = [], logins = [], navigation = []
  const order = { orderNo: 'T' + '1'.repeat(32), status: 'PENDING_PAYMENT', expiresAt: '2026-10-19T10:00:01+08:00', allowedActions: { demoPay: true, cancel: true }, contactPhone: '13800001234', amountText: '¥12.00' }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/orders/detail.js'), 'utf8'), {
    Page: value => { definition = value },
    getCurrentPages: () => previous ? [previous, page] : [page],
    require: name => ({ '../../utils/api': { request: async (...args) => { calls.push(args); return responder(...args) }, serverNow: () => currentTime }, '../../utils/session': { get: () => identity }, '../../utils/login-flow': { open(target) { if (!identity) logins.push(target); return Boolean(identity) } }, '../../utils/booking': { order: value => value, actionPrompt: () => ({}), confirm: () => { confirmations++; return new Promise(resolve => { resolveConfirm = resolve }) } } })[name],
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
test('离开详情后，迟到的过期刷新不能重新填回联系人', async () => { const h = harness(); await h.page.load(); let finish; h.respond(() => new Promise(resolve => { finish = resolve })); const request = h.page.refreshExpired(); h.page.onHide(); finish(h.order); await request; assert.equal(h.page.data.order, null); assert.equal(h.page.data.remaining, ''); assert.equal(h.intervals.size, 0) })
test('新一轮详情结果不能被上一轮过期刷新覆盖', async () => { const h = harness(); await h.page.load(); let finish; h.respond(() => new Promise(resolve => { finish = resolve })); const old = h.page.refreshExpired(); h.respond(async () => ({ ...h.order, status: 'CANCELLED', allowedActions: { demoPay: false, cancel: false } })); await h.page.load(); finish(h.order); await old; assert.equal(h.page.data.order.status, 'CANCELLED') })
test('切换身份后，旧身份详情响应不能显示', async () => { const h = harness(); let finish; h.respond(() => new Promise(resolve => { finish = resolve })); const request = h.page.load(); h.identity({ profile: { id: '8' } }); finish(h.order); await request; assert.equal(h.page.data.order, null) })
test('确认框期间重复支付只打开一次，离开后迟到确认不能发起支付', async () => { const h = harness(); await h.page.load(); h.calls.length = 0; const first = h.page.pay(); await h.page.pay(); assert.equal(h.confirmations(), 1); h.page.onHide(); h.accept(); await first; assert.equal(h.calls.length, 0) })
test('支付响应在页面离开后到达，不重新加载隐藏页面', async () => { const h = harness(); await h.page.load(); h.calls.length = 0; let finish; h.respond(() => new Promise(resolve => { finish = resolve })); const action = h.page.act('demo-pay'); h.page.onHide(); finish({}); await action; assert.equal(h.calls.length, 1); assert.equal(h.page.data.order, null); assert.equal(h.page.data.busy, false) })

test('订单操作成功后刷新并回到状态区，隐藏页面的迟到结果不触发滚动', async () => { const h = harness(); await h.page.load(); h.respond(async () => ({ ...h.order, status: 'CONFIRMED', allowedActions: { demoPay: false, cancel: true } })); await h.page.act('demo-pay'); assert.equal(h.page.data.order.status, 'CONFIRMED'); assert.equal(h.scrolls.length, 1); assert.equal(h.scrolls[0].scrollTop, 0); let finish; h.respond(() => new Promise(resolve => { finish = resolve })); const pending = h.page.act('cancel'); h.page.onHide(); finish({}); await pending; assert.equal(h.scrolls.length, 1); assert.equal(h.page.data.order, null) })

test('详情操作响应丢失后按原订单的实际状态恢复', async t => {
  for (const [action, status, handler] of [
    ['cancel', 'CANCELLED', 'cancel'],
    ['demo-pay', 'CONFIRMED', 'pay'],
    ['demo-pay', 'COMPLETED', 'pay']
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

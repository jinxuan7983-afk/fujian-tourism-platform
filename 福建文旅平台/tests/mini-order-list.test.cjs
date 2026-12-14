// P13页面逻辑测试；HTTP和系统确认框为单元替身，原生点击另行复核。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const booking = require('../miniprogram/utils/booking')
function harness(options) {
  let definition, identity = { profile: { id: '7' } }, confirmations = 0, confirm = async () => true
  const calls = [], navigation = [], tabNavigation = []
  const row = { orderNo: 'T' + '2'.repeat(32), status: 'PENDING_PAYMENT', resourceName: '虚构景点', productName: '演示票', useDate: '2026-10-21', quantity: 2, amountCents: 2600, allowedActions: { demoPay: true, cancel: true } }
  let responder = async (url, options) => { if (options?.method === 'POST') { row.status = url.endsWith('cancel') ? 'CANCELLED' : 'CONFIRMED'; row.allowedActions = { demoPay: false, cancel: row.status === 'CONFIRMED' }; return {} } return { items: [structuredClone(row)], total: 1 } }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/orders/index.js'), 'utf8'), {
    Page: value => { definition = value }, wx: { navigateTo: value => navigation.push(value), switchTab: value => tabNavigation.push(value) },
    require: name => ({ '../../utils/api': { request: async (...args) => { calls.push(args); return responder(...args) } }, '../../utils/session': { get: () => identity }, '../../utils/login-flow': { open(target) { if (!identity) navigation.push(target); return Boolean(identity) } }, '../../utils/booking': { ...booking, order: value => value, confirm: options => { confirmations++; return confirm(options) } } })[name], console
  })
  const page = { ...definition, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value) } }
  page.onLoad(options); page._visible = true; page.data.items = [structuredClone(row)]
  return { page, row, calls, navigation, tabNavigation, confirmations: () => confirmations, identity: value => { identity = value }, confirm: fn => { confirm = fn }, respond: fn => { responder = fn }, event: action => ({ currentTarget: { dataset: { number: row.orderNo, action } } }) }
}

test('未登录直接打开订单列表，只有手动点登录才跳转，回来时不重复要求登录', async () => {
  const h = harness()
  h.identity(null)
  await h.page.onShow()
  assert.equal(h.page.data.loggedIn, false)
  assert.equal(h.page.data.items.length, 0)
  assert.equal(h.calls.length, 0)
  assert.equal(h.navigation.length, 0)
  h.page.login()
  h.page.onHide()
  await h.page.onShow()
  assert.deepEqual(h.navigation, ['/pages/orders/index'])
  assert.equal(h.calls.length, 0)
  h.identity({ profile: { id: '7' } })
  await h.page.onShow()
  assert.equal(h.page.data.loggedIn, true)
  assert.equal(h.page.data.items.length, 1)
})

test('订单查询发现旧会话过期时显示登录入口并清除旧订单', async () => {
  const h = harness()
  h.respond(async () => { h.identity(null); throw new Error('会话已过期') })
  await h.page.onShow()
  assert.equal(h.page.data.loggedIn, false)
  assert.equal(h.page.data.loading, false)
  assert.equal(h.page.data.items.length, 0)
  assert.equal(h.navigation.length, 0)
})

test('无订单时可以去首页找景点门票或打开住宿列表', () => {
  const h = harness()
  h.page.browseSpots()
  h.page.browseHotels()
  assert.deepEqual(h.tabNavigation.map(route => route.url), ['/pages/index/index'])
  assert.deepEqual(h.navigation.map(route => route.url), ['/pages/hotel/list'])
  assert.equal(h.calls.length, 0)
})

test('清除筛选会重置订单类型、状态及分页，并重新读取全部订单', async () => {
  const h = harness()
  h.page.setData({ type: 'HOTEL', status: 'CANCELLED', statusIndex: 3, page: 2, items: [] })

  await h.page.clearFilters()

  assert.equal(h.page.data.type, '')
  assert.equal(h.page.data.status, '')
  assert.equal(h.page.data.statusIndex, 0)
  assert.equal(h.page.data.page, 1)
  assert.equal(h.page.data.items.length, 1)
  assert.deepEqual(h.calls, [['/me/orders?page=1&size=10&type=&status=']])
})

test('住宿订单可按入住和未入住筛选，切换门票时移除住宿专属条件', async () => {
  const h = harness()
  const changeType = type => h.page.typeChanged({ currentTarget: { dataset: { type } } })
  const filter = label => h.page.filter({ detail: { value: h.page.data.statusOptions.indexOf(label) } })
  await changeType('HOTEL')
  await filter('已入住')
  assert.match(h.calls.at(-1)[0], /type=HOTEL&status=CHECKED_IN$/)
  await filter('未入住')
  assert.match(h.calls.at(-1)[0], /type=HOTEL&status=NO_SHOW$/)
  await changeType('TICKET')
  assert.match(h.calls.at(-1)[0], /type=TICKET&status=$/)
  assert.equal(h.page.data.statusIndex, 0)
  assert.ok(!h.page.data.statusOptions.includes('已入住') && !h.page.data.statusOptions.includes('未入住'))
})

test('未使用状态可筛选门票及全部订单，切换住宿时清除门票专属状态', async () => {
  const h = harness()
  const changeType = type => h.page.typeChanged({ currentTarget: { dataset: { type } } })
  const filter = label => h.page.filter({ detail: { value: h.page.data.statusOptions.indexOf(label) } })
  assert.ok(h.page.data.statusOptions.includes('未使用'))
  await changeType('TICKET')
  await filter('已过期未使用')
  assert.match(h.calls.at(-1)[0], /type=TICKET&status=UNUSED$/)
  await changeType('HOTEL')
  assert.match(h.calls.at(-1)[0], /type=HOTEL&status=$/)
  assert.equal(h.page.data.statusIndex, 0)
  assert.ok(!h.page.data.statusOptions.includes('未使用'))
})

test('从详情返回保留住宿和状态筛选，原子刷新已经加载的两页', async () => {
  const h = harness()
  const rows = Array.from({ length: 13 }, (_, index) => ({ ...h.row, orderNo: 'H' + String(index + 1).padStart(32, '0'), orderType: 'HOTEL', status: 'CONFIRMED' }))
  const selected = rows[10]
  h.page.setData({ type: 'HOTEL', status: 'CONFIRMED', statusIndex: 2, items: rows, page: 2, hasMore: false })
  const event = { currentTarget: { dataset: { number: selected.orderNo } } }
  h.page.open(event)
  h.page.open(event)
  assert.equal(h.navigation.length, 1)
  assert.equal(h.navigation[0].url, '/pages/orders/detail?orderNo=' + selected.orderNo)
  assert.equal(h.page._openedOrder, selected.orderNo)
  h.page.onHide()
  assert.equal(h.page.data.items, rows)

  const activeRows = rows.filter(row => row.orderNo !== selected.orderNo)
  let finishSecond
  let startSecond
  const secondPage = new Promise(resolve => { startSecond = resolve })
  h.respond(url => {
    if (url.includes('page=1')) return { items: activeRows.slice(0, 10), total: activeRows.length }
    return new Promise(resolve => { finishSecond = resolve; startSecond() })
  })
  const refresh = h.page.onShow()
  await secondPage
  assert.equal(h.page.data.items, rows)
  finishSecond({ items: activeRows.slice(10), total: activeRows.length })
  await refresh

  assert.deepEqual(h.calls.map(([url]) => url), [1, 2].map(page => `/me/orders?page=${page}&size=10&type=HOTEL&status=CONFIRMED`))
  assert.equal(h.page.data.items.length, 12)
  assert.equal(h.page.data.items.some(row => row.orderNo === selected.orderNo), false)
  assert.equal(h.page.data.statusIndex, 2)
  assert.equal(h.page.data.page, 2)
  assert.equal(h.page.data.hasMore, false)
  assert.equal(h.page._openedOrder, null)
})

test('从详情返回时切换账号，先清除旧订单再查询新账号的第一页', async () => {
  const h = harness()
  h.page.setData({ type: 'TICKET', page: 2, hasMore: true })
  h.page.open(h.event(''))
  h.page.onHide()
  h.identity({ profile: { id: '8' } })
  let finish
  h.respond(() => new Promise(resolve => { finish = resolve }))
  const refresh = h.page.onShow()
  assert.equal(h.page.data.items.length, 0)
  assert.equal(h.page.data.page, 1)
  assert.equal(h.page.data.hasMore, false)
  assert.deepEqual(h.calls.map(([url]) => url), ['/me/orders?page=1&size=10&type=TICKET&status='])
  finish({ items: [], total: 0 })
  await refresh
  assert.equal(h.page.data.items.length, 0)
})

test('详情返回刷新中断时保留原列表，重试仍刷新到原页数', async () => {
  const h = harness()
  const rows = Array.from({ length: 11 }, (_, index) => ({ ...h.row, orderNo: 'T' + String(index + 1).padStart(32, '0') }))
  h.page.setData({ items: rows, page: 2 })
  h.page.open({ currentTarget: { dataset: { number: rows[10].orderNo } } })
  h.page.onHide()
  let pageTwoUnavailable = true
  h.respond(url => {
    if (url.includes('page=1')) return { items: rows.slice(0, 10), total: rows.length }
    if (pageTwoUnavailable) throw new Error('请求超时')
    return { items: rows.slice(10), total: rows.length }
  })
  await h.page.onShow()
  assert.equal(h.page.data.error, '请求超时')
  assert.equal(h.page.data.items, rows)
  assert.equal(h.page.data.page, 2)
  pageTwoUnavailable = false
  await h.page.retry()
  assert.equal(h.calls.length, 4)
  assert.equal(h.page.data.items.length, rows.length)
  assert.equal(h.page.data.page, 2)
  assert.equal(h.page.data.error, '')
})
test('列表不允许服务端已禁止的动作或任意伪造动作', async () => { const h = harness(); h.page.data.items[0].allowedActions = { demoPay: false, cancel: false }; await h.page.act(h.event('demo-pay')); await h.page.act(h.event('cancel')); await h.page.act(h.event('complete')); assert.equal(h.calls.length, 0); assert.equal(h.confirmations(), 0) })
test('取消系统确认不请求服务端，也不乐观修改列表状态', async () => { const h = harness(); h.confirm(async () => false); await h.page.act(h.event('cancel')); assert.equal(h.calls.length, 0); assert.equal(h.page.data.items[0].status, 'PENDING_PAYMENT') })
test('列表重复点击只确认及提交一次，支付后按真实查询刷新', async () => { const h = harness(); let finish; h.confirm(() => new Promise(resolve => { finish = resolve })); const first = h.page.act(h.event('demo-pay')); await h.page.act(h.event('demo-pay')); assert.equal(h.confirmations(), 1); finish(true); await first; assert.equal(h.calls.filter(c => c[1]?.method === 'POST').length, 1); assert.match(h.calls[0][0], /\/demo-pay$/); assert.equal(h.page.data.items[0].status, 'CONFIRMED'); assert.equal(h.page.data.actingOrderNo, ''); assert.equal(h.navigation.length, 0) })
test('列表取消携带原因并重置分页，保留用户筛选条件', async () => { const h = harness(); h.page.data.page = 2; h.page.data.type = 'TICKET'; h.page.data.status = 'CONFIRMED'; await h.page.act(h.event('cancel')); assert.equal(h.calls[0][1].data.reason, '用户取消'); assert.match(h.calls[1][0], /page=1&size=10&type=TICKET&status=CONFIRMED/); assert.equal(h.page.data.page, 1); assert.equal(h.page.data.items[0].status, 'CANCELLED') })
test('支付响应丢失时查询已确认结果，不重新提交或伪造成功', async () => { const h = harness(); h.respond(async (url, options) => { if (options?.method === 'POST') { h.row.status = 'CONFIRMED'; h.row.allowedActions.demoPay = false; throw new Error('响应丢失') } return { items: [structuredClone(h.row)], total: 1 } }); await h.page.act(h.event('demo-pay')); assert.equal(h.page.data.items[0].status, 'CONFIRMED'); assert.equal(h.page.data.error, ''); await h.page.act(h.event('demo-pay')); assert.equal(h.calls.filter(c => c[1]?.method === 'POST').length, 1) })
test('确认框期间离开页面或切换身份，迟到确认不能提交', async () => { for (const mode of ['hide', 'identity']) { const h = harness(); let finish; h.confirm(() => new Promise(resolve => { finish = resolve })); const pending = h.page.act(h.event('cancel')); if (mode === 'hide') h.page.onHide(); else h.identity({ profile: { id: '8' } }); finish(true); await pending; assert.equal(h.calls.length, 0); if (mode === 'hide') assert.equal(h.page.data.items.length, 0) } })
test('到期错误会重新查询并保留追踪编号，按钮数据以服务端终态为准', async () => { const h = harness(); h.respond(async (url, options) => { if (options?.method === 'POST') { h.row.status = 'EXPIRED'; h.row.allowedActions = { demoPay: false, cancel: false }; throw Object.assign(new Error('订单已到期'), { code: 'ORDER_EXPIRED', requestId: 'expiry-trace' }) } return { items: [structuredClone(h.row)], total: 1 } }); await h.page.act(h.event('demo-pay')); assert.equal(h.page.data.items[0].status, 'EXPIRED'); assert.equal(h.page.data.items[0].allowedActions.demoPay, false); assert.equal(h.page.data.error, '订单已到期'); assert.equal(h.page.data.requestId, 'expiry-trace') })
test('列表与详情共用的确认文本包含产品、日期、份数、金额及演示说明', () => { const h = harness(); for (const action of ['demo-pay', 'cancel']) { const text = booking.actionPrompt(h.row, action).content; for (const value of ['虚构景点', '演示票', '2026-10-21', '2份', '¥26.00', '演示']) assert.ok(text.includes(value), value) } assert.match(booking.actionPrompt(h.row, 'demo-pay').content, /不扣款/); assert.match(booking.actionPrompt(h.row, 'cancel').content, /不涉及真实退款/) })

test('列表操作响应丢失后可确认已经离开当前筛选或首页的订单', async t => {
  for (const [action, status, filter] of [['cancel', 'CANCELLED', 'PENDING_PAYMENT'], ['demo-pay', 'COMPLETED', '']]) {
    await t.test(status, async () => {
      const h = harness()
      h.page.data.page = 2
      h.page.data.type = 'TICKET'
      h.page.data.status = filter
      const endpoint = '/me/orders/' + h.row.orderNo
      const firstPageRow = { ...h.row, orderNo: 'T' + '3'.repeat(32) }
      h.respond(async (url, options) => {
        if (options?.method === 'POST') throw Object.assign(new Error('响应丢失'), { requestId: 'action-trace' })
        if (url === endpoint) return { ...h.row, status }
        return { items: [firstPageRow], total: 1 }
      })

      await h.page.act(h.event(action))

      const reads = h.calls.filter(([, options]) => options?.method !== 'POST').map(([url]) => url)
      assert.deepEqual(new Set(reads), new Set([endpoint, `/me/orders?page=1&size=10&type=TICKET&status=${filter}`]))
      assert.equal(reads.length, 2)
      assert.equal(h.calls.filter(([, options]) => options?.method === 'POST').length, 1)
      assert.equal(h.page.data.page, 1)
      assert.equal(h.page.data.items.length, 1)
      assert.equal(h.page.data.items[0].orderNo, firstPageRow.orderNo)
      assert.equal(h.page.data.error, '')
      assert.equal(h.page.data.requestId, '')
    })
  }
})

test('列表找不到原订单的实际结果时保留操作错误和追踪编号', async () => {
  const h = harness()
  const other = { ...h.row, orderNo: 'T' + '3'.repeat(32), status: 'CANCELLED' }
  h.respond(async (url, options) => {
    if (options?.method === 'POST') throw Object.assign(new Error('响应丢失'), { requestId: 'action-trace' })
    return url === '/me/orders/' + h.row.orderNo ? other : { items: [other], total: 1 }
  })

  await h.page.act(h.event('cancel'))

  assert.ok(h.calls.some(([url]) => url === '/me/orders/' + h.row.orderNo))
  assert.equal(h.page.data.error, '响应丢失')
  assert.equal(h.page.data.requestId, 'action-trace')
})

test('列表重读失败而补查确认成功时，用服务端状态修正原行并保留列表错误', async t => {
  for (const [action, status, filter] of [['demo-pay', 'CONFIRMED', ''], ['cancel', 'CANCELLED', 'PENDING_PAYMENT']]) {
    await t.test(status, async () => {
      const h = harness()
      const target = h.page.data.items[0]
      const other = { ...h.row, orderNo: 'T' + '3'.repeat(32) }
      const allowedActions = { demoPay: false, cancel: status === 'CONFIRMED' }
      h.page.data.items.push(other)
      h.page.data.type = 'TICKET'
      h.page.data.status = filter
      h.page.data.page = 2
      target.contactPhoneMasked = '*******1234'
      h.respond(async (url, options) => {
        if (options?.method === 'POST') throw Object.assign(new Error('响应丢失'), { requestId: 'action-trace' })
        if (url === '/me/orders/' + target.orderNo) {
          return { ...h.row, orderType: 'TICKET', status, allowedActions, contactPhone: '13800001234', contactName: '详情联系人' }
        }
        throw Object.assign(new Error('列表读取失败'), { requestId: 'list-trace' })
      })

      await h.page.act(h.event(action))

      assert.equal(h.page.data.error, '列表读取失败')
      assert.equal(h.page.data.requestId, 'list-trace')
      assert.equal(h.page.data.page, 2)
      assert.equal(h.page.data.items.at(-1), other)
      if (filter) {
        assert.equal(h.page.data.items.length, 1)
      } else {
        const updated = h.page.data.items[0]
        assert.equal(updated.status, status)
        assert.equal(updated.statusText, booking.labels[status])
        assert.deepEqual(updated.allowedActions, allowedActions)
        assert.equal(updated.contactPhoneMasked, '*******1234')
        assert.equal(updated.contactPhone, undefined)
        assert.equal(updated.contactName, undefined)
      }
      await h.page.act(h.event(action))
      assert.equal(h.calls.filter(([, options]) => options?.method === 'POST').length, 1)
    })
  }
})

test('住宿取消后列表刷新失败时显示服务端的退款进度和脱敏联系方式', async () => {
  const h = harness()
  const target = { ...h.row, orderNo: 'H' + '2'.repeat(32), orderType: 'HOTEL', status: 'CONFIRMED', contactPhoneMasked: '*******1234' }
  h.page.setData({ type: 'HOTEL', items: [target] })
  h.respond(async (url, options) => {
    if (options?.method === 'POST') {
      return {
        ...target, status: 'CANCELLED', refundStatus: 'NOT_REQUESTED', contactPhone: '13800001234',
        allowedActions: { demoPay: false, cancel: false, requestRefund: true }
      }
    }
    throw new Error('列表读取失败')
  })
  await h.page.act({ currentTarget: { dataset: { number: target.orderNo, action: 'cancel' } } })
  const [latest] = h.page.data.items
  assert.equal(latest.status, 'CANCELLED')
  assert.equal(latest.paymentStatusText, '已模拟支付')
  assert.equal(latest.lodgingStatusText, '未入住')
  assert.equal(latest.refundStatusText, '待申请退款')
  assert.equal(latest.allowedActions.requestRefund, true)
  assert.equal(latest.contactPhoneMasked, '*******1234')
  assert.equal(latest.contactPhone, undefined)
  assert.equal(h.page.data.error, '列表读取失败')
})

test('列表按编号补查期间离开、换账号或切换筛选，迟到结果不会写入操作错误', async t => {
  for (const transition of ['离开', '换账号', '切换筛选']) {
    await t.test(transition, async () => {
      const h = harness()
      let finish, started
      const reading = new Promise(resolve => { started = resolve })
      h.respond(async (url, options) => {
        if (options?.method === 'POST') throw Object.assign(new Error('响应丢失'), { requestId: 'action-trace' })
        if (url === '/me/orders/' + h.row.orderNo) return new Promise(resolve => { finish = resolve; started() })
        if (url.endsWith('status=CONFIRMED')) throw Object.assign(new Error('筛选读取失败'), { requestId: 'filter-trace' })
        return { items: [], total: 0 }
      })

      const operation = h.page.act(h.event('cancel'))
      await reading
      if (transition === '离开') h.page.onHide()
      if (transition === '换账号') h.identity({ profile: { id: '8' } })
      if (transition === '切换筛选') {
        h.page.data.status = 'CONFIRMED'
        await h.page.load(true)
      }
      finish(h.row)
      await operation

      assert.equal(h.page.data.error, transition === '切换筛选' ? '筛选读取失败' : '')
      assert.equal(h.page.data.requestId, transition === '切换筛选' ? 'filter-trace' : '')
      assert.equal(h.page.data.actingOrderNo, '')
    })
  }
})

test('退款筛选与订单状态互斥，保留当前业务类型，清空筛选可恢复', async () => {
  const h = harness()
  await h.page.onShow()
  await h.page.typeChanged({ currentTarget: { dataset: { type: 'TICKET' } } })
  await h.page.refundChanged({ detail: { value: h.page.data.refundOptions.indexOf('退款待审核') } })
  assert.match(h.calls.at(-1)[0], /type=TICKET&status=&refundStatus=PENDING$/)
  await h.page.filter({ detail: { value: h.page.data.statusOptions.indexOf('待使用') } })
  assert.match(h.calls.at(-1)[0], /type=TICKET&status=CONFIRMED$/)
  assert.equal(h.page.data.refundIndex, 0)
  await h.page.clearFilters()
  assert.equal(h.page.data.type, '')
})

test('我的页四个角标只接受固定入口，列表首次查询和两个选择器保持一致', async () => {
  for (const [queue, type, status, refundStatus, label] of [
    ['pendingPayment', '', 'PENDING_PAYMENT', '', '待支付'],
    ['pendingTicket', 'TICKET', 'CONFIRMED', '', '待使用'],
    ['pendingHotel', 'HOTEL', 'CONFIRMED', '', '待入住'],
    ['pendingRefund', '', '', 'PENDING', '退款待审核'],
    ['__proto__', '', '', '', '全部状态'],
    ['pendingTicket&userId=9', '', '', '', '全部状态']
  ]) {
    const h = harness({ queue, userId: '9', keyword: '不可透传' })
    await h.page.onShow()
    const data = h.page.data
    assert.equal(data.statusOptions[data.statusIndex], refundStatus ? '全部状态' : label)
    assert.equal(data.refundOptions[data.refundIndex], refundStatus ? label : '全部售后')
    const suffix = refundStatus ? '&refundStatus=' + refundStatus : ''
    assert.equal(h.calls[0][0], '/me/orders?page=1&size=10&type=' + type + '&status=' + status + suffix)
  }
})

test('订单关键字编码、组合筛选、分页和清除均使用已提交的条件', async () => {
  const h = harness({ queue: 'pendingRefund' })
  const keyword = '鼓浪屿 & 100% + #?='
  h.respond(async () => ({ items: [h.row], total: 20 }))
  h.page.keywordInput({ detail: { value: '  ' + keyword + ' ' } })
  assert.equal(h.calls.length, 0)
  await h.page.search()
  assert.equal(h.page.data.keyword, keyword)
  await h.page.typeChanged({ currentTarget: { dataset: { type: 'TICKET' } } })
  h.page.keywordInput({ detail: { value: '修改中' } })
  await h.page.onReachBottom()
  for (const [index, [url]] of h.calls.entries()) {
    const params = new URL(url, 'http://localhost').searchParams
    assert.equal(params.get('page'), index === 2 ? '2' : '1')
    assert.equal(params.get('type'), index ? 'TICKET' : '')
    assert.equal(params.get('refundStatus'), 'PENDING')
    assert.equal(params.get('keyword'), keyword)
  }
  await h.page.clearKeyword()
  assert.equal(h.calls.at(-1)[0], '/me/orders?page=1&size=10&type=TICKET&status=&refundStatus=PENDING')
  assert.equal(h.page.data.searchDraft, '')
  await h.page.search({ detail: { value: h.row.orderNo } })
  assert.ok(h.calls.at(-1)[0].endsWith('&keyword=' + h.row.orderNo))
  await h.page.clearFilters()
  assert.equal(h.calls.at(-1)[0], '/me/orders?page=1&size=10&type=&status=')
  assert.equal(h.page.data.keyword, '')
})

test('搜索接受 64 个字符，超限不发请求，纯空格移除关键字', async () => {
  const h = harness()
  const text = '山'.repeat(63) + '🌊'
  await h.page.search({ detail: { value: text } })
  await h.page.search({ detail: { value: text + '海' } })
  assert.equal(h.calls.length, 1)
  assert.match(h.page.data.searchError, /64/)
  assert.equal(h.page.data.keyword, text)
  await h.page.search({ detail: { value: '山\n海' } })
  assert.match(h.page.data.searchError, /控制字符/)
  assert.equal(h.calls.length, 1)
  await h.page.search({ detail: { value: '   ' } })
  assert.equal(h.page.data.searchError, '')
  assert.equal(h.page.data.keyword, '')
  assert.ok(!h.calls.at(-1)[0].includes('keyword='))
})

test('旧搜索迟到不能覆盖新搜索，弱网重试和从详情返回保留已提交关键字', async () => {
  const h = harness({ queue: 'pendingTicket' })
  let finish
  h.respond(() => new Promise(resolve => { finish = resolve }))
  const old = h.page.search({ detail: { value: '旧搜索' } })
  h.respond(async () => { throw new Error('断网') })
  await h.page.search({ detail: { value: '海岛' } })
  assert.equal(h.page.data.items.length, 0)
  assert.equal(h.page.data.error, '断网')
  h.respond(async () => ({ items: [h.row], total: 1 }))
  await h.page.retry()
  h.page.open(h.event(''))
  h.page.onHide()
  await h.page.onShow()
  finish({ items: [], total: 0 })
  await old
  assert.equal(h.page.data.items.length, 1)
  assert.equal(h.page.data.error, '')
  for (const [url] of h.calls.slice(1)) assert.equal(url, '/me/orders?page=1&size=10&type=TICKET&status=CONFIRMED&keyword=' + encodeURIComponent('海岛'))
})

test('切换账号或同账号重新登录，旧订单、关键字和未提交草稿均不得带入新会话', async () => {
  for (const id of ['7', '8']) {
    const h = harness()
    let finish
    h.respond(() => new Promise(resolve => { finish = resolve }))
    const old = h.page.search({ detail: { value: h.row.orderNo } })
    h.page.keywordInput({ detail: { value: '旧账号的搜索草稿' } })
    h.identity({ profile: { id }, token: 'changed-session' })
    finish({ items: [h.row], total: 1 })
    await old
    assert.equal(h.page.data.items.length, 0)
    assert.equal(h.page.data.keyword, '')
    assert.equal(h.page.data.searchDraft, '')
    h.respond(async () => ({ items: [], total: 0 }))
    await h.page.onShow()
    assert.equal(h.calls.at(-1)[0], '/me/orders?page=1&size=10&type=&status=')
  }
})

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const booking = require('../miniprogram/utils/booking')
const pendingBooking = require('../miniprogram/utils/pending-booking')
let nextId = 0
function harness(storage = new Map()) {
  let definition, confirm = async () => true, responder = async () => ({ orderNo: 'T' + '1'.repeat(32) })
  const requests = [], navigation = [], logins = [], scrolls = [], app = { globalData: { logoutVersion: 0 } }
  let identity = { profile: { id: '7' } }, navigationFailure
  const source = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/booking/index.js'), 'utf8')
  const dependencies = {
    '../../utils/api': { request: async (url, options) => { requests.push({ url, body: structuredClone(options?.data), auth: options?.auth }); return responder(url, options) } },
    '../../utils/session': { get: () => identity },
    '../../utils/login-flow': { open: (target, onFailure) => {
      if (identity) return true
      logins.push(target)
      navigationFailure = onFailure
      return false
    } },
    '../../utils/pending-booking': require('../miniprogram/utils/pending-booking'),
    '../../utils/behavior': { uuid: () => 'request-' + ++nextId },
    '../../utils/ticket-availability': require('../miniprogram/utils/ticket-availability'),
    '../../utils/booking': { ...booking, confirm: (...args) => confirm(...args), day: (offset = 0) => new Date(Date.UTC(2026, 9, 19 + offset)).toISOString().slice(0, 10) }
  }
  vm.runInNewContext(source, { require: name => dependencies[name], Page: value => { definition = value }, getApp: () => app,
    wx: { getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key), redirectTo: value => { navigation.push(value); value.success?.() }, navigateTo() {}, pageScrollTo: value => scrolls.push(value.selector) }, console })
  const page = { ...definition, data: structuredClone(definition.data), _alive: true, _visible: true, _scenicId: '1', _userId: '7', _logoutVersion: 0,
    setData(value, callback) { Object.assign(this.data, value); callback?.() } }
  Object.assign(page.data, { loading: false, calendarStatus: 'ready', scenicName: '三坊七巷', tickets: [{ id: '2', name: '演示票种' }], selected: { date: '2026-10-21', priceCents: 1200, saleStatus: 'OPEN', bookable: true, availableCount: 10 }, quantity: 2, amountText: '¥24.00', contactName: ' 测试联系人 ', contactPhone: '13800001234' })
  return {
    page, requests, navigation, logins, scrolls, app, identity, post: () => requests.filter(request => request.url === '/orders'),
    setIdentity: value => { identity = value }, respond: value => { responder = value }, confirm: value => { confirm = value },
    hide: () => page.onHide?.(),
    failLoginNavigation: () => navigationFailure(),
    open(options) {
      page.data = structuredClone(definition.data)
      const ready = page.onLoad(options)
      page.onShow()
      return ready
    }
  }
}
test('直接打开旧门票链接，从景点接口获取真实景点名并在确认前展示', async () => {
  const h = harness()
  h.respond(async url => {
    if (url === '/spots/1') return { name: '鼓浪屿' }
    if (url === '/spots/1/tickets') return [{ id: '2', name: '演示成人票' }]
    if (url.startsWith('/tickets/2/calendar?')) return [{ date: '2026-10-21', priceCents: 1200, bookable: true, saleStatus: 'OPEN', availableCount: 10 }]
    assert.fail('取消确认后不可写入订单')
  })
  await h.open({ scenicId: '1' })
  assert.equal(h.page.data.scenicName, '鼓浪屿')
  assert.equal(h.requests[0].auth, false)
  h.page.quantityChanged({ currentTarget: { dataset: { value: 2 } } })
  h.page.nameChanged({ detail: { value: '测试联系人' } })
  h.page.phoneChanged({ detail: { value: '13800001234' } })
  h.confirm(async options => {
    assert.match(options.content, /鼓浪屿.*演示成人票.*2026-10-21.*2份.*24\.00/)
    return false
  })
  await h.page.submit()
  assert.deepEqual(h.requests.map(request => request.url.split('?')[0]), ['/spots/1', '/spots/1/tickets', '/tickets/2/calendar'])
})
test('景点名加载失败呈现重试状态并阻止提交，重试后继续使用表单', async () => {
  const h = harness()
  const available = async url => {
    if (url === '/spots/1') return { name: '三坊七巷' }
    if (url === '/spots/1/tickets') return [{ id: '2', name: '演示成人票' }]
    return [{ date: '2026-10-21', priceCents: 1200, bookable: true, saleStatus: 'OPEN', availableCount: 10 }]
  }
  h.respond(available)
  await h.open({ scenicId: '1', ticketProductId: '2' })
  h.page.nameChanged({ detail: { value: ' 测试联系人 ' } })
  h.respond(async url => {
    if (url === '/spots/1') throw Object.assign(new Error('景点读取失败'), { requestId: 'scenic-read' })
    return [{ id: '2', name: '演示成人票' }]
  })
  await h.page.load()
  assert.equal(h.page.data.ticketListFailed, true)
  assert.equal(h.page.data.requestId, 'scenic-read')
  await h.page.submit()
  assert.equal(h.requests.some(request => request.url === '/orders'), false)
  h.respond(available)
  await h.page.load()
  assert.equal(h.page.data.ticketListFailed, false)
  assert.equal(h.page.data.contactName, ' 测试联系人 ')
  assert.equal(h.page.data.selected.date, '2026-10-21')
})
test('游客切票种后登录返回原页面，保留当前票种、日期、份数和联系人', async () => {
  const h = harness()
  h.setIdentity(null)
  h.page._userId = undefined
  h.page._productId = '2'
  h.page.data.tickets.push({ id: '3', name: '演示儿童票' })
  h.page.data.ticketIndex = 1
  h.page.onShow()
  assert.equal(h.page.data.loggedIn, false)
  await h.page.submit()
  assert.deepEqual(h.logins, ['/pages/booking/index?scenicId=1&ticketProductId=2'])
  assert.deepEqual(h.requests, [])
  h.setIdentity({ profile: { id: '8' } })
  h.page.onShow()
  assert.equal(h.page.data.loggedIn, true)
  assert.equal(h.page.data.ticketIndex, 1)
  assert.equal(h.page.data.selected.date, '2026-10-21')
  assert.equal(h.page.data.quantity, 2)
  assert.equal(h.page.data.contactName, ' 测试联系人 ')
  assert.equal(h.page.data.contactPhone, '13800001234')
  assert.deepEqual(h.requests, [])
  await h.page.submit()
  assert.equal(h.requests[0].body.ticketProductId, '3')
})
test('联系人上方的登录入口只请求登录，失败或返回后可以重试且不提交订单', async () => {
  const h = harness()
  h.setIdentity(null)
  h.page._userId = undefined
  h.page.data.contactName = ''
  h.page.data.contactPhone = ''
  h.page.data.selected.availableCount = 0
  h.page.onShow()
  h.confirm(async () => assert.fail('仅登录不可弹出预订确认'))

  h.page.openLogin()
  await h.page.submit()
  assert.deepEqual(h.logins, ['/pages/booking/index?scenicId=1'])

  h.failLoginNavigation()
  h.page.openLogin()
  assert.equal(h.logins.length, 2)
  h.page.onShow()
  h.page.openLogin()
  assert.equal(h.logins.length, 3)

  h.setIdentity({ profile: { id: '8' } })
  h.page.onShow()
  h.page.openLogin()
  assert.equal(h.page.data.loggedIn, true)
  assert.equal(h.logins.length, 3)
  assert.equal(h.page.data.selected.date, '2026-10-21')
  assert.equal(h.page.data.quantity, 2)
  assert.equal(h.page.data.contactPhone, '')
  assert.deepEqual(h.requests, [])
})
test('订单响应丢失后锁定表单，重试复用完全相同的请求号与内容', async () => { const h = harness(); let n = 0; h.respond(async () => { if (++n === 1) throw new Error('模拟网络响应丢失'); return { orderNo: 'T' + '1'.repeat(32) } }); await h.page.submit(); assert.equal(h.page.data.uncertain, true); h.page.nameChanged({ detail: { value: '改动' } }); assert.equal(h.page.data.contactName, ' 测试联系人 '); await h.page.submit(); assert.deepEqual(h.requests[0].body, h.requests[1].body); assert.equal(h.requests[0].body.contactName, '测试联系人'); assert.equal(h.navigation.length, 1) })

test('门票重试遇到登录失效后，同账号恢复仍锁定表单并复用原请求', async () => {
  const h = harness()
  const orderNo = 'T' + '1'.repeat(32)
  h.page.onShow()
  h.respond(async () => {
    if (h.post().length === 1) throw new Error('订单已创建，响应丢失')
    if (h.post().length === 2) {
      h.setIdentity(null)
      throw Object.assign(new Error('登录已失效'), { code: 'UNAUTHENTICATED', statusCode: 401 })
    }
    return { orderNo }
  })

  await h.page.submit()
  assert.equal(h.page.data.uncertain, true)
  const original = h.post()[0].body
  h.confirm(async () => assert.fail('重试原预订无需再次确认'))
  await h.page.submit()
  assert.equal(h.page.data.loggedIn, false)
  assert.equal(h.navigation.length, 0)

  h.setIdentity(h.identity)
  h.page.onShow()
  assert.equal(h.page.data.uncertain, true)
  h.page.nameChanged({ detail: { value: '另外的联系人' } })
  h.page.phoneChanged({ detail: { value: '13900001234' } })
  assert.equal(h.page.data.contactName, ' 测试联系人 ')
  assert.equal(h.page.data.contactPhone, '13800001234')
  await h.page.submit()
  assert.deepEqual(h.post().map(request => request.body), [original, original, original])
  assert.equal(h.navigation.length, 1)
  assert.equal(h.navigation[0].url, '/pages/orders/detail?orderNo=' + orderNo)
})

test('门票待重试时直接换账号提交会清除旧联系人及请求', async () => {
  const h = harness()
  h.respond(async () => { throw new Error('响应丢失') })
  await h.page.submit()
  assert.equal(h.page.data.uncertain, true)
  const original = h.post()[0].body

  h.setIdentity({ profile: { id: '8' } })
  h.respond(async () => ({ orderNo: 'T' + '2'.repeat(32) }))
  await h.page.submit()
  assert.equal(h.post().length, 1)
  assert.equal(h.page.data.contactName, '')
  assert.equal(h.page.data.contactPhone, '')
  assert.equal(h.page.data.uncertain, false)

  h.page.nameChanged({ detail: { value: '新账号联系人' } })
  h.page.phoneChanged({ detail: { value: '13900001234' } })
  await h.page.submit()
  assert.equal(h.post().length, 2)
  assert.notEqual(h.post()[1].body.clientRequestId, original.clientRequestId)
  assert.equal(h.post()[1].body.contactName, '新账号联系人')
  assert.equal(h.post()[1].body.contactPhone, '13900001234')
})

test('服务器RETRY_LATER同样复用请求号，不能静默创建新单', async () => { const h = harness(); h.respond(async () => { throw Object.assign(new Error('稍后重试'), { code: 'RETRY_LATER', statusCode: 503 }) }); await h.page.submit(); await h.page.submit(); assert.equal(h.requests[0].body.clientRequestId, h.requests[1].body.clientRequestId); assert.equal(h.page.data.uncertain, true) })
test('PRICE_CHANGED保留联系人并重新确认，新价格使用新的请求号', async () => { const h = harness(); let n = 0, prompts = 0; h.confirm(async () => { prompts++; return true }); h.respond(async () => { if (++n === 1) throw Object.assign(new Error('改价'), { code: 'PRICE_CHANGED', details: { currentAmountCents: 3000 } }); return { orderNo: 'T' + '2'.repeat(32) } }); h.page.loadCalendar = async () => { h.page.data.selected.priceCents = 1500; h.page.recalculate() }; await h.page.submit(); assert.equal(h.page.data.contactName, ' 测试联系人 '); assert.match(h.page.data.priceNotice, /24.00.*30.00/); await h.page.submit(); assert.notEqual(h.requests[0].body.clientRequestId, h.requests[1].body.clientRequestId); assert.equal(h.requests[1].body.expectedAmountCents, 3000); assert.equal(prompts, 2) })

test('门票改价刷新期间换账号，旧日期请求失败后显示新报价', async () => {
  const h = harness()
  let rejectOldCalendar, resolveCurrentCalendar
  const oldCalendar = new Promise((_, reject) => { rejectOldCalendar = reject })
  const currentCalendar = new Promise(resolve => { resolveCurrentCalendar = resolve })
  const calendarUsers = []
  h.respond(async url => {
    if (url === '/orders') throw Object.assign(new Error('旧账号订单价格变化'), { code: 'PRICE_CHANGED', requestId: 'old-price-post' })
    assert.match(url, /^\/tickets\/2\/calendar\?/)
    const userId = h.identity.profile.id
    calendarUsers.push(userId)
    return userId === '7' ? oldCalendar : currentCalendar
  })

  const submission = h.page.submit()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calendarUsers, ['7'])
  h.identity.profile.id = '8'
  h.page.onShow()
  rejectOldCalendar(Object.assign(new Error('旧账号日历加载失败'), { requestId: 'old-calendar-get' }))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calendarUsers, ['7', '8'])
  assert.notEqual(h.page.data.requestId, 'old-calendar-get')
  assert.equal(h.page.data.priceNotice, '')

  resolveCurrentCalendar([{ date: '2026-10-21', priceCents: 1700, saleStatus: 'OPEN', bookable: true, availableCount: 10 }])
  await submission
  assert.equal(h.post().length, 1)
  assert.equal(h.page.data.calendarStatus, 'ready')
  assert.equal(h.page.data.amountText, '¥34.00')
  assert.equal(h.page.data.error, '')
  assert.equal(h.page.data.requestId, '')
  assert.equal(h.page.data.priceNotice, '')
})

test('STOCK_INSUFFICIENT刷新日期库存，失败不保留请求占用', async () => { const h = harness(); let refreshed = false; h.respond(async () => { throw Object.assign(new Error('无票'), { code: 'STOCK_INSUFFICIENT' }) }); h.page.loadCalendar = async () => { refreshed = true }; await h.page.submit(); assert.equal(refreshed, true); assert.equal(h.page._request, null); assert.equal(h.page.data.uncertain, false); assert.equal(h.page.data.contactPhone, '13800001234') })
test('确认弹窗尚未关闭时，连续点击只弹一次且只生成一个请求', async () => { const h = harness(); let complete, prompts = 0; h.confirm(() => { prompts++; return new Promise(resolve => { complete = resolve }) }); const first = h.page.submit(); await h.page.submit(); assert.equal(prompts, 1); assert.equal(h.requests.length, 0); complete(true); await first; assert.equal(h.requests.length, 1) })
test('迟到的门票确认在离开页面或更改登录身份后不会提交', async t => {
  for (const [name, transition] of [
    ['取消确认', () => false],
    ['卸载页面', h => h.page.onUnload()],
    ['隐藏页面', h => h.hide()],
    ['隐藏后返回', h => { h.hide(); h.page.onShow() }],
    ['明确退出后以同账号登录', h => { h.app.globalData.logoutVersion++ }],
    ['切换账号', h => { h.identity.profile.id = '8' }]
  ]) {
    await t.test(name, async () => {
      const h = harness()
      let resolveConfirmation
      h.confirm(() => new Promise(resolve => { resolveConfirmation = resolve }))
      const first = h.page.submit()
      assert.equal(h.post().length, 0)
      resolveConfirmation(transition(h) !== false)
      await first
      assert.equal(h.post().length, 0)
    })
  }
})

test('门票已发送请求在离开页面后保留原内容并锁定表单', async t => {
  for (const [name, finish] of [
    ['隐藏时收到成功', (h, resolve) => resolve({ orderNo: 'T' + '1'.repeat(32) })],
    ['返回后收到成功', (h, resolve) => { h.page.onShow(); resolve({ orderNo: 'T' + '1'.repeat(32) }) }],
    ['隐藏时响应丢失', (h, resolve, reject) => reject(new Error('模拟网络响应丢失'))],
    ['短暂失去会话时收到成功', (h, resolve) => { h.setIdentity(null); resolve({ orderNo: 'T' + '1'.repeat(32) }) }]
  ]) {
    await t.test(name, async () => {
      const h = harness()
      let resolveOrder, rejectOrder
      h.respond(() => new Promise((resolve, reject) => { resolveOrder = resolve; rejectOrder = reject }))
      const first = h.page.submit()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(h.post().length, 1)
      h.hide()
      finish(h, resolveOrder, rejectOrder)
      await first
      assert.equal(h.navigation.length, 0)
      assert.equal(h.page.data.submitting, false)
      assert.equal(h.page.data.uncertain, true)
      h.page.nameChanged({ detail: { value: '改动' } })
      assert.equal(h.page.data.contactName, ' 测试联系人 ')
      h.setIdentity(h.identity)
      h.page.onShow()
      h.confirm(async () => assert.fail('原请求重试无需再次确认'))
      h.respond(async () => ({ orderNo: 'T' + '1'.repeat(32) }))
      await h.page.submit()
      assert.equal(h.post().length, 2)
      assert.deepEqual(h.post()[1].body, h.post()[0].body)
      assert.equal(h.navigation.length, 1)
    })
  }
})

test('明确退出或切换账号后旧门票结果不会触发导航或恢复旧请求', async t => {
  for (const [name, changeAccount] of [
    ['明确退出后以同账号登录', h => { h.app.globalData.logoutVersion = 1 }],
    ['切换账号', h => { h.identity.profile.id = '8' }]
  ]) {
    await t.test(name, async () => {
      const h = harness()
      let resolveOrder
      h.respond(() => new Promise(resolve => { resolveOrder = resolve }))
      const first = h.page.submit()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(h.post().length, 1)
      changeAccount(h)
      h.page.onShow()
      resolveOrder({ orderNo: 'T' + '1'.repeat(32) })
      await first
      assert.equal(h.navigation.length, 0)
      assert.equal(h.page.data.uncertain, false)
      assert.equal(h.page._request, null)
      assert.equal(h.page.data.submitting, false)
    })
  }
})
test('明确退出或切换账号会清除联系人字段错误和未确认请求', () => {
  const h = harness()
  h.page._request = { clientRequestId: 'prior' }
  Object.assign(h.page.data, { uncertain: true, contactPhoneError: '旧手机号错误' })
  h.app.globalData.logoutVersion = 1
  h.page.onShow()
  assert.equal(h.page.data.contactPhone, '')
  assert.equal(h.page.data.contactPhoneError, '')
  assert.equal(h.page._request, null)
  Object.assign(h.page.data, { contactName: '新草稿', contactNameError: '旧姓名错误' })
  h.identity.profile.id = '8'
  h.page.onShow()
  assert.equal(h.page.data.contactName, '')
  assert.equal(h.page.data.contactNameError, '')
})

test('门票姓名有效而手机号无效时只标记手机号，库存不足仍阻止提交', async () => {
  const h = harness()
  h.confirm(async () => assert.fail('无效联系人或余票不足时不可弹出确认'))
  h.page.phoneChanged({ detail: { value: '123' } })
  assert.equal(h.page.data.contactPhoneError, '')
  await h.page.submit()
  assert.equal(h.page.data.contactNameError, '')
  assert.match(h.page.data.contactPhoneError, /手机号/)
  assert.equal(h.page.data.error, '')
  assert.deepEqual(h.scrolls, ['#ticket-contact-phone-field'])
  h.page.phoneChanged({ detail: { value: '13800001234' } })
  assert.equal(h.page.data.contactPhoneError, '')
  h.page.data.selected.availableCount = 1
  await h.page.submit()
  assert.match(h.page.data.error, /余票/)
  assert.equal(h.requests.length, 0)
})

test('门票两个字段都无效时定位姓名，逐一改正且保留接口错误信息', async () => {
  const h = harness()
  h.confirm(async () => assert.fail('联系人无效时不可弹出确认'))
  h.page.nameChanged({ detail: { value: '   ' } })
  h.page.phoneChanged({ detail: { value: '123' } })
  Object.assign(h.page.data, { error: '上次提交失败', requestId: 'last-order' })
  await h.page.submit()
  assert.match(h.page.data.contactNameError, /姓名/)
  assert.match(h.page.data.contactPhoneError, /手机号/)
  assert.deepEqual(h.scrolls, ['#ticket-contact-name-field'])
  h.page.nameChanged({ detail: { value: '测试联系人' } })
  assert.equal(h.page.data.contactNameError, '')
  assert.match(h.page.data.contactPhoneError, /手机号/)
  h.page.phoneChanged({ detail: { value: '13800001234' } })
  assert.equal(h.page.data.contactPhoneError, '')
  assert.equal(h.page.data.error, '上次提交失败')
  assert.equal(h.page.data.requestId, 'last-order')
  assert.equal(h.requests.length, 0)
  const wxml = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/booking/index.wxml'), 'utf8')
  assert.match(wxml, /id="ticket-contact-name-field"[^>]*>[\s\S]*?<input[^>]*bindinput="nameChanged"[^>]*\/>\s*<[^>]*>\{\{contactNameError\}\}/)
  assert.match(wxml, /id="ticket-contact-phone-field"[^>]*>[\s\S]*?<input[^>]*bindinput="phoneChanged"[^>]*\/>\s*<[^>]*>\{\{contactPhoneError\}\}/)
})

test('页面卸载并冷启动后按原账号找回已落库的预订，库存不足时也不重复提交', async () => {
  const storage = new Map()
  const first = harness(storage)
  first.respond(async () => { throw new Error('回包丢失') })
  await first.page.submit()
  const requestId = first.post()[0].body.clientRequestId
  assert.deepEqual([...storage.values()], [requestId])
  first.page.onUnload()
  const second = harness(storage, false)
  const orderNo = 'T' + '2'.repeat(32)
  second.respond(async url => {
    assert.equal(new URLSearchParams(url.split('?')[1]).get('clientRequestId'), requestId)
    return { items: [{ orderNo }], clientRequestId: requestId }
  })
  await second.page.recoverBooking()
  assert.equal(second.navigation[0].url, '/pages/orders/detail?orderNo=' + orderNo)
  assert.equal(second.post().length, 0)
  assert.equal(storage.size, 0)
})

test('重进时上次请求尚未落库，同一业务操作继续使用原号', async () => {
  const storage = new Map()
  const first = harness(storage)
  first.respond(async () => { throw new Error('timeout') })
  await first.page.submit()
  const requestId = first.post()[0].body.clientRequestId
  first.page.onUnload()
  const next = harness(storage, false)
  next.respond(async url => url === '/orders'
    ? { orderNo: 'T' + '3'.repeat(32) } : { items: [], clientRequestId: requestId })
  await next.page.recoverBooking()
  assert.equal(storage.size, 1)
  await next.page.submit()
  assert.equal(next.post()[0].body.clientRequestId, requestId)
  assert.equal(storage.size, 0)
})

test('会话到期使核对失败时，解除等待状态并允许重新登录', async () => {
  const storage = new Map()
  const h = harness(storage)
  h.page.syncUser()
  storage.set(h.page.receiptKey('7'), 'previous')
  h.respond(async () => {
    h.setIdentity(null)
    throw Object.assign(new Error('请重新登录'), { code: 'UNAUTHENTICATED', statusCode: 401 })
  })
  await h.page.recoverBooking()
  assert.equal(h.page.data.recovering, false)
  assert.equal(h.page.data.loggedIn, false)
  assert.equal(storage.get(h.page.receiptKey('7')), 'previous')
  await h.page.submit()
  assert.deepEqual(h.logins, ['/pages/booking/index?scenicId=1'])
})

test('已核对过的预订请求遇到迟到的 409，仍以原请求号重试', async () => {
  const storage = new Map()
  const h = harness(storage)
  const key = h.page.receiptKey('7')
  storage.set(key, 'previous')
  h.respond(async url => {
    if (url === '/orders') throw Object.assign(new Error('已关售'), { code: 'DEADLINE_PASSED', statusCode: 409 })
    return { items: [], clientRequestId: 'previous' }
  })
  await h.page.recoverBooking()
  // The first page can consume the storage receipt after this page's empty GET response.
  storage.delete(key)
  await h.page.submit()
  assert.equal(h.post()[0].body.clientRequestId, 'previous')
  assert.equal(storage.get(key), 'previous')
  h.respond(async () => ({ orderNo: 'T' + 'c'.repeat(32) }))
  await h.page.submit()
  assert.equal(h.post()[1].body.clientRequestId, 'previous')
  assert.equal(storage.size, 0)
})

test('常用和备用本地端口共用一份待核对订单，各隔离环境与账号保持独立', () => {
  const key = (port, owner = '7') => pendingBooking.storageKey({ apiBase: `http://127.0.0.1:${port}/api/v1` }, owner, 'ticket:1')
  assert.equal(key(8081), key(18081))
  assert.notEqual(key(8081), key(18095))
  assert.notEqual(key(8081), key(8081, '8'))
})

test('门票日历只查询后台配置的预订天数', async () => {
  const h = harness()
  h.respond(async url => {
    if (url === '/spots/1') return { name: '鼓浪屿' }
    if (url.endsWith('/tickets')) return [{ id: '2', name: '门票', bookingWindowDays: 30 }]
    assert.equal(new URLSearchParams(url.split('?')[1]).get('endDate'), '2026-11-17')
    return []
  })
  await h.open({ scenicId: '1' })
  assert.equal(h.page.data.maxDate, '2026-11-17')
  assert.equal(h.page.data.calendarStatus, 'ready')
})

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
function harness() {
  let definition, nextId = 0, confirm = async () => true, responder = async () => ({ orderNo: 'T' + '1'.repeat(32) })
  const requests = [], navigation = [], logins = [], app = { globalData: {} }
  let identity = { profile: { id: '7' } }
  const source = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/booking/index.js'), 'utf8')
  const dependencies = {
    '../../utils/api': { request: async (url, options) => { requests.push({ url, body: structuredClone(options?.data), auth: options?.auth }); return responder(url, options) } },
    '../../utils/session': { get: () => identity },
    '../../utils/login-flow': { open: target => { if (!identity) logins.push(target); return Boolean(identity) } },
    '../../utils/behavior': { uuid: () => 'request-' + ++nextId },
    '../../utils/ticket-availability': require('../miniprogram/utils/ticket-availability'),
    '../../utils/booking': { confirm: (...args) => confirm(...args), money: value => '¥' + (value / 100).toFixed(2), day: () => '2026-10-19' }
  }
  vm.runInNewContext(source, { require: name => dependencies[name], Page: value => { definition = value }, getApp: () => app, wx: { redirectTo: value => navigation.push(value), navigateTo() {} }, console })
  const page = { ...definition, data: structuredClone(definition.data), _alive: true, _scenicId: '1', _userId: '7', _logoutVersion: 0, setData(value) { Object.assign(this.data, value) } }
  Object.assign(page.data, { loading: false, calendarStatus: 'ready', scenicName: '三坊七巷', tickets: [{ id: '2', name: '演示票种' }], selected: { date: '2026-10-21', priceCents: 1200, bookable: true, availableCount: 10 }, quantity: 2, amountText: '¥24.00', contactName: ' 测试联系人 ', contactPhone: '13800001234' })
  return {
    page, requests, navigation, logins, app, identity,
    setIdentity: value => { identity = value }, respond: value => { responder = value }, confirm: value => { confirm = value },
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
test('订单响应丢失后锁定表单，重试复用完全相同的请求号与内容', async () => { const h = harness(); let n = 0; h.respond(async () => { if (++n === 1) throw new Error('模拟网络响应丢失'); return { orderNo: 'T' + '1'.repeat(32) } }); await h.page.submit(); assert.equal(h.page.data.uncertain, true); h.page.nameChanged({ detail: { value: '改动' } }); assert.equal(h.page.data.contactName, ' 测试联系人 '); await h.page.submit(); assert.deepEqual(h.requests[0].body, h.requests[1].body); assert.equal(h.requests[0].body.contactName, '测试联系人'); assert.equal(h.navigation.length, 1) })
test('服务器RETRY_LATER同样复用请求号，不能静默创建新单', async () => { const h = harness(); h.respond(async () => { throw Object.assign(new Error('稍后重试'), { code: 'RETRY_LATER', statusCode: 503 }) }); await h.page.submit(); await h.page.submit(); assert.equal(h.requests[0].body.clientRequestId, h.requests[1].body.clientRequestId); assert.equal(h.page.data.uncertain, true) })
test('PRICE_CHANGED保留联系人并重新确认，新价格使用新的请求号', async () => { const h = harness(); let n = 0, prompts = 0; h.confirm(async () => { prompts++; return true }); h.respond(async () => { if (++n === 1) throw Object.assign(new Error('改价'), { code: 'PRICE_CHANGED', details: { currentAmountCents: 3000 } }); return { orderNo: 'T' + '2'.repeat(32) } }); h.page.loadCalendar = async () => { h.page.data.selected.priceCents = 1500; h.page.recalculate() }; await h.page.submit(); assert.equal(h.page.data.contactName, ' 测试联系人 '); assert.match(h.page.data.priceNotice, /24.00.*30.00/); await h.page.submit(); assert.notEqual(h.requests[0].body.clientRequestId, h.requests[1].body.clientRequestId); assert.equal(h.requests[1].body.expectedAmountCents, 3000); assert.equal(prompts, 2) })
test('STOCK_INSUFFICIENT刷新日期库存，失败不保留请求占用', async () => { const h = harness(); let refreshed = false; h.respond(async () => { throw Object.assign(new Error('无票'), { code: 'STOCK_INSUFFICIENT' }) }); h.page.loadCalendar = async () => { refreshed = true }; await h.page.submit(); assert.equal(refreshed, true); assert.equal(h.page._request, null); assert.equal(h.page.data.uncertain, false); assert.equal(h.page.data.contactPhone, '13800001234') })
test('确认弹窗尚未关闭时，连续点击只弹一次且只生成一个请求', async () => { const h = harness(); let complete, prompts = 0; h.confirm(() => { prompts++; return new Promise(resolve => { complete = resolve }) }); const first = h.page.submit(); await h.page.submit(); assert.equal(prompts, 1); assert.equal(h.requests.length, 0); complete(true); await first; assert.equal(h.requests.length, 1) })
test('取消确认以及离开页面后返回的确认都不会下单', async () => { const h = harness(); h.confirm(async () => false); await h.page.submit(); assert.equal(h.requests.length, 0); h.confirm(async () => { h.page._alive = false; return true }); await h.page.submit(); assert.equal(h.requests.length, 0) })
test('明确退出或切换账号会清除联系人和未确认请求', () => { const h = harness(); h.page._request = { clientRequestId: 'prior' }; h.page.data.uncertain = true; h.app.globalData.logoutVersion = 1; h.page.onShow(); assert.equal(h.page.data.contactPhone, ''); assert.equal(h.page._request, null); h.page.data.contactName = '新草稿'; h.identity.profile.id = '8'; h.page.onShow(); assert.equal(h.page.data.contactName, '') })
test('库存不足或手机格式错误时不会弹确认或调用订单接口', async () => { const h = harness(); let prompted = false; h.confirm(async () => { prompted = true; return true }); h.page.data.contactPhone = '123'; await h.page.submit(); assert.match(h.page.data.error, /手机号/); h.page.data.contactPhone = '13800001234'; h.page.data.selected.availableCount = 1; await h.page.submit(); assert.match(h.page.data.error, /余票/); assert.equal(prompted, false); assert.equal(h.requests.length, 0) })

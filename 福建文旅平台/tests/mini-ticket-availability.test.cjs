const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const availability = require('../miniprogram/utils/ticket-availability')

const money = value => '¥' + (value / 100).toFixed(2)
const day = (overrides = {}) => ({ date: '2026-10-21', priceCents: 1200, saleStatus: 'OPEN', availableCount: 10, bookable: true, ...overrides })
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const tick = () => new Promise(resolve => setImmediate(resolve))

function harness({ selected = day() } = {}) {
  let definition, serial = 0, prompts = 0, stopped = 0
  let responder = async url => url === '/orders' ? { orderNo: 'T' + '1'.repeat(32) } : []
  const requests = [], writes = [], navigation = []
  const dependencies = {
    '../../utils/api': { request: (url, options) => {
      requests.push({ url, body: options?.data && structuredClone(options.data) })
      return url === '/spots/1' ? Promise.resolve({ name: '三坊七巷' }) : responder(url, options)
    } },
    '../../utils/session': { get: () => ({ profile: { id: '7' } }) },
    '../../utils/login-flow': { open: () => true },
    '../../utils/behavior': { uuid: () => 'request-' + ++serial },
    '../../utils/ticket-availability': availability,
    '../../utils/booking': { money, day: offset => offset ? '2027-01-16' : '2026-10-19', confirm: async () => { prompts++; return true } }
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/booking/index.js'), 'utf8'), {
    require: name => { assert.ok(dependencies[name], `unexpected dependency: ${name}`); return dependencies[name] },
    Page: value => { definition = value }, getApp: () => ({ globalData: {} }),
    wx: { redirectTo: value => navigation.push(value), stopPullDownRefresh: () => { stopped++ }, navigateTo() {} }, console
  })
  const page = { ...definition, data: structuredClone(definition.data), _alive: true, _scenicId: '1', _sequence: 0, _calendarSequence: 0,
    setData(value) { writes.push(structuredClone(value)); Object.assign(this.data, value) } }
  Object.assign(page.data, { loading: false, calendarStatus: 'ready', tickets: [{ id: '2', name: '成人票' }, { id: '3', name: '儿童票' }], selected: selected && availability.format(selected, money), quantity: 2, contactName: ' 测试联系人 ', contactPhone: '13800001234' })
  page.recalculate()
  return { page, requests, writes, navigation, respond(fn) { responder = fn }, get prompts() { return prompts }, get stopped() { return stopped } }
}

test('UNCONFIGURED 保留未配置语义，显示暂无报价并提示更换日期', () => {
  const result = availability.format(day({ saleStatus: 'UNCONFIGURED', priceCents: null, availableCount: 0, bookable: false }), money)
  assert.equal(result.priceText, '暂无报价')
  assert.match(result.statusText, /尚未开放|未配置/)
  assert.match(result.statusText, /更换日期/)
  assert.doesNotMatch(result.statusText, /售罄|截止|暂停/)
  assert.equal(result.bookable, false)
})

for (const [name, overrides, expected, excluded] of [
  ['售罄', { availableCount: 0, bookable: false }, /售罄/, /截止|暂停/],
  ['暂停', { saleStatus: 'CLOSED', availableCount: 0, bookable: false }, /暂停/, /售罄|截止/],
  ['截止', { availableCount: 10, bookable: false }, /截止/, /售罄|暂停/]
]) test(`库存展示正确区分${name}`, () => {
  const result = availability.format(day(overrides), money)
  assert.match(result.statusText, expected)
  assert.doesNotMatch(result.statusText, excluded)
  assert.equal(result.priceText, '¥12.00')
})

test('合法零元票展示真实报价，且格式化不改动服务端对象', () => {
  const original = day({ priceCents: 0 }), snapshot = structuredClone(original)
  const result = availability.format(original, money)
  assert.equal(result.priceText, '¥0.00')
  assert.match(result.statusText, /10/)
  assert.deepEqual(original, snapshot)
})

test('日期加载失败及重试保留完整表单，恢复服务端新价格合计', async () => {
  const h = harness(), attempt = deferred()
  h.respond(() => attempt.promise)
  const loading = h.page.retryCalendar()
  assert.equal(h.page.data.calendarStatus, 'loading')
  assert.equal(h.page.data.amountText, '暂无报价')
  await h.page.submit()
  assert.equal(h.prompts, 0)
  attempt.reject(Object.assign(new Error('日历暂不可用'), { requestId: 'trace-calendar' }))
  await loading
  assert.equal(h.page.data.calendarStatus, 'error')
  assert.equal(h.page.data.requestId, 'trace-calendar')
  await h.page.submit()
  assert.equal(h.prompts, 0)
  h.respond(async () => [day({ priceCents: 1800 })])
  await h.page.retryCalendar()
  assert.equal(h.page.data.tickets[h.page.data.ticketIndex].id, '2')
  assert.equal(h.page.data.selected.date, '2026-10-21')
  assert.equal(h.page.data.quantity, 2)
  assert.equal(h.page.data.contactName, ' 测试联系人 ')
  assert.equal(h.page.data.contactPhone, '13800001234')
  assert.equal(h.page.data.amountText, '¥36.00')
  assert.equal(h.page.data.calendarStatus, 'ready')
  assert.equal(h.page.data.error, '')
  assert.equal(h.page.data.requestId, '')
  assert.ok(h.requests.every(request => request.url !== '/orders'))
})

test('有选择时重试保留原日期，即使另一天可订也不自动跳日', async () => {
  const h = harness()
  h.respond(async () => [day({ date: '2026-10-22', priceCents: 900 })])
  await h.page.retryCalendar()
  assert.equal(h.page.data.selected.date, '2026-10-21')
  assert.equal(h.page.data.selected.bookable, false)
  assert.equal(h.page.data.selected.priceText, '暂无报价')
  assert.equal(h.page.data.amountText, '暂无报价')
  await h.page.submit()
  assert.equal(h.prompts, 0)
})

test('所选日期变为售罄仍保留日期及原因，不选择其他可订日期', async () => {
  const h = harness()
  h.respond(async () => [day({ availableCount: 0, bookable: false }), day({ date: '2026-10-22' })])
  await h.page.retryCalendar()
  assert.equal(h.page.data.selected.date, '2026-10-21')
  assert.match(h.page.data.selected.statusText, /售罄/)
  assert.equal(h.page.data.amountText, '暂无报价')
})

test('初次无日期选择时默认首个可订日期，跳过未配置和售罄', async () => {
  const h = harness({ selected: null })
  h.respond(async () => [day({ date: '2026-10-19', saleStatus: 'UNCONFIGURED', bookable: false, priceCents: null }), day({ date: '2026-10-20', availableCount: 0, bookable: false }), day(), day({ date: '2026-10-22' })])
  await h.page.retryCalendar()
  assert.equal(h.page.data.selected.date, '2026-10-21')
  assert.equal(h.page.data.amountText, '¥24.00')
})

test('初次全未配置时显示具体日期及未开放原因，不能下单', async () => {
  const h = harness({ selected: null })
  h.respond(async () => [day({ saleStatus: 'UNCONFIGURED', priceCents: null, availableCount: 0, bookable: false })])
  await h.page.retryCalendar()
  assert.equal(h.page.data.selected.date, '2026-10-21')
  assert.match(h.page.data.selected.statusText, /尚未开放|未配置/)
  assert.equal(h.page.data.selected.priceText, '暂无报价')
  assert.equal(h.page.data.amountText, '暂无报价')
  await h.page.submit()
  assert.equal(h.prompts, 0)
})

test('空日历安全显示无报价，允许日后重试且不会提交', async () => {
  const h = harness({ selected: null })
  await h.page.retryCalendar()
  assert.equal(h.page.data.calendarStatus, 'ready')
  assert.equal(h.page.data.calendar.length, 0)
  assert.equal(h.page.data.selected, null)
  assert.equal(h.page.data.amountText, '暂无报价')
  await h.page.submit()
  assert.equal(h.prompts, 0)
  h.respond(async () => [day()])
  await h.page.retryCalendar()
  assert.equal(h.page.data.amountText, '¥24.00')
})

test('旧日历成功倒序返回不能覆盖新报价', async () => {
  const h = harness(), old = deferred(), fresh = deferred(); let count = 0
  h.respond(() => ++count === 1 ? old.promise : fresh.promise)
  const first = h.page.loadCalendar(), second = h.page.loadCalendar()
  fresh.resolve([day({ priceCents: 2100 })]); await second
  old.resolve([day({ priceCents: 700 })]); await first
  assert.equal(h.page.data.amountText, '¥42.00')
  assert.equal(h.page.data.selected.priceCents, 2100)
})

test('旧日历失败不能覆盖新成功，也不能恢复旧追踪号', async () => {
  const h = harness(), old = deferred(); let count = 0
  h.respond(() => ++count === 1 ? old.promise : Promise.resolve([day({ priceCents: 2100 })]))
  const first = h.page.loadCalendar(); await h.page.loadCalendar()
  old.reject(Object.assign(new Error('旧请求失败'), { requestId: 'obsolete' })); await first
  assert.equal(h.page.data.calendarStatus, 'ready')
  assert.equal(h.page.data.amountText, '¥42.00')
  assert.equal(h.page.data.error, '')
  assert.equal(h.page.data.requestId, '')
})

test('初次 load 的旧日历失败不能经外层 catch 覆盖换票种的新成功', async () => {
  const h = harness({ selected: null }), old = deferred()
  h.respond(url => url.startsWith('/spots/') ? Promise.resolve([{ id: '2', name: '成人票' }, { id: '3', name: '儿童票' }]) : url.startsWith('/tickets/2/') ? old.promise : Promise.resolve([day({ priceCents: 500 })]))
  const initial = h.page.load(); await tick()
  await h.page.ticketChanged({ detail: { value: '1' } })
  old.reject(Object.assign(new Error('旧票种失败'), { requestId: 'obsolete-load' })); await initial
  assert.equal(h.page.data.ticketIndex, 1)
  assert.equal(h.page.data.calendarStatus, 'ready')
  assert.equal(h.page.data.amountText, '¥10.00')
  assert.equal(h.page.data.error, '')
  assert.equal(h.page.data.requestId, '')
})

test('票种切换倒序返回保持最新票种及其报价', async () => {
  const h = harness(), old = deferred()
  h.respond(url => url.startsWith('/tickets/3/') ? old.promise : Promise.resolve([day({ priceCents: 1900 })]))
  const first = h.page.ticketChanged({ detail: { value: '1' } })
  await h.page.ticketChanged({ detail: { value: '0' } })
  old.resolve([day({ priceCents: 100 })]); await first
  assert.equal(h.page.data.ticketIndex, 0)
  assert.equal(h.page.data.amountText, '¥38.00')
})

test('全刷新成功后初次 load 的旧日历失败不能覆盖新报价', async () => {
  const h = harness(), old = deferred(); let calendars = 0
  h.respond(url => url.startsWith('/spots/') ? Promise.resolve([{ id: '2', name: '成人票' }]) : ++calendars === 1 ? old.promise : Promise.resolve([day({ priceCents: 2300 })]))
  const initial = h.page.load(); await tick()
  await h.page.load()
  old.reject(new Error('已被全刷新替代的日历')); await initial
  assert.equal(h.page.data.loading, false)
  assert.equal(h.page.data.calendarStatus, 'ready')
  assert.equal(h.page.data.amountText, '¥46.00')
  assert.equal(h.page.data.error, '')
})

test('票种列表刷新未返回时旧日历失败不能写入刷新中的状态', async () => {
  const h = harness(), old = deferred(), tickets = deferred()
  h.respond(url => url.startsWith('/spots/') ? tickets.promise : old.promise)
  const calendar = h.page.retryCalendar(), refresh = h.page.load()
  old.reject(Object.assign(new Error('已失效的日历'), { requestId: 'old-calendar' })); await calendar
  assert.equal(h.page.data.calendarStatus, 'loading')
  assert.equal(h.page.data.error, '')
  assert.equal(h.page.data.amountText, '暂无报价')
  tickets.resolve([]); await refresh
  assert.equal(h.page.data.calendarStatus, 'ready')
  assert.equal(h.page.data.selected, null)
})

for (const rejection of [false, true]) test(`页面卸载后日历${rejection ? '失败' : '成功'}不写入页面`, async () => {
  const h = harness(), pending = deferred()
  h.respond(() => pending.promise)
  const task = h.page.retryCalendar()
  h.page.onUnload(); const writes = h.writes.length
  if (rejection) pending.reject(new Error('late failure'))
  else pending.resolve([day({ priceCents: 9900 })])
  await task
  assert.equal(h.writes.length, writes)
})

test('结果不确定时刷新和日历重试不清除原请求，再提交复用完整原载荷', async () => {
  const h = harness(); let orders = 0
  h.respond(async url => {
    assert.equal(url, '/orders', '不确定状态不能发出刷新请求')
    if (++orders === 1) throw new Error('响应丢失')
    return { orderNo: 'T' + '2'.repeat(32) }
  })
  await h.page.submit()
  assert.equal(h.page.data.uncertain, true)
  const request = structuredClone(h.page._request)
  await h.page.load(); await h.page.retryCalendar(); await h.page.onPullDownRefresh()
  assert.equal(h.page._request.clientRequestId, request.clientRequestId)
  assert.equal(h.page.data.uncertain, true)
  await h.page.submit()
  assert.deepEqual(h.requests[0].body, h.requests[1].body)
  assert.equal(h.prompts, 1)
  assert.equal(h.navigation.length, 1)
})

for (const code of ['PRICE_CHANGED', 'STOCK_INSUFFICIENT']) test(`${code} 下单失败仍能真正重新加载报价而非被 submitting 锁阻挡`, async () => {
  const h = harness(); let orders = 0
  h.respond(async url => {
    if (url !== '/orders') return [day({ priceCents: 1700 })]
    if (++orders === 1) throw Object.assign(new Error(code), { code })
    return { orderNo: 'T' + '3'.repeat(32) }
  })
  await h.page.submit()
  assert.equal(h.page.data.calendarStatus, 'ready')
  assert.equal(h.page.data.amountText, '¥34.00')
  assert.equal(h.page.data.contactPhone, '13800001234')
  assert.equal(h.page._request, null)
  assert.equal(h.page.data.uncertain, false)
  await h.page.submit()
  const submitted = h.requests.filter(request => request.url === '/orders')
  assert.equal(submitted.length, 2)
  assert.notEqual(submitted[0].body.clientRequestId, submitted[1].body.clientRequestId)
  assert.equal(submitted[1].body.expectedAmountCents, 3400)
})

test('改价后的日历刷新失败允许重试，保留原日期联系人且加载失败期间禁用旧价下单', async () => {
  const h = harness(), pending = deferred(); let calendars = 0
  h.respond(async url => {
    if (url === '/orders') throw Object.assign(new Error('报价已变化'), { code: 'PRICE_CHANGED' })
    if (++calendars === 1) throw Object.assign(new Error('新报价加载失败'), { requestId: 'price-refresh' })
    return pending.promise
  })
  await h.page.submit()
  assert.equal(h.page.data.calendarStatus, 'error')
  assert.equal(h.page.data.amountText, '暂无报价')
  assert.equal(h.page.data.contactName, ' 测试联系人 ')
  assert.equal(h.page.data.contactPhone, '13800001234')
  assert.equal(h.page._request, null)
  await h.page.submit()
  assert.equal(h.requests.filter(request => request.url === '/orders').length, 1)
  const retry = h.page.retryCalendar()
  await h.page.submit()
  assert.equal(h.prompts, 1)
  assert.equal(h.requests.filter(request => request.url === '/orders').length, 1)
  pending.resolve([day({ date: '2026-10-20', priceCents: 100 }), day({ priceCents: 2500 })]); await retry
  assert.equal(h.page.data.selected.date, '2026-10-21')
  assert.equal(h.page.data.quantity, 2)
  assert.equal(h.page.data.contactPhone, '13800001234')
  assert.equal(h.page.data.amountText, '¥50.00')
  assert.equal(h.page.data.calendarStatus, 'ready')
  assert.equal(h.page.data.error, '')
})

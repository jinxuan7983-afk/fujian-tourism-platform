const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const hotel = require('../miniprogram/utils/hotel')
const booking = require('../miniprogram/utils/booking')
const base = { quantity: 2, nightCount: 3, bookable: false, amountCents: null, unavailableDates: ['2026-11-21', '2026-11-22'], days: [
  { date: '2026-11-20', saleStatus: 'OPEN', availableCount: 5, priceCents: 1000 },
  { date: '2026-11-21', saleStatus: 'UNCONFIGURED', availableCount: 0, priceCents: null },
  { date: '2026-11-22', saleStatus: 'OPEN', availableCount: 0, priceCents: 2500 }
] }
test('混合日期区分未开放报价和房量不足，保留已知价格且不虚构总额', () => {
  const view = hotel.availabilityView(base, booking.money)
  assert.deepEqual(view.affectedDays.map(day => [day.date, day.statusText]), [['2026-11-21', '尚未开放报价'], ['2026-11-22', '房量不足（剩余0间）']])
  assert.equal(view.days[1].hasPrice, false); assert.equal(view.days[1].subtotalText, '')
  assert.equal(view.days[2].subtotalText, '¥50.00'); assert.equal(view.hasAmount, false); assert.equal(view.amountText, '')
})
test('可订时显示服务端合计和所选间数，并以服务端可订状态为准', () => {
  const view = hotel.availabilityView({ ...base, days: [base.days[0]], bookable: true, unavailableDates: [], amountCents: 2000, nightCount: 1 }, booking.money)
  assert.equal(view.days[0].subtotalText, '¥20.00'); assert.equal(view.amountText, '¥20.00'); assert.equal(view.quantity, 2); assert.equal(view.bookable, true)
  const cutoff = hotel.availabilityView({ ...base, days: [base.days[0]], bookable: false, unavailableDates: [], amountCents: 2000 }, booking.money)
  assert.equal(cutoff.cutoffReached, true); assert.equal(cutoff.bookable, false)
})
test('提交结果不确定或提交中不能返回调整日期', () => {
  let definition, navigation = 0
  const deps = { '../../utils/api': {}, '../../utils/session': {}, '../../utils/login-flow': {}, '../../utils/booking': booking, '../../utils/hotel': hotel, '../../utils/behavior': {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/hotel/booking.js'), 'utf8'), { require: name => deps[name], Page: value => { definition = value }, getCurrentPages: () => [], wx: { redirectTo() { navigation++ }, navigateBack() { navigation++ } } })
  const page = { ...definition, data: { uncertain: true, submitting: false }, _options: { hotelId: '21' } }
  page.adjust(); page.data.uncertain = false; page.data.submitting = true; page.adjust(); assert.equal(navigation, 0)
  page.data.submitting = false; page._confirming = true; page.adjust(); assert.equal(navigation, 0)
  page._confirming = false; page.adjust(); assert.equal(navigation, 1)
})

test('详情异步报价和渲染回调不会在离开或主动滚动后触发过期定位', async () => {
  for (const mode of ['hide', 'unload', 'user-scroll', 'render-hide', 'success']) {
    let definition, resolveQuote, scrolls = 0
    const callbacks = []
    const deps = { '../../utils/api': { hotel: x => x, request: url => url.startsWith('/hotels/') ? Promise.resolve({ roomTypes: [{ id: '31' }] }) : new Promise(resolve => { resolveQuote = resolve }) }, '../../utils/booking': booking, '../../utils/hotel': hotel }
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/hotel/detail.js'), 'utf8'), { require: name => deps[name], Page: value => { definition = value }, wx: { pageScrollTo() { scrolls++ } } })
    const page = { ...definition, data: structuredClone(definition.data), setData(value, callback) { Object.assign(this.data, value); if (callback) callbacks.push(callback) } }
    page._alive = true; page._visible = true; page._scrollIntent = 0; page._sequence = 0; page._quoteSequence = 0; page._id = '21'; page._focusDates = true
    Object.assign(page.data, { checkIn: booking.day(1), checkOut: booking.day(2), quantity: 2 })
    const pending = page.load(); await new Promise(resolve => setImmediate(resolve))
    assert.equal(typeof resolveQuote, 'function')
    if (mode === 'hide') page.onHide(); if (mode === 'unload') page.onUnload(); if (mode === 'user-scroll') page.onPageScroll()
    resolveQuote({ ...base, days: [base.days[0]], unavailableDates: [], bookable: true, amountCents: 2000 })
    await pending
    if (mode === 'render-hide') page.onHide()
    callbacks.forEach(callback => callback())
    assert.equal(scrolls, mode === 'success' ? 1 : 0, mode)
  }
})

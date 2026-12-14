const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const ranges = require('../miniprogram/utils/hotel')
const realBooking = require('../miniprogram/utils/booking')
const today = '2026-11-15'
const selection = { checkIn: '2026-11-17', checkOut: '2026-11-19', quantity: 2, nightCount: 2 }
const quote = (extra = {}) => ({ ...selection, status: 'AVAILABLE', roomTypeId: '31', amountCents: 9600, bookableRoomTypeCount: 1, ...extra })
const roomAvailability = (roomTypeId, extra = {}) => ({ ...selection, roomTypeId, days: [], unavailableDates: [], bookable: true, amountCents: 9600, ...extra })
const card = (id = '21', extra = {}) => ({ id, name: '合成演示酒店', roomTypes: [], stayQuote: quote(extra) })
const response = (items = [card()], total = items.length) => ({ items, total })
const tick = () => new Promise(setImmediate)

function setup(file = 'list') {
  let definition
  const pending = [], navigation = [], scrolls = []
  const booking = { ...realBooking, day: (offset = 0) => ranges.addDays(today, offset) }
  const api = { request: (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject })), hotel: item => item }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, `../miniprogram/pages/hotel/${file}.js`), 'utf8'), {
    require: name => ({ '../../utils/api': api, '../../utils/booking': booking, '../../utils/hotel': ranges })[name],
    Page: value => { definition = value },
    wx: { navigateTo: options => navigation.push(options.url), pageScrollTo: options => scrolls.push(options), stopPullDownRefresh() {} }
  })
  const page = { ...definition, data: structuredClone(definition.data), setData(values, callback) { Object.assign(this.data, values); if (callback) callback() } }
  return { page, pending, navigation, booking, scrolls }
}

test('入住选择覆盖完整90天窗口，拒绝半组、无效日期与超过晚数间数', () => {
  assert.deepEqual(ranges.staySelection(selection, today), selection)
  const last = ranges.addDays(today, 89), checkout = ranges.addDays(today, 90)
  assert.ok(ranges.staySelection({ checkIn: last, checkOut: checkout, quantity: 5 }, today))
  for (const input of [
    { ...selection, quantity: undefined }, { ...selection, quantity: 0 }, { ...selection, quantity: 6 },
    { ...selection, checkIn: '2026-11-14' }, { ...selection, checkOut: selection.checkIn },
    { ...selection, checkIn: '2026-02-30' }, { ...selection, checkOut: '2026-12-02' },
    { checkIn: last, checkOut: ranges.addDays(today, 91), quantity: 1 }
  ]) assert.equal(ranges.staySelection(input, today), null)
})

test('起价视图仅使用匹配完整区间的服务端可订报价，合法零元保留', () => {
  assert.equal(ranges.stayQuoteView(quote(), selection, realBooking.money).amountText, '¥96.00')
  assert.equal(ranges.stayQuoteView(quote(), selection, realBooking.money).status, 'AVAILABLE')
  assert.equal(ranges.stayQuoteView(quote({ amountCents: 0 }), selection, realBooking.money).amountText, '¥0.00')
  for (const value of [null, quote({ amountCents: null }), quote({ amountCents: -1 }), quote({ quantity: 1 }), quote({ checkOut: '2026-11-18' }), quote({ roomTypeId: '' }), quote({ status: 'UNKNOWN' }), quote({ status: 'constructor' }), quote({ status: ['NO_ROOMS'] })]) {
    const result = ranges.stayQuoteView(value, selection, realBooking.money)
    assert.equal(result.available, false); assert.equal(result.amountText, ''); assert.equal(result.roomTypeId, '')
    assert.equal(result.status, null)
  }
  for (const status of ['UNAVAILABLE', 'NO_ROOMS', 'CUTOFF']) {
    const result = ranges.stayQuoteView(quote({ status, amountCents: 123 }), selection, realBooking.money)
    assert.equal(result.available, false); assert.equal(result.amountText, '')
    assert.equal(result.status, status)
    assert.doesNotMatch(result.statusText, /满房|¥/)
  }
  assert.equal(ranges.stayQuoteView(quote({ status: 'CUTOFF' }), selection, realBooking.money).statusText, '所选入住日已结束，请修改入住日期')
})

test('住宿列表区分匹配、已验证可订和未知报价，翻页与改期不混入旧结果', async () => {
  const { page, pending } = setup()
  page.onLoad(selection)
  pending[0].resolve(response([card('21', { status: 'UNAVAILABLE' }), card('22', { checkOut: '2026-11-18' }), card('23')], 5))
  await tick()
  assert.equal(page.data.total, 5)
  assert.equal(page.data.bookableCount, 1)
  assert.equal(page.data.unknownQuoteCount, 1)
  assert.equal(page.data.hasMore, true)

  page.onReachBottom()
  pending[1].resolve(response([card('24', { amountCents: 0 })], 5))
  await tick()
  assert.equal(page.data.bookableCount, 2)
  assert.equal(page.data.unknownQuoteCount, 1)

  page.onReachBottom()
  page.checkOutChanged({ detail: { value: '2026-11-20' } })
  assert.equal(page.data.bookableCount, 0)
  assert.equal(page.data.unknownQuoteCount, 0)
  pending[3].resolve(response([card('25', { checkOut: '2026-11-20', nightCount: 3, status: 'NO_ROOMS' })]))
  pending[2].resolve(response([card('25')], 5))
  await tick()
  assert.equal(page.data.total, 1)
  assert.equal(page.data.bookableCount, 0)
  assert.equal(page.data.unknownQuoteCount, 0)
  assert.equal(page.data.hasMore, false)
})

test('无可订提示提供返到日期控件的入口，不发起新查询', () => {
  const { page, pending, scrolls } = setup()
  page.onLoad(selection)
  page.adjustDates()
  assert.equal(scrolls[0].selector, '#hotel-list-dates')
  assert.equal(page.data.checkIn, selection.checkIn)
  assert.equal(page.data.checkOut, selection.checkOut)
  assert.equal(pending.length, 1)

  const wxml = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/hotel/list.wxml'), 'utf8')
  assert.match(wxml, /id="hotel-list-dates"[^>]*>\s*<view class="stay-search-title">/)
  assert.match(wxml, /items\.length && bookableCount === 0}}" class="hotel-no-rooms"/)
  assert.match(wxml, /wx:elif="{{unknownQuoteCount === 0}}" bindtap="findSuggestedStay"/)
  assert.match(wxml, /<button bindtap="adjustDates">调整日期<\/button>/)
  assert.match(wxml, /bindtap="retry">重新查询/)
})

test('主动查询后展示同筛选条件的建议，点应用才换日期并复查报价', async () => {
  const { page, pending } = setup()
  page.onLoad({ ...selection, city: '福州', keyword: '山海', scenicId: '7' })
  pending[0].resolve(response([card('21', { status: 'UNAVAILABLE' })]))
  pending[1].resolve({ id: '7', name: '演示景点' })
  await tick()
  assert.equal(pending.length, 2)
  page.keywordInput({ detail: { value: '未提交的词' } })
  const finding = page.findSuggestedStay()
  await page.findSuggestedStay()
  assert.equal(pending.length, 3)
  assert.match(pending[2].url, /^\/hotels\/next-stay\?keyword=%E5%B1%B1%E6%B5%B7&city=%E7%A6%8F%E5%B7%9E&scenicId=7&checkIn=2026-11-17&checkOut=2026-11-19&quantity=2$/)
  const suggestion = { checkIn: '2026-11-18', checkOut: '2026-11-20', quantity: 2, nightCount: 2, amountCents: 0 }
  pending[2].resolve({ status: 'SUGGESTED', suggestion })
  await finding
  assert.equal(page.data.checkIn, '2026-11-17')
  assert.equal(page.data.suggestion.amountText, '¥0.00')
  assert.equal(page.data.suggestionLoading, false)
  const applying = page.applySuggestedStay()
  await page.applySuggestedStay()
  assert.equal(page.data.suggestion, null)
  assert.equal(page.data.checkIn, suggestion.checkIn)
  assert.equal(page.data.checkOut, suggestion.checkOut)
  assert.equal(page.data.quantity, selection.quantity)
  assert.equal(pending.length, 4)
  assert.match(pending[3].url, /^\/hotels\?page=1&size=10&keyword=%E5%B1%B1%E6%B5%B7&city=%E7%A6%8F%E5%B7%9E&scenicId=7&checkIn=2026-11-18&checkOut=2026-11-20&quantity=2$/)
  pending[3].resolve(response([card('21', { ...suggestion, amountCents: 5200 })]))
  await applying
  assert.equal(page.data.items[0].quoteView.amountText, '¥52.00')
  assert.equal(page.data.activeKeyword, '山海')
})

test('仅有部分酒店无房时，全量查询可提示原日期有房且不跳日期', async () => {
  const { page, pending } = setup()
  page.onLoad(selection)
  pending[0].resolve(response([card('21', { status: 'UNAVAILABLE' })], 2))
  await tick()
  const finding = page.findSuggestedStay()
  pending[1].resolve({ status: 'CURRENT_AVAILABLE', suggestion: null })
  await tick()
  assert.match(pending[2].url, /\/hotels\?page=1/)
  pending[2].resolve(response([card('21', { status: 'UNAVAILABLE' })], 2))
  await finding
  assert.equal(page.data.checkIn, selection.checkIn)
  assert.equal(page.data.suggestion, null)
  assert.match(page.data.suggestionNotice, /原日期可能在其他酒店有房/)
  page.onReachBottom()
  pending[3].resolve(response([card('22')], 2))
  await tick()
  assert.equal(page.data.bookableCount, 1)
  assert.equal(page.data.suggestionNotice, '')
  await page.findSuggestedStay()
  assert.equal(pending.length, 4)
})

test('发现原日期可订时重新核对当前页的房量，即使还有未加载的页', async () => {
  const { page, pending } = setup()
  page.onLoad(selection)
  pending[0].resolve(response([card('21', { status: 'UNAVAILABLE' })], 2))
  await tick()
  const finding = page.findSuggestedStay()
  pending[1].resolve({ status: 'CURRENT_AVAILABLE', suggestion: null })
  await tick()
  pending[2].resolve(response([card('21')], 2))
  await finding
  assert.equal(page.data.checkIn, selection.checkIn)
  assert.equal(page.data.bookableCount, 1)
  assert.equal(page.data.suggestionNotice, '')
})

test('找不到建议或接口异常时保留改日期，作废的建议回执不会污染新查询', async () => {
  const { page, pending, scrolls } = setup()
  page.onLoad(selection)
  pending[0].resolve(response([card('21', { status: 'UNAVAILABLE' })]))
  await tick()
  const empty = page.findSuggestedStay()
  pending[1].resolve({ status: 'UNAVAILABLE', suggestion: null })
  await empty
  assert.match(page.data.suggestionNotice, /未找到符合条件/)
  const failed = page.findSuggestedStay()
  pending[2].reject(new Error('网络波动'))
  await failed
  assert.match(page.data.suggestionNotice, /暂时无法查询/)
  page.adjustDates()
  assert.equal(scrolls.length, 1)
  const stale = page.findSuggestedStay()
  page.selectCity({ detail: { value: 1 } })
  pending[4].resolve(response([card('22')]))
  await tick()
  pending[3].resolve({ status: 'SUGGESTED', suggestion: { checkIn: '2026-11-19', checkOut: '2026-11-21', quantity: 2, nightCount: 2, amountCents: 4500 } })
  await stale
  await page.applySuggestedStay()
  assert.equal(page.data.suggestion, null)
  assert.equal(page.data.suggestionLoading, false)
  assert.equal(page.data.suggestionNotice, '')
  assert.equal(page.data.checkIn, selection.checkIn)
  assert.equal(page.data.items[0].id, '22')
  assert.equal(pending.length, 5)
})

test('无法验证当前报价时只保留调整日期入口', async () => {
  const { page, pending, scrolls } = setup()
  page.onLoad(selection)
  pending[0].resolve(response([card('21', { amountCents: null })]))
  await tick()
  assert.equal(page.data.unknownQuoteCount, 1)
  await page.findSuggestedStay()
  assert.equal(pending.length, 1)
  page.adjustDates()
  assert.equal(scrolls[0].selector, '#hotel-list-dates')
})

test('列表查询携带选择日期、间数及既有城市景点条件', async () => {
  const { page, pending } = setup()
  page.onLoad({ ...selection, city: encodeURIComponent('福州'), scenicId: '7', keyword: encodeURIComponent('山海') })
  assert.equal(page.data.quantity, 2); assert.equal(page.data.nightCount, 2)
  assert.match(pending[0].url, /city=%E7%A6%8F%E5%B7%9E&scenicId=7&checkIn=2026-11-17&checkOut=2026-11-19&quantity=2$/)
  assert.equal(pending[1].url, '/spots/7')
  assert.equal(pending[1].options.auth, false)
  pending[1].resolve({ id: '7', name: '真实景点名' })
  pending[0].resolve(response()); await tick()
  assert.equal(page.data.items[0].quoteView.amountText, '¥96.00'); assert.equal(page.data.scenicName, '真实景点名')
})

test('清除景点条件保留住宿和搜索条件，迟到的景点名称不能重新显示', async () => {
  const { page, pending } = setup()
  page.onLoad({ ...selection, city: '福州', keyword: '山海', scenicId: '7' })
  page.allHotels()
  assert.equal(page.data.scenicId, ''); assert.equal(page.data.scenicName, '')
  assert.match(pending[2].url, /keyword=%E5%B1%B1%E6%B5%B7&city=%E7%A6%8F%E5%B7%9E&scenicId=&checkIn=2026-11-17&checkOut=2026-11-19&quantity=2$/)
  pending[1].resolve({ id: '7', name: '原景点' }); await tick()
  assert.equal(page.data.scenicName, '')
})

test('日期变化立即清除旧价格，迟到旧结果和错误不能覆盖新选择', async () => {
  for (const oldOutcome of ['resolve', 'reject']) {
    const { page, pending } = setup()
    page.onLoad(selection)
    page.checkInChanged({ detail: { value: '2026-11-20' } })
    assert.equal(page.data.items.length, 0); assert.equal(page.data.checkOut, '2026-11-22')
    assert.match(page.data.dateNotice, /离店日已调整为2026-11-22，共2晚。报价将按新日期重新计算/)
    pending[1].resolve(response([card('22', { checkIn: '2026-11-20', checkOut: '2026-11-22' })])); await tick()
    if (oldOutcome === 'resolve') pending[0].resolve(response())
    else pending[0].reject(new Error('迟到错误'))
    await tick()
    assert.equal(page.data.items[0].id, '22'); assert.equal(page.data.error, ''); assert.equal(page.data.loading, false)
  }
})

test('详情移动入住后保留晚数，窗口不足时提示调整并以新日期更新报价', async () => {
  const { page, pending } = setup('detail')
  page.onLoad({ id: '21', ...selection, checkOut: '2026-11-20' })
  pending[0].resolve({ id: '21', roomTypes: [{ id: '31' }] }); await tick()
  const departure = ranges.addDays(today, 90), arrival = ranges.addDays(today, 88)
  page.checkInChanged({ detail: { value: arrival } })
  assert.equal(page.data.nightCount, 2)
  assert.equal(page.data.checkOut, departure)
  assert.equal(page.data.availability, null)
  assert.match(page.data.dateNotice, new RegExp(`受预订窗口限制，离店日已调整为${departure}，共2晚`))
  assert.match(pending[2].url, new RegExp(`checkIn=${arrival}&checkOut=${departure}&quantity=2`))
  pending[2].resolve(roomAvailability('31', { checkIn: arrival, checkOut: departure, amountCents: 8100 }))
  pending[1].resolve(roomAvailability('31', { checkOut: '2026-11-20', nightCount: 3 }))
  await tick()
  assert.equal(page.data.availability.amountText, '¥81.00')
  assert.match(page.data.dateNotice, /报价将按新日期重新计算/)
})

test('详情仅建议所选酒店和房型，采用后保留晚数及间数并重新核价', async () => {
  const { page, pending } = setup('detail')
  page.onLoad({ id: '21', ...selection })
  pending[0].resolve({ id: '21', roomTypes: [{ id: '31' }] }); await tick()
  pending[1].resolve(roomAvailability('31', { bookable: false, amountCents: null, unavailableDates: [selection.checkIn] })); await tick()

  const finding = page.findSuggestedStay()
  await page.findSuggestedStay()
  assert.equal(pending.length, 3)
  assert.equal(pending[2].url, '/hotels/next-stay?hotelId=21&roomTypeId=31&checkIn=2026-11-17&checkOut=2026-11-19&quantity=2')
  const suggestion = { ...selection, checkIn: '2026-11-18', checkOut: '2026-11-20', amountCents: 4800 }
  pending[2].resolve({ hotelId: '21', roomTypeId: '31', status: 'SUGGESTED', suggestion }); await finding
  assert.equal(page.data.checkIn, selection.checkIn)
  assert.equal(page.data.suggestion.amountText, '¥48.00')

  const applying = page.applySuggestedStay()
  assert.equal(page.data.suggestion, null)
  assert.equal(page.data.quoteLoading, true)
  assert.equal(page.data.availability, null)
  assert.equal(page.data.nightCount, 2)
  assert.equal(page.data.quantity, 2)
  assert.equal(pending[3].url, '/room-types/31/availability?checkIn=2026-11-18&checkOut=2026-11-20&quantity=2')
  pending[3].resolve(roomAvailability('31', { ...suggestion, amountCents: 5400 })); await applying
  assert.equal(page.data.availability.amountText, '¥54.00')
  assert.equal(page.data.availability.bookable, true)
})

test('详情拒收缺少房型范围的建议和切换房型前的迟到建议', async () => {
  const { page, pending } = setup('detail')
  page.onLoad({ id: '21', ...selection })
  pending[0].resolve({ id: '21', roomTypes: [{ id: '31' }, { id: '32' }] }); await tick()
  for (const [index, id] of [[1, '31'], [2, '32']]) {
    pending[index].resolve(roomAvailability(id, { bookable: false, amountCents: null, unavailableDates: [selection.checkIn] }))
  }
  await tick()
  const suggestion = { ...selection, checkIn: '2026-11-18', checkOut: '2026-11-20', amountCents: 4800 }
  const unscoped = page.findSuggestedStay()
  pending[3].resolve({ status: 'SUGGESTED', suggestion }); await unscoped
  assert.equal(page.data.suggestion, null)
  assert.match(page.data.suggestionNotice, /暂时无法查询/)

  const previous = page.findSuggestedStay()
  page.roomChanged({ currentTarget: { dataset: { index: 1 } } })
  const later = page.findSuggestedStay()
  pending[4].resolve({ hotelId: '21', roomTypeId: '31', status: 'SUGGESTED', suggestion }); await previous
  assert.equal(page.data.suggestion, null)
  assert.equal(page.data.suggestionLoading, true)
  pending[5].resolve({ hotelId: '21', roomTypeId: '32', status: 'UNAVAILABLE', suggestion: null }); await later
  assert.equal(page.data.suggestionLoading, false)
  assert.match(page.data.suggestionNotice, /暂无符合条件/)
  assert.equal(page.data.checkIn, selection.checkIn)
})

test('间数改变重置分页并在新报价前移除旧卡片', async () => {
  const { page, pending } = setup(); page.onLoad(selection)
  pending[0].resolve(response([card()], 20)); await tick()
  page.quantityChanged({ currentTarget: { dataset: { value: 3 } } })
  assert.equal(page.data.items.length, 0); assert.equal(page.data.page, 0)
  assert.match(pending[1].url, /page=1.*quantity=3$/)
  pending[1].resolve(response([card('23', { quantity: 3, amountCents: 14400 })])); await tick()
  assert.equal(page.data.items[0].quoteView.amountText, '¥144.00')
})

test('翻页保留已提交关键词，失败重试不混入未提交的新筛选', async () => {
  const { page, pending } = setup(); page.onLoad({ ...selection, keyword: '海' })
  pending[0].resolve(response([card()], 3)); await tick()
  page.keywordInput({ detail: { value: '山' } }); page.onReachBottom()
  assert.match(pending[1].url, /page=2.*keyword=%E6%B5%B7/)
  pending[1].reject(new Error('网络中断')); await tick()
  assert.equal(page.data.page, 1); assert.equal(page.data.items.length, 1)
  page.onReachBottom(); assert.match(pending[2].url, /page=2.*keyword=%E6%B5%B7/)
  pending[2].resolve(response([card('22')], 3)); await tick()
  assert.equal(page.data.items.length, 2); assert.equal(page.data.activeKeyword, '海')
})

test('从酒店详情返回时保留查询草稿、筛选与已加载页，原位更新同一条件的报价', async () => {
  const { page, pending, navigation, scrolls } = setup()
  page.onLoad({ ...selection, keyword: '山海', city: '福州', scenicId: '7' })
  pending[0].resolve(response([card('21')], 3))
  pending[1].resolve({ id: '7', name: '演示景点' })
  await tick()
  const next = page.onReachBottom()
  pending[2].resolve(response([card('22')], 3))
  await next

  page.keywordInput({ detail: { value: '没点查询' } })
  page.open({ currentTarget: { dataset: { id: '22' } } })
  assert.match(navigation[0], /^\/pages\/hotel\/detail\?id=22&/)
  page.onHide()
  const refreshing = page.onShow()
  assert.equal(page.data.keyword, '没点查询')
  assert.equal(page.data.activeKeyword, '山海')
  assert.equal(page.data.page, 2)
  assert.equal(page.data.items[1].id, '22')
  assert.equal(page.data.loading, true)
  assert.equal(pending[3].url, pending[0].url)
  pending[3].resolve(response([card('21', { amountCents: 10500 })], 3))
  await tick()
  assert.equal(page.data.items[0].quoteView.amountText, '¥96.00')
  assert.equal(pending[4].url, pending[2].url)
  pending[4].resolve(response([card('22', { status: 'UNAVAILABLE' })], 3))
  await refreshing

  assert.equal(page.data.items[0].quoteView.amountText, '¥105.00')
  assert.equal(page.data.items[1].quoteView.status, 'UNAVAILABLE')
  assert.equal(page.data.page, 2)
  assert.equal(page.data.hasMore, true)
  assert.equal(page.data.bookableCount, 1)
  assert.equal(scrolls.length, 0)
  const search = page.search()
  assert.equal(page.data.activeKeyword, '没点查询')
  assert.match(pending[5].url, /page=1&size=10&keyword=%E6%B2%A1%E7%82%B9%E6%9F%A5%E8%AF%A2&/)
  pending[5].resolve(response([]))
  await search
})

test('返回刷价失败仍保留原列表，重试请求不能覆盖随后提交的查询', async () => {
  const { page, pending } = setup()
  page.onLoad({ ...selection, keyword: '原关键词' })
  pending[0].resolve(response([card('21')], 2))
  await tick()
  const next = page.onReachBottom()
  pending[1].resolve(response([card('22')], 2))
  await next
  page.keywordInput({ detail: { value: '新关键词' } })
  page.onHide()
  const refresh = page.onShow()
  pending[2].resolve(response([card('23')], 2))
  await tick()
  pending[3].reject(new Error('网络中断'))
  await refresh
  assert.equal(page.data.error, '网络中断')
  assert.equal(page.data.items[0].id, '21')
  assert.equal(page.data.items[1].id, '22')
  assert.equal(page.data.page, 2)

  const retry = page.retry()
  assert.equal(pending[4].url, pending[0].url)
  const search = page.search()
  pending[5].resolve(response([card('31')]))
  await search
  pending[4].resolve(response([card('23')], 2))
  await retry
  assert.equal(pending.length, 6)
  assert.equal(page.data.activeKeyword, '新关键词')
  assert.equal(page.data.items[0].id, '31')
  assert.equal(page.data.page, 1)
  assert.equal(page.data.error, '')
})

test('列表和详情拒绝同日离店或超过14晚的事件，保留有效日期与报价', async () => {
  for (const file of ['list', 'detail']) {
    const { page, pending } = setup(file)
    page.onLoad({ id: '21', ...selection })
    if (file === 'detail') {
      pending[0].resolve({ id: '21', roomTypes: [{ id: '31' }] }); await tick()
      pending[1].resolve(roomAvailability('31'))
    } else pending[0].resolve(response())
    await tick()

    const requestCount = pending.length
    const wxml = fs.readFileSync(path.join(__dirname, `../miniprogram/pages/hotel/${file}.wxml`), 'utf8')
    assert.match(wxml, /start="{{minCheckout}}" end="{{maxCheckout}}"[^>]*bindchange="checkOutChanged"/)
    assert.equal(page.data.minCheckout, '2026-11-18')
    assert.equal(page.data.maxCheckout, '2026-12-01')
    page.checkOutChanged({ detail: { value: selection.checkIn } })
    assert.equal(page.data.checkOut, selection.checkOut)
    assert.match(page.data.dateNotice, /离店至少比入住晚一天/)
    page.checkOutChanged({ detail: { value: '2026-12-02' } })
    assert.equal(page.data.checkOut, selection.checkOut)
    assert.match(page.data.dateNotice, /2026-12-01/)
    assert.equal(page.data.error, '')
    assert.equal(pending.length, requestCount)
    if (file === 'detail') assert.equal(page.data.availability.amountText, '¥96.00')
    else assert.equal(page.data.items[0].quoteView.amountText, '¥96.00')

    page.checkOutChanged({ detail: { value: '2026-12-01' } })
    assert.equal(page.data.dateNotice, '')
    assert.equal(page.data.nightCount, 14)
    assert.match(pending[requestCount].url, /checkIn=2026-11-17&checkOut=2026-12-01&quantity=2/)
  }
})

test('改入住日后更新离店范围，90天窗口最后一天仍可住一晚', () => {
  for (const file of ['list', 'detail']) {
    const { page } = setup(file)
    page.onLoad({ id: '21', ...selection })
    page.checkInChanged({ detail: { value: '2026-11-18' } })
    assert.equal(page.data.minCheckout, '2026-11-19')
    assert.equal(page.data.checkOut, selection.checkOut)
    assert.match(page.data.dateNotice, /离店日仍为2026-11-19，当前共1晚。报价将按新日期重新计算/)
    const lastArrival = ranges.addDays(today, 89), lastDeparture = ranges.addDays(today, 90)
    page.checkInChanged({ detail: { value: lastArrival } })
    assert.equal(page.data.checkIn, lastArrival)
    assert.equal(page.data.minCheckout, lastDeparture)
    assert.equal(page.data.maxCheckout, lastDeparture)
    assert.equal(page.data.checkOut, lastDeparture)
    page.checkInChanged({ detail: { value: lastDeparture } })
    assert.equal(page.data.checkIn, lastArrival)
    assert.match(page.data.dateNotice, /预订窗口内的入住日期/)
  }
})

for (const lifecycle of ['onHide', 'onUnload']) test(`${lifecycle}拒绝迟到列表，返回可见页面重新读取报价`, async () => {
  const { page, pending } = setup(); page.onLoad(selection); page[lifecycle]()
  pending[0].resolve(response()); await tick()
  assert.equal(page.data.items.length, 0)
  if (lifecycle === 'onHide') { page.onShow(); assert.equal(pending.length, 2); pending[1].resolve(response([card('22')])); await tick(); assert.equal(page.data.items[0].id, '22') }
})

test('进入详情携带完整区间、间数和产生起价的房型，不借用草稿查询条件', async () => {
  const { page, pending, navigation } = setup(); page.onLoad(selection)
  pending[0].resolve(response()); await tick()
  page.keywordInput({ detail: { value: '还没提交' } })
  page.open({ currentTarget: { dataset: { id: '21' } } })
  assert.equal(navigation[0], '/pages/hotel/detail?id=21&checkIn=2026-11-17&checkOut=2026-11-19&quantity=2&roomTypeId=31')
  page.open({ currentTarget: { dataset: { id: '999' } } }); assert.equal(navigation.length, 1)
})

test('详情优先选择列表起价房型并重新请求真实逐晚报价', async () => {
  const { page, pending } = setup('detail')
  page.onLoad({ id: '21', roomTypeId: '32', ...selection })
  pending[0].resolve({ id: '21', roomTypes: [{ id: '31' }, { id: '32' }] }); await tick()
  assert.equal(page.data.room.id, '32'); assert.equal(page.data.quantity, 2)
  assert.match(pending[1].url, /^\/room-types\/32\/availability\?checkIn=2026-11-17&checkOut=2026-11-19&quantity=2$/)
})

test('起价房型失效明确告知并对替代房型重新报价，非法日期不静默沿用', async () => {
  const { page, pending } = setup('detail')
  page.onLoad({ id: '21', roomTypeId: '32', ...selection })
  pending[0].resolve({ id: '21', roomTypes: [{ id: '31' }] }); await tick()
  assert.match(page.data.selectionNotice, /起价房型已不可用/); assert.match(pending[1].url, /^\/room-types\/31\/availability/)
  const invalid = setup('detail'); invalid.page.onLoad({ id: '21', checkIn: '2026-11-14' })
  assert.match(invalid.page.data.selectionNotice, /已失效/); assert.equal(invalid.page.data.checkIn, '2026-11-16')
})

test('当前已选房型在后续刷新时消失也会提示，不能静默换价', async () => {
  const { page, pending } = setup('detail')
  page.onLoad({ id: '21', roomTypeId: '32', ...selection })
  pending[0].resolve({ id: '21', roomTypes: [{ id: '31' }, { id: '32' }] }); await tick()
  pending[1].resolve(roomAvailability('32')); await tick()
  assert.equal(page._preferredRoom, ''); assert.equal(page.data.room.id, '32')
  const reloading = page.load()
  pending[3].resolve({ id: '21', roomTypes: [{ id: '31' }] }); await tick()
  pending[4].resolve(roomAvailability('31', { amountCents: 12000 })); await reloading
  pending[2].resolve(roomAvailability('31')); await tick()
  assert.equal(page.data.room.id, '31'); assert.match(page.data.selectionNotice, /原先选择的房型已不可用/)
  assert.equal(page.data.availability.amountText, '¥120.00')
  assert.equal(page.data.roomQuotes['31'].amountText, '¥120.00')
})

test('跨午夜重新查询或显示页面会更新整个日期选择窗口', () => {
  for (const file of ['list', 'detail']) {
    const { page, booking } = setup(file)
    page.onLoad({ id: '21', ...selection })
    assert.equal(page.data.minDate, today)
    const tomorrow = ranges.addDays(today, 1)
    booking.day = (offset = 0) => ranges.addDays(tomorrow, offset)
    if (file === 'list') page.search()
    else page.onShow()
    assert.equal(page.data.minDate, tomorrow)
    assert.equal(page.data.maxDate, ranges.addDays(tomorrow, 89))
    assert.equal(page.data.maxCheckout, ranges.addDays(selection.checkIn, 14))
    assert.equal(page.data.checkOut, selection.checkOut)
  }
})

test('详情刷新废弃尚未返回的旧报价，空房型结果不能恢复旧预订入口', async () => {
  const { page, pending, navigation } = setup('detail')
  page.onLoad({ id: '21', roomTypeId: '32', ...selection })
  pending[0].resolve({ id: '21', roomTypes: [{ id: '32' }] }); await tick()
  const refresh = page.load()
  assert.equal(page.data.availability, null); assert.equal(page.data.loading, true)
  pending[1].resolve(roomAvailability('32')); await tick()
  assert.equal(page.data.availability, null)
  page.book(); assert.equal(navigation.length, 0)
  pending[2].resolve({ id: '21', roomTypes: [] }); await refresh
  assert.equal(page.data.room, null); assert.equal(page.data.availability, null)
  page.book(); assert.equal(navigation.length, 0)
})

test('各房型用同一住宿区间与间数报价，点击另一房型复用完整报价', async () => {
  const { page, pending, navigation } = setup('detail')
  page.onLoad({ id: '21', roomTypeId: '32', ...selection })
  pending[0].resolve({ id: '21', roomTypes: [{ id: '31' }, { id: '32' }] }); await tick()
  assert.equal(page.data.quoteLoading, true)
  assert.deepEqual(pending.slice(1).map(item => item.url), [
    '/room-types/32/availability?checkIn=2026-11-17&checkOut=2026-11-19&quantity=2',
    '/room-types/31/availability?checkIn=2026-11-17&checkOut=2026-11-19&quantity=2'
  ])
  pending[2].resolve(roomAvailability('31', { amountCents: 0 })); await tick()
  assert.equal(page.data.roomQuotes['31'].amountText, '¥0.00')
  assert.equal(page.data.availability, null)
  page.roomChanged({ currentTarget: { dataset: { index: 0 } } })
  assert.equal(page.data.quoteLoading, false); assert.equal(page.data.availability.amountText, '¥0.00')
  page.book()
  assert.match(navigation[0], /roomTypeId=31&checkIn=2026-11-17&checkOut=2026-11-19&quantity=2$/)
  pending[1].resolve(roomAvailability('32', { amountCents: 12000 })); await tick()
  assert.equal(page.data.roomQuotes['32'].amountText, '¥120.00')
  assert.equal(page.data.availability.amountText, '¥0.00')
  assert.equal(pending.length, 3)
})

test('改日期和间数即清除全部旧价，迟到的成功或失败不会覆盖新报价', async () => {
  const { page, pending } = setup('detail')
  page.onLoad({ id: '21', ...selection })
  pending[0].resolve({ id: '21', roomTypes: [{ id: '31' }, { id: '32' }] }); await tick()
  pending[1].resolve(roomAvailability('31')); await tick()
  assert.equal(page.data.roomQuotes['31'].amountText, '¥96.00')
  page.quantityChanged({ currentTarget: { dataset: { value: 3 } } })
  assert.equal(Object.keys(page.data.roomQuotes).length, 0)
  page.checkOutChanged({ detail: { value: '2026-11-20' } })
  assert.equal(page.data.availability, null)
  const updated = { quantity: 3, nightCount: 3, checkOut: '2026-11-20' }
  assert.match(pending[5].url, /checkIn=2026-11-17&checkOut=2026-11-20&quantity=3$/)
  pending[5].resolve(roomAvailability('31', { ...updated, amountCents: 14400 }))
  pending[6].resolve(roomAvailability('32', { ...updated, amountCents: 18000 }))
  await tick()
  pending[2].reject(new Error('迟到网络异常'))
  pending[3].resolve(roomAvailability('31', { amountCents: 500 }))
  pending[4].resolve(roomAvailability('32', { amountCents: 600 }))
  await tick()
  assert.equal(page.data.roomQuotes['31'].amountText, '¥144.00')
  assert.equal(page.data.roomQuotes['32'].amountText, '¥180.00')
  assert.equal(page.data.quoteFailed, false); assert.equal(page.data.error, '')
})

test('报价失败、尚未报价、截止和房量不足分别显示，可单独选择其他可订房型', async () => {
  const { page, pending } = setup('detail')
  page.onLoad({ id: '21', ...selection })
  pending[0].resolve({ id: '21', roomTypes: ['31', '32', '33', '34'].map(id => ({ id })) }); await tick()
  const day = { date: selection.checkIn, availableCount: 1, priceCents: null }
  const blocked = { bookable: false, unavailableDates: [day.date] }
  pending[1].resolve(roomAvailability('31', { ...blocked, days: [{ ...day, saleStatus: 'UNCONFIGURED' }], amountCents: null }))
  pending[2].resolve(roomAvailability('32', { bookable: false }))
  pending[3].resolve(roomAvailability('33', { ...blocked, days: [{ ...day, saleStatus: 'OPEN' }], amountCents: null }))
  pending[4].resolve(roomAvailability('99'))
  await tick()
  assert.equal(page.data.roomQuotes['31'].statusText, '部分日期暂无报价')
  assert.equal(page.data.roomQuotes['32'].statusText, '所选入住日已结束')
  assert.equal(page.data.roomQuotes['33'].statusText, '所选日期或间数暂无房')
  assert.equal(page.data.roomQuotes['34'].statusText, '报价加载失败')
  assert.equal(page.data.quoteFailed, true); assert.equal(page.data.error, '')
  page.roomChanged({ currentTarget: { dataset: { index: 3 } } })
  assert.equal(page.data.availability, null); assert.match(page.data.error, /暂不可用/)
  const retry = page.quote()
  assert.equal(page.data.quoteFailed, false)
  pending[5].resolve(roomAvailability('34', { amountCents: 12345 }))
  await retry
  assert.equal(page.data.availability.amountText, '¥123.45')
})

test('较多房型分批取价，离开不会继续加载已失效的批次', async () => {
  const { page, pending } = setup('detail')
  page.onLoad({ id: '21', ...selection })
  pending[0].resolve({ id: '21', roomTypes: ['31', '32', '33', '34', '35', '36'].map(id => ({ id })) }); await tick()
  assert.equal(pending.length, 5)
  page.onHide()
  for (const id of [31, 32, 33, 34]) pending[id - 30].resolve(roomAvailability(String(id)))
  await tick()
  assert.equal(pending.length, 5)
  assert.equal(Object.keys(page.data.roomQuotes).length, 0)
  page.onShow()
  assert.equal(pending.length, 9)
  for (const id of [31, 32, 33, 34]) pending[id - 26].resolve(roomAvailability(String(id)))
  await tick()
  assert.equal(pending.length, 11)
  pending[9].resolve(roomAvailability('35'))
  pending[10].resolve(roomAvailability('36'))
  await tick()
  assert.equal(Object.keys(page.data.roomQuotes).length, 6)
})

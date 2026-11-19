const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const ranges = require('../miniprogram/utils/hotel')
const realBooking = require('../miniprogram/utils/booking')
const today = '2026-11-15'
const selection = { checkIn: '2026-11-17', checkOut: '2026-11-19', quantity: 2, nightCount: 2 }
const quote = (extra = {}) => ({ ...selection, status: 'AVAILABLE', roomTypeId: '31', amountCents: 9600, bookableRoomTypeCount: 1, ...extra })
const card = (id = '21', extra = {}) => ({ id, name: '合成演示酒店', roomTypes: [], stayQuote: quote(extra) })
const response = (items = [card()], total = items.length) => ({ items, total })
const tick = () => new Promise(setImmediate)

function setup(file = 'list') {
  let definition
  const pending = [], navigation = []
  const booking = { ...realBooking, day: (offset = 0) => ranges.addDays(today, offset) }
  const api = { request: (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject })), hotel: item => item }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, `../miniprogram/pages/hotel/${file}.js`), 'utf8'), {
    require: name => ({ '../../utils/api': api, '../../utils/booking': booking, '../../utils/hotel': ranges })[name],
    Page: value => { definition = value },
    wx: { navigateTo: options => navigation.push(options.url), stopPullDownRefresh() {} }
  })
  const page = { ...definition, data: structuredClone(definition.data), setData(values, callback) { Object.assign(this.data, values); if (callback) callback() } }
  return { page, pending, navigation, booking }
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
  assert.equal(ranges.stayQuoteView(quote({ amountCents: 0 }), selection, realBooking.money).amountText, '¥0.00')
  for (const value of [null, quote({ amountCents: null }), quote({ amountCents: -1 }), quote({ quantity: 1 }), quote({ checkOut: '2026-11-18' }), quote({ roomTypeId: '' })]) {
    const result = ranges.stayQuoteView(value, selection, realBooking.money)
    assert.equal(result.available, false); assert.equal(result.amountText, ''); assert.equal(result.roomTypeId, '')
  }
  for (const status of ['UNAVAILABLE', 'NO_ROOMS', 'CUTOFF']) {
    const result = ranges.stayQuoteView(quote({ status, amountCents: 123 }), selection, realBooking.money)
    assert.equal(result.available, false); assert.equal(result.amountText, '')
    assert.doesNotMatch(result.statusText, /满房|¥/)
  }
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
    assert.equal(page.data.items.length, 0); assert.equal(page.data.checkOut, '2026-11-21')
    pending[1].resolve(response([card('22', { checkIn: '2026-11-20', checkOut: '2026-11-21', nightCount: 1 })])); await tick()
    if (oldOutcome === 'resolve') pending[0].resolve(response())
    else pending[0].reject(new Error('迟到错误'))
    await tick()
    assert.equal(page.data.items[0].id, '22'); assert.equal(page.data.error, ''); assert.equal(page.data.loading, false)
  }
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

test('列表和详情拒绝同日离店或超过14晚的事件，保留有效日期与报价', async () => {
  for (const file of ['list', 'detail']) {
    const { page, pending } = setup(file)
    page.onLoad({ id: '21', ...selection })
    if (file === 'detail') {
      pending[0].resolve({ id: '21', roomTypes: [{ id: '31' }] }); await tick()
      pending[1].resolve({ ...selection, days: [], unavailableDates: [], bookable: true, amountCents: 9600 })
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
  const available = { days: [], unavailableDates: [], bookable: true, amountCents: 9600, ...selection }
  page.onLoad({ id: '21', roomTypeId: '32', ...selection })
  pending[0].resolve({ id: '21', roomTypes: [{ id: '31' }, { id: '32' }] }); await tick()
  pending[1].resolve(available); await tick()
  assert.equal(page._preferredRoom, ''); assert.equal(page.data.room.id, '32')
  const reloading = page.load()
  pending[2].resolve({ id: '21', roomTypes: [{ id: '31' }] }); await tick()
  pending[3].resolve({ ...available, amountCents: 12000 }); await reloading
  assert.equal(page.data.room.id, '31'); assert.match(page.data.selectionNotice, /原先选择的房型已不可用/)
  assert.equal(page.data.availability.amountText, '¥120.00')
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
  pending[1].resolve({ days: [], unavailableDates: [], bookable: true, amountCents: 9600, ...selection }); await tick()
  assert.equal(page.data.availability, null)
  page.book(); assert.equal(navigation.length, 0)
  pending[2].resolve({ id: '21', roomTypes: [] }); await refresh
  assert.equal(page.data.room, null); assert.equal(page.data.availability, null)
  page.book(); assert.equal(navigation.length, 0)
})

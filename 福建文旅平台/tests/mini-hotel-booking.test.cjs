const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const ranges = require('../miniprogram/utils/hotel')
const flow = require('../miniprogram/utils/login-flow')
const booking = require('../miniprogram/utils/booking')
let nextId = 0
const route = { hotelId: '21', roomTypeId: '31', checkIn: '2026-10-21', checkOut: '2026-10-24', quantity: '2' }
const quote = { amountCents: 12000, nightCount: 3, quantity: 2, bookable: true, unavailableDates: [], days: [1000,2000,3000].map((priceCents,index) => ({ date: ranges.addDays(route.checkIn,index), priceCents, availableCount: 20, saleStatus: 'OPEN' })) }
test('住宿入口正确还原URL编码的中文城市和关键词，错误编码不崩溃',async()=>{
  for (const encoded of [true,false,'malformed']) {
    let definition;const calls=[]
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/pages/hotel/list.js'),'utf8'),{Page:value=>definition=value,require:name=>name.endsWith('/hotel')?ranges:name.endsWith('/booking')?booking:{hotel:v=>v,request:async url=>{calls.push(url);return {items:[],total:0}}}})
    const page={...definition,data:structuredClone(definition.data),setData(v){Object.assign(this.data,v)}}
    page.onLoad({city:encoded==='malformed'?'%zz':encoded?encodeURIComponent('福州'):'福州',keyword:encoded==='malformed'?'%E5':encoded?encodeURIComponent('山海客栈'):'山海客栈'})
    await new Promise(resolve=>setImmediate(resolve))
    const query=new URLSearchParams(calls[0].split('?')[1])
    assert.equal(query.get('city'),encoded==='malformed'?'':'福州');assert.equal(query.get('keyword'),encoded==='malformed'?'':'山海客栈');assert.equal(page.data.loading,false)
  }
})
function harness(storage = new Map(), show = true) {
  let definition, confirm = async () => true, responder = async (url) => url.startsWith('/room-types/') ? structuredClone(quote) : { orderNo: 'H' + '1'.repeat(32) }
  let signedIn = true
  const requests = [], navigation = [], prompts = [], loginTargets = [], scrolls = [], app = { globalData: { logoutVersion: 0 } }, identity = { profile: { id: '7' } }
  const dependencies = {
    '../../utils/api': { hotel: value => value, request: async (url,options) => { requests.push({ url, method: options?.method || 'GET', body: structuredClone(options?.data) }); return responder(url,options) } },
    '../../utils/session': { get: () => signedIn ? identity : null }, '../../utils/login-flow': { open: url => { if (!signedIn) loginTargets.push(url); return signedIn } }, '../../utils/hotel': ranges,
    '../../utils/pending-booking': require('../miniprogram/utils/pending-booking'),
    '../../utils/behavior': { uuid: () => 'request-' + ++nextId }, '../../utils/booking': { ...booking, confirm: value => { prompts.push(value); return confirm(value) } }
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/pages/hotel/booking.js'),'utf8'),{ require: name => dependencies[name], Page: value => { definition = value }, getApp: () => app,
    wx: { getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key), redirectTo: value => { navigation.push(value); value.success?.() }, navigateTo() {}, pageScrollTo: value => scrolls.push(value.selector) }, console })
  const page = { ...definition, data: structuredClone(definition.data), _alive: true, _visible: true, _options: route, _target: ranges.bookingTarget(route), _userId: '7', _logoutVersion: 0,
    setData(value, callback) { Object.assign(this.data, value); callback?.() } }
  Object.assign(page.data,{ loading: false, hotel: { id: '21', name: '虚构演示酒店' }, room: { id: '31', name: '演示双床房' }, checkIn: route.checkIn, checkOut: route.checkOut, quantity: 2, availability: structuredClone(quote), amountText: '¥120.00', contactName: ' 测试住宿联系人 ', contactPhone: '13800001234' })
  if (show) page.onShow()
  return { page, requests, navigation, prompts, loginTargets, scrolls, app, identity, setSignedIn: value => { signedIn = value }, post: () => requests.filter(row => row.method === 'POST'), respond: value => { responder = value }, confirm: value => { confirm = value } }
}
test('游客住宿入口提示先登录，登录回页时保留联系人且等待用户确认', async () => {
  const h = harness()
  h.setSignedIn(false)
  h.page._userId = undefined
  h.page.onShow()
  assert.equal(h.page.data.loggedIn, false)
  await h.page.submit()
  assert.deepEqual(h.loginTargets, [ranges.bookingTarget(route)])
  assert.equal(h.prompts.length, 0)
  h.page.onHide()
  h.setSignedIn(true)
  h.page.onShow()
  assert.equal(h.page.data.loggedIn, true)
  assert.equal(h.page.data.contactName, ' 测试住宿联系人 ')
  assert.equal(h.page.data.contactPhone, '13800001234')
  assert.equal(h.post().length, 0)
  const wxml = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/hotel/booking.wxml'), 'utf8')
  assert.match(wxml, /!loggedIn \? '登录后继续预订' : uncertain \? '重试原住宿请求' : '提交演示住宿预订'/)
})
test('酒店日期支持1至14晚与最后住宿日，拒绝虚假日期和越界返回参数',() => {
  assert.equal(ranges.nights('2027-01-15','2027-01-16'),1)
  assert.equal(ranges.validDate('2026-02-30'),false)
  assert.equal(ranges.validDate('2026-13-01'),false)
  assert.equal(ranges.bookingTarget({...route,checkOut:'2026-10-21'}),null)
  assert.equal(ranges.bookingTarget({...route,checkOut:'2026-11-05'}),null)
  for(const quantity of ['0','6','1.5'])assert.equal(ranges.bookingTarget({...route,quantity}),null)
  const target=ranges.bookingTarget(route);assert.equal(flow.safeReturn(target),target)
  assert.equal(flow.safeReturn(target+'&userId=99'),'/pages/index/index')
  assert.equal(flow.safeReturn('/pages/orders/detail?orderNo=H'+'a'.repeat(32)),'/pages/orders/detail?orderNo=H'+'a'.repeat(32))
})
test('住宿确认显示酒店、房型、入住离店、晚数间数和演示金额，提交不带门票字段',async()=>{const h=harness();await h.page.submit();assert.match(h.prompts[0].content,/虚构演示酒店.*演示双床房.*2026-10-21入住至2026-10-24离店.*3晚，每晚2间.*120.00/);const body=h.post()[0].body;assert.equal(body.orderType,'HOTEL');assert.equal(body.expectedAmountCents,12000);assert.equal(body.checkOut,route.checkOut);assert.equal(body.contactName,'测试住宿联系人');assert.equal('ticketProductId' in body,false);assert.equal('useDate' in body,false);assert.match(h.navigation[0].url,/orderNo=H/);})
test('住宿联系人错误分别定位和消除，完成后只提交有效资料', async () => {
  const h = harness()
  h.page.nameChanged({ detail: { value: ' ' } })
  h.page.phoneChanged({ detail: { value: '123' } })
  assert.equal(h.page.data.contactNameError, '')
  assert.equal(h.page.data.contactPhoneError, '')
  Object.assign(h.page.data, { error: '上次提交失败', requestId: 'last-stay' })
  await h.page.submit()
  assert.match(h.page.data.contactNameError, /姓名/)
  assert.match(h.page.data.contactPhoneError, /手机号/)
  assert.deepEqual(h.scrolls, ['#hotel-contact-name-field'])
  h.page.nameChanged({ detail: { value: ' 测试住宿联系人 ' } })
  await h.page.submit()
  assert.equal(h.page.data.contactNameError, '')
  assert.match(h.page.data.contactPhoneError, /手机号/)
  assert.deepEqual(h.scrolls, ['#hotel-contact-name-field', '#hotel-contact-phone-field'])
  assert.equal(h.prompts.length, 0)
  assert.equal(h.post().length, 0)
  h.page.phoneChanged({ detail: { value: '13800001234' } })
  assert.equal(h.page.data.contactPhoneError, '')
  assert.equal(h.page.data.error, '上次提交失败')
  assert.equal(h.page.data.requestId, 'last-stay')
  await h.page.submit()
  assert.equal(h.prompts.length, 1)
  assert.equal(h.post().length, 1)
  assert.equal(h.post()[0].body.contactName, '测试住宿联系人')
  assert.equal(h.post()[0].body.contactPhone, '13800001234')
  assert.equal(h.page.data.contactName, '')
  assert.equal(h.page.data.contactPhone, '')
  assert.equal(h.page.data.contactNameError, '')
  assert.equal(h.page.data.contactPhoneError, '')
  const wxml = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/hotel/booking.wxml'), 'utf8')
  assert.match(wxml, /id="hotel-contact-name-field"[^>]*>[\s\S]*?<input[^>]*bindinput="nameChanged"[^>]*\/>\s*<[^>]*>\{\{contactNameError\}\}/)
  assert.match(wxml, /id="hotel-contact-phone-field"[^>]*>[\s\S]*?<input[^>]*bindinput="phoneChanged"[^>]*\/>\s*<[^>]*>\{\{contactPhoneError\}\}/)
})
test('住宿响应丢失后锁定联系人和调整入口，重试复用原号与完全相同内容',async()=>{const h=harness();let n=0;h.respond(async()=>{if(++n===1)throw new Error('丢失响应');return{orderNo:'H'+'1'.repeat(32)}});await h.page.submit();h.page.nameChanged({detail:{value:'改动'}});assert.equal(h.page.data.contactName,' 测试住宿联系人 ');assert.equal(h.page.data.uncertain,true);await h.page.submit();assert.deepEqual(h.post()[0].body,h.post()[1].body);assert.equal(h.prompts.length,1);assert.equal(h.navigation.length,1);})

test('住宿重试遇到登录失效后，同账号恢复仍锁定表单并复用原请求', async () => {
  const h = harness()
  const orderNo = 'H' + '1'.repeat(32)
  h.respond(async () => {
    if (h.post().length === 1) throw new Error('订单已创建，响应丢失')
    if (h.post().length === 2) {
      h.setSignedIn(false)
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

  h.setSignedIn(true)
  h.page.onShow()
  assert.equal(h.page.data.uncertain, true)
  h.page.nameChanged({ detail: { value: '另外的联系人' } })
  h.page.phoneChanged({ detail: { value: '13900001234' } })
  assert.equal(h.page.data.contactName, ' 测试住宿联系人 ')
  assert.equal(h.page.data.contactPhone, '13800001234')
  await h.page.submit()
  assert.deepEqual(h.post().map(request => request.body), [original, original, original])
  assert.equal(h.navigation.length, 1)
  assert.equal(h.navigation[0].url, '/pages/orders/detail?orderNo=' + orderNo)
})

test('住宿待重试时直接换账号提交会清除旧联系人及请求', async () => {
  const h = harness()
  h.respond(async () => { throw new Error('响应丢失') })
  await h.page.submit()
  assert.equal(h.page.data.uncertain, true)
  const original = h.post()[0].body

  h.identity.profile.id = '8'
  h.respond(async () => ({ orderNo: 'H' + '2'.repeat(32) }))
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

test('住宿503重试保留原请求号，不生成第二个业务意图',async()=>{const h=harness();h.respond(async()=>{throw Object.assign(new Error('繁忙'),{code:'RETRY_LATER',statusCode:503})});await h.page.submit();await h.page.submit();assert.equal(h.post()[0].body.clientRequestId,h.post()[1].body.clientRequestId);assert.equal(h.page.data.uncertain,true);})
test('单晚改价会重新读取完整报价、保留联系人并要求新的确认和请求号',async()=>{const h=harness();let sent=0;h.respond(async(url)=>{if(url.startsWith('/room-types/'))return{...structuredClone(quote),amountCents:12200,days:quote.days.map((day,i)=>({...day,priceCents:i===1?2100:day.priceCents}))};if(++sent===1)throw Object.assign(new Error('价格变化'),{code:'PRICE_CHANGED',details:{currentAmountCents:12200}});return{orderNo:'H'+'1'.repeat(32)}});await h.page.submit();assert.match(h.page.data.priceNotice,/120.00.*122.00/);assert.equal(h.page.data.contactPhone,'13800001234');assert.equal(h.page.data.availability.days[1].subtotalText,'¥42.00');await h.page.submit();assert.equal(h.prompts.length,2);assert.notEqual(h.post()[0].body.clientRequestId,h.post()[1].body.clientRequestId);assert.equal(h.post()[1].body.expectedAmountCents,12200);})

test('住宿改价刷新期间换账号，旧报价请求失败后显示新报价', async () => {
  const h = harness()
  let rejectOldQuote, resolveCurrentQuote
  const oldQuote = new Promise((_, reject) => { rejectOldQuote = reject })
  const currentQuote = new Promise(resolve => { resolveCurrentQuote = resolve })
  const quoteUsers = []
  h.respond(async url => {
    if (url === '/orders') throw Object.assign(new Error('旧账号订单价格变化'), { code: 'PRICE_CHANGED', requestId: 'old-price-post' })
    assert.match(url, /^\/room-types\/31\/availability\?/)
    const userId = h.identity.profile.id
    quoteUsers.push(userId)
    return userId === '7' ? oldQuote : currentQuote
  })

  const submission = h.page.submit()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(quoteUsers, ['7'])
  h.identity.profile.id = '8'
  h.page.onShow()
  rejectOldQuote(Object.assign(new Error('旧账号报价加载失败'), { requestId: 'old-quote-get' }))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(quoteUsers, ['7', '8'])
  assert.notEqual(h.page.data.requestId, 'old-quote-get')
  assert.equal(h.page.data.priceNotice, '')

  const days = quote.days.map((day, index) => index === 0 ? { ...day, priceCents: 1100 } : day)
  resolveCurrentQuote({ ...quote, amountCents: 12200, days })
  await submission
  assert.equal(h.post().length, 1)
  assert.equal(h.page.data.availability.bookable, true)
  assert.equal(h.page.data.amountText, '¥122.00')
  assert.equal(h.page.data.error, '')
  assert.equal(h.page.data.requestId, '')
  assert.equal(h.page.data.priceNotice, '')
})

test('中间晚缺房后刷新全部夜晚、保留联系人，不再允许提交',async()=>{const h=harness();h.respond(async(url)=>{if(url.startsWith('/room-types/'))return{...structuredClone(quote),bookable:false,amountCents:null,unavailableDates:['2026-10-22']};throw Object.assign(new Error('无房'),{code:'STOCK_INSUFFICIENT'})});await h.page.submit();assert.equal(h.page._request,null);assert.equal(h.page.data.availability.bookable,false);assert.equal(h.page.data.contactPhone,'13800001234');await h.page.submit();assert.equal(h.post().length,1);})
test('住宿确认期间锁定联系人，重复点击只弹出一个确认框并发起一个请求', async () => {
  const h = harness()
  let release
  h.confirm(() => new Promise(resolve => { release = resolve }))
  const first = h.page.submit()
  h.page.nameChanged({ detail: { value: '另外的联系人' } })
  h.page.phoneChanged({ detail: { value: '13900001234' } })
  assert.equal(h.page.data.contactName, ' 测试住宿联系人 ')
  assert.equal(h.page.data.contactPhone, '13800001234')
  await h.page.submit()
  assert.equal(h.prompts.length, 1)
  assert.equal(h.post().length, 0)
  release(true)
  await first
  assert.equal(h.post().length, 1)
  assert.equal(h.post()[0].body.contactName, '测试住宿联系人')
  assert.equal(h.post()[0].body.contactPhone, '13800001234')
})
test('迟到的住宿确认在离开页面或更改登录身份后不会提交', async t => {
  for (const [name, transition] of [
    ['取消确认', () => false],
    ['卸载页面', h => h.page.onUnload()],
    ['隐藏页面', h => h.page.onHide()],
    ['隐藏后返回', h => { h.page.onHide(); h.page.onShow() }],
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
test('住宿明确退出和换账号清除联系人字段错误及不确定请求', () => {
  const h = harness()
  h.page._request = { clientRequestId: 'old' }
  Object.assign(h.page.data, { uncertain: true, contactPhoneError: '旧手机号错误' })
  h.app.globalData.logoutVersion = 1
  h.page.onShow()
  assert.equal(h.page.data.contactPhone, '')
  assert.equal(h.page.data.contactPhoneError, '')
  assert.equal(h.page._request, null)
  Object.assign(h.page.data, { contactName: '另一个草稿', contactNameError: '旧姓名错误' })
  h.identity.profile.id = '8'
  h.page.onShow()
  assert.equal(h.page.data.contactName, '')
  assert.equal(h.page.data.contactNameError, '')
})
test('住宿已发送请求在离开页面后保留原内容并锁定表单', async t => {
  for (const [name, finish] of [
    ['隐藏时收到成功', (h, resolve) => resolve({ orderNo: 'H' + '1'.repeat(32) })],
    ['返回后收到成功', (h, resolve) => { h.page.onShow(); resolve({ orderNo: 'H' + '1'.repeat(32) }) }],
    ['隐藏时响应丢失', (h, resolve, reject) => reject(new Error('模拟网络响应丢失'))],
    ['短暂失去会话时收到成功', (h, resolve) => { h.setSignedIn(false); resolve({ orderNo: 'H' + '1'.repeat(32) }) }]
  ]) {
    await t.test(name, async () => {
      const h = harness()
      let resolveOrder, rejectOrder
      h.respond(() => new Promise((resolve, reject) => { resolveOrder = resolve; rejectOrder = reject }))
      const first = h.page.submit()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(h.post().length, 1)
      h.page.onHide()
      finish(h, resolveOrder, rejectOrder)
      await first
      assert.equal(h.navigation.length, 0)
      assert.equal(h.page.data.submitting, false)
      assert.equal(h.page.data.uncertain, true)
      h.page.nameChanged({ detail: { value: '改动' } })
      assert.equal(h.page.data.contactName, ' 测试住宿联系人 ')
      h.setSignedIn(true)
      h.page.onShow()
      h.confirm(async () => assert.fail('原请求重试无需再次确认'))
      h.respond(async () => ({ orderNo: 'H' + '1'.repeat(32) }))
      await h.page.submit()
      assert.equal(h.post().length, 2)
      assert.deepEqual(h.post()[1].body, h.post()[0].body)
      assert.equal(h.navigation.length, 1)
    })
  }
})

test('明确退出或切换账号后旧住宿结果不会触发导航或恢复旧请求', async t => {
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
      resolveOrder({ orderNo: 'H' + '1'.repeat(32) })
      await first
      assert.equal(h.navigation.length, 0)
      assert.equal(h.page.data.uncertain, false)
      assert.equal(h.page._request, null)
      assert.equal(h.page.data.submitting, false)
    })
  }
})
test('酒店订单列表与支付取消文本使用住宿日期和间数',()=>{const row={orderType:'HOTEL',resourceName:'演示酒店',productName:'双床房',checkIn:route.checkIn,checkOut:route.checkOut,nightCount:3,quantity:2,amountCents:12000,status:'CONFIRMED'};const view=booking.order(row);assert.match(view.dateText,/入住.*离店.*3晚/);assert.equal(view.quantityText,'2间');for(const action of ['demo-pay','cancel']){const prompt=booking.actionPrompt(row,action);assert.match(prompt.content,/3晚，每晚2间/);assert.doesNotMatch(prompt.content,/undefined|2份/)}})

test('改价后日期不可订且无总额时提示调整，不展示空白总价',async()=>{const h=harness();h.respond(async(url)=>{if(url.startsWith('/room-types/'))return{...structuredClone(quote),bookable:false,amountCents:null,unavailableDates:['2026-10-22'],days:quote.days.map((day,i)=>i===1?{...day,saleStatus:'UNCONFIGURED',priceCents:null,availableCount:0}:day)};throw Object.assign(new Error('价格变化'),{code:'PRICE_CHANGED'})});await h.page.submit();assert.match(h.page.data.priceNotice,/不可预订.*调整/);assert.doesNotMatch(h.page.data.priceNotice,/当前总价\s*。/);assert.equal(h.page._request,null);await h.page.submit();assert.equal(h.post().length,1)})

test('页面卸载并冷启动后按原账号找回已落库的预订，库存不足时也不重复提交', async () => {
  const storage = new Map()
  const first = harness(storage)
  first.respond(async () => { throw new Error('回包丢失') })
  await first.page.submit()
  const requestId = first.post()[0].body.clientRequestId
  assert.deepEqual([...storage.values()], [requestId])
  first.page.onUnload()
  const second = harness(storage, false)
  const orderNo = 'H' + '2'.repeat(32)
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
    ? { orderNo: 'H' + '3'.repeat(32) } : { items: [], clientRequestId: requestId })
  await next.page.recoverBooking()
  assert.equal(storage.size, 1)
  await next.page.submit()
  assert.equal(next.post()[0].body.clientRequestId, requestId)
  assert.equal(storage.size, 0)
})

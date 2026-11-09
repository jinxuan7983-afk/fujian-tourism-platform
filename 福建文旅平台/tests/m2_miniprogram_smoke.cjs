// 微信官方SDK + 实际HTTP/库存；只注入专用数据库测试身份，不替换wx.login、业务响应或确认弹窗。
const automator = require('miniprogram-automator')
const fs = require('node:fs'), path = require('node:path')
const root = path.resolve(__dirname, '..'), base = 'http://127.0.0.1:8081/api/v1'
const fixture = JSON.parse(fs.readFileSync(path.join(root, '.local/m2-fixture.json'), 'utf8'))
const config = JSON.parse(fs.readFileSync(path.join(root, '.local/runtime.json'), 'utf8').replace(/^\uFEFF/, ''))
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const report = { time: new Date().toISOString(), identityMode: fixture.identityMode, wxApiMocked: false, httpMocked: false, checks: [], orders: [], rendering: [] }
let mini, admin, prepared = false, bookingPage
const check = (name, pass) => { report.checks.push({ name, pass: Boolean(pass) }); if (!pass) throw new Error(name) }
async function api(method, route, body, token = admin) { const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(12000) }); const result = await response.json(); if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${result.code}`); return result.data }
async function settled(page, predicate = () => true) { for (let n = 0; n < 80; n++) { const data = await page.data(); if (n && !data.loading && !data.submitting && !data.busy && predicate(data)) return data; await new Promise(resolve => setTimeout(resolve, 200)) } const observed = await page.data(); report.timeoutObserved = { page:page.path, loading:observed.loading, submitting:observed.submitting, busy:observed.busy, error:observed.error, priceNotice:observed.priceNotice, uncertain:observed.uncertain, selected:observed.selected, quantity:observed.quantity, amountText:observed.amountText }; throw new Error('页面未就绪：' + page.path) }
async function current(route) { for (let n = 0; n < 80; n++) { const page = await mini.currentPage(); if (page?.path === route) return page; await new Promise(resolve => setTimeout(resolve, 200)) } throw new Error('页面跳转失败：' + route) }
async function tapModal(page, selector, confirm = true) {
  await mini.callWxMethod('hideKeyboard'); await mini.pageScrollTo(99999)
  const button = await page.$(selector)
  report.rendering.push({ page:page.path, selector, disabled:await button.attribute('disabled'), offset:await button.offset(), size:await button.size() })
  await button.tap()
  // Element.tap先于应用事件处理返回；必须等页面实际进入确认流程，不能提前点击不存在的弹窗。
  let ready = false
  for (let n=0; n<60; n++) { ready = await mini.evaluate(() => Boolean(getCurrentPages()[getCurrentPages().length-1]._confirming)); if (ready) break; await new Promise(resolve => setTimeout(resolve,100)) }
  if (!ready) throw new Error('按钮未打开确认流程：'+selector)
  await page.data()
  // Windows模拟器系统弹窗还有入场动画；桌面验收须保持开发者工具窗口已恢复。
  await new Promise(resolve => setTimeout(resolve, 500))
  await (confirm ? mini.native().confirmModal() : mini.native().cancelModal())
  console.log('confirmed opened modal: '+selector+' '+confirm)
}
async function main() {
  admin = (await api('POST', '/admin/auth/login', { username: config.adminUser, password: config.adminPassword }, null)).token
  mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:' + (process.env.WECHAT_AUTOMATION_PORT || 19420) })
  report.SDKVersion = (await mini.systemInfo()).SDKVersion
  await mini.evaluate(() => { getApp().globalData._m2PreviousSession = wx.getStorageSync('fujian-tourism-user-session'); wx.removeStorageSync('fujian-tourism-user-session') }); prepared = true
  const spot = await mini.reLaunch('/pages/spot/detail?id=' + fixture.spotId)
  let data = await settled(spot)
  check('景点详情真实加载两种演示票种', !data.error && data.tickets.length === 2)
  await (await spot.$('.ticket-entry')).tap()
  bookingPage = await current('pages/booking/index'); data = await settled(bookingPage)
  check('预订页编译及90天真实日历', !data.error && data.calendar.length === 90 && data.selected.bookable)
  await (await bookingPage.$('input[placeholder="填写联系人姓名"]')).input('M2原生验收联系人')
  await (await bookingPage.$('input[placeholder="11位大陆手机号"]')).input('13800001234')
  await (await bookingPage.$('.booking-primary')).tap()
  const login = await current('pages/auth/index'); check('游客提交先进入登录页且保留预订返回目标', Boolean(login))
  await mini.navigateBack(); bookingPage = await current('pages/booking/index'); data = await settled(bookingPage)
  check('取消登录保留联系人表单', data.contactName === 'M2原生验收联系人' && data.contactPhone === '13800001234')
  await mini.evaluate(value => wx.setStorageSync('fujian-tourism-user-session', value), fixture.session)
  bookingPage = await mini.reLaunch(`/pages/booking/index?scenicId=${fixture.spotId}&ticketProductId=${fixture.products[0].id}`)
  data = await settled(bookingPage)
  await (await bookingPage.$('picker[mode="date"]')).trigger('change', { value: fixture.date })
  const quantity = await bookingPage.$$('.quantity-row button'); await quantity[1].tap()
  await (await bookingPage.$('input[placeholder="填写联系人姓名"]')).input('M2原生验收联系人')
  await (await bookingPage.$('input[placeholder="11位大陆手机号"]')).input('13800001234')
  const stock = (await api('GET', `/admin/tickets/${fixture.products[0].id}/calendar?startDate=${fixture.date}&endDate=${fixture.date}`))[0]
  await api('PUT', `/admin/tickets/${fixture.products[0].id}/calendar`, { days: [{ date: fixture.date, priceCents: stock.priceCents + 100, totalCount: stock.totalCount, saleStatus: stock.saleStatus, version: stock.version }] })
  await tapModal(bookingPage, '.booking-primary')
  data = await settled(bookingPage, value => Boolean(value.priceNotice || value.error))
  report.priceChangeObserved = { error: data.error, priceNotice: data.priceNotice, uncertain: data.uncertain, quantity: data.quantity, selectedDate: data.selected?.date, displayedAmount: data.amountText }
  check('真实改价响应展示前后金额且保留联系人', Boolean(data.priceNotice) && data.contactName === 'M2原生验收联系人' && !data.uncertain)
  await tapModal(bookingPage, '.booking-primary', false)
  check('取消价格确认不创建订单', (await mini.currentPage()).path === 'pages/booking/index')
  await tapModal(bookingPage, '.booking-primary')
  const detail = await current('pages/orders/detail'); data = await settled(detail, value => Boolean(value.order) || Boolean(value.error))
  check('确认改价后实际下单并显示DEMO待支付', !data.error && data.order.status === 'PENDING_PAYMENT' && data.order.paymentMode === 'DEMO' && data.order.amountCents === (stock.priceCents + 100) * 2)
  const orderNo = data.order.orderNo; report.orders.push(orderNo)
  check('详情倒计时按服务端期限启用支付', Boolean(data.remaining) && data.payEnabled)
  for (const selector of ['.booking-primary', '.booking-secondary']) { const element = await detail.$(selector); report.rendering.push({ page: detail.path, selector, size: await element.size(), display: await element.style('display'), lineHeight: await element.style('line-height') }) }
  await tapModal(detail, '.booking-primary'); data = await settled(detail, value => value.order?.status === 'CONFIRMED')
  check('原生确认弹窗与真实模拟支付推进已确认', data.order.status === 'CONFIRMED' && data.order.inventoryLines[0].state === 'SOLD' && !data.payEnabled)
  await tapModal(detail, '.booking-secondary'); data = await settled(detail, value => value.order?.status === 'CANCELLED')
  check('取消已确认演示订单释放库存并隐藏操作', data.order.status === 'CANCELLED' && data.order.inventoryLines[0].state === 'RELEASED' && !data.order.allowedActions.cancel && !data.order.allowedActions.demoPay)
  const server = await api('GET', '/admin/orders/' + orderNo)
  check('后台真实快照及CREATE/PAY/CANCEL三事件', server.events.map(event => event.action).join(',') === 'CREATE,DEMO_PAY,CANCEL' && server.quantity === 2)
  const list = await mini.reLaunch('/pages/orders/index'); data = await settled(list)
  check('我的订单首次分页10条且列表脱敏', data.items.length === 10 && data.hasMore && data.items.every(row => !row.contactPhone && row.contactPhoneMasked === '*******1234'))
  await list.callMethod('onReachBottom'); data = await settled(list)
  check('上拉第二页合并且订单编号不重复', data.items.length >= 13 && new Set(data.items.map(row => row.orderNo)).size === data.items.length)
  await (await list.$('picker')).trigger('change', { value: 4 }); data = await settled(list)
  check('订单状态筛选只展示已取消', data.status === 'CANCELLED' && data.items.every(row => row.status === 'CANCELLED'))
  await mini.switchTab('/pages/me/index'); const me = await mini.currentPage(); await settled(me)
  check('我的页面提供演示订单入口', Boolean(await me.$('button[bindtap="orders"]')))
  report.complete = true
}
;(async () => {
  try { await main() } catch (error) { report.failure = String(error.message).slice(0, 300); process.exitCode = 1 }
  finally {
    if (mini && prepared) try { await mini.evaluate(() => { const previous = getApp().globalData._m2PreviousSession; if (previous) wx.setStorageSync('fujian-tourism-user-session', previous); else wx.removeStorageSync('fujian-tourism-user-session'); delete getApp().globalData._m2PreviousSession }); await mini.reLaunch('/pages/index/index') } catch (_) { report.restoreFailed = true }
    if (mini) await mini.disconnect().catch(() => {})
    if (admin) await api('POST', '/admin/auth/logout', undefined).catch(() => {})
    const name = 'M2_小程序_' + stamp + '.json'; fs.writeFileSync(path.join(root, '验收记录', name), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ checks: report.checks.length, passed: report.checks.filter(c => c.pass).length, failure: report.failure, report: name }))
  }
})()

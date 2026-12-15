const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const inbox = require('../miniprogram/utils/inbox')
const flow = require('../miniprogram/utils/login-flow')
const order = { id: 'ORDER-7-0', kind: 'ORDER', target: 'T' + 'b'.repeat(32), action: 'DEMO_REFUND', createdAt: '2026-12-15T20:12:37+08:00' }
const note = { id: 'NOTE-5-3', kind: 'NOTE', target: '5', action: 'REJECTED', createdAt: order.createdAt }
function fixture() {
  let owner = { profile: { id: '1' }, token: 'fixture-a' }
  const runtime = { apiBase: 'http://fixture.invalid/api/v1' }
  const calls = [], links = [], storage = new Map(), alerts = []
  const wx = { setStorageSync: (key, values) => storage.set(key, values), getStorageSync: key => storage.get(key),
    navigateTo: ({ url }) => links.push(url), showToast: job => alerts.push(job.title) }
  const api = { request: path => new Promise((resolve, reject) => calls.push({ path, resolve, reject })) }
  const deps = { inbox, api, session: { get: () => owner }, 'login-flow': { open: url => links.push(url) } }
  let page
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/me/messages.js'), 'utf8'), {
    wx, getApp: () => ({ globalData: runtime }), Page: value => { page = value },
    require: name => deps[name.split('/').pop()]
  })
  page.setData = values => Object.assign(page.data, values)
  return { page, wx, calls, links, storage, alerts, runtime, login: value => { owner = value } }
}
test('消息登录返回目标不接受额外参数，未登录时不请求私有消息', async () => {
  const h = fixture()
  h.login(null)
  await h.page.onShow()
  assert.equal(h.calls.length, 0)
  assert.equal(flow.safeReturn('/pages/me/messages'), '/pages/me/messages')
  assert.equal(flow.safeReturn('/pages/me/messages?owner=3'), '/pages/index/index')
})
test('退款和游记状态只打开受信页面，已读记录不含订单号或会话', async () => {
  const h = fixture()
  const first = h.page.onShow()
  h.calls[0].resolve({ items: [order, note, { ...note, id: 'NOTE-6-3', target: '7&code=8' }], total: 3, page: 1 })
  await first
  const [a, b] = h.page.data.items
  assert.equal(h.page.data.items.length, 2)
  assert.equal(a.title, '已完成模拟退款')
  assert.equal(b.title, '游记需要修改')
  h.page.open({ currentTarget: { dataset: { id: a.id } } })
  assert.deepEqual(h.links, ['/pages/orders/detail?orderNo=' + order.target])
  assert.equal(h.page.data.unread, true)
  h.page.markLoaded()
  assert.equal(h.page.data.unread, false)
  assert.equal(b.url, '/pages/community/edit?id=5')
  assert.doesNotMatch(JSON.stringify([...h.storage]), /fixture-a|bbbbbbb|REJECTED/)
  assert.equal(inbox.readIds(h.wx, h.runtime, '1').size, 2)
  assert.equal(inbox.readIds(h.wx, h.runtime, '2').size, 0)
  assert.equal(inbox.readIds(h.wx, { ...h.runtime, apiBase: 'another' }, '1').size, 0)
  assert.equal(inbox.message({ ...note, id: 'NOTE-5-4', action: 'PUBLISHED' }, inbox.readIds(h.wx, h.runtime, '1')).unread, true)
})
test('切换身份与离页时丢弃迟到的私有消息，不允许点击旧行', async () => {
  const h = fixture()
  const first = h.page.onShow()
  h.login({ profile: { id: '2' }, token: 'fixture-b' })
  h.calls[0].resolve({ items: [order], total: 1, page: 1 })
  await first
  assert.equal(h.calls.length, 2)
  assert.equal(h.page.data.items.length, 0)
  h.page.onHide()
  h.calls[1].resolve({ items: [note], total: 1, page: 1 })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.page.data.items.length, 0)
  assert.equal(h.links.length, 0)
})
test('分页失败保留现有消息并允许重试，翻页去重，存储写入失败保留未读', async () => {
  const h = fixture()
  const first = h.page.onShow()
  h.calls[0].resolve({ items: [order], total: 17, page: 1 })
  await first
  const next = h.page.load()
  h.calls[1].reject(new Error())
  await next
  assert.ok(h.page.data.error)
  assert.equal(h.page.data.items.length, 1)
  const retry = h.page.load()
  assert.equal(h.calls[2].path, '/me/messages?page=2&size=15')
  h.calls[2].resolve({ items: [order, note], total: 17, page: 2 })
  await retry
  assert.equal(h.page.data.items.length, 2)
  assert.equal(h.page.data.more, false)
  h.wx.setStorageSync = () => { throw Error() }
  h.page.markLoaded()
  assert.equal(h.page.data.unread, true)
  assert.equal(h.alerts.length, 1)
})

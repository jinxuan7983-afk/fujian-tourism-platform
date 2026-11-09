// Production page, API and session modules; transport and lifecycle are controlled VM fixtures.
const { test } = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const flush = () => new Promise(resolve => setImmediate(resolve))
const profile = id => ({ id, nickname: '受控用户' + id, avatarUrl: '' })
const identity = id => ({ token: 'fixture-session-' + id, subjectType: 'USER', expiresAt: new Date(Date.now() + 900000).toISOString(), profile: profile(id) })
function harness() {
  const storage = new Map(), requests = [], uploads = [], toasts = [], app = { globalData: { apiBase: 'http://fixture.invalid/api/v1', logoutVersion: 0 } }
  const wx = { getStorageSync: key => structuredClone(storage.get(key)), setStorageSync: (key, value) => storage.set(key, structuredClone(value)), removeStorageSync: key => storage.delete(key), request: job => requests.push(job), uploadFile: job => uploads.push(job), showToast: value => toasts.push(value), stopPullDownRefresh() {} }
  function module(file, require) { const exports = { exports: {} }; vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram', file), 'utf8'), { module: exports, require, wx, getApp: () => app }); return exports.exports }
  const session = module('utils/session.js'), api = module('utils/api.js', name => name === './session' ? session : { getWechatCode() { throw Error('Fixture must not call wx.login') } })
  let definition
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/me/index.js'), 'utf8'), { Page: value => { definition = value }, wx, getApp: () => app, require: name => ({ '../../utils/api': api, '../../utils/session': session, '../../utils/login-flow': { open: () => !!session.get() } })[name] })
  const page = { ...definition, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value) } }
  page.onLoad?.(); page._visible = true; session.save(identity('a'))
  const respond = (job, data, statusCode = 200, code = 'OK') => job.success({ statusCode, data: { code, data, message: code === 'OK' ? '成功' : '受控旧身份错误', requestId: 'fixture-trace-' + code, serverTime: new Date().toISOString() } })
  const respondUpload = asset => uploads.at(-1).success({ statusCode: 200, data: JSON.stringify({ code: 'OK', data: { id: asset } }) })
  return { page, session, requests, uploads, toasts, app, respond, respondUpload }
}
async function showB(h) {
  h.page.onHide?.(); h.session.save(identity('b')); h.page.onShow(); await flush()
  const job = h.requests.findLast(row => row.method === 'GET' && row.header.Authorization === 'Bearer fixture-session-b')
  if (job) { h.respond(job, profile('b')); await flush() }
}
function assertB(h) { assert.equal(h.session.get()?.token, 'fixture-session-b'); assert.equal(h.session.get()?.profile.id, 'b'); assert.equal(h.page.data.profile?.id, 'b'); assert.equal(h.page.data.nickname, '受控用户b') }

test('A迟到的资料成功不能改写B会话或B页面', async () => {
  const h = harness(), pending = h.page.refresh(), old = h.requests.at(-1)
  await showB(h); h.respond(old, profile('a')); await pending; assertB(h)
})

test('同一会话最新资料请求完成后，旧资料不能覆盖它', async () => {
  const h = harness(), first = h.page.refresh(), old = h.requests.at(-1), second = h.page.refresh(), latest = h.requests.at(-1)
  h.respond(latest, { ...profile('a'), nickname: '最新资料' }); await second
  h.respond(old, { ...profile('a'), nickname: '过期资料' }); await first
  assert.equal(h.session.get().profile.nickname, '最新资料'); assert.equal(h.page.data.nickname, '最新资料')
})

test('旧请求finally不能提前结束新资料请求的等待状态', async () => {
  const h = harness(), first = h.page.refresh(), old = h.requests.at(-1), second = h.page.refresh(), latest = h.requests.at(-1)
  h.respond(old, profile('a')); await first; assert.equal(h.page.data.loading, true)
  h.respond(latest, profile('a')); await second; assert.equal(h.page.data.loading, false)
})

test('退出后重新登录B，退出前的A资料不能复活', async () => {
  const h = harness(), pending = h.page.refresh(), old = h.requests.at(-1), logout = h.page.logout()
  h.respond(h.requests.at(-1), {}); await logout; assert.equal(h.session.get(), null)
  await showB(h); h.respond(old, profile('a')); await pending; assertB(h)
})

test('A头像上传返回前已切换B，不能向B提交A的头像或昵称', async () => {
  const h = harness(); h.page.data.avatarLocal = 'fixture-avatar-a.png'
  const save = h.page.save({ detail: { value: { nickname: 'A的待保存昵称' } } })
  await showB(h); h.respondUpload('fixture-asset-a'); await flush()
  const patches = h.requests.filter(row => row.method === 'PATCH'); for (const job of patches) h.respond(job, profile('a'))
  await save; assert.equal(patches.length, 0); assertB(h)
})

test('A资料保存的迟到成功不能写入B的缓存或页面', async () => {
  const h = harness(), save = h.page.save({ detail: { value: { nickname: 'A的待保存昵称' } } }), old = h.requests.at(-1)
  await showB(h); h.respond(old, { ...profile('a'), nickname: 'A的待保存昵称' }); await save; assertB(h)
  assert.equal(h.toasts.some(t => t.title === '资料已保存'), false)
})

test('A退出的迟到成功不能清除B会话或B资料', async () => {
  const h = harness(), logout = h.page.logout(), old = h.requests.at(-1)
  await showB(h); h.respond(old, {}); await logout; assertB(h)
})

test('A退出的迟到错误不能覆盖B页面', async () => {
  const h = harness(), logout = h.page.logout(), old = h.requests.at(-1)
  await showB(h); h.respond(old, null, 500, 'UPSTREAM_TIMEOUT'); await logout; assertB(h)
  assert.equal(h.page.data.error, '')
})

for (const lifecycle of ['onHide', 'onUnload']) test(`${lifecycle}后迟到资料不更新页面`, async () => {
  const h = harness(), pending = h.page.refresh(), old = h.requests.at(-1)
  h.page[lifecycle]?.(); const before = structuredClone(h.page.data)
  h.respond(old, profile('a')); await pending; assert.deepEqual(structuredClone(h.page.data), before)
})

test('当前会话仍能加载资料保存昵称并正常退出', async () => {
  const h = harness(), refresh = h.page.refresh(); h.respond(h.requests.at(-1), profile('a')); await refresh
  const save = h.page.save({ detail: { value: { nickname: '当前用户的新昵称' } } })
  h.respond(h.requests.at(-1), { ...profile('a'), nickname: '当前用户的新昵称' }); await save
  assert.equal(h.session.get().profile.nickname, '当前用户的新昵称'); assert.equal(h.page.data.nickname, '当前用户的新昵称')
  const logout = h.page.logout(); h.respond(h.requests.at(-1), {}); await logout
  assert.equal(h.session.get(), null); assert.equal(h.page.data.loggedIn, false); assert.equal(h.page.data.profile, null)
})

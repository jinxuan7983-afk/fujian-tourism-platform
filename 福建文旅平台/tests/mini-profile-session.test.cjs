// Production page, API and session modules; transport and lifecycle are controlled VM fixtures.
const { test } = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const flush = () => new Promise(resolve => setImmediate(resolve))
const profile = id => ({ id, nickname: '受控用户' + id, avatarUrl: '' })
const identity = id => ({ token: 'fixture-session-' + id, subjectType: 'USER', expiresAt: new Date(Date.now() + 900000).toISOString(), profile: profile(id) })
function harness() {
  const storage = new Map(), requests = [], uploads = [], toasts = [], navigation = [], redirects = [], backs = [], app = { globalData: { apiBase: 'http://fixture.invalid/api/v1', logoutVersion: 0 } }
  const loginStack = [{ route: 'pages/me/index' }, { route: 'pages/auth/index' }]
  const wx = {
    getStorageSync: key => structuredClone(storage.get(key)), setStorageSync: (key, value) => storage.set(key, structuredClone(value)), removeStorageSync: key => storage.delete(key),
    request: job => requests.push(job), uploadFile: job => uploads.push(job), showToast: value => toasts.push(value), stopPullDownRefresh() {},
    navigateTo: ({ url }) => navigation.push(url), redirectTo: ({ url }) => redirects.push(url), navigateBack: ({ delta }) => backs.push(delta)
  }
  function module(file, require) { const exports = { exports: {} }; vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram', file), 'utf8'), { module: exports, require, wx, getApp: () => app, getCurrentPages: () => loginStack }); return exports.exports }
  const session = module('utils/session.js'), localImages = module('utils/local-images.js')
  const api = module('utils/api.js', name => ({ './session': session, './local-images': localImages, './wechat-login': { getWechatCode() { throw Error('Fixture must not call wx.login') } } })[name])
  const loginFlow = module('utils/login-flow.js', name => ({ './session': session, './hotel': require('../miniprogram/utils/hotel') })[name])
  let definition
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/me/index.js'), 'utf8'), { Page: value => { definition = value }, wx, getApp: () => app, require: name => ({ '../../utils/api': api, '../../utils/session': session, '../../utils/login-flow': loginFlow })[name] })
  const page = { ...definition, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value) } }
  session.save(identity('a')); page.onLoad?.(); page._visible = true
  const respond = (job, data, statusCode = 200, code = 'OK') => job.success({ statusCode, data: { code, data, message: code === 'OK' ? '成功' : '受控旧身份错误', requestId: 'fixture-trace-' + code, serverTime: new Date().toISOString() } })
  const respondUpload = asset => uploads.at(-1).success({ statusCode: 200, data: JSON.stringify({ code: 'OK', data: { id: asset } }) })
  return { page, session, requests, uploads, toasts, navigation, redirects, backs, loginFlow, app, respond, respondUpload }
}

for (const [entry, target] of [
  ['orders', '/pages/orders/index'],
  ['notes', '/pages/community/mine'],
  ['comments', '/pages/community/comments'],
  ['favorites', '/pages/community/favorites']
]) {
  test(`${entry}游客入口一次到登录，取消回我的，登录完成后进入原目标`, () => {
    const h = harness()
    h.session.clear()
    h.page[entry]()
    const returnTo = h.navigation[0].split('returnTo=')[1]
    assert.deepEqual(h.navigation, ['/pages/auth/index?returnTo=' + encodeURIComponent(target)])
    h.loginFlow.cancel()
    assert.deepEqual(h.backs, [1])
    assert.deepEqual(h.redirects, [])
    h.session.save(identity('a'))
    h.loginFlow.finish(returnTo)
    assert.deepEqual(h.redirects, [target])
    h.page[entry]()
    assert.equal(h.navigation.at(-1), target)
    assert.equal(h.requests.length, 0)
  })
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

for (const operation of ['refresh', 'save', 'logout']) test(`当前${operation}返回401时退出登录并结束等待`, async () => {
  const h = harness(), pending = operation === 'save' ? h.page.save({ detail: { value: { nickname: '受控昵称' } } }) : h.page[operation]()
  h.respond(h.requests.at(-1), null, 401, 'UNAUTHENTICATED'); await pending
  assert.equal(h.session.get(), null); assert.equal(h.page.data.loggedIn, false)
  assert.equal(h.page.data.profile, null); assert.equal(h.page.data.loading, false); assert.equal(h.page.data.busy, false)
  assert.match(h.page.data.error, /受控旧身份错误/)
})

for (const operation of ['refresh', 'save', 'logout']) test(`旧A的${operation}返回401不能清B或覆盖B错误状态`, async () => {
  const h = harness(), pending = operation === 'save' ? h.page.save({ detail: { value: { nickname: '受控昵称' } } }) : h.page[operation](), old = h.requests.at(-1)
  await showB(h); h.respond(old, null, 401, 'UNAUTHENTICATED'); await pending; assertB(h)
  assert.equal(h.page.data.error, ''); assert.equal(h.app.globalData.logoutVersion, 0)
})

test('同账号换新令牌后也丢弃旧令牌的资料响应', async () => {
  const h = harness(), first = h.page.refresh(), old = h.requests.at(-1)
  h.page.onHide?.(); h.session.save({ ...identity('a'), token: 'fixture-relogin-a' }); h.page.onShow(); await flush()
  const latest = h.requests.findLast(row => row.header.Authorization === 'Bearer fixture-relogin-a')
  if (latest) { h.respond(latest, { ...profile('a'), nickname: '新会话资料' }); await flush() }
  h.respond(old, { ...profile('a'), nickname: '旧会话资料' }); await first
  assert.equal(h.session.get().token, 'fixture-relogin-a'); assert.equal(h.session.get().profile.nickname, '新会话资料')
})

test('资料缓存写入也校验可选的原请求令牌', () => {
  const h = harness(); h.session.save(identity('b')); h.session.updateProfile(profile('a'), 'fixture-session-a')
  assert.equal(h.session.get().profile.id, 'b')
})

test('同会话刷新保留未保存草稿，换身份清除昵称头像草稿', async () => {
  const h = harness(), first = h.page.refresh(); h.respond(h.requests.at(-1), profile('a')); await first
  h.page.nicknameInput({ detail: { value: 'A未保存草稿' } }); h.page.chooseAvatar({ detail: { avatarUrl: 'fixture-a.png' } }); h.page._avatarId = 'fixture-a'
  const second = h.page.refresh(); h.respond(h.requests.at(-1), { ...profile('a'), nickname: 'A服务端资料' }); await second
  assert.equal(h.page.data.nickname, 'A未保存草稿'); assert.equal(h.page.data.avatarLocal, 'fixture-a.png')
  await showB(h); assertB(h); assert.equal(h.page.data.avatarLocal, ''); assert.equal(h.page._avatarId, null)
})

test('保存中隐藏再返回后可释放busy并衔接当前资料刷新', async () => {
  const h = harness(), pending = h.page.save({ detail: { value: { nickname: '保存后昵称' } } }), patch = h.requests.at(-1)
  h.page.onHide?.(); h.page.onShow(); assert.equal(h.page.data.busy, true)
  h.respond(patch, { ...profile('a'), nickname: '保存后昵称' }); await pending
  const get = h.requests.findLast(row => row.method === 'GET')
  assert.ok(get); assert.equal(h.page.data.busy, false); assert.equal(h.page.data.loading, true)
  h.respond(get, { ...profile('a'), nickname: '保存后昵称' }); await flush()
  assert.equal(h.page.data.nickname, '保存后昵称'); assert.equal(h.page.data.loading, false)
})

test('头像保存于隐藏期间完成也会消费草稿，返回后改昵称不重复上传', async () => {
  const h = harness(); h.page.chooseAvatar({ detail: { avatarUrl: 'fixture-a.png' } })
  const first = h.page.save({ detail: { value: { nickname: '保存头像' } } }); h.respondUpload('fixture-asset-a'); await flush()
  const saved = { ...profile('a'), nickname: '保存头像', avatarUrl: '/media/saved-a.png' }
  h.page.onHide(); h.respond(h.requests.at(-1), saved); await first
  assert.equal(h.page.data.avatarLocal, '')
  h.page.onShow(); await flush(); h.respond(h.requests.at(-1), saved); await flush()
  const second = h.page.save({ detail: { value: { nickname: '只改昵称' } } })
  assert.equal(h.uploads.length, 1); h.respond(h.requests.at(-1), { ...saved, nickname: '只改昵称' }); await second
})

test('明确退出期间旧请求401先清会话，退出成功仍递增草稿清理版本', async () => {
  const h = harness(), refresh = h.page.refresh(), get = h.requests.at(-1), logout = h.page.logout(), post = h.requests.at(-1)
  h.respond(get, null, 401, 'UNAUTHENTICATED'); await refresh; assert.equal(h.session.get(), null)
  h.respond(post, {}); await logout
  assert.equal(h.app.globalData.logoutVersion, 1); assert.equal(h.page.data.loggedIn, false); assert.equal(h.page.data.busy, false)
})

test('旧A保存结束不能清除B正在保存的busy', async () => {
  const h = harness(), oldSave = h.page.save({ detail: { value: { nickname: 'A资料' } } }), old = h.requests.at(-1)
  await showB(h); const newSave = h.page.save({ detail: { value: { nickname: 'B最新资料' } } }), latest = h.requests.at(-1)
  h.respond(old, profile('a')); await oldSave; assert.equal(h.page.data.busy, true)
  h.respond(latest, { ...profile('b'), nickname: 'B最新资料' }); await newSave
  assert.equal(h.session.get().profile.id, 'b'); assert.equal(h.page.data.nickname, 'B最新资料'); assert.equal(h.page.data.busy, false)
})

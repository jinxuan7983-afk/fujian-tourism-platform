// Production page, API and session modules; transport and lifecycle are controlled VM fixtures.
const { test } = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const flush = () => new Promise(resolve => setImmediate(resolve))
const profile = id => ({ id, nickname: '受控用户' + id, avatarUrl: '' })
const identity = id => ({ token: 'fixture-session-' + id, subjectType: 'USER', expiresAt: new Date(Date.now() + 900000).toISOString(), profile: profile(id) })
function harness(screen = 'index') {
  const storage = new Map(), requests = [], uploads = [], toasts = [], navigation = [], redirects = [], backs = [], tabs = [], app = { globalData: { apiBase: 'http://fixture.invalid/api/v1', logoutVersion: 0 } }
  let stack = [{ route: 'pages/me/index' }, { route: screen === 'edit' ? 'pages/me/edit' : 'pages/auth/index' }]
  const wx = {
    getStorageSync: key => structuredClone(storage.get(key)), setStorageSync: (key, value) => storage.set(key, structuredClone(value)), removeStorageSync: key => storage.delete(key),
    request: job => requests.push(job), uploadFile: job => uploads.push(job), showToast: value => toasts.push(value), stopPullDownRefresh() {},
    navigateTo: ({ url, complete }) => { navigation.push(url); complete?.() }, redirectTo: ({ url }) => redirects.push(url),
    navigateBack: ({ delta }) => backs.push(delta), switchTab: ({ url }) => tabs.push(url)
  }
  const read = file => fs.readFileSync(path.join(__dirname, '../miniprogram', file), 'utf8')
  const environment = { wx, getApp: () => app, getCurrentPages: () => stack }
  function module(file, require) { const exports = { exports: {} }; vm.runInNewContext(read(file), { ...environment, module: exports, require }); return exports.exports }
  const session = module('utils/session.js'), localImages = module('utils/local-images.js')
  const api = module('utils/api.js', name => ({ './session': session, './local-images': localImages, './wechat-login': { getWechatCode() { throw Error('Fixture must not call wx.login') } } })[name])
  const loginFlow = module('utils/login-flow.js', name => ({ './session': session, './hotel': require('../miniprogram/utils/hotel') })[name])
  const profilePage = module('utils/profile-page.js', name => ({ './api': api, './session': session })[name])
  const modules = { '../../utils/inbox': require('../miniprogram/utils/inbox'),
    '../../utils/note-draft': require('../miniprogram/utils/note-draft'), '../../utils/api': api, '../../utils/session': session, '../../utils/login-flow': loginFlow, '../../utils/profile-page': profilePage }
  function makePage(name) {
    let definition
    vm.runInNewContext(read('pages/me/' + name + '.js'), { ...environment, Page: value => { definition = value }, require: dependency => modules[dependency] })
    const page = { ...definition, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value) } }
    page.onLoad?.(); page._visible = true
    return page
  }
  session.save(identity('a'))
  const page = makePage(screen)
  const respond = (job, data, statusCode = 200, code = 'OK') => job.success({ statusCode, data: { code, data, message: code === 'OK' ? '成功' : '受控旧身份错误', requestId: 'fixture-trace-' + code, serverTime: new Date().toISOString() } })
  const respondUpload = asset => uploads.at(-1).success({ statusCode: 200, data: JSON.stringify({ code: 'OK', data: { id: asset } }) })
  return { page, makePage, setStack: (...routes) => { stack = routes.map(route => ({ route })) }, session, requests, uploads, toasts, navigation, redirects, backs, tabs, loginFlow, app, respond, respondUpload }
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
async function loadProfile(h, page = h.page) {
  const loading = page.refresh()
  h.respond(h.requests.at(-1), profile('a'))
  await loading
}
function assertB(h) {
  assert.equal(h.session.get()?.token, 'fixture-session-b')
  assert.equal(h.session.get()?.profile.id, 'b')
  assert.equal(h.page.data.profile?.id, 'b')
  if ('nickname' in h.page.data) assert.equal(h.page.data.nickname, '受控用户b')
}

test('A迟到的资料成功不能改写B会话或B页面', async () => {
  const h = harness(), pending = h.page.refresh(), old = h.requests.at(-1)
  await showB(h); h.respond(old, profile('a')); await pending; assertB(h)
})

test('同一会话最新资料请求完成后，旧资料不能覆盖它', async () => {
  const h = harness(), first = h.page.refresh(), old = h.requests.at(-1), second = h.page.refresh(), latest = h.requests.at(-1)
  h.respond(latest, { ...profile('a'), nickname: '最新资料' }); await second
  h.respond(old, { ...profile('a'), nickname: '过期资料' }); await first
  assert.equal(h.session.get().profile.nickname, '最新资料'); assert.equal(h.page.data.profile.nickname, '最新资料')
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
  const h = harness('edit'); await loadProfile(h); h.page.data.avatarLocal = 'fixture-avatar-a.png'
  const save = h.page.save({ detail: { value: { nickname: 'A的待保存昵称' } } })
  await showB(h); h.respondUpload('fixture-asset-a'); await flush()
  const patches = h.requests.filter(row => row.method === 'PATCH'); for (const job of patches) h.respond(job, profile('a'))
  await save; assert.equal(patches.length, 0); assertB(h)
})

test('打开编辑资料后换账号，旧表单不能提交到新会话', async () => {
  const h = harness('edit'); await loadProfile(h)
  h.page.nicknameInput({ detail: { value: 'A未保存草稿' } })
  h.session.save(identity('b'))
  const pending = h.page.save({ detail: { value: { nickname: 'A未保存草稿' } } })
  await flush()
  assert.equal(h.requests.some(job => job.method === 'PATCH'), false)
  const refresh = h.requests.at(-1)
  assert.equal(refresh.method, 'GET')
  assert.equal(refresh.header.Authorization, 'Bearer fixture-session-b')
  h.respond(refresh, profile('b')); await pending; await flush()
  assertB(h)
  assert.deepEqual(h.backs, [])
})

test('A资料保存的迟到成功不能写入B的缓存或页面', async () => {
  const h = harness('edit'); await loadProfile(h)
  const save = h.page.save({ detail: { value: { nickname: 'A的待保存昵称' } } }), old = h.requests.at(-1)
  await showB(h); h.respond(old, { ...profile('a'), nickname: 'A的待保存昵称' }); await save; assertB(h)
  assert.equal(h.toasts.some(t => t.title === '资料已保存'), false)
  assert.deepEqual(h.backs, [])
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

test('我的页通过编辑资料进入独立表单，保存返回并刷新资料后仍可退出', async () => {
  const h = harness(); await loadProfile(h)
  assert.equal(h.page.save, undefined)
  h.page.editProfile()
  assert.deepEqual(h.navigation, ['/pages/me/edit'])
  h.page.onHide()
  const editor = h.makePage('edit')
  h.setStack('pages/me/index', 'pages/me/edit')
  await loadProfile(h, editor)
  const save = editor.save({ detail: { value: { nickname: '当前用户的新昵称' } } })
  h.respond(h.requests.at(-1), { ...profile('a'), nickname: '当前用户的新昵称' }); await save
  assert.equal(h.session.get().profile.nickname, '当前用户的新昵称'); assert.equal(editor.data.nickname, '当前用户的新昵称')
  assert.deepEqual(h.backs, [1])
  editor.onUnload()
  h.setStack('pages/me/index')
  h.page.onShow()
  const refresh = h.requests.at(-1)
  assert.equal(refresh.method, 'GET')
  h.respond(refresh, h.session.get().profile); await flush()
  assert.equal(h.page.data.profile.nickname, '当前用户的新昵称')
  const logout = h.page.logout(); h.respond(h.requests.at(-1), {}); await logout
  assert.equal(h.session.get(), null); assert.equal(h.page.data.loggedIn, false); assert.equal(h.page.data.profile, null)
})

test('资料保存返回时立即显示新昵称和头像，刷新失败也保留保存结果', async () => {
  const h = harness(); await loadProfile(h)
  h.page.onHide()
  const editor = h.makePage('edit'); h.setStack('pages/me/index', 'pages/me/edit')
  await loadProfile(h, editor)
  editor.chooseAvatar({ detail: { avatarUrl: 'new-avatar.png' } })
  const save = editor.save({ detail: { value: { nickname: '新昵称' } } })
  h.respondUpload('new-asset'); await flush()
  h.respond(h.requests.at(-1), { ...profile('a'), nickname: '新昵称', avatarUrl: '/media/new-avatar.png' }); await save
  editor.onUnload(); h.setStack('pages/me/index'); h.page.onShow()
  assert.deepEqual(h.backs, [1])
  assert.equal(h.page.data.profile.nickname, '新昵称')
  assert.equal(h.page.data.profile.avatarUrl, 'http://fixture.invalid/media/new-avatar.png')
  const refresh = h.requests.at(-1)
  assert.equal(refresh.method, 'GET')
  refresh.fail(); await flush()
  assert.match(h.page.data.error, /网络连接失败/)
  assert.equal(h.page.data.profile.nickname, '新昵称')
  assert.equal(h.page.data.profile.avatarUrl, 'http://fixture.invalid/media/new-avatar.png')
})

test('保存失败留在编辑资料页并保留内容，单独打开时可返回我的', async () => {
  const h = harness('edit'); await loadProfile(h)
  h.setStack('pages/me/edit')
  h.page.nicknameInput({ detail: { value: '失败后继续修改' } })
  const save = h.page.save({ detail: { value: { nickname: '失败后继续修改' } } })
  h.respond(h.requests.at(-1), null, 500, 'UPSTREAM_TIMEOUT'); await save
  assert.equal(h.page.data.nickname, '失败后继续修改')
  assert.match(h.page.data.error, /受控旧身份错误/)
  assert.equal(h.session.get().profile.nickname, profile('a').nickname)
  assert.deepEqual(h.tabs, []); assert.deepEqual(h.backs, [])
  h.page.back()
  assert.deepEqual(h.tabs, ['/pages/me/index'])
})

test('头像上传使用头像用途，资料保存失败时重试复用已上传的素材', async () => {
  const h = harness('edit'); await loadProfile(h)
  h.page.chooseAvatar({ detail: { avatarUrl: 'new-avatar.png' } })
  const event = { detail: { value: { nickname: '新昵称' } } }
  const save = h.page.save(event)
  assert.equal(h.uploads[0].filePath, 'new-avatar.png')
  assert.equal(h.uploads[0].formData.purpose, 'AVATAR')
  h.respondUpload('new-asset'); await flush()
  const first = h.requests.at(-1)
  assert.equal(first.method, 'PATCH')
  assert.equal(first.data.avatarAssetId, 'new-asset')
  h.respond(first, null, 500, 'UPSTREAM_TIMEOUT'); await save
  assert.equal(h.page.data.avatarLocal, 'new-avatar.png')
  assert.deepEqual(h.backs, [])
  const retry = h.page.save(event), second = h.requests.at(-1)
  assert.equal(h.uploads.length, 1)
  assert.equal(second.method, 'PATCH')
  assert.equal(second.data.avatarAssetId, 'new-asset')
  h.respond(second, { ...profile('a'), nickname: '新昵称', avatarUrl: '/media/new-avatar.png' }); await retry
  assert.equal(h.session.get().profile.avatarUrl, '/media/new-avatar.png')
  assert.deepEqual(h.backs, [1])
})

for (const operation of ['refresh', 'save', 'logout']) test(`当前${operation}返回401时退出登录并结束等待`, async () => {
  const h = harness(operation === 'save' ? 'edit' : 'index')
  if (operation === 'save') await loadProfile(h)
  const pending = operation === 'save' ? h.page.save({ detail: { value: { nickname: '受控昵称' } } }) : h.page[operation]()
  h.respond(h.requests.at(-1), null, 401, 'UNAUTHENTICATED'); await pending
  assert.equal(h.session.get(), null); assert.equal(h.page.data.loggedIn, false)
  assert.equal(h.page.data.profile, null); assert.equal(h.page.data.loading, false); assert.equal(h.page.data.busy, false)
  assert.match(h.page.data.error, /受控旧身份错误/)
})

for (const operation of ['refresh', 'save', 'logout']) test(`旧A的${operation}返回401不能清B或覆盖B错误状态`, async () => {
  const h = harness(operation === 'save' ? 'edit' : 'index')
  if (operation === 'save') await loadProfile(h)
  const pending = operation === 'save' ? h.page.save({ detail: { value: { nickname: '受控昵称' } } }) : h.page[operation](), old = h.requests.at(-1)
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
  const h = harness('edit'); await loadProfile(h)
  h.page.nicknameInput({ detail: { value: 'A未保存草稿' } }); h.page.chooseAvatar({ detail: { avatarUrl: 'fixture-a.png' } }); h.page._avatarId = 'fixture-a'
  const second = h.page.refresh(); h.respond(h.requests.at(-1), { ...profile('a'), nickname: 'A服务端资料' }); await second
  assert.equal(h.page.data.nickname, 'A未保存草稿'); assert.equal(h.page.data.avatarLocal, 'fixture-a.png')
  await showB(h); assertB(h); assert.equal(h.page.data.avatarLocal, ''); assert.equal(h.page._avatarId, null)
})

test('保存中隐藏再返回后可释放busy并衔接当前资料刷新', async () => {
  const h = harness('edit'); await loadProfile(h)
  const pending = h.page.save({ detail: { value: { nickname: '保存后昵称' } } }), patch = h.requests.at(-1)
  h.page.onHide?.(); h.page.onShow(); assert.equal(h.page.data.busy, true)
  h.respond(patch, { ...profile('a'), nickname: '保存后昵称' }); await pending
  const get = h.requests.findLast(row => row.method === 'GET')
  assert.ok(get); assert.equal(h.page.data.busy, false); assert.equal(h.page.data.loading, true)
  h.respond(get, { ...profile('a'), nickname: '保存后昵称' }); await flush()
  assert.equal(h.page.data.nickname, '保存后昵称'); assert.equal(h.page.data.loading, false)
})

test('头像保存于隐藏期间完成也会消费草稿，返回后改昵称不重复上传', async () => {
  const h = harness('edit'); await loadProfile(h); h.page.chooseAvatar({ detail: { avatarUrl: 'fixture-a.png' } })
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

const counts = { pendingPayment: 2, pendingTicket: 3, pendingHotel: 0, pendingRefund: 1 }
const countRequest = h => h.requests.findLast(row => row.url.endsWith('/me/orders?page=1&size=1&includeCounts=true'))
const profileRequest = h => h.requests.findLast(row => row.url.endsWith('/me'))

test('我的页只取一次订单计数，不保存订单内容，点击四个数量进入对应队列', async () => {
  const h = harness(), loading = h.page.onShow()
  assert.equal(h.requests.length, 3)
  assert.equal(h.requests.filter(row => row.url.includes('/me/orders?')).length, 1)
  const alert = h.requests.find(row => row.url.endsWith('/me/messages?page=1&size=10'))
  h.respond(alert, { items: [{ id: 'ORDER-8-0', target: '不可带入资料页' }] })
  assert.equal(countRequest(h).header.Authorization, 'Bearer fixture-session-a')
  h.respond(countRequest(h), { items: [{ orderNo: '不可带入资料页' }], counts: { ...counts, extra: '不可带入资料页' } })
  h.respond(profileRequest(h), profile('a'))
  await loading
  assert.equal(h.page.data.hasUnread, true)
  assert.deepEqual(structuredClone(h.page.data.orderCounts), counts)
  assert.doesNotMatch(JSON.stringify(h.page.data), /不可带入资料页|fixture-session-a/)
  assert.equal(h.session.get().profile.orderCounts, undefined)
  for (const key of [...Object.keys(counts), 'pendingRefund&userId=8', '__proto__']) {
    h.page.openOrderQueue({ currentTarget: { dataset: { queue: key } } })
  }
  assert.deepEqual(h.navigation, Object.keys(counts).map(key => '/pages/orders/index?queue=' + key))
})

test('未登录不读取订单数量，退出后角标清空且迟到响应不能写回', async () => {
  const h = harness(), loading = h.page.onShow(), late = countRequest(h)
  h.respond(profileRequest(h), profile('a'))
  const logout = h.page.logout()
  h.respond(h.requests.at(-1), {})
  await logout
  h.respond(late, { counts })
  await loading
  const before = h.requests.length
  await h.page.onShow()
  assert.equal(h.requests.length, before)
  assert.equal(h.page.data.loggedIn, false)
  assert.equal(h.page.data.orderCounts, null)
  assert.equal(h.page.data.countsError, false)
})

test('断网与计数缺失都显示暂不可用，重试只请求角标并能正确区分真实零值', async () => {
  const h = harness(), loading = h.page.onShow()
  h.respond(profileRequest(h), profile('a'))
  countRequest(h).fail({})
  await loading
  assert.equal(h.page.data.orderCounts, null)
  assert.equal(h.page.data.countsError, true)
  assert.equal(h.page.data.error, '')
  assert.equal(h.page.data.profile.id, 'a')
  const missing = h.page.loadOrderCounts()
  h.respond(countRequest(h), { counts: { pendingTicket: 5 } })
  await missing
  assert.equal(h.page.data.orderCounts, null)
  assert.equal(h.page.data.countsError, true)
  const retry = h.page.loadOrderCounts()
  h.respond(countRequest(h), { counts })
  await retry
  assert.equal(h.page.data.orderCounts.pendingHotel, 0)
  assert.equal(h.page.data.countsError, false)
  assert.equal(h.requests.filter(job => job.url.endsWith('/me')).length, 1)
})

test('下拉刷新取最新角标，旧请求迟到与隐藏后响应都不能覆盖或复活旧数量', async () => {
  const h = harness(), initial = h.page.onShow(), stale = countRequest(h)
  h.respond(profileRequest(h), profile('a'))
  const next = h.page.onPullDownRefresh()
  h.respond(profileRequest(h), profile('a'))
  h.respond(countRequest(h), { counts })
  await next
  stale.fail({})
  await initial
  assert.equal(h.page.data.countsError, false)
  assert.equal(h.page.data.orderCounts.pendingPayment, 2)
  const late = h.page.loadOrderCounts()
  h.page.onHide()
  h.respond(countRequest(h), { counts })
  await late
  assert.equal(h.page.data.orderCounts, null)
  assert.equal(h.page.data.countsLoading, false)
})

test('换账号、同账号换令牌后只呈现新会话统计，当前会话过期清除订单和资料', async () => {
  for (const user of ['a', 'b']) {
    const h = harness(), first = h.page.onShow(), old = countRequest(h)
    h.respond(profileRequest(h), profile('a'))
    h.page.onHide()
    h.session.save({ ...identity(user), token: 'new-session' })
    const next = h.page.onShow()
    assert.equal(h.page.data.orderCounts, null)
    h.respond(profileRequest(h), profile(user))
    h.respond(countRequest(h), { counts })
    await next
    h.respond(old, { counts: { ...counts, pendingTicket: 100 } })
    await first
    const oldInbox = h.requests.find(row => row.url.includes('/me/messages?'))
    h.respond(oldInbox, { items: [{ id: 'ORDER-7-0' }] })
    await flush()
    assert.equal(h.page.data.hasUnread, false)
    assert.deepEqual(structuredClone(h.page.data.orderCounts), counts)
    const expired = h.page.loadOrderCounts()
    h.respond(countRequest(h), null, 401, 'UNAUTHENTICATED')
    await expired
    assert.equal(h.session.get(), null)
    assert.equal(h.page.data.orderCounts, null)
    assert.equal(h.page.data.loggedIn, false)
    assert.equal(h.page.data.profile, null)
  }
})

test('旧A保存结束不能清除B正在保存的busy', async () => {
  const h = harness('edit'); await loadProfile(h)
  const oldSave = h.page.save({ detail: { value: { nickname: 'A资料' } } }), old = h.requests.at(-1)
  await showB(h); const newSave = h.page.save({ detail: { value: { nickname: 'B最新资料' } } }), latest = h.requests.at(-1)
  h.respond(old, profile('a')); await oldSave; assert.equal(h.page.data.busy, true)
  h.respond(latest, { ...profile('b'), nickname: 'B最新资料' }); await newSave
  assert.equal(h.session.get().profile.id, 'b'); assert.equal(h.page.data.nickname, 'B最新资料'); assert.equal(h.page.data.busy, false)
})

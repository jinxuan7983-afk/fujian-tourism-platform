const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const api = require('../miniprogram/utils/api')
const session = require('../miniprogram/utils/session')
let stored, requests, reply
const valid = token => ({ token, subjectType: 'USER', expiresAt: new Date(Date.now() + 60000).toISOString(), profile: { nickname: '游客' } })
beforeEach(() => {
  stored = null; requests = []; reply = { statusCode: 200, data: { code: 'OK', data: { acknowledged: true } } }
  global.getApp = () => ({ globalData: { apiBase: 'http://127.0.0.1:8081/api/v1' } })
  global.wx = {
    getStorageSync: () => stored, setStorageSync: (key, value) => { stored = value }, removeStorageSync: () => { stored = null },
    request: options => { requests.push(options); queueMicrotask(() => options.success(reply)) },
    login: options => options.success({ code: 'code-from-wx-login' }),
    uploadFile: options => { requests.push(options); options.success({ ...reply, data: JSON.stringify(reply.data) }) }
  }
})
test('过期、损坏及管理员会话不作为小程序用户身份', () => {
  for (const value of [{ ...valid('x'), expiresAt: 'bad' }, { ...valid('x'), expiresAt: '2020-01-01' }, { ...valid('x'), subjectType: 'ADMIN' }]) { session.save(value); assert.equal(session.get(), null); assert.equal(stored, null) }
})
test('游客浏览不携带凭证，用户请求携带当前凭证', async () => {
  await api.request('/spots'); assert.deepEqual(requests[0].header, {})
  session.save(valid('opaque-user-token')); await api.request('/me'); assert.equal(requests[1].header.Authorization, 'Bearer opaque-user-token')
})
test('微信登录仅提交code，成功后保存用户会话', async () => {
  reply.data.data = valid('new-token'); const result = await api.login()
  assert.equal(result.token, 'new-token'); assert.equal(session.get().token, 'new-token')
  assert.deepEqual(requests[0].data, { code: 'code-from-wx-login' }); assert.deepEqual(requests[0].header, {})
})
test('业务401清理当前失效身份，媒体链接过期保留身份', async () => {
  session.save(valid('current')); reply = { statusCode: 401, data: { code: 'MEDIA_LINK_EXPIRED', message: '链接过期' } }
  await assert.rejects(api.request('/media/1')); assert.equal(session.get().token, 'current')
  reply.data.code = 'UNAUTHENTICATED'; await assert.rejects(api.request('/me')); assert.equal(session.get(), null)
})
test('旧请求401不会抹掉用户刚建立的新会话', async () => {
  session.save(valid('old')); let pending
  wx.request = options => { pending = options }
  const result = api.request('/me'); session.save(valid('new'))
  pending.success({ statusCode: 401, data: { code: 'UNAUTHENTICATED' } })
  await assert.rejects(result); assert.equal(session.get().token, 'new')
})
test('角色拒绝保留会话，账号停用清理当前会话', async () => {
  session.save(valid('current')); reply = { statusCode: 403, data: { code: 'FORBIDDEN', message: '身份不符' } }
  await assert.rejects(api.request('/admin/me')); assert.equal(session.get().token, 'current')
  reply.data.code = 'ACCOUNT_DISABLED'; await assert.rejects(api.request('/me')); assert.equal(session.get(), null)
})
test('头像上传携带用户身份并解析wx.uploadFile字符串响应', async () => {
  session.save(valid('user-token')); reply = { statusCode: 201, data: { code: 'OK', data: { id: '123', purpose: 'AVATAR' } } }
  const file = await api.upload('wxfile://chosen-avatar', 'AVATAR')
  assert.equal(file.id, '123'); assert.equal(requests[0].header.Authorization, 'Bearer user-token'); assert.deepEqual(requests[0].formData, { purpose: 'AVATAR' })
})
test('登录凭证被微信拒绝时保留之前有效会话', async () => {
  session.save(valid('previous')); reply = { statusCode: 401, data: { code: 'UNAUTHENTICATED', message: '凭证过期' } }
  await assert.rejects(api.login()); assert.equal(session.get().token, 'previous')
})

test('微信成功回调没有有效code时不调用后端、不覆盖现有会话', async () => {
  session.save(valid('previous'))
  wx.getDeviceInfo = () => ({ platform: 'devtools' })
  for (const value of [undefined, { errMsg: 'login:ok' }, { code: '' }, { code: '  ' }, { code: 123 }]) {
    wx.login = options => options.success(value)
    await assert.rejects(api.login(), error => error.code === 'WECHAT_CODE_EMPTY' && error.message.includes('重新扫码登录开发者工具'))
    assert.equal(requests.length, 0)
    assert.equal(session.get().token, 'previous')
  }
})

test('真机缺少code时提供重进小程序提示，兼容旧基础库环境判断', async () => {
  wx.getSystemInfoSync = () => ({ platform: 'ios' })
  wx.login = options => options.success({ errMsg: 'login:ok' })
  await assert.rejects(api.login(), error => error.code === 'WECHAT_CODE_EMPTY' && error.message.includes('关闭小程序') && !error.message.includes('开发者工具'))
  assert.equal(requests.length, 0)
})

test('微信超时、取消和调用失败分别提示，不泄露微信原始错误内容', async () => {
  for (const [message, code] of [['login:fail timeout sensitive-value', 'WECHAT_LOGIN_TIMEOUT'], ['login:fail cancel sensitive-value', 'WECHAT_LOGIN_CANCELLED'], ['login:fail sensitive-value', 'WECHAT_LOGIN_FAILED']]) {
    wx.login = options => options.fail({ errMsg: message })
    await assert.rejects(api.login(), error => error.code === code && !error.message.includes('sensitive-value'))
    assert.equal(requests.length, 0)
  }
})

test('离开登录页后才取得微信code，不调用后端且保留已有身份', async () => {
  session.save(valid('previous'))
  await assert.rejects(api.login(() => false), error => error.code === 'WECHAT_LOGIN_CANCELLED')
  assert.equal(requests.length, 0); assert.equal(session.get().token, 'previous')
})

test('离开登录页后才收到后端成功，只撤销迟到的新会话', async () => {
  session.save(valid('previous')); reply.data.data = valid('late-token')
  let accepts = 0
  await assert.rejects(api.login(() => ++accepts === 1), error => error.code === 'WECHAT_LOGIN_CANCELLED')
  assert.equal(requests.length, 2); assert.equal(requests[1].url.endsWith('/auth/logout'), true)
  assert.equal(requests[1].header.Authorization, 'Bearer late-token'); assert.equal(session.get().token, 'previous')
})

test('无HTTP响应的网络错误不伪造requestId，不清除有效身份', async () => {
  session.save(valid('previous')); wx.request = options => options.fail({errMsg:'request:fail'})
  await assert.rejects(api.request('/spots'), error => !error.requestId && error.message.includes('网络连接失败'))
  assert.equal(session.get().token, 'previous')
})

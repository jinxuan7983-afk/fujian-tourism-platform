const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const { validate, createRuntime } = require('../miniprogram/utils/runtime-config')
const localDeployment = require('../miniprogram/utils/deployment')
const localBase = 'http://127.0.0.1:8081/api/v1'
const cloud = (patch = {}) => ({ mode: 'cloud', apiBase: 'https://tourism.example.com/api/v1', sessionNamespace: 'production-01', ...patch })
const invalid = fn => assert.throws(fn, error => error.code === 'INVALID_DEPLOYMENT_CONFIG')
const validSession = token => ({ subjectType: 'USER', token, expiresAt: new Date(Date.now() + 600000).toISOString() })

function sessionHarness() {
  const storage = new Map(), app = { globalData: createRuntime(localDeployment, localBase) }
  const module = { exports: {} }
  const wx = { getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key) }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/utils/session.js'), 'utf8'), { module, wx, getApp: () => app })
  return { storage, app, wx, session: module.exports }
}

test('已跟踪默认配置保留本地回环 API 与旧会话键，不启动任何云服务', () => {
  assert.deepEqual(createRuntime(localDeployment, localBase), { deploymentMode: 'local', apiBase: localBase, sessionNamespace: '' })
  const h = sessionHarness()
  h.session.save(validSession('local-only'))
  assert.deepEqual([...h.storage.keys()], ['fujian-tourism-user-session'])
  assert.equal(h.session.get().token, 'local-only')
})

test('明确有效的云配置保留 HTTPS 路径并规范域名大小写', () => {
  const config = cloud({ apiBase: 'HTTPS://Tourism.Example.COM:8443/api/v1' })
  assert.deepEqual(validate(config), { deploymentMode: 'cloud', apiBase: 'https://tourism.example.com:8443/api/v1', sessionNamespace: 'production-01' })
  assert.equal(config.apiBase, 'HTTPS://Tourism.Example.COM:8443/api/v1')
})

test('cloud 模式配置缺失或不合法时拒绝启动，绝不回退到本地 API', async t => {
  const values = [undefined, null, '', ' ', localBase, 'http://tourism.example.com/api/v1',
    'https://localhost/api/v1', 'https://api.localhost/api/v1', 'https://127.0.0.1/api/v1', 'https://127.1/api/v1',
    'https://2130706433/api/v1', 'https://0x7f000001/api/v1', 'https://[::1]/api/v1', 'https://192.168.1.2/api/v1',
    'https://user:password@tourism.example.com/api/v1', 'https://tourism.example.com/api/v1?token=secret',
    'https://tourism.example.com/api/v1#fragment', 'https://tourism.example.com/api/v1?',
    'https://tourism.example.com/api/v1/', 'https://tourism.example.com/api/v2', 'https://tourism.example.com:0/api/v1',
    'https://tourism.example.com:65536/api/v1', 'https://tourism.example.com:0443/api/v1',
    ' https://tourism.example.com/api/v1', 'https://tourism.example.com/api/v1\n',
    'https://tourism.example.com\\@localhost/api/v1', 'https://-tourism.example.com/api/v1',
    'https://tourism..example.com/api/v1', 'https://tourism.example.com./api/v1', 1, {}]
  for (const [index, apiBase] of values.entries()) await t.test('无效地址 ' + index, () => invalid(() => createRuntime(cloud({ apiBase }), localBase)))
})

test('云环境要求独立且有效的会话命名空间', () => {
  for (const sessionNamespace of [undefined, null, '', ' ', '../local', 'production:local', '-leading', 'a'.repeat(65), 123, {}]) {
    invalid(() => createRuntime(cloud({ sessionNamespace }), localBase))
  }
  assert.equal(createRuntime(cloud({ sessionNamespace: 'a'.repeat(64) }), localBase).sessionNamespace.length, 64)
})

test('本地受控端口可配置，远程 API 必须显式选择 cloud 模式', () => {
  assert.equal(createRuntime({ mode: 'local', apiBase: '' }, 'http://127.0.0.1:18087/api/v1').apiBase, 'http://127.0.0.1:18087/api/v1')
  assert.equal(createRuntime({ mode: 'local', apiBase: 'http://127.0.0.1:18088/api/v1' }, localBase).apiBase, 'http://127.0.0.1:18088/api/v1')
  for (const apiBase of ['https://tourism.example.com/api/v1', 'http://192.168.1.2:8081/api/v1', 'http://127.0.0.1:65536/api/v1', 'http://127.0.0.1:8081/api/v1?x', null]) {
    invalid(() => createRuntime({ mode: 'local', apiBase }, localBase))
  }
  for (const value of [null, undefined, {}, [], { mode: '' }, { mode: 'Cloud' }]) invalid(() => createRuntime(value, localBase))
})

test('真实 app 声明接入部署工厂，同时保留历史 SDK 副本替换标记', () => {
  const source = fs.readFileSync(path.join(__dirname, '../miniprogram/app.js'), 'utf8')
  assert.equal(source.split(localBase).length, 2)
  assert.equal(source.split("mapTargetId: ''").length, 2)
  let declaration
  const capture = deployment => {
    vm.runInNewContext(source, { App: value => { declaration = value }, require: name => name === './utils/deployment' ? deployment : { createRuntime } })
    return declaration.globalData
  }
  assert.equal(capture(localDeployment).apiBase, localBase)
  assert.equal(capture(cloud()).apiBase, cloud().apiBase)
  assert.equal(declaration.globalData.deploymentMode, 'cloud')
  assert.equal(declaration.globalData.mapTargetId, '')
  invalid(() => capture(cloud({ apiBase: '' })))
})

test('切换到云端不会读取或发送本地会话，切回本地仍保留原身份', () => {
  const h = sessionHarness()
  h.session.save(validSession('local-only'))
  h.app.globalData = createRuntime(cloud())
  assert.equal(h.session.get(), null)
  assert.equal(h.storage.get('fujian-tourism-user-session').token, 'local-only')
  h.session.save(validSession('cloud-only'))
  assert.equal(h.session.get().token, 'cloud-only')
  h.app.globalData = createRuntime(localDeployment, localBase)
  assert.equal(h.session.get().token, 'local-only')
  assert.equal(h.storage.size, 2)
})

test('真实 API 封装切换云源后只发送云会话，云端401不会清除本地身份', async () => {
  const h = sessionHarness(), requests = [], module = { exports: {} }
  let reply = { statusCode: 200, data: { code: 'OK', data: { acknowledged: true } } }
  h.wx.request = job => { requests.push(job); job.success(reply) }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/utils/api.js'), 'utf8'), {
    module, wx: h.wx, getApp: () => h.app,
    require: name => ({ './session': h.session, './local-images': { prepare: value => value },
      './wechat-login': { getWechatCode() { throw Error('Fixture must not request a real WeChat code') } } })[name]
  })
  const api = module.exports
  h.session.save(validSession('local-secret'))
  h.app.globalData = createRuntime(cloud())
  await api.request('/spots')
  assert.equal(requests[0].url, cloud().apiBase + '/spots')
  assert.equal(requests[0].header.Authorization, undefined)
  h.session.save(validSession('cloud-secret'))
  await api.request('/me')
  assert.equal(requests[1].header.Authorization, 'Bearer cloud-secret')
  reply = { statusCode: 401, data: { code: 'UNAUTHENTICATED' } }
  await assert.rejects(api.request('/me'))
  assert.equal(h.session.get(), null)
  h.app.globalData = createRuntime(localDeployment, localBase)
  assert.equal(h.session.get().token, 'local-secret')
})

test('不同云环境和不同 API 源分别保存会话，不复用错误环境的凭据', () => {
  const h = sessionHarness()
  h.app.globalData = createRuntime(cloud())
  h.session.save(validSession('cloud-a'))
  h.app.globalData = createRuntime(cloud({ sessionNamespace: 'staging-01' }))
  assert.equal(h.session.get(), null)
  h.session.save(validSession('cloud-staging'))
  h.app.globalData = createRuntime(cloud({ apiBase: 'https://other.example.com/api/v1' }))
  assert.equal(h.session.get(), null)
  h.app.globalData = createRuntime(cloud())
  assert.equal(h.session.get().token, 'cloud-a')
})

test('云端过期或主动退出只清理当前云会话，旧请求不能抹掉刚保存的新会话', () => {
  const h = sessionHarness()
  h.session.save(validSession('local-only'))
  h.app.globalData = createRuntime(cloud())
  h.session.save(validSession('old-cloud'))
  h.session.save(validSession('new-cloud'))
  h.session.clear('old-cloud')
  assert.equal(h.session.get().token, 'new-cloud')
  h.session.updateProfile({ nickname: 'new-profile' }, 'old-cloud')
  assert.equal(h.session.get().profile, undefined)
  h.session.updateProfile({ nickname: 'new-profile' }, 'new-cloud')
  assert.equal(h.session.get().profile.nickname, 'new-profile')
  h.session.clear('new-cloud')
  assert.equal(h.session.get(), null)
  h.session.save({ ...validSession('expired'), expiresAt: '2020-01-01' })
  assert.equal(h.session.get(), null)
  assert.equal(h.storage.get('fujian-tourism-user-session').token, 'local-only')
})

test('不完整的 cloud 运行态不能读写默认本地会话', () => {
  const h = sessionHarness()
  h.session.save(validSession('local-only'))
  for (const runtime of [{ deploymentMode: 'cloud', apiBase: cloud().apiBase },
    { deploymentMode: 'cloud', sessionNamespace: 'prod', apiBase: localBase }]) {
    h.app.globalData = runtime
    invalid(() => h.session.get())
    invalid(() => h.session.save(validSession('wrong')))
    invalid(() => h.session.clear())
  }
  assert.equal(h.storage.get('fujian-tourism-user-session').token, 'local-only')
})

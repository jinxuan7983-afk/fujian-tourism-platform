const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const projectSupport = require('./t37-project.cjs')

function harness({ storage = { token: 'original-desktop-token', profile: { id: '9' } } } = {}) {
  const calls = [], writes = [], prepared = []
  const cfg = {
    runId: 'a'.repeat(32), stamp: '20261121T022300Z', schema: 't37_e2e',
    backendPort: 18087, dbPort: 43001, dbPassword: 'private-config-password',
    sessions: [{ token: 'synthetic-desktop-token', profile: { id: '41' } }]
  }
  const state = {
    apiBase: projectSupport.API_BASE, pagePath: projectSupport.GATEWAY, receipt: cfg, sessionNamespace: 't37-' + cfg.runId
  }
  let stored = storage
  const mini = {
    async evaluate() {
      calls.push('evaluate')
      return { apiBase: state.apiBase, t37Verification: state.identity, sessionNamespace: state.sessionNamespace }
    },
    async systemInfo() {
      calls.push('systemInfo')
      return { SDKVersion: 'test-sdk' }
    },
    async currentPage() {
      calls.push('currentPage')
      return { path: state.pagePath }
    },
    async callWxMethod(method, key, value) {
      assert.equal(key, 'fujian-tourism-user-session')
      calls.push(method)
      if (method === 'getStorageSync') return stored
      if (method === 'setStorageSync') stored = value
      if (method === 'removeStorageSync') stored = undefined
    },
    async reLaunch(route) {
      calls.push('reLaunch:' + route)
      state.pagePath = route.replace(/^\//, '')
    },
    async disconnect() {
      calls.push('disconnect')
    }
  }
  const file = path.join(__dirname, 't37_miniprogram.cjs')
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    module, __dirname, __filename: file, setTimeout,
    require(name) {
      if (name === 'node:fs') return {
        readFileSync: value => Buffer.from(String(value)),
        writeFileSync(file, value, options) {
          if (options?.flag === 'wx' && writes.some(write => write.file === file)) throw Error('would overwrite private file')
          writes.push({ file, value, flag: options?.flag })
        }
      }
      if (name === 'miniprogram-automator') return {
        connect: async ({ wsEndpoint }) => {
          assert.equal(wsEndpoint, 'ws://127.0.0.1:19427')
          return mini
        }
      }
      if (name === './t37-project.cjs') return {
        ...projectSupport, loadRuntime: () => state.receipt,
        prepareProject: options => { prepared.push(options); return options.project }
      }
      return require(name)
    }
  })
  const driver = module.exports
  state.identity = { runId: cfg.runId, attemptId: driver.report.attemptId }
  return {
    driver, mini, state, cfg, calls, writes, prepared,
    stored: () => stored,
    replace: value => { stored = value },
    backups: () => writes.filter(write => path.basename(write.file).startsWith('t37-original-session-'))
  }
}

for (const [change, expected] of [
  [h => { h.state.apiBase = 'http://127.0.0.1:8081/api/v1' }, /不是本轮隔离后端/],
  [h => { h.state.identity.attemptId = '0'.repeat(32) }, /不是本轮准备/],
  [h => { h.state.sessionNamespace = 't37-' + '0'.repeat(32) }, /缓存命名空间/],
  [h => { h.state.pagePath = 'pages/index/index' }, /无请求连接页/],
  [h => { h.state.receipt = { ...h.cfg, runId: 'f'.repeat(32) } }, /轮次已改变/]
]) {
  test('未通过桌面首次连接门槛时断开且不读取任何存储：' + expected.source, async () => {
    const h = harness()
    change(h)
    await assert.rejects(h.driver.connect(), expected)
    assert.equal(h.calls.some(call => call.includes('StorageSync')), false)
    assert.equal(h.calls.at(-1), 'disconnect')
    assert.equal(h.driver.report.contextVerified, false)
    assert.equal(h.backups().length, 0)
  })
}

test('仅同一次编译准备可连接，合成登录和游客态退出后在无请求页恢复原身份', async () => {
  const h = harness()
  const first = h.driver.prepare()
  assert.equal(h.driver.prepare(), first)
  assert.equal(h.prepared.length, 1)
  assert.equal(h.prepared[0].identity.attemptId, h.driver.report.attemptId)
  assert.equal(await h.driver.connect(), h.mini)
  assert.equal(h.driver.report.contextVerified, true)
  assert.equal(h.driver.report.gatewayVerified, true)
  assert.equal(h.backups().length, 1)
  assert.equal(h.backups()[0].flag, 'wx')
  await h.driver.user()
  assert.equal(h.stored().token, 'synthetic-desktop-token')
  await h.driver.guest()
  assert.equal(h.stored(), undefined)
  await h.driver.cleanup()
  assert.equal(h.stored().token, 'original-desktop-token')
  assert.ok(h.calls.indexOf('reLaunch:/' + projectSupport.GATEWAY) < h.calls.lastIndexOf('setStorageSync'))
  assert.equal(h.driver.report.sessionRestored, true)
  assert.equal(h.driver.report.sdkDisconnected, true)
  const publicReport = h.writes.filter(write => !h.backups().includes(write)).map(write => write.value).join('\n')
  assert.doesNotMatch(publicReport, /original-desktop-token|synthetic-desktop-token|private-config-password/)
})

test('后续会话操作发现窗口改为正式 API 时立即断开，且不读取存储', async () => {
  const h = harness()
  await h.driver.connect()
  h.state.apiBase = 'http://127.0.0.1:8081/api/v1'
  const start = h.calls.length
  await assert.rejects(h.driver.guest(), /不是本轮隔离后端/)
  assert.deepEqual(h.calls.slice(start), ['evaluate', 'disconnect'])
  assert.equal(h.stored().token, 'original-desktop-token')
  assert.equal(h.driver.report.cleanupStatus, 'PENDING_RESTORE')
})

test('收尾跳转切换到同一 API 的另一副本时不读取或恢复未知存储', async () => {
  const h = harness()
  await h.driver.connect()
  await h.driver.user()
  const start = h.calls.length
  h.mini.reLaunch = async () => { h.state.identity.attemptId = 'b'.repeat(32) }
  await assert.rejects(h.driver.cleanup(), /不是本轮准备/)
  assert.equal(h.calls.slice(start).some(call => call.includes('StorageSync')), false)
  assert.equal(h.stored().token, 'synthetic-desktop-token')
  assert.equal(h.driver.report.sessionRestored, undefined)
  assert.equal(h.driver.report.cleanupStatus, 'PENDING_RESTORE')
})

test('同一隔离副本出现其他会话时不覆盖，并记录待处理状态', async () => {
  const h = harness()
  await h.driver.connect()
  h.replace({ token: 'unexpected-token' })
  await assert.rejects(h.driver.user(), /拒绝覆盖未知身份/)
  await h.driver.cleanup()
  assert.equal(h.stored().token, 'unexpected-token')
  assert.equal(h.calls.includes('setStorageSync'), false)
  assert.equal(h.calls.includes('removeStorageSync'), false)
  assert.equal(h.driver.report.sessionRestored, undefined)
  assert.equal(h.driver.report.cleanupStatus, 'PENDING_NEW_SESSION')
  assert.equal(h.calls.at(-1), 'disconnect')
})

test('空存储原样恢复，重连复用本次备份且新尝试使用不同编号', async () => {
  const h = harness({ storage: '' }), next = harness()
  assert.notEqual(h.driver.report.attemptId, next.driver.report.attemptId)
  assert.notEqual(h.driver.project, next.driver.project)
  await h.driver.connect()
  await h.driver.user()
  await h.driver.cleanup()
  assert.equal(h.stored(), undefined)
  assert.deepEqual(JSON.parse(h.backups()[0].value), { present: false })
  assert.equal(h.driver.report.sessionRestored, true)
  await h.driver.connect()
  assert.equal(h.backups().length, 1)
  assert.equal(h.driver.report.sessionRestored, undefined)
  await h.driver.cleanup()
})

test('恢复读回不一致时断开，且保留原始私有备份与失败记录', async () => {
  const h = harness()
  await h.driver.connect()
  await h.driver.user()
  const originalMethod = h.mini.callWxMethod
  h.mini.callWxMethod = async (method, ...args) => {
    if (method !== 'setStorageSync') return originalMethod.call(h.mini, method, ...args)
  }
  await assert.rejects(h.driver.cleanup(), /读回不一致/)
  assert.equal(h.driver.report.sessionRestored, undefined)
  assert.equal(h.driver.report.cleanupStatus, 'PENDING_RESTORE')
  assert.equal(h.backups().length, 1)
  assert.equal(h.calls.at(-1), 'disconnect')
})

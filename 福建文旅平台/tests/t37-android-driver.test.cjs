const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const projectTools = require('./t37-project.cjs')

function harness(platform = 'android') {
  let storage = { token: 'original-phone-session', profile: { id: '9' } }
  const calls = [], writes = []
  const cfg = { schema: 't37_e2e', backendPort: 18087, dbPort: 43001, stamp: '20261120T181908Z', runId: 'a'.repeat(32) }
  const runtime = { apiBase: projectTools.API_BASE, sessionNamespace: 't37-' + cfg.runId }
  const mini = {
    async systemInfo() { calls.push('systemInfo'); return { platform, brand: 'test-brand', model: 'test-model', system: 'test-os', version: 'test-wechat', SDKVersion: 'test-sdk' } },
    async callWxMethod(method, key, value) {
      calls.push(method)
      if (method === 'getStorageSync') return storage
      if (method === 'setStorageSync') storage = value
      if (method === 'removeStorageSync') storage = undefined
    },
    async reLaunch(route) { calls.push('reLaunch:' + route) },
    async currentPage() { return { path: projectTools.GATEWAY } },
    async evaluate(callback, ...args) {
      calls.push('evaluate')
      return vm.runInNewContext('(' + callback.toString() + ')(...args)', { args, getApp: () => ({ globalData: runtime }) })
    },
    async disconnect() { calls.push('disconnect') }
  }
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 't37_android.cjs'), 'utf8'), {
    module, __dirname, __filename: path.join(__dirname, 't37_android.cjs'), Date, Set, Error,
    require(name) {
      if (name === 'node:fs') return {
        writeFileSync(file, value) { writes.push({ file, value }) }
      }
      if (name === 'miniprogram-automator') return { connect: async () => mini }
      if (name === './t37-project.cjs') return { ...projectTools, loadRuntime: () => cfg }
      return require(name)
    }
  })
  runtime.t37Verification = { runId: cfg.runId, attemptId: module.exports.report.attemptId }
  return { driver: module.exports, mini, runtime, calls, writes, replace: value => { storage = value }, current: () => storage }
}

test('模拟器不能进入真机测试，也不能读取或覆盖手机会话', async () => {
  const h = harness('devtools'); await h.driver.connect()
  assert.equal(await h.driver.beginDevice(), false)
  assert.deepEqual(h.calls, ['systemInfo'])
  assert.equal(h.driver.report.device, undefined)
  assert.ok(h.writes.every(w => !w.file.includes('android-original')))
  await assert.rejects(h.driver.enterGuest(), /先验证Android/)
})

test('Android验证后私下备份原会话，公开报告不含Token', async () => {
  const h = harness(); await h.driver.connect()
  assert.equal(await h.driver.beginDevice(), true)
  assert.ok(h.writes.some(w => w.file.includes('android-original') && w.value.includes('original-phone-session')))
  assert.equal(h.driver.report.device.platform, 'android')
  assert.equal(JSON.stringify(h.driver.report).includes('original-phone-session'), false)
})

test('游客模式清除当前调试会话，结束后回无请求页恢复并读回原会话', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice()
  await h.driver.enterGuest(); assert.equal(h.current(), undefined); await h.driver.cleanup()
  assert.equal(h.current().token, 'original-phone-session')
  assert.ok(h.calls.indexOf('reLaunch:/pages/t37-gateway/index') < h.calls.indexOf('setStorageSync'))
  assert.equal(h.calls.at(-1), 'disconnect')
  assert.equal(h.driver.report.originalDebugSessionRestored, true)
  assert.equal(h.driver.report.cleanupStatus, 'RESTORED')
})

test('手机上出现不属于本轮的新身份时不覆盖它', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice()
  h.replace({ token: 'outside-session' }); await h.driver.cleanup()
  assert.equal(h.current().token, 'outside-session')
  assert.equal(h.calls.includes('setStorageSync'), false)
  assert.equal(h.driver.report.originalDebugSessionRestored, undefined)
  assert.equal(h.driver.report.cleanupStatus, 'PENDING_NEW_SESSION')
})

test('重复beginDevice不重读或覆盖最初备份', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice()
  h.replace({ token: 'new-session' }); await h.driver.beginDevice()
  assert.equal(h.writes.filter(w => w.file.includes('android-original')).length, 1)
  assert.equal(h.calls.filter(c => c === 'getStorageSync').length, 1)
})

test('两个独立尝试使用不同报告与备份编号，失败不被重跑覆盖', () => {
  const first = harness(), second = harness()
  assert.notEqual(first.driver.report.runId, second.driver.report.runId)
  assert.notEqual(first.driver.project, second.driver.project)
})

test('首次连接若不是gateway或指向正式后端则不读取会话', async () => {
  const h = harness(); await h.driver.connect(); h.mini.currentPage = async () => ({ path: 'pages/index/index' })
  await assert.rejects(h.driver.beginDevice(), /无请求连接页/)
  assert.equal(h.calls.includes('getStorageSync'), false)
  h.mini.currentPage = async () => ({ path: projectTools.GATEWAY })
  h.runtime.apiBase = 'http://127.0.0.1:8081/api/v1'
  await assert.rejects(h.driver.beginDevice())
  assert.equal(h.calls.includes('getStorageSync'), false)
})

test('API 地址和轮次正确但缺少缓存隔离时不读取手机会话', async () => {
  const h = harness(); await h.driver.connect()
  h.runtime.sessionNamespace = ''
  await assert.rejects(h.driver.beginDevice(), /缓存命名空间/)
  assert.equal(h.calls.includes('getStorageSync'), false)
})

for (const field of ['runId', 'attemptId']) {
  test(`API地址相同但${field}不符时不读取会话`, async () => {
    const h = harness(); await h.driver.connect()
    h.runtime.t37Verification[field] = 'b'.repeat(32)
    await assert.rejects(h.driver.beginDevice())
    assert.equal(h.calls.includes('getStorageSync'), false)
    assert.equal(h.driver.report.originalDebugSessionBackedUp, undefined)
  })
}

test('首次备份后切换到同后端的另一尝试时不会读取或清除会话', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice()
  h.calls.length = 0
  h.runtime.t37Verification.attemptId = 'b'.repeat(32)
  await assert.rejects(h.driver.enterGuest())
  assert.equal(h.calls.includes('getStorageSync'), false)
  assert.equal(h.calls.includes('removeStorageSync'), false)
  assert.equal(h.current().token, 'original-phone-session')
})

test('读到原会话后身份变化时重新核对并禁止删除', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice()
  const callWxMethod = h.mini.callWxMethod
  h.mini.callWxMethod = async (...args) => {
    const value = await callWxMethod(...args)
    if (args[0] === 'getStorageSync') h.runtime.t37Verification.attemptId = 'b'.repeat(32)
    return value
  }
  await assert.rejects(h.driver.enterGuest())
  assert.equal(h.calls.includes('removeStorageSync'), false)
  assert.equal(h.current().token, 'original-phone-session')
})

test('恢复时重进连接页后重新核对身份，其他尝试的会话保留', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice(); await h.driver.enterGuest()
  const before = h.calls.length
  h.mini.reLaunch = async () => {
    h.runtime.t37Verification.runId = 'b'.repeat(32)
    h.replace({ token: 'other-attempt-session' })
  }
  await assert.rejects(h.driver.cleanup())
  assert.equal(h.current().token, 'other-attempt-session')
  const calls = h.calls.slice(before)
  assert.ok(!calls.some(method => ['getStorageSync', 'setStorageSync', 'removeStorageSync'].includes(method)))
  assert.equal(calls.at(-1), 'disconnect')
  assert.equal(h.driver.report.cleanupStatus, 'PENDING_RESTORE')
})

test('空会话也生成私有备份并可完成恢复校验', async () => {
  const h = harness(); h.replace(undefined); await h.driver.connect(); await h.driver.beginDevice()
  const backup = h.writes.find(w => w.file.includes('android-original'))
  assert.equal(backup?.value, 'null')
  await h.driver.enterGuest(); await h.driver.cleanup()
  assert.equal(h.current(), undefined)
  assert.equal(h.driver.report.originalDebugSessionRestored, true)
})

test('恢复失败仍断开SDK，并保留待恢复状态', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice(); await h.driver.enterGuest()
  h.mini.reLaunch = async () => { throw Error('device disconnected') }
  await assert.rejects(h.driver.cleanup(), /device disconnected/)
  assert.equal(h.calls.at(-1), 'disconnect')
  assert.equal(h.driver.report.cleanupStatus, 'PENDING_RESTORE')
  assert.equal(h.driver.report.originalDebugSessionRestored, undefined)
})

test('恢复读回不一致不能声称恢复成功', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice(); await h.driver.enterGuest()
  h.mini.callWxMethod = async method => method === 'getStorageSync' ? undefined : undefined
  await assert.rejects(h.driver.cleanup(), /读回不一致/)
  assert.equal(h.driver.report.originalDebugSessionRestored, undefined)
  assert.equal(h.driver.report.cleanupStatus, 'PENDING_RESTORE')
  assert.equal(h.calls.at(-1), 'disconnect')
})

test('再次进入游客态与重连不能沿用上轮恢复/断连成功标志', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice(); await h.driver.enterGuest(); await h.driver.cleanup()
  assert.equal(h.driver.report.originalDebugSessionRestored, true)
  await h.driver.connect(); assert.equal(h.driver.report.sdkDisconnected, undefined)
  await h.driver.enterGuest(); assert.equal(h.driver.report.originalDebugSessionRestored, undefined)
  assert.equal(h.driver.report.cleanupStatus, undefined)
})

test('游客态清理后读回仍有token时拒绝继续', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice()
  h.mini.callWxMethod = async method => method === 'getStorageSync' ? h.current() : undefined
  await assert.rejects(h.driver.enterGuest(), /清理后仍有会话/)
  assert.equal(h.driver.report.enteredGuest, undefined)
})

test('重复cleanup遇到新的会话不能保留上次恢复成功标志', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice(); await h.driver.enterGuest(); await h.driver.cleanup()
  assert.equal(h.driver.report.originalDebugSessionRestored, true)
  h.replace({ token: 'later-outside-session' }); await h.driver.cleanup()
  assert.equal(h.current().token, 'later-outside-session')
  assert.equal(h.driver.report.cleanupStatus, 'PENDING_NEW_SESSION')
  assert.equal(h.driver.report.originalDebugSessionRestored, undefined)
})

test('重复cleanup遇到设备故障不能保留上次恢复成功标志', async () => {
  const h = harness(); await h.driver.connect(); await h.driver.beginDevice(); await h.driver.enterGuest(); await h.driver.cleanup()
  h.mini.reLaunch = async () => { throw Error('later disconnect') }
  await assert.rejects(h.driver.cleanup(), /later disconnect/)
  assert.equal(h.driver.report.cleanupStatus, 'PENDING_RESTORE')
  assert.equal(h.driver.report.originalDebugSessionRestored, undefined)
  assert.equal(h.calls.at(-1), 'disconnect')
})

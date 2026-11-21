// 官方SDK真机入口：先连接无请求页面，确认平台后备份当前真机调试上下文会话。
// Android结果独立记录，模拟器不能通过beginDevice门槛；不伪造微信登录或业务API。
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const { loadRuntime, prepareProject, verifyRuntime, API_BASE, GATEWAY } = require('./t37-project.cjs')
const root = path.resolve(__dirname, '..')
const cfg = loadRuntime(root)
const identity = Object.freeze({ runId: cfg.runId, attemptId: crypto.randomUUID().replaceAll('-', '') })
const runId = cfg.stamp + '-' + identity.attemptId
const project = path.join(root, '.local', 't37-android-' + runId)
const sessionKey = 'fujian-tourism-user-session'
const report = { at: new Date().toISOString(), runId, verificationRunId: identity.runId, attemptId: identity.attemptId, scope: 'Android physical device, isolated backend18087; current debug-context storage', status: 'PREPARING', checks: [], observations: [], screenshots: [] }
let mini, original, captured = false, prepared = false
function save() { fs.writeFileSync(path.join(root, '验收记录', 'T37_Android连接与验收_' + runId + '.json'), JSON.stringify(report, null, 2)) }
function observe(name, detail) { report.observations.push({ at: new Date().toISOString(), name, detail }); save() }
function check(name, passed, evidence) { report.checks.push({ name, passed: !!passed, ...(evidence ? { evidence } : {}) }); if (!passed) report.status = 'FAILED'; save(); if (!passed) throw Error(name) }
const isAndroid = info => String(info.platform).toLowerCase() === 'android'
async function deviceContext(target, requireGateway = false) {
  const info = await target.systemInfo()
  if (captured && ['platform', 'brand', 'model', 'system'].some(key => info[key] !== report.device[key])) throw Error('设备身份变化，拒绝操作已有会话')
  if (!isAndroid(info)) return info
  if (requireGateway && (await target.currentPage())?.path !== GATEWAY) throw Error('会话操作必须在无请求连接页执行')
  await verifyRuntime(target, identity)
  return info
}
async function checkedSession(target, requireGateway, method, ...args) {
  if (!isAndroid(await deviceContext(target, requireGateway))) throw Error('先验证Android并备份调试会话')
  return target.callWxMethod(method, sessionKey, ...args)
}
module.exports = {
  cfg, report, project, observe, check,
  prepare() {
    if (prepared) return project
    prepareProject({ root, project, identity, projectName: 'T37-Android-isolated' })
    report.sourceHashes = Object.fromEntries(['app.json', 'app.js', 'utils/api.js', 'pages/map/index.js'].map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'miniprogram', file))).digest('hex')]))
    report.preparedAppSha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(project, 'app.js'))).digest('hex')
    report.driverSha256 = crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex')
    report.gatewayHasNoRequests = true; report.status = 'WAITING_DEVICE'; prepared = true; save(); return project
  },
  async connect() { mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19427' }); delete report.sdkDisconnected; return mini },
  async beginDevice() {
    const target = mini
    const info = await deviceContext(target, !captured)
    if (!isAndroid(info)) { observe('设备尚未连接', '当前平台为' + info.platform + '，不执行手机业务或记为真机通过'); return false }
    if (captured) return true
    const initial = await target.callWxMethod('getStorageSync', sessionKey)
    fs.writeFileSync(path.join(root, '.local', 't37-android-original-' + runId + '.json'), JSON.stringify(initial ?? null), { flag: 'wx' })
    original = initial; captured = true
    report.device = Object.fromEntries(['platform', 'brand', 'model', 'system', 'version', 'SDKVersion'].map(key => [key, info[key]]))
    report.apiBase = API_BASE; report.status = 'CONNECTED_NOT_ACCEPTED'; report.originalDebugSessionBackedUp = true; save(); return true
  },
  async enterGuest() {
    if (!captured) throw Error('先验证Android并备份调试会话')
    const target = mini
    delete report.enteredGuest
    const current = await checkedSession(target, false, 'getStorageSync')
    if (current?.token && current.token !== original?.token) throw Error('当前会话已变化，拒绝清除未知身份')
    delete report.originalDebugSessionRestored; delete report.cleanupStatus
    await checkedSession(target, false, 'removeStorageSync')
    if ((await checkedSession(target, false, 'getStorageSync'))?.token) throw Error('游客态清理后仍有会话，拒绝继续')
    report.enteredGuest = true; save()
  },
  async shot(label) { if (!captured) throw Error('模拟器不能保存为真机验收图'); const target = mini; await deviceContext(target); const file = 'T37_Android_' + label + '_' + runId + '.png'; await target.screenshot({ path: path.join(root, '验收记录', file) }); report.screenshots.push(file); save() },
  async cleanup() {
    const target = mini
    delete report.originalDebugSessionRestored
    try {
      if (captured) {
        await deviceContext(target)
        await target.reLaunch('/' + GATEWAY)
        const current = await checkedSession(target, true, 'getStorageSync')
        if (!current?.token || current.token === original?.token) {
          if (original) await checkedSession(target, true, 'setStorageSync', original)
          else await checkedSession(target, true, 'removeStorageSync')
          const restored = await checkedSession(target, true, 'getStorageSync')
          if (original ? JSON.stringify(restored) !== JSON.stringify(original) : !!restored) throw Error('会话恢复后读回不一致')
          report.originalDebugSessionRestored = true; report.cleanupStatus = 'RESTORED'
        } else { report.cleanupStatus = 'PENDING_NEW_SESSION'; observe('未覆盖新会话', '请先通过小程序正常退出本轮登录，再恢复备份；未知新身份保持原状') }
      }
    } catch (error) {
      report.cleanupStatus = 'PENDING_RESTORE'; observe('会话恢复未确认', '设备或调试上下文不可用，原私有备份保留，不记恢复成功'); throw error
    } finally {
      try { if (target) { await target.disconnect(); report.sdkDisconnected = true } }
      finally { save() }
    }
  }
}

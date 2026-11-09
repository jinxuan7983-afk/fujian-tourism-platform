// 官方SDK真机入口：先连接无请求页面，确认平台后备份当前真机调试上下文会话。
// Android结果独立记录，模拟器不能通过beginDevice门槛；不伪造微信登录或业务API。
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const root = path.resolve(__dirname, '..')
const cfg = JSON.parse(fs.readFileSync(path.join(root, '.local/t37-runtime.json'), 'utf8'))
if (cfg.schema !== 't37_e2e' || cfg.backendPort !== 18087 || [3306, 3307].includes(cfg.dbPort)) throw Error('仅限T37隔离实例')
const runId = cfg.stamp + '-' + crypto.randomUUID().slice(0, 8)
const project = path.join(root, '.local', 't37-android-' + runId)
const sessionKey = 'fujian-tourism-user-session', gateway = 'pages/t37-gateway/index'
const report = { at: new Date().toISOString(), runId, scope: 'Android physical device, isolated backend18087; current debug-context storage', status: 'PREPARING', checks: [], observations: [], screenshots: [] }
let mini, original, captured = false, prepared = false
function save() { fs.writeFileSync(path.join(root, '验收记录', 'T37_Android连接与验收_' + runId + '.json'), JSON.stringify(report, null, 2)) }
function observe(name, detail) { report.observations.push({ at: new Date().toISOString(), name, detail }); save() }
function check(name, passed, evidence) { report.checks.push({ name, passed: !!passed, ...(evidence ? { evidence } : {}) }); if (!passed) report.status = 'FAILED'; save(); if (!passed) throw Error(name) }
async function deviceContext() {
  const info = await mini.systemInfo()
  if (captured && ['platform', 'brand', 'model', 'system'].some(key => info[key] !== report.device[key])) throw Error('设备身份变化，拒绝操作已有会话')
  if (String(info.platform).toLowerCase() !== 'android') return { info }
  const apiBase = await mini.evaluate(() => getApp().globalData.apiBase)
  if (apiBase !== 'http://127.0.0.1:18087/api/v1') throw Error('实际API地址不是本轮隔离后端')
  return { info, apiBase }
}
module.exports = {
  cfg, report, project, observe, check,
  prepare() {
    if (prepared) return project
    fs.cpSync(path.join(root, 'miniprogram'), project, { recursive: true, filter: src => !src.endsWith('project.private.config.json') })
    const app = path.join(project, 'app.js'); fs.writeFileSync(app, fs.readFileSync(app, 'utf8').replace('127.0.0.1:8081', '127.0.0.1:18087'))
    const dir = path.join(project, 'pages/t37-gateway'); fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'index.js'), 'Page({data:{}})\n')
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ navigationBarTitle: 'T37设备连接' }))
    fs.writeFileSync(path.join(dir, 'index.wxml'), '<view class="gateway"><view>T37 隔离真机验收</view><text>已进入设备连接页。等待测试连接后再开始业务流程。</text></view>')
    fs.writeFileSync(path.join(dir, 'index.wxss'), '.gateway{padding:80rpx 40rpx;font-size:36rpx;color:#27543d}.gateway text{display:block;margin-top:40rpx;font-size:28rpx;line-height:1.8}')
    const manifest = path.join(project, 'app.json'), appConfig = JSON.parse(fs.readFileSync(manifest, 'utf8')); appConfig.pages.unshift(gateway); fs.writeFileSync(manifest, JSON.stringify(appConfig, null, 2))
    const pc = path.join(project, 'project.config.json'), settings = JSON.parse(fs.readFileSync(pc, 'utf8')); settings.projectname = 'T37-Android-isolated'; fs.writeFileSync(pc, JSON.stringify(settings, null, 2))
    report.sourceHashes = Object.fromEntries(['app.json', 'app.js', 'utils/api.js', 'pages/map/index.js'].map(file => [file, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'miniprogram', file))).digest('hex')]))
    report.preparedAppSha256 = crypto.createHash('sha256').update(fs.readFileSync(app)).digest('hex')
    report.driverSha256 = crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex')
    report.gatewayHasNoRequests = true; report.status = 'WAITING_DEVICE'; prepared = true; save(); return project
  },
  async connect() { mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19427' }); delete report.sdkDisconnected; return mini },
  async beginDevice() {
    const { info, apiBase } = await deviceContext()
    if (String(info.platform).toLowerCase() !== 'android') { observe('设备尚未连接', '当前平台为' + info.platform + '，不执行手机业务或记为真机通过'); return false }
    if (captured) return true
    if ((await mini.currentPage()).path !== gateway) throw Error('首次会话备份必须在无请求连接页执行')
    original = await mini.callWxMethod('getStorageSync', sessionKey)
    fs.writeFileSync(path.join(root, '.local', 't37-android-original-' + runId + '.json'), JSON.stringify(original), { flag: 'wx' }); captured = true
    report.device = Object.fromEntries(['platform', 'brand', 'model', 'system', 'version', 'SDKVersion'].map(key => [key, info[key]]))
    report.apiBase = apiBase; report.status = 'CONNECTED_NOT_ACCEPTED'; report.originalDebugSessionBackedUp = true; save(); return true
  },
  async enterGuest() {
    if (!captured) throw Error('先验证Android并备份调试会话')
    await deviceContext()
    const current = await mini.callWxMethod('getStorageSync', sessionKey)
    if (current?.token && current.token !== original?.token) throw Error('当前会话已变化，拒绝清除未知身份')
    delete report.originalDebugSessionRestored; delete report.cleanupStatus
    await mini.callWxMethod('removeStorageSync', sessionKey)
    if ((await mini.callWxMethod('getStorageSync', sessionKey))?.token) throw Error('游客态清理后仍有会话，拒绝继续')
    report.enteredGuest = true; save()
  },
  async shot(label) { if (!captured) throw Error('模拟器不能保存为真机验收图'); await deviceContext(); const file = 'T37_Android_' + label + '_' + runId + '.png'; await mini.screenshot({ path: path.join(root, '验收记录', file) }); report.screenshots.push(file); save() },
  async cleanup() {
    delete report.originalDebugSessionRestored
    try {
      if (captured) {
        await deviceContext(); await mini.reLaunch('/' + gateway)
        const current = await mini.callWxMethod('getStorageSync', sessionKey)
        if (!current?.token || current.token === original?.token) {
          if (original) await mini.callWxMethod('setStorageSync', sessionKey, original); else await mini.callWxMethod('removeStorageSync', sessionKey)
          const restored = await mini.callWxMethod('getStorageSync', sessionKey)
          if (original ? JSON.stringify(restored) !== JSON.stringify(original) : !!restored) throw Error('会话恢复后读回不一致')
          report.originalDebugSessionRestored = true; report.cleanupStatus = 'RESTORED'
        } else { report.cleanupStatus = 'PENDING_NEW_SESSION'; observe('未覆盖新会话', '请先通过小程序正常退出本轮登录，再恢复备份；未知新身份保持原状') }
      }
    } catch (error) {
      report.cleanupStatus = 'PENDING_RESTORE'; observe('会话恢复未确认', '设备或调试上下文不可用，原私有备份保留，不记恢复成功'); throw error
    } finally {
      try { if (mini) { await mini.disconnect(); report.sdkDisconnected = true } }
      finally { save() }
    }
  }
}

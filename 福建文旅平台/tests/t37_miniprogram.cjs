// 交互式驱动：官方SDK操作渲染页面，原生弹窗由Windows桌面工具点击。
// 仅连接t37_isolated.py创建的实例；合成游客会话明确记录，不替代真实微信登录。
const fs = require('node:fs'), path = require('node:path')
const automator = require('miniprogram-automator')
const root = path.resolve(__dirname, '..'), key = 'fujian-tourism-user-session'
const cfg = JSON.parse(fs.readFileSync(path.join(root, '.local/t37-runtime.json'), 'utf8'))
if (cfg.schema !== 't37_e2e' || cfg.backendPort !== 18087 || [3306, 3307].includes(cfg.dbPort)) throw Error('必须先启动独立T37实例')
const project = path.join(root, '.local', 't37-mini-' + cfg.stamp)
const report = { at: new Date().toISOString(), method: 'official SDK rendered pages and Windows native modal clicks, actual isolated HTTP/MySQL', identityMode: 'synthetic USER sessions in isolated database except explicitly recorded real wx.login attempt', checks: [], observations: [], screenshots: [] }
let mini, original
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
function save() { fs.writeFileSync(path.join(root, '验收记录', 'T37_小程序桌面回归_' + cfg.stamp + '.json'), JSON.stringify(report, null, 2)) }
function check(name, pass, evidence) { report.checks.push({ name, passed: !!pass, ...(evidence === undefined ? {} : { evidence }) }); save(); if (!pass) throw Error(name); return { name, passed: true } }
async function settled(page, predicate = () => true, allowError = false) {
  for (let i = 0; i < 100; i++) {
    const d = await page.data()
    if (i && !d.loading && !d.busy && !d.saving && !d.submitting && !d.quoteLoading && predicate(d)) {
      if (d.error && !allowError) throw Error(d.error)
      return d
    }
    await sleep(150)
  }
  throw Error('页面未完成加载: ' + page.path)
}
async function current(route) { for (let i = 0; i < 100; i++) { const p = await mini.currentPage(); if (p?.path === route) return p; await sleep(150) } throw Error('页面未跳转: ' + route) }
async function shot(label) { const file = 'T37_' + label + '_' + cfg.stamp + '.png'; await mini.screenshot({ path: path.join(root, '验收记录', file) }); report.screenshots.push(file); save(); return file }
module.exports = {
  cfg, report, project, settled, current, check, shot, sleep,
  async tapText(page, text) {
    for (const element of await page.$$('button')) if ((await element.text()).trim() === text) return element.tap()
    throw Error('未找到已渲染按钮: ' + text)
  },
  prepare() {
    fs.cpSync(path.join(root, 'miniprogram'), project, { recursive: true, filter: src => !src.endsWith('project.private.config.json') })
    const app = path.join(project, 'app.js'); fs.writeFileSync(app, fs.readFileSync(app, 'utf8').replace('127.0.0.1:8081', '127.0.0.1:18087'))
    const pc = path.join(project, 'project.config.json'), c = JSON.parse(fs.readFileSync(pc, 'utf8')); c.projectname = 'T37-isolated-verification'; fs.writeFileSync(pc, JSON.stringify(c, null, 2)); return project
  },
  async connect() { mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19427' }); report.SDKVersion = (await mini.systemInfo()).SDKVersion; original = await mini.callWxMethod('getStorageSync', key); fs.writeFileSync(path.join(root, '.local/t37-original-session.json'), JSON.stringify(original)); save(); return mini },
  async guest() { await mini.callWxMethod('removeStorageSync', key) },
  async user(index = 0) { await mini.callWxMethod('setStorageSync', key, cfg.sessions[index]) },
  observe(name, detail) { report.observations.push({ name, detail }); save() },
  async cleanup() {
    if (original) await mini.callWxMethod('setStorageSync', key, original); else await mini.callWxMethod('removeStorageSync', key)
    report.sessionRestored = true; save(); await mini.disconnect()
  }
}

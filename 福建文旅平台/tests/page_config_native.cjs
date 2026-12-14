// Real DevTools route registration check, with an isolated API and no phone.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const { atomicJson } = require('./evidence-file.cjs')
const root = path.resolve(__dirname, '..')
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/resilience-active.json'), 'utf8'))
const cfg = JSON.parse(fs.readFileSync(path.join(active.directory, 'runtime-private.json'), 'utf8'))
const attempt = process.argv[2] || '01'
if (!/^[A-Za-z0-9_-]{1,20}$/.test(attempt) || cfg.runId !== active.runId || cfg.projects.TC31.port !== 18098) throw Error('Invalid isolated run')
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const output = path.join(root, '验收记录', `M6_页面JSON配置补齐_原生_${cfg.runId}_${attempt}.json`)
const report = { runId: cfg.runId, attempt, at: new Date().toISOString(), complete: false,
  scope: 'DevTools simulator page registration and isolated fixture rendering only; not Android, GPS, or long-audio acceptance',
  driverSha256: hash(fs.readFileSync(__filename)), checks: [], screenshots: [], captureFailures: [] }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let mini, owned = false, verified = false
const safeError = e => ({ type: e.name, message: String(e.message).replace(/(?:https?|wss?):\/\/\S+/g, '[private URL]') })
function save() { if (owned) atomicJson(output, report) }
function check(name, passed, evidence) {
  report.checks.push({ name, passed: !!passed, evidence }); save()
  if (!passed) throw Error(name)
}
async function until(read, predicate) {
  for (let i = 0; i < 120; i++) { const v = await read(); if (predicate(v)) return v; await sleep(150) }
  throw Error('Page did not settle')
}
async function recordPage(page, expected, label) {
  check('实际页面已注册 ' + expected, page.path === expected)
  const d = await until(() => page.data(), x => !x.loading)
  report.rendered = report.rendered || []
  report.rendered.push({ route: expected, error: d.error || '', itemCount: Array.isArray(d.items) ? d.items.length : undefined,
    hasDetail: !!d.item })
  save()
  const file = `M6_页面JSON_${label}_${cfg.runId}_${attempt}.png`
  const temp = path.join(cfg.privateDirectory, crypto.randomUUID() + '.png')
  try {
    await mini.screenshot({ path: temp })
    fs.copyFileSync(temp, path.join(root, '验收记录', file), fs.constants.COPYFILE_EXCL)
    report.screenshots.push({ file, sha256: hash(fs.readFileSync(temp)) }); fs.unlinkSync(temp)
  } catch (error) { report.captureFailures.push({ label, ...safeError(error) }) }
  save(); return d
}
async function main() {
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' }); owned = true
  const app = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/app.json'), 'utf8'))
  check('源清单全部页面JSON存在且可解析', app.pages.includes('pages/me/edit') && new Set(app.pages).size === app.pages.length && app.pages.every(p => {
    const f = path.join(root, 'miniprogram', p + '.json'); return fs.existsSync(f) && !!JSON.parse(fs.readFileSync(f, 'utf8'))
  }))
  const added = ['pages/index/index', 'pages/map/index', 'pages/content/list', 'pages/content/detail']
  report.sourceFiles = Object.fromEntries(added.map(p => [p + '.json', hash(fs.readFileSync(path.join(root, 'miniprogram', p + '.json')))]))
  check('执行副本四份配置与生产源一致', added.every(p => hash(fs.readFileSync(path.join(cfg.projects.TC31.path, p + '.json'))) === report.sourceFiles[p + '.json']))
  mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19449' })
  const info = await mini.systemInfo()
  report.device = { platform: info.platform, model: info.model, SDKVersion: info.SDKVersion }
  check('仅在电脑模拟器执行', info.platform === 'devtools')
  const marker = await mini.evaluate(() => ({ runId: getApp().globalData.verificationRunId, apiBase: getApp().globalData.apiBase }))
  check('实际编译编号和隔离API匹配', marker.runId === cfg.runId && marker.apiBase === 'http://127.0.0.1:18098/api/v1')
  verified = true
  const gate = await mini.reLaunch('/pages/demo/index')
  await (await gate.$('button[data-index="0"]')).tap()
  const home = await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
  await recordPage(home, 'pages/index/index', '首页')
  await recordPage(await mini.switchTab('/pages/map/index'), 'pages/map/index', '导览')
  const list = await mini.navigateTo('/pages/content/list?type=articles')
  const d = await recordPage(list, 'pages/content/list', '资讯列表')
  const id = d.items?.[0]?.id
  report.detailUsesPublishedFixture = !!id
  await recordPage(await mini.navigateTo('/pages/content/detail?type=articles' + (id ? '&id=' + encodeURIComponent(id) : '')),
    'pages/content/detail', '资讯详情')
  report.complete = true
}
main().catch(e => { report.failure = safeError(e) }).finally(async () => {
  if (mini) {
    try { if (verified) check('返回隔离演示页', (await mini.reLaunch('/pages/demo/index')).path === 'pages/demo/index') }
    catch (e) { report.finalizationFailure = safeError(e); report.complete = false }
    finally { try { await mini.disconnect(); report.disconnected = true } catch (e) { report.finalizationFailure = safeError(e); report.complete = false } }
  }
  report.finishedAt = new Date().toISOString(); save()
  console.log(JSON.stringify({ complete: report.complete, checks: report.checks.length, screenshots: report.screenshots.length,
    report: path.basename(output), failure: report.failure?.message }))
  process.exitCode = report.complete ? 0 : 1
})

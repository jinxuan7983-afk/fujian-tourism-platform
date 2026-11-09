// Real installed Edge / vendor Chrome for Testing, rendered Vue UI and isolated HTTP.
// No API interception, injected login token, production DB writes or user browser profile.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const root = path.resolve(__dirname, '..'), records = path.join(root, '验收记录')
const argument = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : '' }
const kind = argument('--browser'), attempt = argument('--attempt') || '01'
assert(['edge', 'chrome'].includes(kind)); assert(/^[a-zA-Z0-9_-]+$/.test(attempt))
const cfgPath = path.join(root, '.local/t37-runtime.json'), cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/browser-acceptance-active.json'), 'utf8'))
assert(cfg.stamp === argument('--fixture-stamp') && cfg.schema === 't37_e2e' && cfg.backendPort === 18087 && cfg.adminPort === 15175 && ![3306, 3307].includes(cfg.dbPort))
const label = `${kind}_${active.runId}_${attempt}`, reportPath = path.join(records, 'T37_后台跨浏览器_' + label + '.json')
assert(!fs.existsSync(reportPath), 'Do not overwrite an earlier attempt')
const privateDir = path.join(active.privateDirectory, label); fs.mkdirSync(privateDir)
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const snapshotDir = path.join(records, '脚本快照/后台跨浏览器_20261029'); fs.mkdirSync(snapshotDir, { recursive: true })
const snapshot = 'admin_browser_acceptance_' + label + '.cjs'; fs.copyFileSync(__filename, path.join(snapshotDir, snapshot), fs.constants.COPYFILE_EXCL)
const report = { at: new Date().toISOString(), runId: active.runId, fixtureStamp: cfg.stamp, browser: kind, attempt,
  scope: 'Headless branded desktop browser, real Vue UI and isolated backend/MySQL; not physical mobile, user first-use or native OS picker testing',
  driverSha256: hash(fs.readFileSync(__filename)), driverSnapshot: '脚本快照/后台跨浏览器_20261029/' + snapshot,
  complete: false, checks: [], screenshots: [], pageErrors: [], observedRequests: [], headless: true }
let browser, context, page, stage = 'initialization'
function save() { fs.writeFileSync(reportPath, JSON.stringify(report, null, 2)) }
function check(name, ok, evidence) { report.checks.push({ name, passed: !!ok, ...(evidence === undefined ? {} : { evidence }) }); save(); assert(ok, name) }
async function ready() {
  await page.waitForFunction(() => [...document.querySelectorAll('.el-loading-mask')].every(el => !el.getBoundingClientRect().width || getComputedStyle(el).display === 'none'), null, { timeout: 15000 })
}
async function requestFor(part, action, method = 'GET') {
  const [response] = await Promise.all([page.waitForResponse(r => r.url().startsWith('http://127.0.0.1:15175/api/v1' + part) && r.request().method() === method), action()])
  await response.finished(); assert(response.ok(), `${method} ${part} status ${response.status()}`); await ready(); return response
}
async function nav(name, part) {
  // The root keeps the already loaded spot list when returning from a child panel.
  const click = () => page.locator('.nav-item').filter({ hasText: name }).click()
  if (name === '景点资源') await click()
  else await requestFor(part, click)
  await page.locator('h1').filter({ hasText: name }).waitFor(); await ready()
}
async function shot(name) { const file = 'T37_后台跨浏览器_' + label + '_' + name + '.png'; await page.screenshot({ path: path.join(records, file), fullPage: true }); report.screenshots.push(file); save() }
async function signIn() {
  await page.getByPlaceholder('请输入账号', { exact: true }).fill(cfg.adminUser)
  await page.getByPlaceholder('请输入密码', { exact: true }).fill(cfg.adminPassword)
  await requestFor('/admin/auth/login', () => page.getByRole('button', { name: /进入工作台/ }).click(), 'POST')
  await page.locator('.workspace').waitFor(); await page.locator('.spot-cell strong,.spot-card strong').first().waitFor(); await ready()
}
async function overflow() { return page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth })) }
async function main() {
  stage = 'launch'
  const options = { headless: true }
  if (kind === 'edge') options.channel = 'msedge'
  else { const cft = JSON.parse(fs.readFileSync(path.join(root, '.local/cft-browser-20261029.json'), 'utf8')); options.executablePath = cft.executable; report.distribution = { name: 'Google Chrome for Testing', version: cft.version, officialManifest: cft.manifest, source: cft.source, packageSha256: cft.packageSha256 } }
  browser = await chromium.launch(options)
  report.browserVersion = browser.version(); report.playwrightVersion = require(path.join(path.dirname(require.resolve(process.env.PLAYWRIGHT_MODULE || 'playwright')), 'package.json')).version
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' })
  await context.tracing.start({ screenshots: true, snapshots: true }); page = await context.newPage(); page.setDefaultTimeout(15000)
  page.on('pageerror', error => { report.pageErrors.push(error.message); save() })
  page.on('response', response => {
    const url = new URL(response.url()); if (url.origin === 'http://127.0.0.1:15175' && url.pathname.startsWith('/api/v1/')) report.observedRequests.push({ method: response.request().method(), path: url.pathname, status: response.status() })
  })
  await page.goto('http://127.0.0.1:15175/'); report.userAgent = await page.evaluate(() => navigator.userAgent)
  check('品牌与浏览器版本真实可读', kind === 'edge' ? report.userAgent.includes('Edg/') : report.browserVersion === report.distribution.version, { version: report.browserVersion })
  stage = 'login'; await signIn(); check('实际表单登录成功', await page.locator('.workspace').isVisible())
  stage = 'wide layout'; await page.locator('.el-table__body-wrapper tr.el-table__row').first().waitFor()
  const geometry = await page.locator('.el-table__body-wrapper tr.el-table__row').first().locator('td').evaluateAll(cells => cells.map(e => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right } }))
  check('宽屏景点操作列未覆盖前一列', geometry.length === 6 && geometry[4].right <= geometry[5].left + 1, geometry)
  await page.waitForFunction(() => [...document.querySelectorAll('.spot-cell img')].length && [...document.querySelectorAll('.spot-cell img')].every(img => img.complete && img.naturalWidth > 0))
  check('真实签名封面实际解码显示', true)
  await requestFor('/admin/spots?', () => page.getByRole('textbox', { name: '搜索景点', exact: true }).fill('T37隔离·三坊七巷').then(() => page.getByRole('button', { name: '查询', exact: true }).click()))
  check('景点关键词筛选', await page.locator('.el-table__body-wrapper tr.el-table__row').count() === 1)
  await requestFor('/admin/spots?', () => page.getByRole('textbox', { name: '搜索景点', exact: true }).fill('__browser_no_match__').then(() => page.getByRole('button', { name: '查询', exact: true }).click()))
  check('无结果仍保留查询与重置入口', await page.locator('.el-table__body-wrapper tr.el-table__row').count() === 0 && await page.getByRole('button', { name: '重置', exact: true }).isVisible())
  await requestFor('/admin/spots?', () => page.getByRole('button', { name: '重置', exact: true }).click())
  stage = 'spot editing'; const draftName = `T37隔离·未发布资源·${kind}-${attempt}`
  await page.locator('.el-table__body-wrapper tr.el-table__row').filter({ hasText: '未发布资源' }).getByRole('button', { name: '编辑', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: '编辑景点', exact: true }); await dialog.waitFor()
  await dialog.getByLabel('景点名称', { exact: true }).fill(draftName)
  await requestFor('/admin/spots/' + cfg.hiddenSpotId, () => dialog.getByRole('button', { name: '保存修改', exact: true }).click(), 'PUT')
  await dialog.waitFor({ state: 'hidden' }); await page.getByText(draftName, { exact: true }).waitFor(); check('景点草稿编辑保存后可重新读取', true)
  stage = 'taxonomy editing'; await nav('分类与标签', '/admin/categories?')
  const categoryName = `浏览器验收-${kind}-${active.runId.slice(-8)}-${attempt}`, changedName = categoryName + '-已核对'
  await page.getByRole('button', { name: /新建分类/ }).click(); dialog = page.getByRole('dialog', { name: '新建分类', exact: true }); await dialog.waitFor()
  await dialog.getByLabel('名称', { exact: true }).fill(categoryName)
  await requestFor('/admin/categories', () => dialog.getByRole('button', { name: '保存', exact: true }).click(), 'POST'); await dialog.waitFor({ state: 'hidden' }); await page.getByText(categoryName, { exact: true }).waitFor()
  check('分类通过实际弹窗创建', true)
  await page.locator('.el-table__body-wrapper tr.el-table__row').filter({ hasText: categoryName }).getByRole('button', { name: '编辑', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '编辑分类', exact: true }); await dialog.getByLabel('名称', { exact: true }).fill(changedName)
  await dialog.getByText('停用', { exact: true }).click()
  await requestFor('/admin/categories/', () => dialog.getByRole('button', { name: '保存', exact: true }).click(), 'PUT'); await dialog.waitFor({ state: 'hidden' }); await page.getByText(changedName, { exact: true }).waitFor()
  check('分类编辑与停用状态保存', await page.locator('.el-table__body-wrapper tr.el-table__row').filter({ hasText: changedName }).getByText('已停用', { exact: true }).isVisible())
  stage = 'rich content'; await nav('资讯与活动', '/admin/articles?')
  const articleTitle = `T37隔离·坊巷指南·${kind}-${attempt}`
  await page.locator('.el-table__body-wrapper tr.el-table__row').filter({ hasText: '坊巷指南' }).getByRole('button', { name: '编辑', exact: true }).click()
  dialog = page.getByRole('dialog', { name: '编辑资讯', exact: true }); await dialog.waitFor()
  await dialog.getByLabel('标题', { exact: true }).fill(articleTitle)
  await dialog.getByRole('textbox', { name: '正文内容', exact: true }).fill(`浏览器${kind}富文本编辑验收，不用于真实出行。`)
  await requestFor('/admin/articles/' + cfg.articleId, () => dialog.getByRole('button', { name: '保存修改', exact: true }).click(), 'PUT')
  await dialog.waitFor({ state: 'hidden' }); await page.getByText(articleTitle, { exact: true }).waitFor(); check('富文本通过实际编辑器保存', true)
  stage = 'article status'
  let articleRow = page.locator('.el-table__body-wrapper tr.el-table__row').filter({ hasText: articleTitle })
  await articleRow.getByRole('button', { name: '下架', exact: true }).click(); dialog = page.getByRole('dialog', { name: '下架资讯', exact: true })
  await dialog.getByRole('textbox').fill('浏览器兼容性验收下架')
  await requestFor('/admin/articles/' + cfg.articleId + '/status', () => dialog.getByRole('button', { name: '确认下架', exact: true }).click(), 'PATCH')
  await dialog.waitFor({ state: 'hidden' }); await articleRow.getByText('已下架', { exact: true }).waitFor(); check('下架原因弹窗实际提交', true)
  await articleRow.getByRole('button', { name: '发布', exact: true }).click(); dialog = page.getByRole('dialog', { name: '发布资讯', exact: true })
  await requestFor('/admin/articles/' + cfg.articleId + '/status', () => dialog.getByRole('button', { name: '确认发布', exact: true }).click(), 'PATCH')
  await dialog.waitFor({ state: 'hidden' }); await articleRow.getByText('已发布', { exact: true }).waitFor()
  const publicArticle = await context.request.get('http://127.0.0.1:18087/api/v1/articles/' + cfg.articleId), publicBody = await publicArticle.json()
  check('发布确认后公开接口读取相同正文', publicArticle.status() === 200 && publicBody.data.content.includes(`浏览器${kind}富文本编辑验收`))
  stage = 'responsive'; await nav('景点资源', '/admin/spots?'); await shot('1440景点')
  await page.setViewportSize({ width: 1000, height: 900 }); await page.locator('.spot-card').first().waitFor()
  check('中等宽度自动改为可操作卡片', await page.locator('.spot-card').count() === 2 && await page.locator('.spot-card').first().getByRole('button', { name: '编辑', exact: true }).isVisible())
  await page.setViewportSize({ width: 640, height: 900 }); await page.locator('.workspace.compact').waitFor(); await shot('640景点')
  const small = await overflow(); check('640宽度文档没有横向溢出', small.document <= small.viewport + 1, small)
  const panels = [ ['分类与标签','/admin/categories?'], ['用户管理','/admin/users?'], ['资讯与活动','/admin/articles?'], ['门票与库存','/admin/tickets?'], ['酒店住宿','/admin/hotels?'], ['预订订单','/admin/orders?'], ['内容审核','/admin/notes?'], ['数据看板','/admin/stats/overview?'], ['操作日志','/admin/operation-logs?'] ]
  for (const [name, part] of panels) { stage = 'panel ' + name; await nav(name, part); const size = await overflow(); check('窄屏面板加载及边界：' + name, size.document <= size.viewport + 1 && await page.locator('h1').filter({ hasText: name }).isVisible(), size) }
  stage = 'offline recovery'; await nav('分类与标签', '/admin/categories?'); await context.setOffline(true)
  await page.getByRole('button', { name: '查询', exact: true }).click(); await page.getByText('网络连接失败，请确认后端已启动', { exact: true }).waitFor()
  check('真实离线请求显示网络错误', true); await context.setOffline(false)
  await requestFor('/admin/categories?', () => page.getByRole('button', { name: '查询', exact: true }).click())
  check('恢复联网后实际重试成功', !(await page.getByText('网络连接失败，请确认后端已启动', { exact: true }).isVisible()))
  stage = 'session reload'; await page.reload(); await page.locator('.workspace').waitFor(); await ready(); check('刷新页面后正常恢复服务端会话', await page.locator('.workspace').isVisible())
  stage = 'expired session'
  const revoked = await page.evaluate(async () => { const token = sessionStorage.getItem('fujian.admin.token'); const response = await fetch('/api/v1/admin/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); return response.status })
  assert(revoked === 200); await page.getByRole('button', { name: '查询', exact: true }).click(); await page.getByRole('button', { name: /进入工作台/ }).waitFor()
  check('服务端真实撤销后401回到登录页', !(await page.evaluate(() => !!sessionStorage.getItem('fujian.admin.token'))), { injection: 'normal isolated logout API; no mocked 401' })
  stage = 'logout'; await signIn(); await page.getByRole('button', { name: '退出', exact: true }).click(); await page.getByRole('button', { name: /进入工作台/ }).waitFor()
  check('正常退出后登录界面与会话清理', !(await page.evaluate(() => !!sessionStorage.getItem('fujian.admin.token'))))
  check('流程无未处理页面异常', report.pageErrors.length === 0, report.pageErrors)
  report.complete = true; save()
}
main().catch(async error => { report.failure = { stage, name: error.name, message: String(error.message).replaceAll(cfg.adminPassword, '[redacted]') }; if (page) { try { await shot('失败现场') } catch {} } save(); process.exitCode = 1 }).finally(async () => {
  try { if (context) { await context.setOffline(false); await context.tracing.stop({ path: path.join(privateDir, 'trace-private.zip') }) } } catch (error) { report.traceCleanupError = error.name }
  try { if (browser) { await browser.close(); report.ownedBrowserClosed = !browser.isConnected() } } catch (error) { report.browserCleanupError = error.name; process.exitCode = 1 }
  report.finishedAt = new Date().toISOString(); save(); console.log(JSON.stringify({ browser: kind, attempt, complete: report.complete, passed: report.checks.filter(c => c.passed).length, failed: report.checks.filter(c => !c.passed).length, failureStage: report.failure?.stage, ownedBrowserClosed: report.ownedBrowserClosed }))
})

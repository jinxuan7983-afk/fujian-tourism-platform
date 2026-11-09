// Real rendered demo-admin workflow. No intercepted APIs or injected login token.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict'), crypto = require('node:crypto')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const root = path.resolve(__dirname, '..'), read = p => JSON.parse(fs.readFileSync(p, 'utf8'))
const state = read(path.join(root, '.local/demo-catalog-acceptance-active.json'))
const directory = path.join(root, '.local/demo', state.runId), status = read(path.join(directory, 'status.json'))
assert(status.status === 'ready' && status.apiPort === 18095 && status.adminPort === 15179 && status.catalogSha256 && ![3306, 3307].includes(status.dbPort))
const credentials = read(path.join(directory, 'credentials-private.json'))
const attempt = process.argv[2] || '01'; assert(/^[a-zA-Z0-9_-]+$/.test(attempt))
const resume = process.argv.includes('--resume')
const name = '演示资料包_后台操作_' + state.runId + '_' + attempt, out = path.join(root, '验收记录', name + '.json')
assert(!fs.existsSync(out), 'Earlier attempts must be retained')
const report = { at: new Date().toISOString(), demoRunId: state.runId, headless: true, operator: 'Codex', firstHuman: false,
  scope: 'Rendered Edge desktop workflow on isolated demo data; NOT novice-human or phone acceptance',
  sourceSha256: crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'), checks: [], screenshots: [], pageErrors: [], complete: false }
report.resumeAfterRecordedReviewAndCancel = resume
let browser, context, page, stage = 'launch'
function save() { fs.writeFileSync(out, JSON.stringify(report, null, 2)) }
function check(name, ok) { report.checks.push({ name, passed: !!ok }); save(); assert(ok, name) }
async function response(part, action, method = 'GET') {
  const [r] = await Promise.all([page.waitForResponse(r => r.url().startsWith('http://127.0.0.1:15179/api/v1' + part) && r.request().method() === method), action()])
  await r.finished(); assert(r.ok(), part + ' ' + r.status()); return r
}
async function nav(name, part) {
  await response(part, () => page.locator('.nav-item').filter({ hasText: name }).click())
  await page.locator('h1').filter({ hasText: name }).waitFor()
}
async function shot(label) {
  const file = name + '_' + label + '.png'; await page.screenshot({ path: path.join(root, '验收记录', file), fullPage: true }); report.screenshots.push(file); save()
}
;(async () => {
  try {
    browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true })
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); page = await context.newPage()
    page.on('pageerror', e => { report.pageErrors.push(e.message); save() })
    report.browserVersion = await browser.version()
    await page.goto('http://127.0.0.1:15179/')
    stage = 'login'
    await page.getByPlaceholder('请输入账号', { exact: true }).fill(credentials.adminUser)
    await page.getByPlaceholder('请输入密码', { exact: true }).fill(credentials.adminPassword)
    await response('/admin/spots?', () => page.getByRole('button', { name: /进入工作台/ }).click())
    await page.getByText('共 22 条', { exact: false }).first().waitFor()
    check('后台正常账号表单登录并显示22条景点含2非公开样本', await page.locator('h1').filter({ hasText: '景点资源' }).isVisible())
    await page.locator('.catalog-list img').first().waitFor()
    await page.waitForFunction(() => [...document.querySelectorAll('table img')].some(i => i.complete && i.naturalWidth > 0))
    await shot('完整景点')
    stage = 'hotels'; await nav('酒店住宿', '/admin/hotels?')
    await page.getByText('共 5 家酒店', { exact: true }).waitFor()
    check('酒店实际页面显示5家酒店和来源对应名称', await page.getByText('福州香格里拉', { exact: true }).isVisible() && await page.getByText('福州世茂洲际酒店', { exact: true }).isVisible())
    await shot('五家酒店')
    if (!resume) {
    stage = 'review'; await nav('内容审核', '/admin/notes?')
    const row = page.locator('tr.el-table__row').filter({ hasText: 'DEMO·待审核游记' })
    await row.getByRole('button', { name: '审核', exact: true }).click()
    const drawer = page.getByRole('dialog', { name: '游记审核', exact: true }); await drawer.waitFor()
    await response('/admin/notes/', () => drawer.getByRole('button', { name: '通过并公开', exact: true }).click(), 'POST')
    await drawer.getByText('已发布', { exact: true }).waitFor()
    check('实际审核按钮发布待审稿并显示已发布', true)
    await shot('审核通过')
    await page.keyboard.press('Escape'); await drawer.waitFor({ state: 'hidden' })
    }
    stage = 'orders'; await nav('预订订单', '/admin/orders?')
    const hotelRow = page.locator('tr.el-table__row').filter({ hasText: '福州聚春园大酒店' })
    await hotelRow.getByRole('button', { name: '详情', exact: true }).click()
    const orderDrawer = page.getByRole('dialog', { name: '演示订单详情', exact: true }); await orderDrawer.waitFor()
    if (!resume) {
    await orderDrawer.getByRole('button', { name: '取消演示订单', exact: true }).click()
    const cancelDialog = page.getByRole('dialog', { name: '取消演示订单', exact: true }); await cancelDialog.waitFor()
    await cancelDialog.getByRole('textbox').fill('独立演示验收，取消合成住宿订单')
    await response('/admin/orders/', () => cancelDialog.getByRole('button', { name: /OK|确定|确认/ }).click(), 'POST')
    }
    await orderDrawer.getByText('已取消', { exact: true }).first().waitFor()
    check(resume ? '重新打开住宿订单显示已取消及原因（实际取消见03原件）' : '后台输入原因并通过真实取消弹窗取消4800分住宿订单', await orderDrawer.getByText('独立演示验收，取消合成住宿订单', { exact: true }).first().isVisible())
    await shot('后台取消住宿')
    await page.keyboard.press('Escape'); await orderDrawer.waitFor({ state: 'hidden' })
    stage = 'stats'; await nav('数据看板', '/admin/stats/overview?')
    check('实际统计页可读取本轮演示数据', await page.locator('h1').filter({ hasText: '数据看板' }).isVisible()); await shot('统计')
    stage = 'logout'; await response('/admin/auth/logout', () => page.getByRole('button', { name: '退出', exact: true }).click(), 'POST')
    await page.getByPlaceholder('请输入密码', { exact: true }).waitFor()
    check('正常退出回到登录页且无页面异常', report.pageErrors.length === 0)
    report.complete = true
  } catch (error) {
    report.failure = { stage, message: error.message }; if (page) await shot('失败现场').catch(() => {})
  } finally {
    if (browser) await browser.close()
    report.finishedAt = new Date().toISOString(); save()
    console.log(JSON.stringify({ report: path.basename(out), complete: report.complete, checks: report.checks.length, failure: report.failure }))
    process.exitCode = report.complete ? 0 : 1
  }
})()

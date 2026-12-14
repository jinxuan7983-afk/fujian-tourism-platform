// Production profile page/API/session with official SDK and real loopback HTTP.
// Test-only sessions are issued by a fictional fixture endpoint; this is not WeChat/backend-auth acceptance.
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), net = require('node:net')
const crypto = require('node:crypto'), { spawn } = require('node:child_process')
const automator = require('miniprogram-automator'), { awaitProject } = require('./tc04_real_login.cjs')
const root = path.resolve(__dirname, '..'), run = process.env.PROFILE_RACE_RUN || new Date().toISOString().replace(/[:.]/g, '') + '-' + crypto.randomBytes(4).toString('hex')
const dir = path.join(root, '.local', 'profile-race-' + run), project = path.join(dir, 'miniprogram')
fs.mkdirSync(dir, { recursive: true })
const output = path.join(root, '验收记录', 'M6_个人资料会话_原生受控_' + run + '.json')
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const profileFiles = [
  'utils/profile-page.js',
  ...['index', 'edit'].flatMap(page => ['js', 'json', 'wxml', 'wxss'].map(ext => `pages/me/${page}.${ext}`))
]
const files = ['tests/profile_session_race.cjs', 'tests/tc04_real_login.cjs', 'miniprogram/app.js', 'miniprogram/app.json', 'miniprogram/app.wxss', 'miniprogram/project.config.json', 'miniprogram/utils/api.js', 'miniprogram/utils/session.js', ...profileFiles.map(f => 'miniprogram/' + f)]
const report = { runId: run, at: new Date().toISOString(), complete: false, scope: 'Official SDK rendered production profile, API and session; fictional fixture identities, real delayed HTTP; no wx.login, real backend identity or database acceptance', checks: [], requests: [], samples: [], screenshots: [], sourceFiles: Object.fromEntries(files.map(p => [p, sha(path.join(root, p))])) }
fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' })
const save = () => fs.writeFileSync(output, JSON.stringify(report, null, 2)), sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
function check(name, ok, evidence) { report.checks.push({ name, passed: !!ok, evidence }); save(); if (!ok) throw Error(name) }
async function until(read, ok, timeout = 16000) { const end = Date.now() + timeout; while (Date.now() < end) { const v = await read(); if (ok(v)) return v; await sleep(100) } throw Error('Profile race observation timeout') }
let mini, cli, server, verified = false, phase = '', heldGet, heldLogout, holdProfile = false, counter = 0
const sockets = new Set(), issued = new Map(), profiles = { a: { id: '101', nickname: '原生受控甲', avatarUrl: '' }, b: { id: '102', nickname: '原生受控乙', avatarUrl: '' } }
function body(job, data, status) { return JSON.stringify({ code: status === 200 ? 'OK' : 'UNAUTHENTICATED', requestId: job.entry.id, serverTime: new Date().toISOString(), message: '本地受控会话响应', data: data && { ...data, fixtureRequestId: job.entry.id } }) }
function hold(job, data) {
  job.body = body(job, data, 200)
  job.res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(job.body), Connection: 'close', 'X-Request-Id': job.entry.id })
  job.res.flushHeaders(); job.entry.headersFlushedAt = new Date().toISOString(); job.entry.headerStatus = 200
  save(); return job
}
function respond(job, data, status = 200) {
  if (job.res.destroyed || job.res.writableEnded) throw Error('Held fixture HTTP ended before explicit release')
  job.entry.status = status; job.entry.releasedAt = new Date().toISOString()
  if (!job.res.headersSent) job.res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close', 'X-Request-Id': job.entry.id })
  job.res.end(job.body || body(job, data, status)); save()
}
async function state() {
  const v = await mini.evaluate(() => {
    const p = getCurrentPages().slice(-1)[0], session = wx.getStorageSync(getApp().globalData.fixtureStorageKey)
    return { page: p.route, currentRole: session?.token?.startsWith('fixture-a-') ? 'a' : session?.token?.startsWith('fixture-b-') ? 'b' : null, cachedId: session?.profile?.id || null, cachedNickname: session?.profile?.nickname || '', profileId: p.data.profile?.id || null, nickname: p.data.nickname ?? p.data.profile?.nickname, loggedIn: p.data.loggedIn, busy: p.data.busy, loading: p.data.loading, error: p.data.error, logoutVersion: getApp().globalData.logoutVersion || 0, responses: getApp().globalData.profileRaceResponses.slice() }
  })
  report.samples.push({ phase, at: new Date().toISOString(), ...v }); save(); return v
}
async function button(page, selector) {
  report.step = phase + ' wait rendered ' + selector; save()
  const item = await until(() => page.$(selector), Boolean)
  report.step = phase + ' return rendered ' + selector + ' for tap'; save(); return item
}
async function login(role) {
  report.step = phase + ' switch to gate for ' + role; save()
  await mini.switchTab('/pages/profile-race/index'); const gate = await until(() => mini.currentPage(), p => p?.path === 'pages/profile-race/index')
  await (await gate.$('button[data-role="' + role + '"]')).tap()
  report.step = phase + ' wait profile page for ' + role; save()
  return until(() => mini.currentPage(), p => p?.path === 'pages/me/index')
}
async function settle(job, responseId) {
  const value = await until(state, s => s.responses.some(r => r.requestId === responseId && r.settled === 'resolved'))
  check(phase + '：迟到HTTP实际成功结算', job.entry.status === 200 && !!job.entry.finishedAt, value.responses.find(r => r.requestId === responseId))
}
async function shot(label) { const file = 'M6_个人资料会话_' + label + '_' + run + '.png'; await mini.screenshot({ path: path.join(root, '验收记录', file) }); report.screenshots.push({ file, sha256: sha(path.join(root, '验收记录', file)) }); save() }
async function main() {
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'), chunks = []; for await (const chunk of req) chunks.push(chunk)
    const role = issued.get(String(req.headers.authorization || '').replace(/^Bearer /, '')) || null
    const entry = { id: crypto.randomUUID(), phase, method: req.method, path: url.pathname, fixtureIdentity: role, connectionPort: req.socket.remotePort, at: new Date().toISOString() }, job = { res, entry }
    report.requests.push(entry); res.on('finish', () => { entry.finishedAt = new Date().toISOString(); save() })
    if (url.pathname.startsWith('/api/v1/fixture/login/')) {
      const who = url.pathname.split('/').at(-1); if (!profiles[who]) { respond(job, null, 401); return }
      const token = 'fixture-' + who + '-' + run + '-' + (++counter); issued.set(token, who)
      respond(job, { token, subjectType: 'USER', expiresAt: new Date(Date.now() + 3600000).toISOString(), profile: profiles[who] })
    } else if (!role) respond(job, null, 401)
    else if (url.pathname === '/api/v1/me' && req.method === 'GET') {
      if (phase === 'old-profile' && role === 'a' && holdProfile) heldGet = hold(job, profiles[role]); else respond(job, profiles[role])
    } else if (url.pathname === '/api/v1/me' && req.method === 'PATCH') {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')); profiles[role] = { ...profiles[role], nickname: body.nickname }; entry.savedNickname = body.nickname; respond(job, profiles[role])
    } else if (url.pathname === '/api/v1/auth/logout' && req.method === 'POST') {
      if (phase === 'old-logout' && role === 'a') heldLogout = hold(job, {}); else respond(job, {})
    } else respond(job, null, 401)
  })
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); report.httpPort = server.address().port
  const probe = net.createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve)); report.automationPort = probe.address().port; await new Promise(resolve => probe.close(resolve))
  fs.cpSync(path.join(root, 'miniprogram'), project, { recursive: true, filter: p => !p.endsWith('project.private.config.json') })
  const appFile = path.join(project, 'app.js'), app = fs.readFileSync(appFile, 'utf8'), storageKey = 'profile-race-session-' + run
  if (app.split('http://127.0.0.1:8081/api/v1').length !== 2) throw Error('Unexpected production API declaration')
  fs.writeFileSync(appFile, app.replace('http://127.0.0.1:8081/api/v1', `http://127.0.0.1:${report.httpPort}/api/v1`).replace("mapTargetId: ''", "mapTargetId: '',verificationRunId:" + JSON.stringify(run) + ',fixtureStorageKey:' + JSON.stringify(storageKey) + ',profileRaceResponses:[]'))
  const appConfig = JSON.parse(fs.readFileSync(path.join(project, 'app.json'))); appConfig.pages = ['pages/profile-race/index', 'pages/me/index', 'pages/me/edit']; appConfig.tabBar = { list: [{ pagePath: 'pages/profile-race/index', text: '受控身份' }, { pagePath: 'pages/me/index', text: '我的' }] }; fs.writeFileSync(path.join(project, 'app.json'), JSON.stringify(appConfig))
  const gate = path.join(project, 'pages/profile-race'); fs.mkdirSync(gate)
  fs.writeFileSync(path.join(gate, 'index.js'), "const api=require('../../utils/api'),session=require('../../utils/session');Page({async enter(e){session.save(await api.request('/fixture/login/'+e.currentTarget.dataset.role,{auth:false}));wx.switchTab({url:'/pages/me/index'})}})")
  fs.writeFileSync(path.join(gate, 'index.json'), JSON.stringify({ navigationBarTitleText: '本地受控身份验收' }))
  fs.writeFileSync(path.join(gate, 'index.wxml'), '<view style="padding:40rpx"><view>虚构测试会话 不代表微信登录</view><button data-role="a" bindtap="enter">使用受控甲身份</button><button data-role="b" bindtap="enter">使用受控乙身份</button></view>')
  const sessionFile = path.join(project, 'utils/session.js'), session = fs.readFileSync(sessionFile, 'utf8'); if (session.split('fujian-tourism-user-session').length !== 2) throw Error('Unexpected session key'); fs.writeFileSync(sessionFile, session.replace('fujian-tourism-user-session', storageKey))
  fs.appendFileSync(path.join(project, 'utils/api.js'), `\nconst profileRaceDelegate=module.exports.request;module.exports.request=function(p,o){return profileRaceDelegate(p,o).then(v=>{getApp().globalData.profileRaceResponses.push({path:p,requestId:v?.fixtureRequestId,profileId:v?.id,settled:'resolved'});return v},e=>{getApp().globalData.profileRaceResponses.push({path:p,requestId:e.requestId,settled:'rejected',code:e.code,statusCode:e.statusCode});throw e})};\n`)
  const cfgFile = path.join(project, 'project.config.json'), cfg = JSON.parse(fs.readFileSync(cfgFile)); cfg.projectname = 'profile-race-' + run; fs.writeFileSync(cfgFile, JSON.stringify(cfg))
  report.privateCopyFiles = Object.fromEntries(['app.js', 'app.json', 'project.config.json', 'utils/api.js', 'utils/session.js', ...profileFiles, 'pages/profile-race/index.js', 'pages/profile-race/index.json', 'pages/profile-race/index.wxml'].map(p => [p, sha(path.join(project, p))])); save()
  const ps = 'C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe', log = fs.openSync(path.join(dir, 'ide-private.log'), 'w'), quote = p => "'" + p.replaceAll("'", "''") + "'"
  try {
    cli = spawn(ps, ['-NoProfile', '-Command', "& 'D:/Program Files/微信web开发者工具/cli.bat' auto --project " + quote(project) + ' --auto-port ' + report.automationPort], { windowsHide: true, stdio: ['ignore', log, log] })
    const exit = await new Promise((resolve, reject) => { const timer = setTimeout(() => { cli.kill(); reject(Error('CLI timeout')) }, 90000); cli.on('error', e => { clearTimeout(timer); reject(e) }); cli.on('exit', code => { clearTimeout(timer); resolve(code) }) }); check('官方CLI成功打开本轮副本', exit === 0)
  } finally { fs.closeSync(log) }
  await until(async () => { try { mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:' + report.automationPort }); return true } catch { return false } }, Boolean, 60000)
  const readyDeadline = Date.now() + 70000; report.appReadinessTimeouts = 0
  while (true) { try { await awaitProject(mini, run); break } catch (e) { if (e.message !== 'timeout waiting for automator response' || Date.now() >= readyDeadline) throw e; report.appReadinessTimeouts++; save() } }
  verified = true; report.SDKVersion = (await mini.systemInfo()).SDKVersion
  check('生产个人主页、编辑资料页及共享逻辑原字节执行', profileFiles.every(file => report.privateCopyFiles[file] === report.sourceFiles['miniprogram/' + file]))
  phase = 'old-profile'; let page = await login('a')
  await until(state, s => s.currentRole === 'a' && s.profileId === '101' && !s.loading)
  const logoutControl = await button(page, '#profile-logout')
  holdProfile = true
  // Start the actual public refresh method without awaiting its intentionally held HTTP.
  await mini.evaluate(() => { getCurrentPages().slice(-1)[0].refresh(); return true })
  await until(state, s => !!heldGet && s.loggedIn && s.loading && !s.busy)
  check('A资料HTTP仍等待时触发已渲染退出按钮', !heldGet.entry.status && !heldGet.res.destroyed)
  await logoutControl.trigger('tap'); await until(state, s => !s.currentRole && !s.loggedIn)
  check('A退出后实际清除专属会话', (await state()).cachedId === null)
  page = await login('b'); let before = await until(state, s => s.currentRole === 'b' && s.cachedId === '102' && s.profileId === '102' && !s.loading)
  check('B资料已实际显示且A旧响应仍等待', !heldGet.entry.status && !heldGet.res.destroyed)
  const oldId = heldGet.entry.id; respond(heldGet, profiles.a); await settle(heldGet, oldId); await sleep(250)
  let after = await state(); check('A迟到资料不能污染B缓存或页面', after.currentRole === 'b' && after.cachedId === '102' && after.profileId === '102' && after.nickname === profiles.b.nickname && !after.error, { before, after })
  await shot('旧资料丢弃')
  const overviewHasForm = !!(await page.$('#profile-save'))
  await (await button(page, '#me-edit-profile')).trigger('tap')
  const editor = await until(() => mini.currentPage(), p => p?.path === 'pages/me/edit')
  await until(state, s => s.profileId === '102' && !s.loading)
  const saveControl = await button(editor, '#profile-save')
  check('个人主页通过编辑资料按钮打开独立表单', !overviewHasForm && !!saveControl)
  const updatedNickname = '原生受控乙修改'
  await (await editor.$('input.nickname')).input(updatedNickname)
  await until(state, s => s.nickname === updatedNickname)
  report.step = phase + ' trigger rendered form submit'; save()
  await (await editor.$('form')).trigger('submit', { value: { nickname: updatedNickname } })
  page = await until(() => mini.currentPage(), p => p?.path === 'pages/me/index')
  await until(state, s => s.page === 'pages/me/index' && !s.loading && !s.busy && s.cachedNickname === updatedNickname && s.nickname === updatedNickname)
  const patchIndex = report.requests.findLastIndex(r => r.method === 'PATCH' && r.fixtureIdentity === 'b' && r.savedNickname === updatedNickname)
  check('当前B表单事件发出实际PATCH并保存资料', patchIndex >= 0)
  check('保存后返回个人主页并重新读取资料', report.requests.slice(patchIndex + 1).some(r => r.path === '/api/v1/me' && r.method === 'GET' && r.fixtureIdentity === 'b' && r.status === 200))
  await (await button(page, '#profile-logout')).tap(); await until(state, s => !s.currentRole && !s.loggedIn)
  phase = 'old-logout'; page = await login('a'); await until(state, s => s.profileId === '101' && !s.loading)
  await (await button(page, '#profile-logout')).trigger('tap'); await until(state, s => !!heldLogout && s.busy)
  check('A退出HTTP仍在等待', !heldLogout.entry.status && !heldLogout.res.destroyed)
  page = await login('b'); before = await until(state, s => s.currentRole === 'b' && s.profileId === '102' && !s.loading && !s.busy)
  check('B会话与页面在旧退出完成前就绪', !heldLogout.entry.status && !heldLogout.res.destroyed)
  const logoutId = heldLogout.entry.id; respond(heldLogout, {}); await settle(heldLogout, logoutId); await sleep(250); after = await state()
  check('A迟到退出不能清B或递增其退出版本', after.currentRole === 'b' && after.cachedId === '102' && after.profileId === '102' && after.logoutVersion === before.logoutVersion && !after.error, { before, after })
  await shot('旧退出丢弃'); await (await button(page, '#profile-logout')).tap(); await until(state, s => !s.currentRole && !s.loggedIn)
  check('最后当前B可正常退出且缓存清空', (await state()).cachedId === null)
  report.complete = true
}
main().catch(e => { report.complete = false; report.failure = { name: e.name, message: e.message }; fs.writeFileSync(path.join(dir, 'error-private.txt'), e.stack || e.message); save() }).finally(async () => {
  if (mini) try { if (verified) await mini.close(); else await mini.disconnect(); report.ownedWindowClosed = verified } catch (e) { report.complete = false; report.cleanupError = e.name }
  if (cli && cli.exitCode === null) cli.kill()
  if (server) { for (const s of sockets) s.destroy(); await new Promise(resolve => server.close(resolve)); report.httpServerStopped = true }
  report.sourceFilesUnchanged = Object.entries(report.sourceFiles).every(([p, h]) => sha(path.join(root, p)) === h); report.complete = report.complete && report.sourceFilesUnchanged && report.checks.every(c => c.passed)
  report.finishedAt = new Date().toISOString(); save(); console.log(JSON.stringify({ complete: report.complete, runId: run, checks: report.checks.length, failure: report.failure })); process.exitCode = report.complete ? 0 : 1
})

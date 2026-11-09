// Production audio component + genuine native media errors and real loopback HTTP.
// Fixed fictional tracks; no clock/TTL changes, login, database or callback replacement.
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), net = require('node:net')
const crypto = require('node:crypto'), { spawn } = require('node:child_process')
const automator = require('miniprogram-automator'), { awaitProject } = require('./tc04_real_login.cjs')
const root = path.resolve(__dirname, '..'), run = process.env.AUDIO_RACE_RUN || new Date().toISOString().replace(/[:.]/g, '') + '-' + crypto.randomBytes(4).toString('hex')
const dir = path.join(root, '.local', 'audio-race-' + run), project = path.join(dir, 'miniprogram')
fs.mkdirSync(dir, { recursive: true })
const output = path.join(root, '验收记录', 'M6_音频切换竞态_原生受控_' + run + '.json')
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const sourceFiles = ['tests/audio_switch_race.cjs', 'tests/tc04_real_login.cjs', 'miniprogram/app.js', 'miniprogram/app.json', 'miniprogram/project.config.json', 'miniprogram/utils/api.js', 'miniprogram/utils/session.js', ...['index.js', 'index.wxml', 'index.wxss'].map(f => 'miniprogram/components/audio-panel/' + f)]
const report = { runId: run, at: new Date().toISOString(), complete: false, scope: 'Native audio switching during held recovery HTTP; fictional tracks, genuine partial TCP close; not natural expiry, backend asset security or phone acceptance', checks: [], requests: [], samples: [], screenshots: [], sourceFiles: Object.fromEntries(sourceFiles.map(f => [f, sha(path.join(root, f))])) }
fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' })
const save = () => fs.writeFileSync(output, JSON.stringify(report, null, 2))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
function check(name, ok, evidence) { report.checks.push({ name, passed: !!ok, evidence }); save(); if (!ok) throw Error(name) }
async function until(read, condition, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { const value = await read(); if (condition(value)) return value; await sleep(150) } throw Error('Audio race observation timeout') }
let server, mini, cli, verified = false, component, recovery, listCount = 0, phase = '', permitFault = false
const broken = [], sockets = new Set()
const mediaFile = path.join(dir, 'fixture.mp3')
fs.copyFileSync(path.join(root, '.local/m4-audio/sanfang-1.mp3'), mediaFile)
const media = fs.readFileSync(mediaFile)
report.fixtureMedia = { bytes: media.length, sha256: sha(mediaFile), source: 'Existing self-authored synthetic demonstration track; reused for both fictional labels' }
function fault(job) {
  if (job.res.destroyed) throw Error('Native fault socket closed before explicit release')
  job.entry.fault = 'partial-body-close'; job.entry.bytesHandedToSocket = 8192; job.entry.releasedAt = new Date().toISOString()
  job.res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': media.length, 'Cache-Control': 'no-store' })
  job.res.write(media.subarray(0, 8192)); setTimeout(() => { job.entry.closedAt = new Date().toISOString(); job.res.destroy(); save() }, 250)
}
function listResponse(job, kind) {
  const { res, entry } = job
  if (res.destroyed || res.writableEnded) throw Error('Held recovery HTTP closed before release')
  const status = kind === 'not-found' ? 404 : 200, stage = listCount === 1 ? 'original' : 'fresh'
  const rows = ['a', 'b'].map(id => ({ id, title: '本地竞态受控讲解' + id.toUpperCase(), durationSeconds: 25, mimeType: 'audio/mpeg', transcript: '功能验收素材', fixtureRequestId: entry.id, url: `http://127.0.0.1:${report.httpPort}/audio/${id}-${stage}.mp3?phase=${phase}` }))
  entry.status = status; entry.releasedAt = new Date().toISOString(); entry.kind = kind
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'X-Request-Id': entry.id })
  res.end(JSON.stringify({ code: status === 200 ? 'OK' : 'NOT_FOUND', message: '本地受控恢复响应', requestId: entry.id, serverTime: new Date().toISOString(), data: status === 200 ? rows : null }))
  save()
}
async function sample() {
  const value = await mini.evaluate(() => {
    const m = getApp().globalData.audioRace, c = m.component, x = c._context
    return { currentId: c.data.currentId, recovering: c.data.recovering, playing: c.data.playing, notice: c.data.notice, sameOld: x === m.old, sameCurrent: x === m.current, src: x?.src, currentTime: x?.currentTime || 0, paused: x?.paused, events: m.events.slice(), responses: getApp().globalData.audioRaceResponses.slice() }
  })
  report.samples.push({ phase, at: new Date().toISOString(), ...value }); save(); return value
}
async function scenario(kind) {
  phase = kind; listCount = 0; recovery = null; permitFault = false
  const page = await mini.reLaunch('/pages/audio-race/index'); component = await page.$('#audio-race')
  await until(() => component.data(), d => !d.loading && d.audios.length === 2)
  await (await component.$$('.audio-head'))[0].tap()
  await until(() => component.data(), d => d.currentId === 'a')
  await until(() => mini.evaluate(() => !!getCurrentPages().slice(-1)[0].selectComponent('#audio-race')._context), Boolean)
  await mini.evaluate(() => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#audio-race'), old = c._context
    const m = { component: c, old, current: null, events: [] }; getApp().globalData.audioRace = m
    old.onError(() => m.events.push({ type: 'old-error', at: Date.now() }))
    old.onPlay(() => m.events.push({ type: 'old-play', at: Date.now() }))
  })
  await until(async () => broken.filter(j => j.entry.phase === phase && !j.entry.fault).length, n => n > 0)
  permitFault = true; for (const job of broken.filter(j => j.entry.phase === phase && !j.entry.fault)) fault(job)
  await until(sample, s => s.recovering && s.events.some(e => e.type === 'old-error') && !!recovery)
  check(kind + '：真实原生错误已发起且恢复HTTP仍等待', !recovery.entry.status && !recovery.res.destroyed)
  await (await component.$$('.audio-head'))[1].tap()
  await until(() => component.data(), d => d.currentId === 'b')
  await until(() => mini.evaluate(() => { const m = getApp().globalData.audioRace; return !!m.component._context && m.component._context !== m.old }), Boolean)
  await mini.evaluate(() => { const m = getApp().globalData.audioRace; m.current = m.component._context; m.current.onPlay(() => m.events.push({ type: 'current-play', at: Date.now() })) })
  const before = await until(sample, s => s.sameCurrent && !s.sameOld && s.currentId === 'b' && s.currentTime > 1 && s.paused === false && s.playing)
  check(kind + '：切换后的B已真实播放而旧恢复尚未发送', !recovery.entry.status && before.src.includes('/b-original.mp3'), { currentTime: before.currentTime, src: before.src })
  const requestId = recovery.entry.id; listResponse(recovery, kind)
  const settled = await until(sample, s => s.responses.some(r => r.requestId === requestId && r.settled))
  const observed = settled.responses.find(r => r.requestId === requestId)
  check(kind + '：迟到恢复HTTP实际结算', !!recovery.entry.finishedAt && (kind === 'success' ? observed.settled === 'resolved' && recovery.entry.status === 200 : observed.settled === 'rejected' && observed.code === 'NOT_FOUND' && observed.statusCode === 404), observed)
  await sleep(1400); const after = await sample()
  check(kind + '：迟到恢复不改写或停止当前B', after.sameCurrent && !after.sameOld && after.currentId === 'b' && after.src === before.src && after.currentTime > before.currentTime && after.playing && after.paused === false && !after.recovering && !after.notice, { before, after })
  const file = 'M6_音频切换竞态_' + kind + '_' + run + '.png'
  await mini.screenshot({ path: path.join(root, '验收记录', file) }); report.screenshots.push({ file, sha256: sha(path.join(root, '验收记录', file)) }); save()
}
async function main() {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'), entry = { id: crypto.randomUUID(), phase, path: url.pathname, at: new Date().toISOString(), authorizationPresent: !!req.headers.authorization }
    report.requests.push(entry); res.on('finish', () => { entry.finishedAt = new Date().toISOString(); save() })
    if (entry.authorizationPresent) { res.writeHead(403); res.end(); return }
    if (url.pathname === '/api/v1/spots/fixture/audios') {
      listCount++; const job = { res, entry }; if (listCount === 1) listResponse(job, 'initial'); else recovery = job
    } else if (url.pathname.startsWith('/audio/')) {
      if (url.pathname === '/audio/a-original.mp3') { const job = { res, entry }; broken.push(job); if (permitFault) fault(job) }
      else { entry.status = 200; entry.bytesHandedToSocket = media.length; res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': media.length, 'Cache-Control': 'no-store' }); res.end(media) }
    } else { res.writeHead(404); res.end() }
    save()
  })
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); report.httpPort = server.address().port
  const probe = net.createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve)); report.automationPort = probe.address().port; await new Promise(resolve => probe.close(resolve))
  fs.cpSync(path.join(root, 'miniprogram'), project, { recursive: true, filter: p => !p.endsWith('project.private.config.json') })
  const appPath = path.join(project, 'app.js'), app = fs.readFileSync(appPath, 'utf8')
  if (app.split('http://127.0.0.1:8081/api/v1').length !== 2) throw Error('Unexpected API declaration')
  fs.writeFileSync(appPath, app.replace('http://127.0.0.1:8081/api/v1', `http://127.0.0.1:${report.httpPort}/api/v1`).replace("mapTargetId: ''", "mapTargetId: '', verificationRunId:" + JSON.stringify(run) + ',audioRaceResponses:[]'))
  const appConfig = JSON.parse(fs.readFileSync(path.join(project, 'app.json'))); appConfig.pages = ['pages/audio-race/index']; delete appConfig.tabBar; fs.writeFileSync(path.join(project, 'app.json'), JSON.stringify(appConfig))
  const pageDir = path.join(project, 'pages/audio-race'); fs.mkdirSync(pageDir)
  fs.writeFileSync(path.join(pageDir, 'index.js'), 'Page({})')
  fs.writeFileSync(path.join(pageDir, 'index.json'), JSON.stringify({ navigationBarTitleText: '音频切换受控验收', usingComponents: { 'audio-panel': '/components/audio-panel/index' } }))
  fs.writeFileSync(path.join(pageDir, 'index.wxml'), '<view style="padding:40rpx"><view>虚构讲解 · 本地受控切换验收</view><audio-panel id="audio-race" spot-id="fixture"/></view>')
  const sessionPath = path.join(project, 'utils/session.js'), session = fs.readFileSync(sessionPath, 'utf8')
  if (session.split('fujian-tourism-user-session').length !== 2) throw Error('Unexpected session key')
  fs.writeFileSync(sessionPath, session.replace('fujian-tourism-user-session', 'audio-race-session-' + run))
  fs.appendFileSync(path.join(project, 'utils/api.js'), `\nconst audioRaceDelegate=module.exports.request;module.exports.request=function(p,o){return audioRaceDelegate(p,o).then(v=>{getApp().globalData.audioRaceResponses.push({requestId:v?.[0]?.fixtureRequestId,settled:'resolved'});return v},e=>{getApp().globalData.audioRaceResponses.push({requestId:e.requestId,settled:'rejected',code:e.code,statusCode:e.statusCode});throw e})};\n`)
  const cfgPath = path.join(project, 'project.config.json'), cfg = JSON.parse(fs.readFileSync(cfgPath)); cfg.projectname = 'audio-race-' + run; fs.writeFileSync(cfgPath, JSON.stringify(cfg))
  report.privateCopyFiles = Object.fromEntries(['app.js', 'app.json', 'project.config.json', 'utils/api.js', 'utils/session.js', 'components/audio-panel/index.js', 'components/audio-panel/index.wxml', 'components/audio-panel/index.wxss', 'pages/audio-race/index.js', 'pages/audio-race/index.json', 'pages/audio-race/index.wxml'].map(p => [p, sha(path.join(project, p))])); save()
  const ps = 'C:/Users/15987/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe', log = fs.openSync(path.join(dir, 'ide-private.log'), 'w'), q = s => "'" + s.replaceAll("'", "''") + "'"
  try {
    cli = spawn(ps, ['-NoProfile', '-Command', "& 'D:/Program Files/微信web开发者工具/cli.bat' auto --project " + q(project) + ' --auto-port ' + report.automationPort], { windowsHide: true, stdio: ['ignore', log, log] })
    const exit = await new Promise((resolve, reject) => { const timer = setTimeout(() => { cli.kill(); reject(Error('CLI timeout')) }, 90000); cli.on('error', reject); cli.on('exit', code => { clearTimeout(timer); resolve(code) }) })
    check('官方CLI成功打开本轮独立副本', exit === 0)
  } finally { fs.closeSync(log) }
  await until(async () => { try { mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:' + report.automationPort }); return true } catch { return false } }, Boolean, 60000)
  const deadline = Date.now() + 70000; report.appReadinessTimeouts = 0
  while (true) { try { await awaitProject(mini, run); break } catch (error) { if (error.message !== 'timeout waiting for automator response' || Date.now() >= deadline) throw error; report.appReadinessTimeouts++; save() } }
  verified = true; report.SDKVersion = (await mini.systemInfo()).SDKVersion
  check('执行组件与生产源码原字节一致', sha(path.join(project, 'components/audio-panel/index.js')) === report.sourceFiles['miniprogram/components/audio-panel/index.js'])
  await scenario('success'); await scenario('not-found')
  check('全部业务请求为本轮匿名回环夹具', report.requests.every(r => !r.authorizationPresent))
  report.complete = true
}
main().catch(error => { report.complete = false; report.failure = { name: error.name, message: error.message }; save() }).finally(async () => {
  if (mini) try { if (verified) await mini.close(); else await mini.disconnect(); report.ownedWindowClosed = verified } catch (error) { report.complete = false; report.cleanupError = error.name }
  if (cli && cli.exitCode === null) cli.kill()
  if (server) { for (const s of sockets) s.destroy(); await new Promise(resolve => server.close(resolve)); report.httpServerStopped = true }
  report.sourceFilesUnchanged = Object.entries(report.sourceFiles).every(([p, h]) => sha(path.join(root, p)) === h)
  report.complete = report.complete && report.sourceFilesUnchanged && report.checks.every(c => c.passed)
  report.finishedAt = new Date().toISOString(); save(); console.log(JSON.stringify({ complete: report.complete, runId: run, checks: report.checks.length, failure: report.failure })); process.exitCode = report.complete ? 0 : 1
})

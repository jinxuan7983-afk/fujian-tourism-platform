// Continue the same live mounted component after host-side evidence I/O failed.
// No navigation, descriptor replay, clock change or native callback replacement.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const { atomicJson } = require('./evidence-file.cjs')
const root = path.resolve(__dirname, '..'), sha = b => crypto.createHash('sha256').update(b).digest('hex')
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/resilience-active.json'), 'utf8'))
const cfg = JSON.parse(fs.readFileSync(path.join(active.directory, 'runtime-private.json'), 'utf8'))
const previousName = 'M6_TC31_长音频自然等待与重试_' + cfg.runId + '_final.json'
const previousBytes = fs.readFileSync(path.join(root, '验收记录', previousName))
const report = JSON.parse(previousBytes.toString('utf8'))
const output = path.join(root, '验收记录', 'M6_TC31_长音频自然等待与重试_' + cfg.runId + '_continued.json')
report.resumeOrigin = { file: previousName, sha256: sha(previousBytes), failure: report.failure, finalizationFailure: report.finalizationFailure }
report.driverSourceSnapshot = 'TC31_长音频驱动_记录器文件占用_20261108.cjs'
report.continuationDriverSha256 = sha(fs.readFileSync(__filename))
report.evidenceWriterSha256 = sha(fs.readFileSync(path.join(__dirname, 'evidence-file.cjs')))
report.resumedAt = new Date().toISOString(); report.attempt = 'continued'; report.complete = false
delete report.failure; delete report.finalizationFailure; delete report.finishedAt
report.scope += '; resumed same live B component after host recorder file-sharing error; original failed report preserved'
let mini, component, owned = false, fixture, original
const sleep = ms => new Promise(r => setTimeout(r, ms))
const fingerprint = value => sha(JSON.stringify(value) ?? 'undefined')
const network = () => JSON.parse(fs.readFileSync(path.join(cfg.privateDirectory, 'network.json'), 'utf8'))
const lists = () => network().events.filter(e => e.kind === 'longListResponse')
const requests = purpose => network().events.filter(e => e.kind === 'longAudioRequest' && e.case === purpose)
const cases = network().longCases
function save() { if (owned) atomicJson(output, report) }
function check(name, ok, evidence) { report.checks.push({ name, passed: !!ok, evidence }); save(); if (!ok) throw Error(name) }
async function until(read, accept, timeout = 60000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { const v = await read(); if (accept(v)) return v; await sleep(250) }
  throw Error('延续原生状态等待超时')
}
async function sample() {
  const s = await mini.evaluate(() => {
    const m = getApp().globalData.__tc31Long, c = m.component, x = m.context, native = {}
    for (const k of ['currentTime', 'duration', 'paused', 'buffered']) { try { native[k] = x[k] ?? null } catch (_) { native[k] = null } }
    return { at: Date.now(), case: m.case, native, sameContext: c._context === x, alive: c._alive,
      contextNull: c._context === null, currentId: c.data.currentId, position: c._position,
      playing: c.data.playing, recovered: c._recovered, recovering: c.data.recovering, notice: c.data.notice, events: m.events.slice() }
  })
  report.samples.push(s); save(); return s
}
async function shot(label) {
  const file = 'M6_TC31_' + label + '_' + cfg.runId + '_continued.png'
  const temp = path.join(cfg.privateDirectory, crypto.randomUUID() + '.png'), target = path.join(root, '验收记录', file)
  await mini.screenshot({ path: temp }); fs.copyFileSync(temp, target, fs.constants.COPYFILE_EXCL); fs.unlinkSync(temp)
  report.screenshots.push({ file, sha256: sha(fs.readFileSync(target)) }); save()
}
async function main() {
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' }); owned = true
  check('原记录确为主机记录器错误且A阶段已实际完成', report.resumeOrigin.failure?.message.includes('UNKNOWN')
    && report.naturalWait?.monotonicElapsedSeconds > 600 && report.screenshots.length === 2)
  mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19449' })
  const current = await mini.currentPage()
  check('没有重挂载，仍为本轮原生B实例与承载页', current.path === 'pages/verification-audio/index'
    && await mini.evaluate(id => {
      const m = getApp().globalData.__tc31Long, c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')
      return getApp().globalData.verificationRunId === id && m.case === 'B' && m.component === c && c._alive && c._context === m.context
    }, cfg.runId))
  component = await current.$('#tc31-audio')
  original = fingerprint(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session'))
  const session = await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)
  check('延续时仍是本轮既有合成业务会话', session?.token === cfg.fixture.sessions[0].token)
  fixture = fingerprint(session)
  const b = await until(sample, s => s.sameContext && s.recovered && !s.native.paused && s.native.currentTime > 1 && s.notice === '已恢复播放')
  await sleep(3500); const laterB = await sample(), oldB = requests('B').find(e => e.upstreamStatus === 401)
  const initial = lists()[0], descriptorB = initial.descriptors.find(e => e.audioId === cases.B.audioId)
  check('B原始自然到期401后同实例真实恢复并继续推进', oldB?.code === 'MEDIA_LINK_EXPIRED'
    && oldB.requestAtEpoch > oldB.expiresAtEpoch && oldB.signedPathSha256 === descriptorB.signedPathSha256
    && requests('B').some(e => e.upstreamStatus === 200 && e.expiresAtEpoch > oldB.expiresAtEpoch)
    && laterB.sameContext && laterB.native.currentTime > b.native.currentTime + 2
    && laterB.events.some(e => e.type === 'error') && laterB.events.some(e => e.type === 'play') && lists().length === 2)
  await shot('自然过期自动恢复')
  check('C仍未请求且仍持有初始描述符', requests('C').length === 0)
  const control = path.join(cfg.privateDirectory, 'control.json')
  atomicJson(control, { ...JSON.parse(fs.readFileSync(control, 'utf8')), failNextAudioList: true })
  await (await component.$$('.audio-head'))[2].tap()
  await until(() => mini.evaluate(id => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')
    return String(c.data.currentId) === id && c._context !== getApp().globalData.__tc31Long.context
  }, String(cases.C.audioId)), Boolean)
  check('C只添加被动原生监听并绑定新播放实例', await mini.evaluate(() => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio'), x = c._context
    const m = { component: c, context: x, case: 'C', events: [] }; getApp().globalData.__tc31Long = m
    for (const [api, type] of [['onError', 'error'], ['onPlay', 'play'], ['onStop', 'stop']]) x[api](() => m.events.push({ type, at: Date.now() }))
    return true
  }))
  await until(sample, s => !s.recovering && s.recovered && s.notice === '音频暂时无法播放，请稍后重试')
  const oldC = requests('C').find(e => e.upstreamStatus === 401), descriptorC = initial.descriptors.find(e => e.audioId === cases.C.audioId)
  check('C初始地址自然过期并只注入一次列表503', oldC?.code === 'MEDIA_LINK_EXPIRED'
    && oldC.requestAtEpoch > oldC.expiresAtEpoch && oldC.signedPathSha256 === descriptorC.signedPathSha256
    && lists().length === 3 && lists()[2].injected && lists()[2].downstreamStatus === 503 && lists()[2].upstreamStatus === null)
  await shot('过期后取链失败提示')
  await (await component.$$('.audio-head'))[2].tap()
  const retry = await until(sample, s => s.sameContext && !s.native.paused && s.native.currentTime > 1 && s.notice === '已恢复播放')
  await sleep(3500); const laterC = await sample()
  check('手动重试确实重新取链并原生持续播放', lists().length === 4 && lists()[3].upstreamStatus === 200
    && requests('C').filter(e => e.upstreamStatus === 401).length === 1
    && requests('C').some(e => e.upstreamStatus === 200 && e.expiresAtEpoch > oldC.expiresAtEpoch)
    && laterC.sameContext && laterC.native.currentTime > retry.native.currentTime + 2)
  await shot('手动重试重新取链成功')
  check('媒体401和503没有清理业务会话', fixture === fingerprint(await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)))
  await (await current.$('#leave-audio')).tap()
  await until(() => mini.currentPage(), p => p.path === 'pages/index/index')
  await until(sample, s => !s.alive && s.contextNull && s.native.paused && s.events.some(e => e.type === 'stop'))
  await sleep(1800); const left = await sample()
  check('离页真实停止并释放引用', !left.alive && left.contextNull && left.native.paused && left.native.currentTime === 0)
  await shot('长音频离页首页')
  check('原始失败文件和正式业务会话键保持', sha(fs.readFileSync(path.join(root, '验收记录', previousName))) === report.resumeOrigin.sha256
    && original === fingerprint(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session')))
  report.complete = true
}
main().catch(e => { report.failure = { type: e.name, message: String(e.message).replace(/https?:\/\/\S+/g, '[private URL]') } })
  .finally(async () => {
    try { if (mini) await mini.disconnect() } catch (e) { report.finalizationFailure = e.name; report.complete = false }
    report.finishedAt = new Date().toISOString(); save()
    console.log(JSON.stringify({ complete: report.complete, report: path.basename(output), failure: report.failure?.message }))
    process.exitCode = report.complete ? 0 : 1
  })

// Genuine TCP reset + native onPlay checks for recovery feedback; no TTL claim.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const root = path.resolve(__dirname, '..')
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/resilience-active.json'), 'utf8'))
const cfg = JSON.parse(fs.readFileSync(path.join(active.directory, 'runtime-private.json'), 'utf8'))
const output = path.join(root, '验收记录', 'M6_TC31_恢复状态原生复测_' + cfg.runId + '_03.json')
const report = { runId: cfg.runId, at: new Date().toISOString(), scope: 'native recovery notice after genuine TCP reset; not natural expiry, phone or real WeChat login', sourceSha256: hash(fs.readFileSync(__filename)), checks: [], samples: [], complete: false }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let mini, component, original, originalSession, verified = false
function hash(v) { return crypto.createHash('sha256').update(Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest('hex') }
function save() { fs.writeFileSync(output, JSON.stringify(report, null, 2)) }
function check(name, ok, evidence) { report.checks.push({ name, passed: !!ok, evidence }); save(); if (!ok) throw Error(name) }
function allNetwork() { return JSON.parse(fs.readFileSync(path.join(cfg.privateDirectory, 'network.json'), 'utf8')).events }
function network() { return allNetwork().slice(report.initialEventCount || 0) }
async function control(patch) {
  const file = path.join(cfg.privateDirectory, 'control.json'), value = { ...JSON.parse(fs.readFileSync(file, 'utf8')), ...patch }
  const temp = file + '.' + crypto.randomUUID() + '.tmp'; fs.writeFileSync(temp, JSON.stringify(value))
  for (let i = 0; ; i++) { try { fs.renameSync(temp, file); return } catch (e) { if (i === 40 || !['EPERM', 'EACCES'].includes(e.code)) throw e; await sleep(25) } }
}
async function until(read, predicate, timeout = 40000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { const value = await read(); if (predicate(value)) return value; await sleep(150) }
  throw Error('原生状态等待超时')
}
async function sample() {
  const s = await mini.evaluate(() => {
    const m = getApp().globalData.__tc31Notice
    if (!m) return null
    const c = m.component, x = m.context
    return { at: Date.now(), sameContext: c._context === x, alive: c._alive, contextNull: c._context === null,
      currentTime: x.currentTime || 0, paused: x.paused, playing: c.data.playing, notice: c.data.notice,
      recovering: c.data.recovering, events: m.events.slice() }
  })
  if (s) { report.samples.push(s); save() } return s
}
async function main() {
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' })
  report.initialEventCount = allNetwork().length
  await control({ audioBytesPerSecond: 6200, cutAudioGeneration: 0, audioListMode: 'live', delayExpiredResponseSeconds: 0 })
  mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19437' })
  check('本轮18098隔离副本', await mini.evaluate(() => getApp().globalData.apiBase) === 'http://127.0.0.1:18098/api/v1')
  check('编译运行项目编号与本轮严格匹配', await mini.evaluate(() => getApp().globalData.verificationRunId) === cfg.runId)
  verified = true
  original = hash(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session'))
  const gate = await mini.reLaunch('/pages/demo/index'); await (await gate.$('button[data-index="0"]')).tap()
  await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
  originalSession = hash(await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey))
  check('本轮专属会话键确实由本轮演示入口写入', (await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey))?.token === cfg.fixture.sessions[0].token)
  const page = await mini.reLaunch('/pages/verification-audio/index'); component = await page.$('#tc31-audio')
  await until(() => component.data(), d => !d.loading && d.audios.length === 1)
  await (await component.$('.audio-head')).tap()
  await until(() => mini.evaluate(() => !!getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')._context), Boolean)
  check('只增被动真实事件观察器', await mini.evaluate(() => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio'), context = c._context
    const m = { component: c, context, events: [] }; getApp().globalData.__tc31Notice = m
    context.onError(() => m.events.push({ type: 'error', at: Date.now(), notice: c.data.notice }))
    context.onPlay(() => m.events.push({ type: 'play', at: Date.now(), notice: c.data.notice }))
    return true
  }))
  await until(async () => network(), es => es.some(e => e.kind === 'audioRequest' && e.upstreamStatus === 200))
  await sleep(2200)
  await control({ audioBytesPerSecond: 200000, cutAudioGeneration: 1 })
  const pending = await until(sample, s => s?.notice === '正在恢复播放…' && s.events.some(e => e.type === 'error'))
  check('新链已到但未真实播放时保持等待提示', pending.sameContext && pending.currentTime === 0 && !pending.playing
    && pending.paused === true && !pending.events.some(e => e.type === 'play'), pending)
  const played = await until(sample, s => s?.notice === '已恢复播放' && s.events.some(e => e.type === 'play')
    && s.playing && s.paused === false && s.currentTime > 1)
  await sleep(3500); const advanced = await sample()
  check('收到真实onPlay后才宣称恢复且实际进度继续', played.sameContext && advanced.sameContext && advanced.currentTime > played.currentTime + 2,
    { first: played, second: advanced })
  const events = network(), cuts = events.filter(e => e.kind === 'explicitAudioTransportCut')
  check('仅一次真实传输断开，无签名到期或旧列表回放', cuts.length === 1 && events.filter(e => e.kind === 'audioListResponse').length === 2
    && events.every(e => !(e.kind === 'audioListResponse' && e.mode !== 'live') && e.code !== 'MEDIA_LINK_EXPIRED'), cuts)
  check('隔离业务会话保持', originalSession === hash(await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)))
  report.complete = true
}
main().catch(error => { report.failure = { type: error.name, message: error.message }; fs.writeFileSync(path.join(cfg.privateDirectory, 'notice-ui-error-private.txt'), error.stack || error.name) })
  .finally(async () => {
    if (mini) {
      try {
        if (verified) await mini.reLaunch('/pages/index/index')
        if (original) check('正式小程序原会话键保持', original === hash(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session')))
        await mini.disconnect()
      } catch (e) { report.finalizationFailure = e.name; report.complete = false }
    }
    report.finishedAt = new Date().toISOString(); save()
    console.log(JSON.stringify({ complete: report.complete, report: path.basename(output), failure: report.failure?.message })); process.exitCode = report.complete ? 0 : 1
  })

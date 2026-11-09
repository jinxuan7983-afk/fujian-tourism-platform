// Genuine native capability probe. No fake clocks, callbacks, descriptors or TTL.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const root = path.resolve(__dirname, '..')
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/resilience-active.json'), 'utf8'))
const cfg = JSON.parse(fs.readFileSync(path.join(active.directory, 'runtime-private.json'), 'utf8'))
const traceFile = path.join(cfg.privateDirectory, 'network.json')
const trace = () => JSON.parse(fs.readFileSync(traceFile, 'utf8'))
const cases = trace().streamCases
const output = path.join(root, '验收记录', 'M6_TC31_M4A能力探测_' + cfg.runId + '.json')
const hash = value => crypto.createHash('sha256').update(Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex')
const report = { runId: cfg.runId, at: new Date().toISOString(), sourceSha256: hash(fs.readFileSync(__filename)),
  scope: 'native full-speed and shaped faststart M4A prerequisite probe; not natural expiry or phone acceptance',
  checks: [], samples: [], complete: false, capabilityPassed: false }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let mini, verified = false, originalHash, sessionHash
function save() { fs.writeFileSync(output, JSON.stringify(report, null, 2)) }
function check(name, passed, evidence) {
  report.checks.push({ name, passed: !!passed, evidence }); save()
  if (!passed) throw Error(name)
}
async function until(read, predicate, seconds = 35) {
  const end = Date.now() + seconds * 1000
  while (Date.now() < end) { const value = await read(); if (predicate(value)) return value; await sleep(300) }
  throw Error('原生能力前置等待超时')
}
async function control(phase, rate) {
  const file = path.join(cfg.privateDirectory, 'control.json')
  const value = { ...JSON.parse(fs.readFileSync(file, 'utf8')), streamPhase: phase, streamRateBytesPerSecond: rate }
  const temp = file + '.' + crypto.randomUUID() + '.tmp'; fs.writeFileSync(temp, JSON.stringify(value))
  for (let i = 0; ; i++) {
    try { fs.renameSync(temp, file); return }
    catch (e) { if (i === 40 || !['EPERM', 'EACCES'].includes(e.code)) throw e; await sleep(25) }
  }
}
async function sample() {
  const value = await mini.evaluate(() => {
    const m = getApp().globalData.__tc31Stream
    if (!m) return null
    const c = m.component, x = m.context, native = {}
    for (const key of ['currentTime', 'duration', 'paused', 'buffered']) {
      try { native[key] = x[key] === undefined ? null : x[key] } catch (_) { native[key] = null }
    }
    return { at: Date.now(), case: m.case, native, sameContext: c._context === x, alive: c._alive,
      position: c._position, recovered: c._recovered, notice: c.data.notice, playing: c.data.playing,
      events: m.events.slice() }
  })
  report.samples.push(value); save(); return value
}
async function mount(purpose) {
  const page = await mini.reLaunch('/pages/verification-audio/index?spotId=' + cases[purpose].spotId)
  const component = await until(() => page.$('#tc31-audio'), Boolean)
  await until(() => component.data(), d => !d.loading && d.audios.length === 1)
  check('真实M4A条目与后端1200秒一致 ' + purpose, (await component.data()).audios[0].durationSeconds === 1200)
  await (await component.$('.audio-head')).tap()
  await until(() => mini.evaluate(() => !!getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')?._context), Boolean)
  check('添加被动原生观察器 ' + purpose, await mini.evaluate(purpose => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio'), context = c._context
    const memo = { component: c, context, case: purpose, events: [] }; getApp().globalData.__tc31Stream = memo
    context.onPlay(() => memo.events.push({ type: 'play', at: Date.now() }))
    context.onError(e => memo.events.push({ type: 'error', at: Date.now(), errCode: e.errCode }))
    context.onSeeking(() => memo.events.push({ type: 'seeking', at: Date.now() }))
    context.onSeeked(() => memo.events.push({ type: 'seeked', at: Date.now() }))
    return true
  }, purpose))
  return component
}
async function playable(seconds) {
  return until(sample, value => {
    if (value?.events.some(e => e.type === 'error')) throw Error('自然到期前原生加载错误，流式前置不成立')
    return value?.sameContext && value.native.currentTime > 2 && value.native.paused === false && value.events.some(e => e.type === 'play')
  }, seconds)
}
async function main() {
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' })
  mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19441' })
  check('本轮隔离API及编译编号匹配', await mini.evaluate(() => getApp().globalData.apiBase) === 'http://127.0.0.1:18098/api/v1'
    && await mini.evaluate(() => getApp().globalData.verificationRunId) === cfg.runId)
  verified = true; report.SDKVersion = (await mini.systemInfo()).SDKVersion
  originalHash = hash(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session'))
  const gate = await mini.reLaunch('/pages/demo/index'); await (await gate.$('button[data-index="0"]')).tap()
  await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
  const session = await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)
  check('专属隔离会话来自本轮', session?.token === cfg.fixture.sessions[0].token)
  sessionHash = hash(session)
  await control('FAST', 10000000); await mount('FAST')
  const fast = await playable(45); await sleep(3500); const fastLater = await sample()
  check('全速原生持续播放且无恢复', fastLater.sameContext && fastLater.native.currentTime > fast.native.currentTime + 2 && !fastLater.recovered,
    { first: fast.native, second: fastLater.native })
  await mini.reLaunch('/pages/index/index')
  await until(() => trace().events, es => es.some(e => e.kind === 'streamResponseEnded' && e.case === 'FAST' && e.completeBodyHandedToSocket))
  report.shapedInitialEventCount = trace().events.length
  const rate = cases.SHAPED.probeRateBytesPerSecond
  await control('SHAPED', rate); const component = await mount('SHAPED')
  const first = await playable(90); await sleep(5500); const second = await sample()
  const events = trace().events.slice(report.shapedInitialEventCount)
  check('限速下未完整传完即可真实持续播放', second.sameContext && second.native.currentTime > first.native.currentTime + 3
    && !second.recovered && !events.some(e => e.kind === 'streamResponseEnded' && e.completeBodyHandedToSocket),
    { rateBytesPerSecond: rate, fileBytes: cases.SHAPED.fileBytes, first: first.native, second: second.native })
  report.seek = { at: new Date().toISOString(), epochMs: Date.now(), percent: 95, targetSeconds: 1140 }
  save(); await (await component.$('slider')).trigger('change', { value: 95 })
  const sought = await until(sample, value => {
    if (value.events.some(e => e.type === 'error')) throw Error('有效签名下拖动失败，不能开始自然过期轮次')
    return value.native.currentTime >= 1138 && value.native.paused === false
  }, 45)
  const ranges = trace().events.filter(e => e.kind === 'streamAudioRequest' && e.case === 'SHAPED'
    && e.requestAtEpoch * 1000 >= report.seek.epochMs && e.range && e.upstreamStatus === 206)
  check('有效期内未缓存远端目标发起真实Range206', ranges.length > 0 && ranges.every(e => e.requestAtEpoch < e.expiresAtEpoch),
    ranges.map(e => ({ requestId: e.requestId, range: e.range, contentRange: e.contentRange, requestAtEpoch: e.requestAtEpoch, expiresAtEpoch: e.expiresAtEpoch })))
  await sleep(4000); const after = await sample()
  check('拖动后同一原生context继续推进', after.sameContext && !after.recovered && after.native.currentTime > sought.native.currentTime + 2)
  check('正式及隔离会话保持', originalHash === hash(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session'))
    && sessionHash === hash(await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)))
  report.capabilityPassed = true; report.complete = true
}
main().catch(error => { report.failure = { type: error.name, message: error.message }; fs.writeFileSync(path.join(cfg.privateDirectory, 'stream-probe-error-private.txt'), error.stack || error.name) })
  .finally(async () => {
    if (mini) {
      try {
        if (verified) await mini.reLaunch('/pages/index/index')
        if (originalHash) check('收尾正式会话键保持', originalHash === hash(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session')))
        await mini.disconnect()
      } catch (error) { report.finalizationFailure = error.name; report.complete = false }
    }
    report.finishedAt = new Date().toISOString(); save()
    console.log(JSON.stringify({ complete: report.complete, capabilityPassed: report.capabilityPassed, report: path.basename(output), failure: report.failure?.message }))
    process.exitCode = report.complete ? 0 : 1
  })

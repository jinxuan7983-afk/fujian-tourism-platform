// Genuine Android native stream/Range acceptance under an explicit shared budget.
// No HTTP requests, URL replay, clocks, production callbacks or real sessions are replaced.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const { atomicJson } = require('./evidence-file.cjs')
const root = path.resolve(__dirname, '..'), sha = value => crypto.createHash('sha256').update(value).digest('hex')
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/resilience-active.json'), 'utf8'))
if (!/^\d{8}T\d{6}\+0800-[a-z0-9]{8}$/.test(active.runId)) throw Error('Invalid isolated run id')
const cfg = JSON.parse(fs.readFileSync(path.join(active.directory, 'runtime-private.json'), 'utf8'))
if (cfg.runId !== active.runId || cfg.projects.TC31.port !== 18098) throw Error('Isolated configuration mismatch')
const output = path.join(root, '验收记录', `M6_TC31_Android长音频_${cfg.runId}.json`)
const networkFile = path.join(cfg.privateDirectory, 'network.json')
const report = { runId: cfg.runId, at: new Date().toISOString(), complete: false,
  strictRangeScenarioPassed: false, backgroundAccepted: false, visualEvidenceComplete: true,
  scope: 'Physical Android, explicit shared-bandwidth network test, original 600s backend signatures; synthetic fixture session only; no background or real WeChat-login acceptance',
  driverSha256: sha(fs.readFileSync(__filename)), checks: [], samples: [], screenshots: [], screenshotFailures: [] }
let mini, page, component, verified = false, owned = false, currentCase, fixtureFingerprint
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const fingerprint = value => sha(JSON.stringify(value) ?? 'undefined')
const safeError = error => ({ type: error.name, message: String(error.message).replace(/(?:https?|wss?):\/\/\S+/g, '[private URL]') })
function save() { if (owned) atomicJson(output, report) }
function check(name, passed, evidence) {
  report.checks.push({ name, passed: !!passed, ...(evidence === undefined ? {} : { evidence }) }); save()
  if (!passed) throw Error(name)
}
async function trace() {
  for (let i = 0; ; i++) {
    try { return JSON.parse(fs.readFileSync(networkFile, 'utf8')) }
    catch (error) { if (i >= 40 || !['EPERM', 'EACCES', 'EBUSY', 'ENOENT', 'UNKNOWN'].includes(error.code)) throw error; await sleep(25) }
  }
}
async function until(read, accept, milliseconds = 60000) {
  const deadline = Date.now() + milliseconds
  while (Date.now() < deadline) { const value = await read(); if (accept(value)) return value; await sleep(250) }
  throw Error('等待真实Android状态超时')
}
const media = (network, purpose) => network.events.filter(e => e.kind === 'androidStreamMediaRequest' && e.case === purpose && e.method === 'GET')
const lists = network => network.events.filter(e => e.kind === 'androidStreamListResponse' && e.method === 'GET')
const rangeStart = value => { const m = /^bytes=(\d+)-\d*$/.exec(value || ''); return m ? Number(m[1]) : null }
function handoffs(network, purpose, signedHash) {
  return network.events.filter(e => e.kind === 'androidStreamSocketHandoffs' && e.case === purpose && e.signedPathSha256 === signedHash)
    .flatMap(e => e.handoffs).filter(h => Number.isFinite(h.mediaOffset) && h.bytes > 0)
}
function uncachedOffsetProof(network, offset, snapshotAtEpoch, requestAtEpoch) {
  // All three assets contain the same encoded fixture. Treat bytes handed for
  // any asset as potentially cached too, rather than relying on URL separation.
  const requests = network.events.filter(e => e.kind === 'androidStreamMediaRequest' && e.method === 'GET' && [200, 206].includes(e.upstreamStatus))
  const intervals = [], pending = [], unknownGeometry = []
  const seconds = 3 + Math.max(0, requestAtEpoch - snapshotAtEpoch)
  const pendingAllowance = Math.ceil(network.androidBandwidth.rateBytesPerSecond * seconds) + network.androidBandwidth.burstBoundBytes
  for (const request of requests) {
    const rows = network.events.filter(e => e.kind === 'androidStreamSocketHandoffs' && e.requestId === request.requestId).flatMap(e => e.handoffs)
      .filter(h => Number.isFinite(h.mediaOffset) && h.bytes > 0)
    for (const h of rows) intervals.push([h.mediaOffset, h.mediaOffset + h.bytes])
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(request.contentRange || '')
    const firstOffset = match ? Number(match[1]) : request.upstreamStatus === 200 ? 0 : null
    if (!Number.isFinite(firstOffset) || !Number.isFinite(request.bodyBytes)) unknownGeometry.push(request.requestId)
    const ended = network.events.find(e => e.kind === 'androidStreamResponseEnded' && e.requestId === request.requestId)
    const nextOffset = rows.length ? Math.max(...rows.map(h => h.mediaOffset + h.bytes)) : firstOffset
    const allowance = ended ? Number(ended.uncertainPartialWriteMaxBytes || 0) : pendingAllowance
    if (Number.isFinite(nextOffset) && allowance > 0) {
      const end = Math.min(nextOffset + allowance, firstOffset + request.bodyBytes)
      intervals.push([nextOffset, end]); pending.push({ requestId: request.requestId, from: nextOffset, to: end })
    }
    if (ended?.completeBodyHandedToSocket && Number.isFinite(firstOffset)) intervals.push([firstOffset, firstOffset + ended.bytesSent])
  }
  const overlap = intervals.filter(([start, end]) => offset >= start && offset < end)
  return { passed: Number.isFinite(offset) && offset > 0 && requests.length > 0 && unknownGeometry.length === 0 && overlap.length === 0,
    requestedOffset: offset, recordedIntervals: intervals.length, overlappingIntervals: overlap, unknownGeometry,
    pendingAllowance, possibleUnrecordedWrites: pending, snapshotAtEpoch, requestAtEpoch,
    method: 'native buffered-time gate plus all-fixture successful socket intervals and conservative pending/uncertain-write bounds; no exact moov time-to-byte claim' }
}
async function sample() {
  const value = await mini.evaluate(() => {
    const m = getApp().globalData.__tc31Android
    if (!m) return null
    const c = m.component, x = m.context, native = {}
    for (const key of ['currentTime', 'duration', 'paused', 'buffered']) {
      try { native[key] = x[key] === undefined ? null : x[key] } catch (_) { native[key] = null }
    }
    return { at: Date.now(), case: m.case, sameContext: c._context === x, alive: c._alive,
      contextNull: c._context === null, currentId: c.data.currentId,
      native, position: c._position, displayed: c.data.currentTime, playing: c.data.playing,
      recovered: c._recovered, recovering: c.data.recovering, notice: c.data.notice,
      events: m.events.slice(), eventCounts: { ...m.eventCounts } }
  })
  if (value) { report.samples.push(value); save() }
  return value
}
function healthy(sampled, purpose) {
  if (!sampled || sampled.case !== purpose || !sampled.sameContext || !sampled.alive || sampled.recovered || sampled.recovering || sampled.events.some(e => e.type === 'error')) throw Error(purpose + '原始播放实例/正常播放条件变化')
  return sampled
}
async function observe(purpose, audioId) {
  await until(() => mini.evaluate(id => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')
    return !!c?._context && String(c.data.currentId) === id
  }, String(audioId)), Boolean)
  check('只附加被动原生观察器 ' + purpose, await mini.evaluate(({ purpose, audioId }) => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio'), x = c._context
    if (!x || String(c.data.currentId) !== audioId) return false
    const m = { component: c, context: x, case: purpose, events: [], eventCounts: {}, lastTime: 0 }
    getApp().globalData.__tc31Android = m
    const event = (type, extra = {}) => {
      m.eventCounts[type] = (m.eventCounts[type] || 0) + 1
      if (m.events.length < 256) m.events.push({ type, at: Date.now(), ...extra })
    }
    for (const [method, type] of [['onPlay', 'play'], ['onPause', 'pause'], ['onStop', 'stop'], ['onEnded', 'ended'], ['onSeeking', 'seeking'], ['onSeeked', 'seeked']]) {
      if (typeof x[method] === 'function') x[method](() => event(type))
    }
    x.onError(error => event('error', { errCode: error.errCode }))
    x.onTimeUpdate(() => { if (Date.now() - m.lastTime >= 10000) { m.lastTime = Date.now(); event('time', { currentTime: x.currentTime }) } })
    return true
  }, { purpose, audioId: String(audioId) }))
  currentCase = purpose
}
async function shot(label) {
  const filename = `M6_TC31_Android_${label}_${cfg.runId}.png`
  const temporary = path.join(cfg.privateDirectory, crypto.randomUUID() + '.png')
  try {
    await mini.screenshot({ path: temporary })
    const bytes = fs.readFileSync(temporary)
    fs.copyFileSync(temporary, path.join(root, '验收记录', filename), fs.constants.COPYFILE_EXCL)
    fs.unlinkSync(temporary)
    report.screenshots.push({ file: filename, sha256: sha(bytes), at: new Date().toISOString() })
  } catch (error) {
    report.visualEvidenceComplete = false
    report.screenshotFailures.push({ label, ...safeError(error) })
  }
  save()
}
async function mount(purpose, cases) {
  const before = lists(await trace()).length
  page = await mini.reLaunch('/pages/verification-audio/index')
  component = await until(() => page.$('#tc31-audio'), Boolean)
  check('登记本次挂载组件所有权 ' + purpose, await mini.evaluate(() => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')
    if (!c) return false
    getApp().globalData.__tc31AndroidOwner = c; return true
  }))
  currentCase = purpose
  const data = await until(() => component.data(), d => !d.loading && d.audios?.length === 3)
  check('新挂载读取当轮三条真实20分钟音轨 ' + purpose, data.audios.every(a => a.durationSeconds === 1200)
    && data.audios.map(a => String(a.id)).join(',') === ['A', 'B', 'C'].map(k => String(cases[k].audioId)).join(','))
  const response = await until(async () => lists(await trace())[before], r => r?.upstreamStatus === 200 && r.mode === 'live' && r.descriptors?.length === 3)
  const descriptor = response.descriptors.find(d => String(d.audioId) === String(cases[purpose].audioId))
  check('实时原始描述符600秒且来源明确 ' + purpose, descriptor && descriptor.expiresAtEpoch - response.requestAtEpoch >= 598
    && descriptor.expiresAtEpoch - response.requestAtEpoch <= 602 && !response.injected)
  return { response, descriptor }
}
async function play(purpose, cases) {
  await (await component.$$('.audio-head'))[['A', 'B', 'C'].indexOf(purpose)].tap()
  await observe(purpose, cases[purpose].audioId)
  return until(sample, s => healthy(s, purpose).native.currentTime > 2 && s.native.paused === false)
}
async function leaveOwned() {
  const current = await mini.currentPage()
  if (current.path !== 'pages/index/index') {
    check('收尾仍为当前验收页与本轮拥有的播放组件', current.path === 'pages/verification-audio/index' && await mini.evaluate(() => {
      const owner = getApp().globalData.__tc31AndroidOwner
      if (!owner || owner !== getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')) return false
      const m = { component: owner, context: owner._context, stops: 0 }; getApp().globalData.__tc31AndroidCleanup = m
      if (m.context) m.context.onStop(() => { m.stops += 1 })
      return true
    }))
    await (await current.$('#leave-audio')).tap()
    await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
  }
  const read = () => mini.evaluate(() => {
    const m = getApp().globalData.__tc31AndroidCleanup
    if (!m) return null
    return { at: Date.now(), alive: m.component._alive, contextNull: m.component._context === null,
      hadContext: !!m.context, paused: m.context ? m.context.paused : null,
      currentTime: m.context ? m.context.currentTime : null, stops: m.stops }
  })
  await until(read, s => s && !s.alive && s.contextNull && (!s.hadContext || s.paused))
  await sleep(1500); const later = await read()
  report.cleanupSamples = report.cleanupSamples || []; report.cleanupSamples.push(later)
  check('真实离页停止播放并释放引用 ' + currentCase, !later.alive && later.contextNull
    && (!later.hadContext || later.paused && later.currentTime === 0 && later.stops > 0))
}
async function main() {
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' }); owned = true
  const n0 = await trace(), cases = n0.longCases
  check('独立Android共享带宽网络场景明确', n0.runId === cfg.runId && n0.androidBandwidth?.mode === 'fixed_per_run_shared_token_bucket'
    && n0.androidBandwidth.burstBoundBytes === 8192 && !n0.androidBandwidth.signaturesModified && !n0.androidBandwidth.nativeCallbacksModified
    && ['A', 'B', 'C'].every(k => cases[k]?.durationSeconds === 1200))
  console.log(JSON.stringify({ phase: 'connecting-official-sdk', runId: cfg.runId, at: new Date().toISOString() }))
  mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19449' })
  const waitingSince = new Date().toISOString()
  let connectionPhase = 'checking-device-platform', info
  const heartbeat = setInterval(() => console.log(JSON.stringify({ phase: connectionPhase, runId: cfg.runId,
    waitingSince, at: new Date().toISOString() })), 15000)
  try {
    info = await mini.systemInfo()
    if (String(info.platform).toLowerCase() !== 'android') {
      connectionPhase = 'waiting-physical-android'
      console.log(JSON.stringify({ phase: connectionPhase, runId: cfg.runId, waitingSince, at: new Date().toISOString() }))
      await mini.remote(true)
      connectionPhase = 'checking-connected-device-platform'
      info = await mini.systemInfo()
    }
  } finally { clearInterval(heartbeat) }
  const actual = await mini.evaluate(() => ({ apiBase: getApp().globalData.apiBase, runId: getApp().globalData.verificationRunId }))
  check('实际Android平台API和编译运行号三门槛', String(info.platform).toLowerCase() === 'android'
    && actual.apiBase === 'http://127.0.0.1:18098/api/v1' && actual.runId === cfg.runId)
  verified = true
  report.device = Object.fromEntries(['platform', 'brand', 'model', 'system', 'version', 'SDKVersion'].map(k => [k, info[k]]))
  report.bandwidth = n0.androidBandwidth; save()
  const gate = await mini.reLaunch('/pages/demo/index')
  await (await gate.$('button[data-index="0"]')).tap()
  await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
  const fixture = await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)
  check('仅本轮合成会话，没有冒充真实微信登录', fixture?.token === cfg.fixture.sessions[0].token)
  fixtureFingerprint = fingerprint(fixture)

  check('A与B之前无任何媒体GET请求', media(await trace(), 'A').length === 0 && media(await trace(), 'B').length === 0)
  const a = await mount('A', cases), initialA = await play('A', cases)
  await sleep(25000); const laterA = healthy(await sample(), 'A'), aNetwork = await trace()
  const aSnapshotAtEpoch = Date.now() / 1000, aRequest = media(aNetwork, 'A')[0]
  check('限速前置已真实连续播放且尚未完整传输', laterA.native.currentTime > initialA.native.currentTime + 20 && !laterA.native.paused
    && Number.isFinite(laterA.native.buffered) && laterA.native.buffered >= laterA.native.currentTime && laterA.native.buffered < 1070
    && aRequest?.signedPathSha256 === a.descriptor.signedPathSha256 && aRequest.requestAtEpoch < aRequest.expiresAtEpoch
    && !aNetwork.events.some(e => e.kind === 'androidStreamResponseEnded' && e.case === 'A' && e.completeBodyHandedToSocket),
    { first: initialA.native, second: laterA.native })
  const beforeSeekA = media(aNetwork, 'A').length
  await (await component.$('slider')).trigger('change', { value: 90 })
  const aFar = await until(sample, s => healthy(s, 'A').native.currentTime >= 1078 && !s.native.paused)
  await sleep(3500); const aFarLater = healthy(await sample(), 'A'), afterA = await trace()
  const farA = media(afterA, 'A').slice(beforeSeekA).find(e => e.upstreamStatus === 206 && e.signedPathSha256 === a.descriptor.signedPathSha256
    && e.requestAtEpoch < e.expiresAtEpoch && rangeStart(e.range) > 0)
  const aProof = uncachedOffsetProof(aNetwork, rangeStart(farA?.range), aSnapshotAtEpoch, farA?.requestAtEpoch || Date.now() / 1000)
  check('有效期内拖动确由原生未缓存Range取得真实206并推进', farA && aProof.passed && aFarLater.native.currentTime > aFar.native.currentTime + 2
    && Math.abs(aFarLater.displayed - aFarLater.native.currentTime) <= 2,
    { request: farA, uncached: aProof, first: aFar.native, second: aFarLater.native })
  report.streamingPreflightPassed = true; await shot('有效期内未缓存Range')
  await leaveOwned()
  await until(trace, n => {
    const ids = new Set(media(n, 'A').map(e => e.requestId))
    return ids.size > 0 && [...ids].every(id => n.events.some(e => e.kind === 'androidStreamResponseEnded' && e.requestId === id))
  }, 45000)
  const quietA = await trace(), aCount = media(quietA, 'A').length
  const handoffCountA = quietA.events.filter(e => e.kind === 'androidStreamSocketHandoffs' && e.case === 'A').length
  await sleep(2500)
  const afterQuiet = await trace(), aClosed = afterQuiet.events.filter(e => e.kind === 'androidStreamResponseEnded' && e.case === 'A')
  check('A所有请求已结束且观察2.5秒不再传输', aClosed.length > 0 && aClosed.every(e => !e.stopRequested && !e.stopTruncated)
    && media(afterQuiet, 'A').length === aCount
    && afterQuiet.events.filter(e => e.kind === 'androidStreamSocketHandoffs' && e.case === 'A').length === handoffCountA, aClosed)

  check('B自然轮尚无媒体请求', media(await trace(), 'B').length === 0)
  const b = await mount('B', cases), started = await play('B', cases)
  const firstB = await until(async () => media(await trace(), 'B')[0], Boolean)
  check('B首次请求逐字对应本次实时原描述符', firstB.signedPathSha256 === b.descriptor.signedPathSha256
    && firstB.expiresAtEpoch === b.descriptor.expiresAtEpoch && firstB.requestAtEpoch < firstB.expiresAtEpoch && [200, 206].includes(firstB.upstreamStatus))
  const wallStart = Date.now(), monotonicStart = process.hrtime.bigint()
  while (true) {
    const s = healthy(await sample(), 'B'), elapsed = Number(process.hrtime.bigint() - monotonicStart) / 1e9
    if (s.native.paused) throw Error('自然等待中原生播放器停止推进')
    console.log(JSON.stringify({ phase: 'android-natural-wait', nativeSeconds: s.native.currentTime, elapsedSeconds: Math.round(elapsed), expiryInSeconds: Math.ceil(firstB.expiresAtEpoch - Date.now() / 1000) }))
    if (s.native.currentTime > 603 && elapsed > 600 && Date.now() / 1000 > firstB.expiresAtEpoch + 2) break
    if (elapsed > 780) throw Error('Android自然长播780秒内未达门槛')
    await sleep(10000)
  }
  const before = healthy(await sample(), 'B')
  report.naturalWait = { wallStart, wallEnd: Date.now(), monotonicElapsedSeconds: Number(process.hrtime.bigint() - monotonicStart) / 1e9,
    originalDescriptor: b.descriptor, firstRequest: firstB, initialNative: started.native, native: before.native }
  check('同一B实例原签名自然过期且未缓冲到19分钟', before.native.currentTime > 603 && report.naturalWait.monotonicElapsedSeconds > 600
    && Number.isFinite(before.native.buffered) && before.native.buffered >= before.native.currentTime && before.native.buffered < 1130
    && Date.now() / 1000 > b.descriptor.expiresAtEpoch)
  await shot('自然到期拖动前')
  const immediatelyBeforeSeek = healthy(await sample(), 'B'), beforeNetwork = await trace()
  const seekIssuedAtEpoch = Date.now() / 1000, beforeLists = lists(beforeNetwork).length, beforeBCount = media(beforeNetwork, 'B').length
  check('截图之后仍未缓冲到目标，记录真实拖动发出时间', Number.isFinite(immediatelyBeforeSeek.native.buffered)
    && immediatelyBeforeSeek.native.buffered >= immediatelyBeforeSeek.native.currentTime && immediatelyBeforeSeek.native.buffered < 1130)
  report.seekIssuedAtEpoch = seekIssuedAtEpoch; report.nativeBeforeSeek = immediatelyBeforeSeek.native; save()
  await (await component.$('slider')).trigger('change', { value: 95 })
  const restored = await until(sample, s => s?.sameContext && s.recovered && !s.native.paused && s.native.currentTime >= 1138 && s.notice === '已恢复播放', 90000)
  await sleep(3500); const later = await sample(), after = await trace()
  const old = media(after, 'B').slice(beforeBCount).find(e => e.upstreamStatus === 401 && e.code === 'MEDIA_LINK_EXPIRED'
    && e.signedPathSha256 === b.descriptor.signedPathSha256 && e.requestAtEpoch > e.expiresAtEpoch
    && e.requestAtEpoch >= seekIssuedAtEpoch && rangeStart(e.range) > 0)
  const proof = uncachedOffsetProof(beforeNetwork, rangeStart(old?.range), seekIssuedAtEpoch, old?.requestAtEpoch || Date.now() / 1000)
  const freshDescriptor = lists(after).at(-1)?.descriptors?.find(d => String(d.audioId) === String(cases.B.audioId))
  const fresh = media(after, 'B').find(e => e.upstreamStatus === 206 && rangeStart(e.range) > 0 && old && e.requestAtEpoch >= old.requestAtEpoch
    && e.expiresAtEpoch > old.expiresAtEpoch && e.signedPathSha256 !== old.signedPathSha256
    && e.signedPathSha256 === freshDescriptor?.signedPathSha256 && !e.injected)
  const freshBytesObserved = fresh && after.events.some(e => e.kind === 'androidStreamSocketHandoffs' && e.requestId === fresh.requestId && e.handoffs.some(h => h.bytes > 0))
  check('同一已播放B音流未缓存Range取得原签名真实401', old && !old.injected && old.expiresAtEpoch === b.descriptor.expiresAtEpoch && proof.passed,
    { request: old, uncached: proof, nativeBufferedBeforeSeek: immediatelyBeforeSeek.native.buffered })
  check('一次实时取链后新Range206同原生context恢复19分钟目标并推进', fresh && freshBytesObserved && lists(after).length === beforeLists + 1 && lists(after).at(-1).mode === 'live'
    && lists(after).at(-1).upstreamStatus === 200 && later.sameContext && later.alive && !later.native.paused
    && later.native.currentTime > restored.native.currentTime + 2 && later.native.currentTime >= 1138
    && Math.abs(later.displayed - later.native.currentTime) <= 2 && later.events.some(e => e.type === 'error')
    && (later.eventCounts.seeked || 0) <= 32, { freshRequest: fresh, first: restored.native, second: later.native, eventCounts: later.eventCounts })
  await shot('自然过期Range恢复目标')
  check('媒体401未清理本轮业务会话', fixtureFingerprint === fingerprint(await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)))
  report.strictRangeScenarioPassed = true
  await leaveOwned(); await shot('离页已停止')
  report.complete = true
}
main().catch(error => { report.failure = safeError(error) }).finally(async () => {
  if (mini) {
    try {
      if (verified && currentCase) {
        const owner = await mini.evaluate(() => {
          const c = getApp().globalData.__tc31AndroidOwner
          return c ? { alive: c._alive, contextNull: c._context === null } : null
        })
        if (!owner || owner.alive || !owner.contextNull) await leaveOwned()
        check('结束时本轮合成会话保持', fixtureFingerprint === fingerprint(await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)))
      }
    } catch (error) { report.finalizationFailure = safeError(error); report.complete = false }
    finally { try { await mini.disconnect(); report.sdkDisconnected = true } catch (error) { report.finalizationFailure = safeError(error); report.complete = false } }
  }
  report.finishedAt = new Date().toISOString(); save()
  console.log(JSON.stringify({ complete: report.complete, strictRangeScenarioPassed: report.strictRangeScenarioPassed,
    backgroundAccepted: false, report: path.basename(output), failure: report.failure?.message }))
  process.exitCode = report.complete ? 0 : 1
})

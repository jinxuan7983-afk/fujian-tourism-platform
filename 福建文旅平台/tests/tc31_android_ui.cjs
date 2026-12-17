// Genuine Android native stream/Range acceptance under an explicit shared budget.
// No HTTP requests, URL replay, clocks, production callbacks or real sessions are replaced.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const { atomicJson } = require('./evidence-file.cjs')
const { mediaRequests, probeAndroidStartup } = require('./tc31_android_startup.cjs')
const { createAudioMonitor, bindPlayingTrack, confirmAudioRelease } = require('./tc31_android_audio_service.cjs')
const startupProbe = process.argv.includes('--startup-probe')
const naturalProbe = process.argv.includes('--natural-expiry-probe')
const manualQr = process.argv.includes('--manual-qr')
if (naturalProbe && startupProbe) throw Error('起播对照和自然到期专项须分开执行')
function argument(name) {
  const index = process.argv.indexOf(name)
  return index < 0 ? undefined : process.argv[index + 1]
}
const readAudioSnapshot = createAudioMonitor(argument('--adb'), argument('--transport-id'))
const audioBeforePlay = new Map(), audioReleaseByCase = new Map()
const root = path.resolve(__dirname, '..'), sha = value => crypto.createHash('sha256').update(value).digest('hex')
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/resilience-active.json'), 'utf8'))
if (!/^\d{8}T\d{6}\+0800-[a-z0-9]{8}$/.test(active.runId)) throw Error('Invalid isolated run id')
const cfg = JSON.parse(fs.readFileSync(path.join(active.directory, 'runtime-private.json'), 'utf8'))
if (cfg.runId !== active.runId || cfg.projects.TC31.port !== 18098) throw Error('Isolated configuration mismatch')
const reportName = startupProbe ? 'Android起播请求对照' : naturalProbe ? 'Android长音频自然到期复测' : 'Android长音频'
const output = path.join(root, '验收记录', `M6_TC31_${reportName}_${cfg.runId}.json`)
const networkFile = path.join(cfg.privateDirectory, 'network.json')
const report = { runId: cfg.runId, at: new Date().toISOString(), complete: false,
  strictRangeScenarioPassed: false, backgroundAccepted: false, visualEvidenceComplete: false, naturalProbe,
  scope: startupProbe ? 'Physical Android startup comparison on isolated, separately signed tracks; no expiry, Range recovery or background acceptance'
    : naturalProbe ? 'Physical Android, natural expiry and release only, no A preflight. Per-response 1.5x, combined 3x, 600s signatures, isolated callback telemetry and synthetic session.'
    : 'Physical Android, explicit shared-bandwidth test: requested-offset bytes and same-context near-19-minute native progress; no precise time-to-AAC-frame attribution; original 600s signatures, synthetic fixture session only; no background or real WeChat-login acceptance',
  driverSha256: sha(fs.readFileSync(__filename)), checks: [], samples: [], screenshots: [], screenshotFailures: [] }
let mini, page, component, verified = false, owned = false, currentCase, fixtureFingerprint, configuredCases
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const fingerprint = value => sha(JSON.stringify(value) ?? 'undefined')
const sdkDeadlineCode = 'TC31_SDK_DEADLINE'
const sdkTimeout = 30000
const safeError = error => ({ type: error.name, message: String(error.message).replace(/(?:https?|wss?):\/\/\S+/g, '[private URL]'),
  ...(error.code === sdkDeadlineCode ? { code: error.code } : {}) })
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
  const end = performance.now() + milliseconds
  let remaining = milliseconds
  while (remaining > 0) {
    const value = await deadline(read(), Math.min(remaining, sdkTimeout), 'Android state read')
    remaining = end - performance.now()
    if (remaining <= 0) break
    if (accept(value)) return value
    await sleep(Math.min(250, remaining))
    remaining = end - performance.now()
  }
  throw Error('等待真实Android状态超时')
}
const mediaAll = (network, purpose) => mediaRequests(network.events, purpose)
const media = (network, purpose) => network.events.filter(e => e.kind === 'androidStreamMediaRequest' && e.case === purpose && e.method === 'GET')
const lists = network => network.events.filter(e => e.kind === 'androidStreamListResponse' && e.method === 'GET')
const rangeStart = value => { const m = /^bytes=(\d+)-\d*$/.exec(value || ''); return m ? Number(m[1]) : null }
function handoffs(network, purpose, signedHash) {
  return network.events.filter(e => e.kind === 'androidStreamSocketHandoffs' && e.case === purpose && e.signedPathSha256 === signedHash)
    .flatMap(e => e.handoffs).filter(h => Number.isFinite(h.mediaOffset) && h.bytes > 0)
}
function contentGeometry(request, total) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(request.contentRange || '')
  if (request.upstreamStatus === 206 && match) {
    const [start, end, length] = match.slice(1).map(Number)
    if ([start, end, length].every(Number.isSafeInteger) && start >= 0 && end >= start && end < length && length === total
      && request.bodyBytes === end - start + 1 && Number(request.contentLength) === request.bodyBytes) return { start, end, total }
  }
  if (request.upstreamStatus === 200 && !request.contentRange && request.bodyBytes === total && Number(request.contentLength) === total) return { start: 0, end: total - 1, total }
  return null
}
function requestEnd(network, request) {
  return network.events.find(e => e.kind === 'androidStreamResponseEnded' && e.requestId === request?.requestId)
}
function deliveredOffset(network, request, offset) {
  return network.events.filter(e => e.kind === 'androidStreamSocketHandoffs' && e.requestId === request?.requestId)
    .flatMap(e => e.handoffs).some(h => Number.isSafeInteger(h.mediaOffset) && h.bytes > 0 && h.mediaOffset <= offset && offset < h.mediaOffset + h.bytes)
}
function completeHttp(network, request, status) {
  const ended = requestEnd(network, request)
  return !!request && request.upstreamStatus === status && !request.injected && !!ended && ended.downstreamStatus === status
    && ended.completeBodyHandedToSocket === true && ended.bytesSent === request.bodyBytes
    && ended.uncertainPartialWriteMaxBytes === 0 && !ended.errorType && !ended.stopRequested
}
function firstMediaGet(network, purpose) {
  const requests = mediaAll(network, purpose).filter(request => request.method === 'GET')
  if (requests.some(request => request.startedMonotonicNs === null)) return null
  const first = requests.sort((a, b) => a.startedMonotonicNs - b.startedMonotonicNs)[0]
  return first?.kind === 'androidStreamMediaRequest' ? first : null
}
function antecedents(network, target) {
  if (!Number.isFinite(target?.monotonic)) return null
  // Metadata is logged before headers/writes. Use its server monotonic time as
  // an upper bound on target arrival. Cross-boundary writes count conservatively.
  const cutoffNs = Math.ceil(target.monotonic * 1e9) + 1000000
  return { cutoffNs, requests: mediaAll(network).filter(request => request.requestId !== target.requestId
    && (request.startedMonotonicNs === null || request.startedMonotonicNs <= cutoffNs)) }
}
function uncachedOffsetProof(network, target) {
  const offset = rangeStart(target?.range), prior = antecedents(network, target)
  const intervals = [], unknown = [], openRequests = []
  if (!prior || !Number.isSafeInteger(offset) || offset <= 0) return { passed: false, reason: 'missing target Range/server monotonic clock' }
  for (const request of prior.requests) {
    const ended = requestEnd(network, request)
    if (ended?.stopRequested || ended?.stopTruncated || request.injected || request.explicitTransportTruncation) { unknown.push(request.requestId); continue }
    if (!ended) { openRequests.push(request.requestId); continue }
    if (request.method === 'HEAD') {
      if (ended.bytesSent !== 0 || ended.uncertainPartialWriteMaxBytes !== 0 || !ended.completeBodyHandedToSocket) unknown.push(request.requestId)
      continue
    }
    if (request.method !== 'GET') { unknown.push(request.requestId); continue }
    if (![200, 206].includes(request.upstreamStatus)) {
      // Only an intact, known JSON expiry body can be excluded as non-media.
      if (!(request.upstreamStatus === 401 && request.code === 'MEDIA_LINK_EXPIRED'
        && /application\/json/i.test(request.contentType || '') && completeHttp(network, request, 401))) unknown.push(request.requestId)
      continue
    }
    const geometry = contentGeometry(request, network.media.bytes)
    const rows = network.events.filter(e => e.kind === 'androidStreamSocketHandoffs' && e.requestId === request.requestId).flatMap(e => e.handoffs)
    if (!geometry || ended.downstreamStatus !== request.upstreamStatus || !Number.isSafeInteger(ended.uncertainPartialWriteMaxBytes)
      || ended.uncertainPartialWriteMaxBytes < 0 || ended.uncertainPartialWriteMaxBytes > network.androidBandwidth.burstBoundBytes) { unknown.push(request.requestId); continue }
    let successful = 0
    for (const h of rows) {
      if (![h.mediaOffset, h.bodyOffset, h.bytes, h.writeStartedMonotonicNs, h.handedMonotonicNs].every(Number.isSafeInteger)
        || h.bytes <= 0 || h.bytes > network.androidBandwidth.burstBoundBytes || h.mediaOffset !== geometry.start + h.bodyOffset
        || h.bodyOffset < 0 || h.bodyOffset + h.bytes > request.bodyBytes || h.writeStartedMonotonicNs > h.handedMonotonicNs) { unknown.push(request.requestId); continue }
      successful += h.bytes
      // All assets share the exact encoded body. Include A/B/C writes, including
      // newly appeared requests between the drag snapshot and target request.
      if (h.writeStartedMonotonicNs <= prior.cutoffNs) intervals.push([h.mediaOffset, h.mediaOffset + h.bytes])
    }
    if (successful !== ended.bytesSent) unknown.push(request.requestId)
    // The failed write has no start timestamp. Its whole possible partial chunk
    // is counted even if the eventual error was observed after the target.
    if (ended.uncertainPartialWriteMaxBytes) intervals.push([geometry.start + ended.bytesSent,
      Math.min(geometry.end + 1, geometry.start + ended.bytesSent + ended.uncertainPartialWriteMaxBytes)])
  }
  const overlap = intervals.filter(([start, end]) => offset >= start && offset < end)
  return { passed: prior.requests.length > 0 && !unknown.length && !openRequests.length && !overlap.length,
    requestedOffset: offset, targetRequestId: target.requestId, cutoffMonotonicNs: prior.cutoffNs,
    recordedIntervals: intervals.length, overlappingIntervals: overlap, unknownGeometryOrResponse: [...new Set(unknown)], openRequests,
    method: 'all same-encoded ABC request ids from ingress/response/terminal; server-metadata monotonic upper bound; cross-cutoff writes and every uncertain partial write counted; requires terminal records' }
}
async function drainedEvidence(target, milliseconds = 45000) {
  return until(trace, network => {
    const prior = antecedents(network, target)
    return !!prior && prior.requests.every(request => requestEnd(network, request))
  }, milliseconds)
}
function mediaDrainState(network) {
  const requests = mediaAll(network)
  const ends = new Map(), bytes = new Map()
  let batches = 0
  for (const event of network.events) {
    if (event.kind === 'androidStreamResponseEnded') ends.set(event.requestId, event)
    if (event.kind === 'androidStreamSocketHandoffs') {
      batches++
      bytes.set(event.requestId, event.bodyBytesHandedToSocket)
    }
  }
  const rows = requests.map(r => {
    const end = ends.get(r.requestId)
    const clientClosed = ['ConnectionAbortedError', 'ConnectionResetError', 'BrokenPipeError'].includes(end?.errorType)
    const clean = !!end && !end.stopRequested && !end.stopTruncated && !r.injected && !r.explicitTransportTruncation
      && Number.isInteger(r.upstreamStatus) && end.downstreamStatus === r.upstreamStatus
      && (clientClosed || (!end.errorType && end.completeBodyHandedToSocket === true))
    return { requestId: r.requestId, case: r.case, method: r.method, clientHint: r.clientHint,
      status: r.upstreamStatus, rangeStart: rangeStart(r.range), sent: end?.bytesSent ?? bytes.get(r.requestId) ?? 0,
      terminal: !!end, clean, error: end?.errorType, serviceStopped: !!(end?.stopRequested || end?.stopTruncated) }
  })
  return { rows, batches, passed: rows.length > 0 && rows.every(r => r.clean) }
}
function quietDrain(before, after) {
  return before.passed && after.passed && before.batches === after.batches
    && JSON.stringify(before.rows) === JSON.stringify(after.rows)
}
// One 45s budget measured from leave, including the time acquiring release
// evidence. Check every stream, including full GETs opened after re-signing.
async function verifyReleaseDrain(started, initial) {
  const limitMs = 45000
  let snapshot = initial, network
  try {
    network = await until(trace, n => {
      snapshot = mediaDrainState(n)
      return snapshot.rows.length > 0 && snapshot.rows.every(r => r.terminal)
    }, limitMs - (performance.now() - started))
  } finally {
    report.httpDrain = { limitMs, observedMs: Math.ceil(performance.now() - started), initial, final: snapshot,
      passed: false }
    save()
  }
  check('离页45秒内全部音频请求正常结束且未靠停服截断', snapshot.passed && report.httpDrain.observedMs <= limitMs, snapshot)
  await sleep(2500)
  network = await trace()
  const later = mediaDrainState(network)
  report.httpDrain.passed = quietDrain(snapshot, later)
  check('排空后2.5秒没有新增媒体请求或发送', report.httpDrain.passed, later)
  return network
}
function bandwidthMatches(profile, bytes, id, probe) {
  if (!profile || profile.burstBoundBytes !== 8192 || profile.signaturesModified !== false
    || profile.nativeCallbacksModified !== false || profile.explicitTransportTruncation !== false) return false
  if (!probe) return profile.mode === 'fixed_per_run_shared_token_bucket' && profile.phase === 'ANDROID_SHARED_FIXED_' + id
    && profile.rateBytesPerSecond === Math.ceil(bytes / 1200 * 1.2)
  const rate = Math.ceil(bytes / 1200 * 1.5)
  return profile.mode === 'fixed_per_response_with_shared_ceiling' && profile.phase === 'ANDROID_RESPONSE_CAPPED_' + id
    && profile.rateBytesPerSecond === 2 * rate && profile.responseRateBytesPerSecond === rate
    && /^[a-f0-9]{64}$/.test(profile.appTelemetryComponentSha256 || '')
}
// A/B share encoded bytes. Seek A beyond B so forward read-ahead on A's
// tail is less likely to cover B's target. Actual byte receipts decide this.
const seekPercent = { A: 98, B: 95 }
function boundedTarget(s, purpose, target) {
  return s && s.case === purpose && s.sameContext && s.alive && String(s.currentId) === String(configuredCases[purpose].audioId)
    && s.native.paused === false && Number.isFinite(s.native.currentTime) && s.native.currentTime >= target - 2 && s.native.currentTime <= target + 10
}
async function deadline(promise, milliseconds, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(Error(label + ' deadline; original operation is not restarted'), { code: sdkDeadlineCode })), milliseconds)
  })
  try { return await Promise.race([promise, timeout]) }
  finally { clearTimeout(timer) }
}
const sdk = (operation, label) => deadline(operation, sdkTimeout, label)
function naturalCadence(start, previous, current) {
  const sampledSeconds = (current.at - start.at) / 1000
  const sampleInterval = (current.at - previous.at) / 1000
  const audioInterval = current.native.currentTime - previous.native.currentTime
  const driftSeconds = current.native.currentTime - start.native.currentTime - sampledSeconds
  const eventChanged = ['pause', 'seeking', 'seeked', 'stop', 'ended', 'error'].some(
    key => (current.eventCounts[key] || 0) !== (start.eventCounts[key] || 0))
  return { sampledSeconds, sampleInterval, audioInterval, driftSeconds,
    accepted: !current.native.paused && sampleInterval > 0 && Math.abs(driftSeconds) <= 5
      && audioInterval <= sampleInterval + 2 && audioInterval >= Math.max(0, sampleInterval * .65 - 2)
      && !eventChanged }
}
// Only repeat a read-only snapshot when the SDK reports a transient timeout.
// Keep the original 30s deadline, device timestamps and event counters. A
// disconnect or an outstanding action must never trigger another play/seek.
async function readAudioSample(read, onRetry) {
  const started = performance.now()
  try {
    return await sdk(read(), 'native audio sample')
  } catch (error) {
    const remaining = sdkTimeout - (performance.now() - started)
    if (error?.message !== 'timeout waiting for automator response' || error.code === sdkDeadlineCode || remaining <= 0) throw error
    onRetry()
    return deadline(read(), remaining, 'native audio resample')
  }
}
async function sample() {
  const value = await readAudioSample(() => mini.evaluate(() => {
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
  }), () => {
    report.readTimeouts = (report.readTimeouts || 0) + 1
    save()
  })
  if (value) { report.samples.push(value); save() }
  return value
}
function healthy(sampled, purpose) {
  if (!sampled || sampled.case !== purpose || !sampled.sameContext || !sampled.alive || String(sampled.currentId) !== String(configuredCases[purpose].audioId)
    || sampled.recovered || sampled.recovering || (sampled.eventCounts.error || 0) > 0 || (sampled.eventCounts.stop || 0) > 0
    || (sampled.eventCounts.ended || 0) > 0 || !Number.isFinite(sampled.native.currentTime) || sampled.native.currentTime < 0 || sampled.native.currentTime > 1200) throw Error(purpose + '原始播放实例/正常播放条件变化')
  return sampled
}
async function observe(purpose, audioId) {
  await until(() => mini.evaluate(id => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')
    return !!c?._context && String(c.data.currentId) === id
  }, String(audioId)), Boolean)
  check((naturalProbe ? '记录隔离副本已有回调 ' : '只附加被动原生观察器 ') + purpose, await sdk(mini.evaluate(({ purpose, audioId, runId, cloneTelemetry }) => {
    const g = getApp().globalData, c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio'), x = c._context
    const o = g.__tc31AndroidOwnership
    if (!x || String(c.data.currentId) !== audioId || g.verificationRunId !== runId || !o || o.runId !== runId || o.case !== purpose || o.owner !== c) return false
    o.context = x; o.observerBound = true
    const m = { runId, ownership: o, component: c, context: x, case: purpose, events: [], eventCounts: {}, lastTime: 0 }
    getApp().globalData.__tc31Android = m
    if (cloneTelemetry) return true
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
  }, { purpose, audioId: String(audioId), runId: cfg.runId, cloneTelemetry: naturalProbe }), 'attach native audio observer'))
  currentCase = purpose
}
async function shot(label) {
  const filename = `M6_TC31_Android_${label}_${cfg.runId}.png`
  const temporary = path.join(cfg.privateDirectory, crypto.randomUUID() + '.png')
  try {
    await deadline(mini.screenshot({ path: temporary }), 15000, 'capture ' + label)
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
  audioBeforePlay.delete(purpose)
  audioReleaseByCase.delete(purpose)
  const before = lists(await trace()).length
  page = await sdk(mini.reLaunch('/pages/verification-audio/index'), 'open isolated audio page')
  component = await until(() => page.$('#tc31-audio'), Boolean)
  check('登记本次挂载组件所有权 ' + purpose, await sdk(mini.evaluate(({ purpose, runId }) => {
    const g = getApp().globalData, c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')
    if (!c || g.verificationRunId !== runId) return false
    g.__tc31AndroidCleanup = null; g.__tc31Android = null; g.__tc31AndroidOwner = c
    g.__tc31AndroidOwnership = { runId, case: purpose, owner: c, context: null, observerBound: false }
    return true
  }, { purpose, runId: cfg.runId }), 'register mounted audio component'))
  currentCase = purpose
  const data = await until(() => component.data(), d => !d.loading && d.audios?.length === 3)
  check('新挂载读取当轮三条真实20分钟音轨 ' + purpose, data.audios.every(a => a.durationSeconds === 1200)
    && data.audios.map(a => String(a.id)).join(',') === ['A', 'B', 'C'].map(k => String(cases[k].audioId)).join(','))
  const response = await until(async () => lists(await trace())[before], r => r?.upstreamStatus === 200 && r.mode === 'live' && r.descriptors?.length === 3)
  await until(trace, n => completeHttp(n, response, 200))
  check('列表真实完整交付且未注入 ' + purpose, completeHttp(await trace(), response, 200))
  const descriptor = response.descriptors.find(d => String(d.audioId) === String(cases[purpose].audioId))
  check('实时原始描述符600秒且来源明确 ' + purpose, descriptor && descriptor.expiresAtEpoch - response.requestAtEpoch >= 598
    && descriptor.expiresAtEpoch - response.requestAtEpoch <= 602 && !response.injected)
  return { response, descriptor }
}
async function play(purpose, cases) {
  const controls = await sdk(component.$$('.audio-head'), 'find audio play controls')
  if (readAudioSnapshot) audioBeforePlay.set(purpose, await readAudioSnapshot().catch(() => null))
  await sdk(controls[['A', 'B', 'C'].indexOf(purpose)].tap(), 'play audio ' + purpose)
  await observe(purpose, cases[purpose].audioId)
  return until(sample, s => healthy(s, purpose).native.currentTime > 2 && s.native.paused === false)
}
async function seek(slider, purpose) {
  const issuedAt = Date.now() / 1000
  if (purpose === 'B') report.seekIssuedAtEpoch = issuedAt
  await sdk(slider.trigger('change', { value: seekPercent[purpose] }), 'seek audio ' + purpose)
  return issuedAt
}
function cleanupOwnership(snapshot, ownership, observer, currentOwner, runId, purpose, allowUnobserved = false) {
  if (!snapshot || !ownership || !currentOwner || ownership.runId !== runId || ownership.case !== purpose
    || ownership.owner !== currentOwner || snapshot.runId !== runId || snapshot.case !== purpose
    || snapshot.ownership !== ownership || snapshot.owner !== currentOwner || snapshot.context !== ownership.context) return false
  if (ownership.observerBound) return !!observer && !!snapshot.context && snapshot.observer === observer
    && observer.ownership === ownership && observer.runId === runId && observer.case === purpose
    && observer.component === currentOwner && observer.context === snapshot.context && !snapshot.unobservedFailureCleanup
  return allowUnobserved && snapshot.unobservedFailureCleanup === true && snapshot.observer === null
}
// Serialize the exact tested pure guard into the app evaluation realm; this
// registers no product callbacks and reads only this driver's retained refs.
const readCleanupState = new Function('input', `
  const g = getApp().globalData, m = g.__tc31AndroidCleanup;
  const valid = (${cleanupOwnership.toString()})(m, g.__tc31AndroidOwnership, g.__tc31Android,
    g.__tc31AndroidOwner, input.runId, input.purpose, input.failureCleanup);
  if (!valid || g.verificationRunId !== input.runId) return { matching: false, reason: 'No cleanup snapshot for this run/case/owner/context' };
  let paused = null, currentTime = null, nativeReadable = !m.context;
  try { if (m.context) { paused = m.context.paused; currentTime = m.context.currentTime; nativeReadable = true; } } catch (_) {}
  return { matching: true, runId: m.runId, case: m.case, at: Date.now(), alive: m.owner._alive,
    contextNull: m.owner._context === null, hadContext: !!m.context, paused, currentTime, nativeReadable,
    stops: m.stops, unobservedFailureCleanup: m.unobservedFailureCleanup };
`)
function cleanupEvidence(sample, systemRelease) {
  const detached = sample.matching && sample.alive === false && sample.contextNull === true
  const callbackRelease = sample.nativeReadable && sample.paused === true && sample.currentTime === 0 && sample.stops > 0
  return { detached: Boolean(detached), accepted: Boolean(detached && !sample.unobservedFailureCleanup
    && sample.hadContext && (callbackRelease || systemRelease)), callbackRelease: Boolean(callbackRelease), systemRelease }
}
async function leaveOwned({ failureCleanup = false } = {}) {
  const args = { runId: cfg.runId, purpose: currentCase, failureCleanup, cloneTelemetry: naturalProbe }
  const read = () => mini.evaluate(readCleanupState, args)
  let playingTrack, ctxDrain
  const current = await sdk(mini.currentPage(), 'get cleanup page')
  if (current.path === 'pages/index/index') {
    const stored = await sdk(read(), 'read cleanup snapshot')
    if (!stored.matching) {
      if (failureCleanup) { report.failureCleanup = { alreadyHome: true, acceptanceEvidence: false, ...stored }; save(); return false }
      check('已在首页仍须本轮同case同实例的离页快照', false, stored)
    }
  } else {
    const captured = current.path === 'pages/verification-audio/index' && await sdk(mini.evaluate(input => {
      const g = getApp().globalData, owner = g.__tc31AndroidOwner, o = g.__tc31AndroidOwnership, observer = g.__tc31Android
      if (g.verificationRunId !== input.runId || !owner || !o || o.owner !== owner || o.runId !== input.runId || o.case !== input.purpose
        || owner !== getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')) return false
      if (o.observerBound) {
        if (!observer || observer.ownership !== o || observer.runId !== input.runId || observer.case !== input.purpose
          || observer.component !== owner || !observer.context || observer.context !== o.context || owner._context !== observer.context) return false
      } else {
        if (!input.failureCleanup) return false
        // Failure before observer attachment: stop only our mounted component.
        // This operational cleanup is explicitly not acceptance evidence.
        o.context = owner._context || null
      }
      const m = { runId: input.runId, case: input.purpose, ownership: o, owner, context: o.context,
        observer: o.observerBound ? observer : null, unobservedFailureCleanup: !o.observerBound, stops: 0 }
      g.__tc31AndroidCleanup = m
      if (m.context && !input.cloneTelemetry) m.context.onStop(() => { m.stops += 1 })
      return true
    }, args), 'capture cleanup ownership')
    if (!captured && failureCleanup) { report.failureCleanup = { acceptanceEvidence: false, reason: 'Current page/owner/context did not match; no blind navigation performed' }; save(); return false }
    check('收尾登记仍为本轮同case拥有的组件与context', captured)
    const leave = await sdk(current.$('#leave-audio'), 'find audio exit control')
    if (!failureCleanup && readAudioSnapshot && audioBeforePlay.get(currentCase)) {
      playingTrack = bindPlayingTrack(audioBeforePlay.get(currentCase), await readAudioSnapshot().catch(() => null))
    }
    if (!failureCleanup && currentCase === 'B') {
      const initial = mediaDrainState(await trace())
      ctxDrain = { initial, started: performance.now() }
    }
    await sdk(leave.tap(), 'leave audio page')
    await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
  }
  await until(read, s => cleanupEvidence(s).detached)
  await sleep(1500)
  const later = await sdk(read(), 'verify final cleanup snapshot')
  if (failureCleanup) {
    const detached = cleanupEvidence(later).detached
    report.failureCleanup = { acceptanceEvidence: false, componentDetached: detached, state: later }
    save()
    return detached
  }
  let systemRelease = audioReleaseByCase.get(currentCase)
  if (!systemRelease && playingTrack && !cleanupEvidence(later).accepted) {
    systemRelease = await until(async () => confirmAudioRelease(playingTrack, await readAudioSnapshot()), Boolean, 15000)
      .catch(() => null)
    if (systemRelease) audioReleaseByCase.set(currentCase, systemRelease)
  }
  const evidence = cleanupEvidence(later, systemRelease ?? null)
  report.cleanupSamples = report.cleanupSamples || []; report.cleanupSamples.push({ ...later, ...evidence })
  check('同case同context真实离页停止并释放引用 ' + currentCase, evidence.accepted, { ...later, ...evidence })
  return ctxDrain || true
}
async function main() {
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' }); owned = true
  const n0 = await trace(), cases = n0.longCases; configuredCases = cases
  check('读取前明确隔离会话键与非空合成凭据', cfg.projects.TC31.storageKey === `tourism-demo-session-${cfg.runId}-TC31`
    && typeof cfg.fixture?.sessions?.[0]?.token === 'string' && cfg.fixture.sessions[0].token.length > 0)
  check('独立Android带宽场景与启动参数匹配', n0.runId === cfg.runId
    && bandwidthMatches(n0.androidBandwidth, n0.media.bytes, cfg.runId, naturalProbe)
    && ['A', 'B', 'C'].every(k => cases[k]?.durationSeconds === 1200 && cases[k].fileBytes === n0.media.bytes))
  console.log(JSON.stringify({ phase: 'connecting-official-sdk', runId: cfg.runId, at: new Date().toISOString() }))
  mini = await sdk(automator.connect({ wsEndpoint: 'ws://127.0.0.1:19449' }), 'connect official SDK')
  const waitingSince = new Date().toISOString()
  let connectionPhase = 'checking-device-platform', info
  const heartbeat = setInterval(() => console.log(JSON.stringify({ phase: connectionPhase, runId: cfg.runId,
    waitingSince, at: new Date().toISOString() })), 15000)
  try {
    info = await sdk(mini.systemInfo(), 'systemInfo')
    if (String(info.platform).toLowerCase() !== 'android') {
      connectionPhase = 'waiting-physical-android'
      console.log(JSON.stringify({ phase: connectionPhase, runId: cfg.runId, waitingSince, at: new Date().toISOString() }))
      if (manualQr) {
        await until(() => mini.systemInfo().catch(() => null), system => system?.platform === 'android', 330000)
      } else try { await deadline(mini.remote(true), 120000, 'remote Android connection') }
      catch (error) {
        // The SDK can time out while the original invitation is still open.
        // Wait on that connection before deciding the invitation failed.
        if (error.message !== 'timeout waiting for automator response') throw error
        await until(() => mini.systemInfo().catch(() => null), system => system?.platform === 'android', 75000)
      }
      connectionPhase = 'checking-connected-device-platform'
      info = await sdk(mini.systemInfo(), 'systemInfo')
    }
  } finally { clearInterval(heartbeat) }
  const actual = await until(() => mini.evaluate(() => {
    const data = getApp()?.globalData
    return data ? { apiBase: data.apiBase, runId: data.verificationRunId } : null
  }), value => value?.runId === cfg.runId && value.apiBase === 'http://127.0.0.1:18098/api/v1')
  check('实际Android平台API和编译运行号三门槛', String(info.platform).toLowerCase() === 'android'
    && actual.apiBase === 'http://127.0.0.1:18098/api/v1' && actual.runId === cfg.runId)
  verified = true
  if (naturalProbe) {
    report.keepScreenRequested = true
    const kept = await sdk(mini.callWxMethod('setKeepScreenOn', { keepScreenOn: true }), 'enable temporary keep-awake')
    check('本轮临时保持小程序亮屏', !kept?.errMsg || kept.errMsg === 'setKeepScreenOn:ok')
  }
  report.device = Object.fromEntries(['platform', 'brand', 'model', 'system', 'version', 'SDKVersion'].map(k => [k, info[k]]))
  report.bandwidth = n0.androidBandwidth; save()
  const gate = await sdk(mini.reLaunch('/pages/demo/index'), 'open fixture identity page')
  const chooseFixture = await sdk(gate.$('button[data-index="0"]'), 'find fixture identity control')
  await sdk(chooseFixture.tap(), 'select isolated fixture identity')
  await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
  const fixture = await sdk(mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey), 'read isolated fixture session')
  check('仅本轮合成会话，没有冒充真实微信登录', fixture?.token === cfg.fixture.sessions[0].token)
  fixtureFingerprint = fingerprint(fixture)

  check('A与B之前无任何媒体请求，包括HEAD', mediaAll(await trace(), 'A').length === 0 && mediaAll(await trace(), 'B').length === 0)
  if (startupProbe) {
    report.startupCases = []
    await probeAndroidStartup({ mini, cases, runId: cfg.runId, trace, until, sdk, sleep, check,
      async mountTrack(purpose) {
        const track = await mount(purpose, cases)
        currentCase = null // The probe owns teardown and its request receipts.
        return { page, component, descriptor: track.descriptor }
      },
      record(result) { report.startupCases.push(result); save() }
    })
    check('结束时本轮合成会话保持', fixtureFingerprint === fingerprint(await sdk(mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey), 'read isolated session at cleanup')))
    report.complete = true
    return
  }
  if (naturalProbe) {
    check('专项起播前无任何媒体请求', mediaAll(await trace()).length === 0)
  } else {
    await validRangePreflight(cases)
  }
  await naturalExpiry(cases)
}
async function validRangePreflight(cases) {
  const a = await mount('A', cases), initialA = await play('A', cases), aPlayWall = Date.now()
  const aTarget = Math.round(cases.A.durationSeconds * seekPercent.A / 100)
  await sleep(25000); const laterA = healthy(await sample(), 'A'), aNetwork = await trace()
  const aRequest = firstMediaGet(aNetwork, 'A'), aWallSeconds = (Date.now() - aPlayWall) / 1000
  const recordedABytes = aNetwork.events.filter(e => e.kind === 'androidStreamSocketHandoffs' && e.case === 'A').flatMap(e => e.handoffs).reduce((sum, h) => sum + h.bytes, 0)
  const aUnrecordedAllowance = Math.ceil(aNetwork.androidBandwidth.rateBytesPerSecond * 3) + aNetwork.androidBandwidth.burstBoundBytes
  check('限速前置自然连续推进且整文件尚未完整传输', Math.abs(laterA.native.currentTime - initialA.native.currentTime - aWallSeconds) <= 4
    && !laterA.native.paused && (laterA.eventCounts.pause || 0) === (initialA.eventCounts.pause || 0)
    && (laterA.eventCounts.seeking || 0) === (initialA.eventCounts.seeking || 0)
    && Number.isFinite(laterA.native.buffered) && laterA.native.buffered >= laterA.native.currentTime && laterA.native.buffered < 1070
    && aRequest?.signedPathSha256 === a.descriptor.signedPathSha256 && aRequest.requestAtEpoch < aRequest.expiresAtEpoch
    && recordedABytes + aUnrecordedAllowance < cases.A.fileBytes,
    { first: initialA.native, second: laterA.native, recordedABytes, aUnrecordedAllowance, aWallSeconds })
  const aSlider = await sdk(component.$('slider'), 'find audio slider A')
  const aSeekIssuedAtEpoch = await seek(aSlider, 'A')
  const aFar = await until(sample, s => healthy(s, 'A') && boundedTarget(s, 'A', aTarget))
  const aFarWall = Date.now()
  await sleep(3500); const aFarLater = healthy(await sample(), 'A'), afterA = await trace()
  const farA = media(afterA, 'A').find(e => e.requestAtEpoch >= aSeekIssuedAtEpoch && e.upstreamStatus === 206
    && e.signedPathSha256 === a.descriptor.signedPathSha256 && e.requestAtEpoch < e.expiresAtEpoch
    && rangeStart(e.range) > 0 && contentGeometry(e, cases.A.fileBytes)?.start === rangeStart(e.range)
    && deliveredOffset(afterA, e, rangeStart(e.range)))
  check('有效期拖动原生206实际交付请求偏移并在目标附近推进', farA && aFarLater.native.currentTime > aFar.native.currentTime + 2
    && aFarLater.native.currentTime <= aFar.native.currentTime + (Date.now() - aFarWall) / 1000 + 2
    && boundedTarget(aFarLater, 'A', aTarget) && Math.abs(aFarLater.displayed - aFarLater.native.currentTime) <= 2,
    { request: farA, aSeekIssuedAtEpoch, first: aFar.native, second: aFarLater.native })
  await shot('有效期内Range拖动'); await leaveOwned()
  const aDrained = await drainedEvidence(farA), aProof = uncachedOffsetProof(aDrained, farA)
  check('排空后ABC完整证据确认A目标偏移之前未交付', aProof.passed, aProof)
  await until(trace, n => mediaAll(n, 'A').every(request => requestEnd(n, request)), 45000)
  const quietA = await trace(), aIds = mediaAll(quietA, 'A').map(e => e.requestId).sort()
  const handoffCountA = quietA.events.filter(e => e.kind === 'androidStreamSocketHandoffs' && e.case === 'A').length
  await sleep(2500)
  const afterQuiet = await trace(), closedA = mediaAll(afterQuiet, 'A').map(request => requestEnd(afterQuiet, request))
  check('A全部媒体请求已有终态且观察2.5秒不再传输', JSON.stringify(mediaAll(afterQuiet, 'A').map(e => e.requestId).sort()) === JSON.stringify(aIds)
    && closedA.every(e => e && !e.stopRequested && !e.stopTruncated)
    && requestEnd(afterQuiet, farA)?.downstreamStatus === 206 && deliveredOffset(afterQuiet, farA, rangeStart(farA.range))
    && afterQuiet.events.filter(e => e.kind === 'androidStreamSocketHandoffs' && e.case === 'A').length === handoffCountA, closedA)
  report.streamingPreflightPassed = true
}
async function naturalExpiry(cases) {
  check('B自然轮尚无媒体请求，包括HEAD', mediaAll(await trace(), 'B').length === 0)
  const b = await mount('B', cases), started = await play('B', cases)
  if (naturalProbe) await shot('正常播放')
  const bTarget = Math.round(cases.B.durationSeconds * seekPercent.B / 100)
  const firstB = await until(async () => firstMediaGet(await trace(), 'B'), Boolean)
  check('B首次请求逐字对应本次实时原描述符', firstB.signedPathSha256 === b.descriptor.signedPathSha256
    && firstB.expiresAtEpoch === b.descriptor.expiresAtEpoch && firstB.requestAtEpoch < firstB.expiresAtEpoch && [200, 206].includes(firstB.upstreamStatus)
    && contentGeometry(firstB, cases.B.fileBytes) !== null)
  await until(trace, n => n.events.some(e => e.kind === 'androidStreamSocketHandoffs' && e.requestId === firstB.requestId && e.handoffs.some(h => h.bytes > 0)))
  const wallStart = Date.now(), monotonicStart = process.hrtime.bigint()
  const naturalElapsed = () => Number(process.hrtime.bigint() - monotonicStart) / 1e9
  let previous = started
  while (true) {
    const remaining = (780 - naturalElapsed()) * 1000
    if (remaining <= 0) throw Error('Android自然长播780秒内未达门槛')
    const s = healthy(await deadline(sample(), remaining, 'natural Android audio sample'), 'B'), elapsed = naturalElapsed()
    // Measure playback where the SDK reads it. Network and evidence-write delays
    // still count toward the overall host timeout, but cannot look like pauses.
    const cadence = naturalCadence(started, previous, s)
    if (!cadence.accepted) {
      report.naturalClockFailure = { ...cadence, hostSeconds: elapsed }
      throw Error('自然等待中的进度不连续或发生未授权跳转/暂停')
    }
    previous = s
    console.log(JSON.stringify({ phase: 'android-natural-wait', nativeSeconds: s.native.currentTime,
      elapsedSeconds: Math.round(elapsed), deviceSampledSeconds: Math.round(cadence.sampledSeconds),
      expiryInSeconds: Math.ceil(firstB.expiresAtEpoch - Date.now() / 1000) }))
    if (elapsed > 780) throw Error('Android自然长播780秒内未达门槛')
    if (s.native.currentTime > 603 && cadence.sampledSeconds > 600 && elapsed > 600
      && Date.now() / 1000 > firstB.expiresAtEpoch + 2) break
    await sleep(Math.min(10000, (780 - elapsed) * 1000))
  }
  const before = healthy(await sample(), 'B')
  report.naturalWait = { wallStart, wallEnd: Date.now(), monotonicElapsedSeconds: naturalElapsed(),
    deviceElapsedSeconds: (before.at - started.at) / 1000,
    originalDescriptor: b.descriptor, firstRequest: firstB, initialNative: started.native, native: before.native }
  check('同一B实例原签名自然过期且未缓冲到19分钟', before.native.currentTime > 603 && report.naturalWait.monotonicElapsedSeconds > 600
    && Number.isFinite(before.native.buffered) && before.native.buffered >= before.native.currentTime && before.native.buffered < 1130
    && Date.now() / 1000 > b.descriptor.expiresAtEpoch)
  await shot('自然到期拖动前')
  const bSlider = await sdk(component.$('slider'), 'find audio slider B')
  const immediatelyBeforeSeek = healthy(await sample(), 'B'), beforeNetwork = await trace()
  const beforeLists = lists(beforeNetwork).length, beforeBIds = new Set(mediaAll(beforeNetwork, 'B').map(request => request.requestId))
  check('截图之后仍未缓冲到目标，记录真实拖动发出时间', Number.isFinite(immediatelyBeforeSeek.native.buffered)
    && immediatelyBeforeSeek.native.buffered >= immediatelyBeforeSeek.native.currentTime && immediatelyBeforeSeek.native.buffered < 1130)
  report.nativeBeforeSeek = immediatelyBeforeSeek.native
  const seekIssuedAtEpoch = await seek(bSlider, 'B')
  const restored = await until(sample, s => boundedTarget(s, 'B', bTarget) && s.recovered && s.notice === '已恢复播放', 90000)
  const restoredAt = Date.now()
  await sleep(3500); const later = await sample(), after = await trace()
  const old = media(after, 'B').find(e => !beforeBIds.has(e.requestId) && e.upstreamStatus === 401 && e.code === 'MEDIA_LINK_EXPIRED'
    && e.signedPathSha256 === b.descriptor.signedPathSha256 && e.requestAtEpoch > e.expiresAtEpoch
    && e.requestAtEpoch >= seekIssuedAtEpoch && rangeStart(e.range) > 0)
  const freshList = lists(after).at(-1)
  const freshDescriptor = freshList?.descriptors?.find(d => String(d.audioId) === String(cases.B.audioId))
  const fresh = media(after, 'B').find(e => e.upstreamStatus === 206 && rangeStart(e.range) > 0 && old && freshList
    && old.requestAtEpoch < freshList.requestAtEpoch && freshList.requestAtEpoch < e.requestAtEpoch
    && old.monotonic < freshList.monotonic && freshList.monotonic < e.monotonic
    && contentGeometry(e, cases.B.fileBytes)?.start === rangeStart(e.range)
    && contentGeometry(e, cases.B.fileBytes)?.start <= rangeStart(old.range) && contentGeometry(e, cases.B.fileBytes)?.end >= rangeStart(old.range)
    && e.expiresAtEpoch > old.expiresAtEpoch && e.signedPathSha256 !== old.signedPathSha256
    && e.signedPathSha256 === freshDescriptor?.signedPathSha256 && !e.injected)
  const freshBytesObserved = fresh && deliveredOffset(after, fresh, rangeStart(old?.range))
  check('同一已播放B音流未缓存Range取得原签名真实401', old && !old.injected && old.expiresAtEpoch === b.descriptor.expiresAtEpoch && completeHttp(after, old, 401),
    { request: old, completedResponse: requestEnd(after, old), nativeBufferedBeforeSeek: immediatelyBeforeSeek.native.buffered })
  check('一次实时取链后新Range206同原生context恢复19分钟目标并推进', fresh && freshBytesObserved && completeHttp(after, freshList, 200) && freshList.mode === 'live' && !freshList.injected && lists(after).length === beforeLists + 1 && lists(after).at(-1).mode === 'live'
    && lists(after).at(-1).upstreamStatus === 200 && later.sameContext && later.alive && !later.native.paused
    && later.native.currentTime > restored.native.currentTime + 2 && boundedTarget(later, 'B', bTarget) && later.native.currentTime <= restored.native.currentTime + (Date.now() - restoredAt) / 1000 + 2
    && Math.abs(later.displayed - later.native.currentTime) <= 2 && later.events.some(e => e.type === 'error')
    && (later.eventCounts.seeked || 0) <= 32, { freshRequest: fresh, first: restored.native, second: later.native, eventCounts: later.eventCounts })
  await shot('自然过期Range恢复目标')
  check('媒体401未清理本轮业务会话', fixtureFingerprint === fingerprint(await sdk(mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey), 'read isolated session after recovery')))
  const drain = await leaveOwned()
  check('本轮B离页计时证据完整', Number.isFinite(drain.started) && !!drain.initial)
  const bDrained = await verifyReleaseDrain(drain.started, drain.initial)
  const finalBProof = uncachedOffsetProof(bDrained, old)
  check('离页排空后全ABC前序写入仍未覆盖B目标偏移', finalBProof.passed, finalBProof)
  check('B原始首次GET确已下发音频字节', requestEnd(bDrained, firstB)?.downstreamStatus === firstB.upstreamStatus
    && bDrained.events.some(e => e.kind === 'androidStreamSocketHandoffs' && e.requestId === firstB.requestId && e.handoffs.some(h => h.bytes > 0)))
  check('恢复206终态确认目标字节实际交付', requestEnd(bDrained, fresh)?.downstreamStatus === 206
    && deliveredOffset(bDrained, fresh, rangeStart(old.range)))
  report.strictRangeScenarioPassed = !naturalProbe && report.streamingPreflightPassed === true
  await shot('离页已停止')
  report.complete = true
}
main().catch(error => { report.failure = safeError(error) }).finally(async () => {
  if (mini) {
    try {
      if (verified && currentCase) {
        if (report.failure?.code === sdkDeadlineCode) {
          report.failureCleanup = { acceptanceEvidence: false, reason: 'SDK operation timed out with unknown result; no further page commands issued' }
        } else {
          const cleaned = await leaveOwned({ failureCleanup: !!report.failure })
          if (!cleaned) { report.complete = false; report.strictRangeScenarioPassed = false }
          check('结束时本轮合成会话保持', fixtureFingerprint === fingerprint(await sdk(mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey), 'read isolated session at cleanup')))
        }
      }
    } catch (error) { report.finalizationFailure = safeError(error); report.complete = false; report.strictRangeScenarioPassed = false }
    finally {
      if (verified && report.keepScreenRequested) {
        try {
          const released = await sdk(mini.callWxMethod('setKeepScreenOn', { keepScreenOn: false }), 'release temporary keep-awake')
          if (released?.errMsg && released.errMsg !== 'setKeepScreenOn:ok') throw Error('释放常亮失败')
          report.keepScreenOnReleased = true
        } catch (error) { report.keepScreenOnReleaseFailure = safeError(error); report.complete = false }
      }
      try { await sdk(mini.disconnect(), 'disconnect SDK'); report.sdkDisconnected = true } catch (error) { report.disconnectFailure = safeError(error); report.complete = false; report.strictRangeScenarioPassed = false }
    }
  }
  report.naturalExpiryProbePassed = report.naturalProbe === true && report.complete && report.httpDrain?.passed === true
  report.visualEvidenceComplete = report.screenshots.length === 4 && report.screenshotFailures.length === 0
  report.finishedAt = new Date().toISOString()
  const summary = JSON.stringify({ complete: report.complete, strictRangeScenarioPassed: report.strictRangeScenarioPassed,
    naturalExpiryProbePassed: report.naturalExpiryProbePassed, backgroundAccepted: false, report: path.basename(output),
    failure: (report.failure || report.finalizationFailure || report.keepScreenOnReleaseFailure || report.disconnectFailure)?.message })
  const timedOut = [report.failure, report.finalizationFailure, report.disconnectFailure, report.keepScreenOnReleaseFailure].some(error => error?.code === sdkDeadlineCode)
  if (timedOut) {
    try { save(); fs.writeSync(1, summary + '\n') }
    finally { process.exit(1) } // A pending handshake can own a live socket with no mini handle.
    return
  }
  save(); console.log(summary)
  process.exitCode = report.complete ? 0 : 1
})

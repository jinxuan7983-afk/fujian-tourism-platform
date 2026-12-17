const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const { bindPlayingTrack, confirmAudioRelease, parseAudioSnapshot } = require('./tc31_android_audio_service.cjs')
const { mediaRequests } = require('./tc31_android_startup.cjs')
// Load only pure evidence helpers; never import/run the SDK driver or a phone.
const source = fs.readFileSync(path.join(__dirname, 'tc31_android_ui.cjs'), 'utf8')
const context = vm.createContext({ setTimeout, clearTimeout, performance, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  mediaAll: (trace, purpose) => mediaRequests(trace.events, purpose),
  sdkTimeout: 30000, sdkDeadlineCode: 'TC31_SDK_DEADLINE', rangeStart: value => {
  const m = /^bytes=(\d+)-\d*$/.exec(value || ''); return m ? Number(m[1]) : null
} })
vm.runInContext(source.slice(source.indexOf('async function until('), source.indexOf('const mediaAll')), context)
vm.runInContext(source.slice(source.indexOf('function contentGeometry('), source.indexOf('async function sample()')), context)
vm.runInContext(source.slice(source.indexOf('function cleanupOwnership('), source.indexOf('async function leaveOwned(')), context)
const total = 100000, target = { kind: 'androidStreamMediaRequest', requestId: 'target', method: 'GET',
  upstreamStatus: 401, range: 'bytes=50000-', monotonic: 100 }
function response(id, at = 90, start = 0, length = total) {
  return { kind: 'androidStreamMediaRequest', requestId: id, method: 'GET', case: id, monotonic: at,
    requestStartedMonotonicNs: Math.round(at * 1e9),
    upstreamStatus: start === 0 && length === total ? 200 : 206, injected: false, explicitTransportTruncation: false,
    contentRange: start === 0 && length === total ? null : `bytes ${start}-${start + length - 1}/${total}`,
    contentLength: String(length), bodyBytes: length }
}
function chunk(id, offset, at, bytes = 1000, finishedAt = at) {
  return { kind: 'androidStreamSocketHandoffs', requestId: id,
    handoffs: [{ mediaOffset: offset, bodyOffset: 0, bytes, writeStartedMonotonicNs: Math.floor(at * 1e9), handedMonotonicNs: Math.floor(finishedAt * 1e9) }] }
}
function ended(id, bytes = 1000, uncertain = 0) {
  return { kind: 'androidStreamResponseEnded', requestId: id, downstreamStatus: 206,
    bytesSent: bytes, uncertainPartialWriteMaxBytes: uncertain, stopRequested: false, stopTruncated: false }
}
function network(...events) { return { media: { bytes: total }, androidBandwidth: { burstBoundBytes: 8192 }, events } }
function oldPrefix() {
  const request = response('prefix', 80, 0, 1000)
  return [request, chunk('prefix', 0, 81), ended('prefix')]
}

test('分流自然到期专项与常规整轮的带宽、观测条件不能互换', () => {
  const common = { burstBoundBytes: 8192, signaturesModified: false, nativeCallbacksModified: false, explicitTransportTruncation: false }
  const normal = { ...common, mode: 'fixed_per_run_shared_token_bucket', phase: 'ANDROID_SHARED_FIXED_run', rateBytesPerSecond: 15377 }
  const probe = { ...common, mode: 'fixed_per_response_with_shared_ceiling', phase: 'ANDROID_RESPONSE_CAPPED_run',
    responseRateBytesPerSecond: 19221, rateBytesPerSecond: 38442, appTelemetryComponentSha256: 'a'.repeat(64) }
  const matches = (profile, isolate) => context.bandwidthMatches(profile, 15376246, 'run', isolate)
  assert.equal(matches(normal, false), true)
  assert.equal(matches(probe, true), true)
  assert.equal(matches(probe, false), false)
  assert.equal(matches(normal, true), false)
  for (const invalid of [{ responseRateBytesPerSecond: 19222 }, { rateBytesPerSecond: 38441 },
    { appTelemetryComponentSha256: null }, { signaturesModified: true }, { explicitTransportTruncation: true }]) {
    assert.equal(matches({ ...probe, ...invalid }, true), false)
  }
})

test('真实拖动模式下206结束仍需检查起播及换链后的并行200', () => {
  const full = id => ({ ...response(id), case: 'B' })
  const end = (id, status = 200) => ({ ...ended(id), case: 'B', downstreamStatus: status, errorType: 'ConnectionAbortedError' })
  const trace = network(full('initial'), { ...response('range', 100, 50000, 1000), case: 'B' },
    full('refreshed'), end('range', 206))
  assert.equal(context.mediaDrainState(trace).passed, false)
  trace.events.push(end('initial'))
  const withPending = context.mediaDrainState(trace)
  assert.equal(withPending.passed, false)
  assert.deepEqual(Array.from(withPending.rows.filter(r => !r.terminal), r => r.requestId), ['refreshed'])
  for (const invalid of [{ stopRequested: true }, { stopTruncated: true }, { errorType: 'TimeoutError' },
    { downstreamStatus: null }, { errorType: null, completeBodyHandedToSocket: false }]) {
    assert.equal(context.mediaDrainState(network(...trace.events, { ...end('refreshed'), ...invalid })).passed, false)
  }
  trace.events.push(end('refreshed'))
  const closed = context.mediaDrainState(trace)
  assert.equal(closed.passed, true)
  assert.equal(context.quietDrain(closed, context.mediaDrainState(trace)), true)
  for (const extra of [[full('retry'), end('retry')], [chunk('initial', 0, 100)], [
    { kind: 'androidStreamMediaRequestStarted', case: 'C', requestId: 'new', method: 'HEAD' }]]) {
    assert.equal(context.quietDrain(closed, context.mediaDrainState(network(...trace.events, ...extra))), false)
  }
})

test('离页45秒合用同一截止时间，超时保留未排空记录', async () => {
  const report = {}
  const ctx = vm.createContext({ report, performance: { now: () => 47001 }, trace() { throw Error('No time left') },
    sleep() {}, save() {}, sdkTimeout: 30000 })
  vm.runInContext(source.slice(source.indexOf('async function until('), source.indexOf('const mediaAll')), ctx)
  vm.runInContext(source.slice(source.indexOf('async function verifyReleaseDrain('), source.indexOf('function bandwidthMatches(')), ctx)
  const initial = { rows: [{ requestId: 'pending', terminal: false }], passed: false }
  await assert.rejects(ctx.verifyReleaseDrain(2000, initial), /超时/)
  assert.equal(report.httpDrain.passed, false)
  assert.equal(report.httpDrain.observedMs, 45001)
  assert.equal(report.httpDrain.final.rows[0].requestId, 'pending')
})

test('临时超时只补读一次原生进度，断连、硬截止不重试', async () => {
  const timeout = () => Error('timeout waiting for automator response')
  let count = 0, retries = 0
  const sample = await context.readAudioSample(async () => {
    if (++count === 1) throw timeout()
    return 23
  }, () => retries++)
  assert.equal(sample, 23)
  assert.equal(count, 2)
  assert.equal(retries, 1)
  for (const [error, attempts] of [[timeout(), 2], [Error('Remote debug connection lost'), 1],
    [Object.assign(timeout(), { code: 'TC31_SDK_DEADLINE' }), 1]]) {
    count = 0
    await assert.rejects(context.readAudioSample(async () => { count++; throw error }, () => {}), e => e === error)
    assert.equal(count, attempts)
  }
})

test('用真机采样时间判断连续播放并拒绝暂停、停滞或跳播', () => {
  const sample = (at, currentTime, eventCounts = { play: 1 }, paused = false) =>
    ({ at, native: { currentTime, paused }, eventCounts })
  const start = sample(0, 2.37)
  const previous = sample(417760, 420.162)
  const current = sample(431360, 434.157)
  const cadence = context.naturalCadence(start, previous, current)
  assert.equal(cadence.accepted, true)
  assert.equal(cadence.sampledSeconds, 431.36)
  assert.equal(context.naturalCadence(start, previous, sample(431360, 420.162)).accepted, false)
  assert.equal(context.naturalCadence(start, previous, sample(431360, 449)).accepted, false)
  assert.equal(context.naturalCadence(start, previous, sample(431360, 434.157, { play: 1, pause: 1 })).accepted, false)
  assert.equal(context.naturalCadence(start, previous, sample(431360, 434.157, { play: 1 }, true)).accepted, false)
  assert.equal(context.naturalCadence(start, previous, previous).accepted, false)
})

test('A前置拖动位于B的19分钟目标之后，并为原生推进观察留出片尾', () => {
  const percent = vm.runInContext('seekPercent', context)
  const duration = 1200
  const aTarget = Math.round(duration * percent.A / 100), bTarget = Math.round(duration * percent.B / 100)
  assert.equal(bTarget, 1140)
  // Each accepted observation can be up to 10 s past or 2 s before its target.
  assert.ok(aTarget - 2 > bTarget + 10)
  assert.ok(aTarget + 10 + 3.5 < duration)
})

test('跨拖动快照新增同编码请求的已交付字节不能被漏算', () => {
  const before = network(...oldPrefix(), target)
  assert.equal(context.uncachedOffsetProof(before, target).passed, true)
  const after = network(...oldPrefix(), response('new-between-snapshot-and-target', 99, 50000, 1000),
    chunk('new-between-snapshot-and-target', 50000, 99.5), ended('new-between-snapshot-and-target'), target)
  assert.equal(context.uncachedOffsetProof(after, target).passed, false)
})

test('代理入口已到而响应元数据未就绪时保持未排空，迟到元数据按入站时刻合并', () => {
  const ingress = { kind: 'androidStreamMediaRequestStarted', case: 'C', requestId: 'slow-upstream', method: 'GET',
    monotonic: 99.5, requestStartedMonotonicNs: 99500000000 }
  const early = context.uncachedOffsetProof(network(...oldPrefix(), ingress, target), target)
  assert.equal(early.passed, false)
  assert.deepEqual(Array.from(early.openRequests), ['slow-upstream'])
  const late = { ...response('slow-upstream', 101, 50000, 1000), case: 'C', requestStartedMonotonicNs: 99500000000 }
  const terminal = { ...ended('slow-upstream'), case: 'C' }
  const after = network(...oldPrefix(), ingress, target, late, chunk('slow-upstream', 50000, 102), terminal)
  assert.equal(context.uncachedOffsetProof(after, target).passed, true)
  assert.deepEqual(Array.from(context.antecedents(after, target).requests.map(row => row.requestId)), ['prefix', 'slow-upstream'])
})

test('仅有终态且缺少入站时间的媒体请求保守纳入，已知后到的请求及列表请求排除', () => {
  const terminal = { ...ended('no-metadata', 0), method: 'GET', case: 'C', monotonic: 102 }
  const after = { ...terminal, requestId: 'after-target', requestStartedMonotonicNs: 101000000000 }
  const list = { ...terminal, requestId: 'list', case: 'LIST' }
  const proof = context.uncachedOffsetProof(network(...oldPrefix(), target, terminal, list, after), target)
  assert.equal(proof.passed, false)
  assert.deepEqual(Array.from(proof.unknownGeometryOrResponse), ['no-metadata'])
  assert.equal(context.uncachedOffsetProof(network(...oldPrefix(), target, list, after), target).passed, true)
})

test('首个 GET 以入站顺序为准，等待同一请求的响应元数据', () => {
  const ingress = { kind: 'androidStreamMediaRequestStarted', case: 'B', requestId: 'first', method: 'GET',
    requestStartedMonotonicNs: 90000000000 }
  const second = { ...response('second', 92), case: 'B' }
  const pending = network(ingress, second)
  assert.equal(context.firstMediaGet(pending, 'B'), null)
  pending.events.push({ ...response('first', 95), case: 'B', requestStartedMonotonicNs: 90000000000 })
  assert.equal(context.firstMediaGet(pending, 'B')?.requestId, 'first')
})
test('同一目标请求自身不算此前缓存，但其他资产的写入仍算', () => {
  const target206 = { ...response('target', 100, 50000, 1000), range: 'bytes=50000-' }
  const own = network(...oldPrefix(), target206, chunk('target', 50000, 100.1), ended('target'))
  assert.equal(context.uncachedOffsetProof(own, target206).passed, true)
  own.events.push(response('C', 95, 50000, 1000), chunk('C', 50000, 96), ended('C'))
  assert.equal(context.uncachedOffsetProof(own, target206).passed, false)
})
test('跨目标时刻的写入全计，肯定晚于目标的写入不冒充此前缓存', () => {
  const request = response('crossing', 90, 50000, 1000)
  assert.equal(context.uncachedOffsetProof(network(...oldPrefix(), request, chunk('crossing', 50000, 99.999, 1000, 100.2), ended('crossing'), target), target).passed, false)
  assert.equal(context.uncachedOffsetProof(network(...oldPrefix(), request, chunk('crossing', 50000, 100.1), ended('crossing'), target), target).passed, true)
})
test('失败写的未知部分、未排空请求和无几何206均保守拒绝', () => {
  const request = response('partial', 90, 49000, 10000)
  assert.equal(context.uncachedOffsetProof(network(...oldPrefix(), request, chunk('partial', 49000, 95), ended('partial', 1000, 1000), target), target).passed, false)
  assert.equal(context.uncachedOffsetProof(network(...oldPrefix(), request, target), target).passed, false)
  assert.equal(context.uncachedOffsetProof(network(...oldPrefix(), { ...request, contentRange: null }, ended('partial', 0), target), target).passed, false)
})
test('HEAD有未知body或不明404不能作为已排除的媒体缓存', () => {
  const head = { ...response('head'), method: 'HEAD', bodyBytes: 0 }
  const headEnd = { ...ended('head', 0), downstreamStatus: 200, completeBodyHandedToSocket: true }
  assert.equal(context.uncachedOffsetProof(network(...oldPrefix(), head, headEnd, target), target).passed, true)
  assert.equal(context.uncachedOffsetProof(network(...oldPrefix(), head, { ...headEnd, uncertainPartialWriteMaxBytes: 1 }, target), target).passed, false)
  const error = { ...response('unknown'), upstreamStatus: 404, contentType: 'application/json' }
  assert.equal(context.uncachedOffsetProof(network(...oldPrefix(), error, ended('unknown', 0), target), target).passed, false)
})
test('上游206元数据不能替代实际交付目标偏移', () => {
  const request = response('fresh', 101, 40000, 20000)
  assert.equal(context.deliveredOffset(network(request), request, 50000), false)
  assert.equal(context.deliveredOffset(network(request, chunk('fresh', 40000, 102)), request, 50000), false)
  assert.equal(context.deliveredOffset(network(request, chunk('fresh', 50000, 102)), request, 50000), true)
  assert.equal(context.contentGeometry({ ...request, contentRange: 'bytes 1-2/100000' }, total), null)
})
test('HTTP原401/列表200需真实完整下游终态，而非仅上游状态', () => {
  const request = { ...response('expired'), upstreamStatus: 401, bodyBytes: 213 }
  assert.equal(context.completeHttp(network(request), request, 401), false)
  const completed = { ...ended('expired', 213), downstreamStatus: 401, completeBodyHandedToSocket: true, errorType: null }
  assert.equal(context.completeHttp(network(request, completed), request, 401), true)
  assert.equal(context.completeHttp(network(request, { ...completed, downstreamStatus: null }), request, 401), false)
})
test('有限deadline保留原始promise且不会重复发起操作', async () => {
  let called = 0, finished = false
  const original = new Promise(resolve => { called++; setTimeout(() => { finished = true; resolve() }, 40) })
  await assert.rejects(context.deadline(original, 5, 'probe'), /deadline/)
  assert.equal(called, 1); await original; assert.equal(finished, true)
})
test('单次真实状态读取卡住时不能超出轮询期限或重发', { timeout: 1000 }, async () => {
  let reads = 0
  const read = () => { reads++; return new Promise(() => {}) }
  await assert.rejects(context.until(read, Boolean, 15), error => error.code === 'TC31_SDK_DEADLINE')
  assert.equal(reads, 1)
})
test('轮询期限后才到达的可用样本不能通过', async () => {
  let current = 0, accepted = false
  context.performance = { now: () => current }
  try {
    await assert.rejects(context.until(() => { current = 100; return 'late value' }, () => { accepted = true; return true }, 50), /等待真实Android状态超时/)
    assert.equal(accepted, false)
  } finally { context.performance = performance }
})

test('Range 证据中的拖动时间标记以真正发出滑块事件为准', async () => {
  const report = {}
  const scope = { report, sdk: operation => operation, seekPercent: { B: 95 }, Date: { now: () => 123456 } }
  vm.runInNewContext(source.slice(source.indexOf('async function seek('), source.indexOf('function cleanupOwnership(')), scope)
  const sent = []
  const slider = { trigger(name, options) { sent.push([name, options.value, report.seekIssuedAtEpoch]) } }
  assert.equal(await scope.seek(slider, 'B'), 123.456)
  assert.deepEqual(sent, [['change', 95, 123.456]])
})

test('SDK超时原件落盘且强制退出，有未确认操作时不重发离页命令', async () => {
  const terminal = source.slice(source.indexOf('main().catch(error'))
  const timeout = Object.assign(Error('official SDK deadline'), { code: 'TC31_SDK_DEADLINE' })
  for (const scenario of ['connect', 'action', 'cleanup', 'disconnect']) {
    const calls = [], report = { screenshots: [], screenshotFailures: [], complete: true }
    const mini = scenario === 'connect' ? null : {
      callWxMethod() { return 'fixture' },
      disconnect() { calls.push('disconnect'); if (scenario === 'disconnect') return Promise.reject(timeout) }
    }
    await vm.runInNewContext(terminal, {
      report, mini, verified: true, currentCase: 'B', sdkDeadlineCode: timeout.code,
      async main() { if (['connect', 'action'].includes(scenario)) { report.complete = false; throw timeout } },
      async leaveOwned() { calls.push('leave'); if (scenario === 'cleanup') throw timeout; return true },
      fixtureFingerprint: '', fingerprint: () => '', cfg: { projects: { TC31: { storageKey: '' } } }, check: () => {},
      sdk: operation => operation, safeError: error => ({ code: error.code, message: error.message }),
      save() { calls.push('save') }, fs: { writeSync(fd, payload) { assert.equal(fd, 1); assert.equal(JSON.parse(payload).complete, false); calls.push('print') } },
      path, output: 'report.json', process: { exit(code) { assert.equal(code, 1); calls.push('exit') } }
    })
    assert.deepEqual(calls.slice(-3), ['save', 'print', 'exit'], scenario)
    if (scenario === 'action') assert.deepEqual(calls, ['disconnect', 'save', 'print', 'exit'])
    if (scenario === 'disconnect') assert.equal(report.disconnectFailure?.code, timeout.code)
  }
})

function boundCleanup(purpose = 'B', runId = 'isolated-run') {
  const owner = { _alive: false, _context: null }, audio = { paused: true, currentTime: 0 }
  const ownership = { runId, case: purpose, owner, context: audio, observerBound: true }
  const observer = { runId, case: purpose, component: owner, context: audio, ownership }
  const snapshot = { runId, case: purpose, owner, context: audio, ownership, observer, stops: 1, unobservedFailureCleanup: false }
  return { owner, audio, ownership, observer, snapshot }
}
test('修前真实读函数把A已停误报为B通过，修后拒绝跨case旧快照', () => {
  const original = fs.readFileSync(path.join(__dirname, '../验收记录/脚本快照/TC31_Android驱动_清理所有权修前_20261109.cjs'), 'utf8')
  const start = original.indexOf('  const read = () => mini.evaluate(() => {') + '  const read = () => mini.evaluate(() => {'.length
  const end = original.indexOf('\n  })\n  await until(read', start)
  assert.ok(start > 0 && end > start)
  const a = boundCleanup('A'), b = boundCleanup('B')
  const globals = { verificationRunId: 'isolated-run', __tc31AndroidOwner: b.owner,
    __tc31AndroidOwnership: b.ownership, __tc31Android: b.observer,
    __tc31AndroidCleanup: { component: a.owner, context: a.audio, stops: 1 } }
  context.getApp = () => ({ globalData: globals })
  const oldRead = vm.runInContext('(() => {' + original.slice(start, end) + '})', context)
  const old = oldRead()
  assert.equal(!old.alive && old.contextNull && old.paused && old.currentTime === 0 && old.stops > 0, true,
    '原始f29实际读函数没有B所有权门槛，旧A结果可误报')
  const updatedRead = vm.runInContext('readCleanupState', context)
  assert.equal(updatedRead({ runId: 'isolated-run', purpose: 'B', failureCleanup: false }).matching, false)
  globals.__tc31AndroidCleanup = a.snapshot
  assert.equal(updatedRead({ runId: 'isolated-run', purpose: 'B', failureCleanup: false }).matching, false)
})
test('同run同case同owner/context的重复清理可幂等，重挂载及换实例不能复用', () => {
  const b = boundCleanup()
  const valid = (...args) => context.cleanupOwnership(b.snapshot, ...args)
  assert.equal(valid(b.ownership, b.observer, b.owner, 'isolated-run', 'B'), true)
  assert.equal(valid(b.ownership, b.observer, b.owner, 'isolated-run', 'B'), true)
  assert.equal(valid({ ...b.ownership }, b.observer, b.owner, 'isolated-run', 'B'), false)
  assert.equal(valid(b.ownership, { ...b.observer, context: {} }, b.owner, 'isolated-run', 'B'), false)
  assert.equal(valid(b.ownership, b.observer, b.owner, 'other-run', 'B'), false)
  assert.equal(valid(b.ownership, b.observer, b.owner, 'isolated-run', 'A'), false)
  assert.equal(valid(b.ownership, b.observer, {}, 'isolated-run', 'B'), false)
})
test('观察器附加前的失败清理只能作操作性释放，不能变成验收证据', () => {
  const b = boundCleanup()
  b.ownership.observerBound = false
  b.snapshot.observer = null; b.snapshot.unobservedFailureCleanup = true
  assert.equal(context.cleanupOwnership(b.snapshot, b.ownership, null, b.owner, 'isolated-run', 'B', false), false)
  assert.equal(context.cleanupOwnership(b.snapshot, b.ownership, null, b.owner, 'isolated-run', 'B', true), true)
  context.getApp = () => ({ globalData: { verificationRunId: 'isolated-run', __tc31AndroidOwner: b.owner,
    __tc31AndroidOwnership: b.ownership, __tc31Android: null, __tc31AndroidCleanup: b.snapshot } })
  const updatedRead = vm.runInContext('readCleanupState', context)
  assert.equal(updatedRead({ runId: 'isolated-run', purpose: 'B', failureCleanup: false }).matching, false)
  assert.equal(updatedRead({ runId: 'isolated-run', purpose: 'B', failureCleanup: true }).unobservedFailureCleanup, true)
})

const audioUid = '12345', playerId = '91'
const audioSnapshot = (rows, log = '', uid = audioUid) => parseAudioSnapshot(
  `PlaybackActivityMonitor dump time: 5:29:18 PM\nplayers:\n${rows.join('\n')}\nducked players piids:\n${log}`, uid)
const sessionRow = (id = playerId, uid = audioUid) =>
  ` AudioPlaybackConfiguration piid:${id} deviceIds:[3] type:android.media.AudioTrack u/pid:${uid}/5001 state:started attr:AudioAttributes: usage=USAGE_MEDIA sessionId:6001`
const releasedLog = '12-01 17:29:18:220 player piid:91 event:stopped\n12-01 17:29:18:259 releasing player piid:91, uid:12345'

test('Android 17 新格式仍能识别微信媒体音轨和系统释放', () => {
  const snapshot = (rows, events = '') => parseAudioSnapshot(
    `## PlaybackActivityMonitor\r\n  players:\r\n${rows.join('\r\n')}\r\n  ducked players piids:\r\n${events}`, audioUid)
  const binding = bindPlayingTrack(snapshot([]), snapshot([sessionRow()]))
  assert.deepEqual(confirmAudioRelease(binding, snapshot([], releasedLog)), {
    stoppedAt: '12-01 17:29:18:220', releasedAt: '12-01 17:29:18:259'
  })
  assert.equal(parseAudioSnapshot('## PlaybackActivityMonitor\n  players:', audioUid), null)
})

test('用已记录的真机停播样本验证销毁后旧 getter 无法阻断独立的系统释放证据', () => {
  const saved = JSON.parse(fs.readFileSync(path.join(__dirname,
    '../验收记录/M6_Android主项目网络恢复与长音频复测_20261201.json'), 'utf8')).backgroundLifecycle.cleanupObservation
  const binding = bindPlayingTrack(audioSnapshot([]), audioSnapshot([sessionRow(), sessionRow('92', '12346')]))
  const release = confirmAudioRelease(binding, audioSnapshot([], releasedLog))
  assert.deepEqual(release, { stoppedAt: '12-01 ' + saved.nativeAndroidAudioLog.nativeAudioTrackStoppedAt,
    releasedAt: '12-01 ' + saved.nativeAndroidAudioLog.nativeAudioTrackReleasedAt })
  const sample = { matching: saved.ownerMatches, alive: !saved.ownerDetached, contextNull: saved.ownerContextIsNull,
    nativeReadable: true, hadContext: true, paused: saved.nativeContextPaused, currentTime: saved.nativePositionSeconds,
    stops: saved.stopCallbackCount, unobservedFailureCleanup: false }
  assert.equal(context.cleanupEvidence(sample).accepted, false)
  assert.equal(context.cleanupEvidence({ ...sample, matching: false }, release).accepted, false)
  assert.equal(context.cleanupEvidence({ ...sample, unobservedFailureCleanup: true }, release).accepted, false)
  assert.equal(context.cleanupEvidence({ ...sample, contextNull: false }, release).accepted, false)
  assert.equal(context.cleanupEvidence(sample, release).accepted, true)
  assert.equal(context.cleanupEvidence({ ...sample, paused: true, currentTime: 0, stops: 1 }).accepted, true)
})

test('拒绝旧释放事件、活跃歧义、复用播放器编号与不完整的系统证据', () => {
  assert.equal(parseAudioSnapshot('unsupported audio service dump', audioUid), null)
  assert.equal(bindPlayingTrack(audioSnapshot([sessionRow()]), audioSnapshot([sessionRow()])), null)
  assert.equal(bindPlayingTrack(audioSnapshot([]), audioSnapshot([sessionRow(), sessionRow('92')])), null)
  const preceding = bindPlayingTrack(audioSnapshot([]), audioSnapshot([sessionRow()], releasedLog))
  assert.equal(confirmAudioRelease(preceding, audioSnapshot([], releasedLog)), null)
  const binding = bindPlayingTrack(audioSnapshot([]), audioSnapshot([sessionRow()]))
  assert.equal(confirmAudioRelease(binding, audioSnapshot([sessionRow('92')], releasedLog)), null)
  assert.equal(confirmAudioRelease(binding, audioSnapshot([], releasedLog.replace('uid:12345', 'uid:12346'))), null)
  assert.equal(confirmAudioRelease(binding, audioSnapshot([], releasedLog.split('\n')[0])), null)
  assert.equal(confirmAudioRelease(binding, audioSnapshot([], releasedLog.split('\n').reverse().join('\n'))), null)
  assert.equal(confirmAudioRelease(binding, audioSnapshot([], '12-01 17:29:18:000 new player piid:91 uid/pid:12345/5001\n' + releasedLog)), null)
})

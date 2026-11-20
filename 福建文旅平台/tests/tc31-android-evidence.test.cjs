const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
// Load only pure evidence helpers; never import/run the SDK driver or a phone.
const source = fs.readFileSync(path.join(__dirname, 'tc31_android_ui.cjs'), 'utf8')
const context = vm.createContext({ setTimeout, clearTimeout, rangeStart: value => {
  const m = /^bytes=(\d+)-\d*$/.exec(value || ''); return m ? Number(m[1]) : null
} })
vm.runInContext(source.slice(source.indexOf('function contentGeometry('), source.indexOf('async function sample()')), context)
vm.runInContext(source.slice(source.indexOf('function cleanupOwnership('), source.indexOf('async function leaveOwned(')), context)
const total = 100000, target = { kind: 'androidStreamMediaRequest', requestId: 'target', method: 'GET',
  upstreamStatus: 401, range: 'bytes=50000-', monotonic: 100 }
function response(id, at = 90, start = 0, length = total) {
  return { kind: 'androidStreamMediaRequest', requestId: id, method: 'GET', case: id, monotonic: at,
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

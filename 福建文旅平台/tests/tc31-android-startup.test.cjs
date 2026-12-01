const { test } = require('node:test')
const assert = require('node:assert/strict')
const { summarizeStartupRequests } = require('./tc31_android_startup.cjs')

const descriptor = { signedPathSha256: 'original-descriptor' }
const request = (id, at, fields = {}) => ({ kind: 'androidStreamMediaRequest', case: 'A', requestId: id,
  requestAtEpoch: at, signedPathSha256: descriptor.signedPathSha256, method: 'GET', upstreamStatus: 200, ...fields })

test('延迟播放对照保留命令附近的时序歧义并按入口时刻排序', () => {
  const events = [request('after', 117), request('before', 100.2), request('near', 116.02),
    request('release', 134.05), request('previous', 99.9), request('different-case', 101, { case: 'B' })]
  const summary = summarizeStartupRequests(events, 'A', descriptor, {
    start: 100, delayedPlay: { before: 116, after: 116.4 }, stop: 134
  })
  assert.deepEqual(summary.map(value => value.phase), ['before-start', 'before-play', 'near-play-command', 'after-play', 'during-release'])
  assert.deepEqual(summary.map(value => value.millisecondsFromStart), [-100, 200, 16020, 17000, 34050])
})

test('对照保留 Range 与终态信息并识别变化的签名，输出不含签名摘要或内部请求编号', () => {
  const events = [request('with-end', 100.1, { method: 'HEAD' }), request('changed', 100.2, {
    range: 'bytes=300-', upstreamStatus: 206, signedPathSha256: 'different'
  }), { kind: 'androidStreamResponseEnded', requestId: 'with-end', bytesSent: 0 }]
  const summary = summarizeStartupRequests(events, 'A', descriptor, { start: 100, stop: 118 })
  assert.deepEqual(summary, [
    { millisecondsFromStart: 100, phase: 'startup', method: 'HEAD', range: null, httpStatus: 200, originalDescriptor: true, terminalObserved: true, bytesSent: 0 },
    { millisecondsFromStart: 200, phase: 'startup', method: 'GET', range: 'bytes=300-', httpStatus: 206, originalDescriptor: false, terminalObserved: false, bytesSent: null }
  ])
})

test('尚未收到上游响应的入口请求以及仅有终态的请求均进入报告', () => {
  const events = [request('pending', 100.1, { kind: 'androidStreamMediaRequestStarted', upstreamStatus: undefined }),
    request('legacy-closed', 100.2, { kind: 'androidStreamResponseEnded', upstreamStatus: null, bytesSent: 0 }),
    request('completed', 100.3, { kind: 'androidStreamMediaRequestStarted', upstreamStatus: undefined }),
    request('completed', 100.3), request('completed', 100.3, { kind: 'androidStreamResponseEnded', bytesSent: 1024 })]
  const summary = summarizeStartupRequests(events, 'A', descriptor, { start: 100, stop: 118 })
  assert.deepEqual(summary.map(value => [value.httpStatus, value.terminalObserved, value.bytesSent]),
    [[null, false, null], [null, true, 0], [200, true, 1024]])
})

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')

const flush = () => new Promise(resolve => setImmediate(resolve))
const tracks = (suffix = 'original') => ['a', 'b'].map(id => ({ id, title: `受控讲解${id}`, durationSeconds: 120, url: `${id}-${suffix}.mp3`, transcript: `讲解文字${id}` }))
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
async function harness(initialTracks = tracks(), DateType = Date, supported = true) {
  let definition, response = async () => initialTracks
  const contexts = [], requests = []
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/components/audio-panel/index.js'), 'utf8'), {
    Component: value => { definition = value },
    Date: DateType,
    require: () => ({ media: value => value, request: url => { requests.push(url); return response() } }),
    wx: { createInnerAudioContext() {
      if (!supported) return null
      const handlers = {}, context = { src: '', currentTime: 0, duration: 120, seeks: [], playCalls: 0, stopCalls: 0,
        play() { this.playCalls++ }, pause() {}, stop() { this.stopCalls++ }, destroy() { this.destroyed = true }, seek(value) { this.seeks.push(value) }
      }
      for (const name of ['Canplay', 'Seeked', 'Play', 'Pause', 'Stop', 'TimeUpdate', 'Ended', 'Error']) context['on' + name] = fn => { handlers[name] = fn }
      context.handlers = handlers; contexts.push(context); return context
    } }
  })
  const component = { ...definition.methods, data: { ...structuredClone(definition.data), spotId: 'fixture' }, setData(patch) { Object.assign(this.data, patch) } }
  definition.lifetimes.attached.call(component); await flush()
  const start = id => { component.play(id); const context = contexts.at(-1); context.handlers.Play(); return context }
  return {
    component, contexts, requests, start, respond: fn => { response = fn },
    hide: () => definition.pageLifetimes?.hide?.call(component),
    show: () => definition.pageLifetimes?.show?.call(component),
    detach: () => definition.lifetimes.detached.call(component)
  }
}
function state(component) { return structuredClone(component.data) }

for (const result of ['success', 'removed', 'not-found', 'failure']) test(`切换讲解后，旧恢复${result}不能改写或停止当前讲解`, async () => {
  const h = await harness(), old = h.start('a'), pending = deferred()
  h.respond(() => pending.promise); old.handlers.Error(); await flush()
  const current = h.start('b'), before = state(h.component), src = current.src
  if (result === 'success') pending.resolve(tracks('fresh'))
  else if (result === 'removed') pending.resolve(tracks('fresh').filter(row => row.id !== 'a'))
  else pending.reject(Object.assign(new Error('旧讲解请求失败'), { code: result === 'not-found' ? 'NOT_FOUND' : 'UPSTREAM_TIMEOUT' }))
  await flush()
  assert.equal(h.component._context, current)
  assert.equal(current.destroyed, undefined)
  assert.equal(current.src, src)
  assert.deepEqual(state(h.component), before)
})

test('旧恢复结束不能清除新讲解正在恢复的状态', async () => {
  const h = await harness(), first = deferred(), second = deferred(), old = h.start('a')
  h.respond(() => first.promise); old.handlers.Error(); await flush()
  const current = h.start('b'); h.respond(() => second.promise); current.handlers.Error(); await flush()
  first.resolve(tracks('obsolete')); await flush()
  assert.equal(h.component.data.recovering, true)
  assert.equal(h.component.data.notice, '正在重新获取音频…')
  assert.equal(current.src, 'b-original.mp3')
  second.resolve(tracks('current')); await flush()
  assert.equal(current.src, 'b-current.mp3')
  assert.equal(h.component.data.recovering, false)
  assert.equal(h.component.data.notice, '正在恢复播放…')
})

test('销毁的旧播放实例所有迟到事件均不能影响当前播放或发起恢复', async () => {
  const h = await harness(), old = h.start('a'), current = h.start('b')
  current.currentTime = 35; current.handlers.TimeUpdate()
  const before = state(h.component), requests = h.requests.length
  for (const event of ['Canplay', 'Play', 'Pause', 'Stop', 'TimeUpdate', 'Ended', 'Error']) {
    old.handlers[event](); await flush()
    assert.deepEqual(state(h.component), before, event)
    assert.equal(h.component._position, 35, event)
    assert.equal(current.seeks.length, 0, event)
    assert.equal(h.requests.length, requests, event)
  }
})

test('切回相同讲解也不能复用已销毁实例的恢复响应', async () => {
  const h = await harness(), old = h.start('a'), pending = deferred()
  h.respond(() => pending.promise); old.handlers.Error(); await flush()
  h.start('b'); const current = h.start('a'), before = state(h.component)
  pending.resolve(tracks('obsolete')); await flush()
  assert.equal(current.src, 'a-original.mp3')
  assert.deepEqual(state(h.component), before)
})

test('离开组件后迟到恢复不能重建实例或改写数据', async () => {
  const h = await harness(), current = h.start('a'), pending = deferred()
  h.respond(() => pending.promise); current.handlers.Error(); await flush(); h.detach()
  const before = state(h.component); pending.resolve(tracks('late')); await flush()
  assert.equal(h.component._context, null)
  assert.equal(h.contexts.length, 1)
  assert.equal(current.destroyed, true)
  assert.deepEqual(state(h.component), before)
})

test('页面隐藏停止并释放播放，返回后可主动重播并保留文字稿', async () => {
  const h = await harness([{ ...tracks()[0], transcript: '景点讲解文字稿' }])
  const audio = h.start('a')
  audio.currentTime = 15
  audio.handlers.TimeUpdate()
  h.component.toggleTranscript({ currentTarget: { dataset: { id: 'a' } } })
  h.hide()
  assert.equal(h.component._context, null)
  assert.equal(audio.stopCalls, 1)
  assert.equal(audio.destroyed, true)
  assert.equal(h.component.data.currentId, '')
  assert.equal(h.component.data.playing, false)
  assert.equal(h.component.data.currentTime, 0)
  assert.equal(h.component.data.transcriptId, 'a')
  assert.equal(h.component.data.transcript, '景点讲解文字稿')
  h.show()
  assert.equal(h.contexts.length, 1)
  h.start('a')
  assert.equal(h.contexts.length, 2)
  assert.equal(h.component.data.currentTime, 0)
})

test('隐藏页面时仍在换链，旧响应和迟到回调不能重新开启播放', async () => {
  const h = await harness(), audio = h.start('a'), pending = deferred()
  h.respond(() => pending.promise)
  audio.handlers.Error()
  await flush()
  assert.equal(h.component.data.recovering, true)
  h.hide()
  assert.equal(h.component.data.recovering, false)
  const hidden = state(h.component)
  pending.resolve(tracks('old-response'))
  audio.handlers.Play()
  audio.handlers.Error()
  await flush()
  assert.equal(audio.playCalls, 1)
  assert.equal(h.requests.length, 2)
  assert.equal(h.contexts.length, 1)
  assert.deepEqual(state(h.component), hidden)
})

test('旧进度和早到的播放事件不能在新源到达目标前宣布恢复', async () => {
  const h = await harness(), current = h.start('a')
  current.currentTime = 23; current.handlers.TimeUpdate(); h.respond(async () => tracks('fresh'))
  current.handlers.Error(); await flush()
  assert.equal(current.src, 'a-fresh.mp3')
  assert.equal(h.contexts.length, 1)
  assert.equal(h.component.data.playing, false)
  assert.equal(h.component.data.notice, '正在恢复播放…')
  current.handlers.Canplay(); assert.equal(current.seeks.at(-1), 23)
  assert.equal(h.component.data.notice, '正在恢复播放…')
  current.handlers.Play()
  assert.equal(h.component.data.notice, '正在恢复播放…')
  current.currentTime = 0
  current.handlers.Seeked(); current.handlers.TimeUpdate()
  assert.equal(h.component.data.notice, '正在恢复播放…')
  assert.equal(h.component.data.currentTime, 23)
  current.currentTime = 24; current.handlers.TimeUpdate()
  assert.equal(h.component.data.notice, '已恢复播放')
  assert.equal(h.component.data.currentTime, 24)
  current.handlers.Error(); await flush()
  assert.equal(h.requests.length, 2)
  assert.match(h.component.data.notice, /手动重试/)
})

test('暂停期间到达恢复位置，等原生再次播放后才提示恢复', async () => {
  const h = await harness(longTracks()), current = h.start('a')
  current.currentTime = 615; current.handlers.TimeUpdate()
  h.respond(async () => longTracks('fresh'))
  current.handlers.Error(); await flush()
  current.currentTime = 0
  current.handlers.Canplay(); current.handlers.Play()
  h.component.toggle()
  current.handlers.Pause()
  current.currentTime = 615; current.handlers.Seeked()
  assert.equal(h.component.data.notice, '正在恢复播放…')
  h.component.toggle()
  assert.equal(h.component.data.notice, '正在恢复播放…')
  assert.equal(h.component.data.playing, false)
  current.handlers.Play()
  assert.equal(h.component.data.notice, '已恢复播放')
  assert.equal(h.component.data.playing, true)
})

for (const result of ['removed', 'not-found']) test(`当前讲解${result}时释放实例并结束恢复等待`, async () => {
  const h = await harness(), current = h.start('a')
  h.component.toggleTranscript({ currentTarget: { dataset: { id: 'a' } } })
  assert.equal(h.component.data.transcriptId, 'a')
  h.respond(async () => {
    if (result === 'not-found') throw Object.assign(new Error('讲解已下架'), { code: 'NOT_FOUND' })
    return tracks().filter(row => row.id !== 'a')
  })
  current.handlers.Error(); await flush()
  assert.equal(h.component._context, null)
  assert.equal(current.destroyed, true)
  assert.equal(h.component.data.currentId, '')
  assert.equal(h.component.data.playing, false)
  assert.equal(h.component.data.recovering, false)
  assert.match(h.component.data.notice, /停止提供/)
  assert.deepEqual(Array.from(h.component.data.audios, item => item.id), result === 'removed' ? ['b'] : [])
  assert.equal(h.component.data.transcriptId, '')
  assert.equal(h.component.data.transcript, '')
})

test('不可播放的环境显示反馈并仍可独立查看文字稿', async () => {
  const h = await harness(tracks(), Date, false)
  h.component.play('a')
  assert.equal(h.component.data.currentId, '')
  assert.match(h.component.data.notice, /不支持音频播放/)
  h.component.toggleTranscript({ currentTarget: { dataset: { id: 'a' } } })
  assert.equal(h.component.data.transcript, '讲解文字a')
  assert.equal(h.contexts.length, 0)
  const wxml = fs.readFileSync(path.join(__dirname, '../miniprogram/components/audio-panel/index.wxml'), 'utf8')
  assert.match(wxml, /wx:if="\{\{notice && !currentId\}\}"[^>]*>\{\{notice\}\}/)
})

const longTracks = suffix => tracks(suffix).map(row => ({ ...row, durationSeconds: 1200 }))

test('长音频取新链接失败后，手动重试重新查询链接并保留615秒进度', async () => {
  const h = await harness(longTracks()), current = h.start('a')
  current.currentTime = 615; current.handlers.TimeUpdate()
  h.respond(async () => { throw new Error('临时网络失败') })
  current.handlers.Error(); await flush()
  assert.equal(h.requests.length, 2)
  assert.equal(current.src, 'a-original.mp3')
  assert.match(h.component.data.notice, /稍后重试/)
  h.respond(async () => longTracks('manual'))
  h.component.tap({ currentTarget: { dataset: { id: 'a' } } }); await flush()
  assert.equal(h.requests.length, 3)
  assert.equal(current.src, 'a-manual.mp3')
  assert.equal(h.contexts.length, 1)
  assert.equal(h.component.data.notice, '正在恢复播放…')
  current.handlers.Canplay()
  assert.equal(current.seeks.at(-1), 615)
  current.currentTime = 615
  current.handlers.Seeked()
  assert.equal(h.component.data.notice, '正在恢复播放…')
  current.handlers.Play()
  assert.equal(h.component.data.notice, '已恢复播放')
})

test('自动恢复后的第二次错误仍可手动重新取链，不再重放失效地址', async () => {
  const h = await harness(longTracks()), current = h.start('a')
  current.currentTime = 615; current.handlers.TimeUpdate()
  h.respond(async () => longTracks('automatic'))
  current.handlers.Error(); await flush()
  current.handlers.Canplay(); current.handlers.Play()
  current.handlers.Error(); await flush()
  assert.equal(h.requests.length, 2)
  assert.match(h.component.data.notice, /手动重试/)
  h.respond(async () => longTracks('manual'))
  h.component.tap({ currentTarget: { dataset: { id: 'a' } } }); await flush()
  assert.equal(h.requests.length, 3)
  assert.equal(current.src, 'a-manual.mp3')
  current.handlers.Canplay()
  assert.equal(current.seeks.at(-1), 615)
})

test('重新取链等待期间的重复点击和错误不会重播旧地址或重复请求', async () => {
  const h = await harness(longTracks()), current = h.start('a'), pending = deferred()
  h.respond(() => pending.promise)
  current.handlers.Error(); await flush()
  const playCalls = current.playCalls
  h.component.tap({ currentTarget: { dataset: { id: 'a' } } })
  current.handlers.Error(); await flush()
  assert.equal(h.requests.length, 2)
  assert.equal(current.playCalls, playCalls)
  assert.equal(h.component.data.notice, '正在重新获取音频…')
  pending.resolve(longTracks('fresh')); await flush()
  assert.equal(current.src, 'a-fresh.mp3')
})

test('取链期间及新地址就绪前的零进度事件不能覆盖长音频恢复位置', async () => {
  const h = await harness(longTracks()), current = h.start('a'), pending = deferred()
  current.currentTime = 615; current.handlers.TimeUpdate()
  h.respond(() => pending.promise)
  current.handlers.Error(); await flush()
  current.currentTime = 0; current.handlers.TimeUpdate()
  assert.equal(h.component._position, 615)
  pending.resolve(longTracks('fresh')); await flush()
  current.currentTime = 0; current.handlers.TimeUpdate()
  assert.equal(h.component._position, 615)
  current.handlers.Canplay()
  assert.equal(current.seeks.at(-1), 615)
  current.currentTime = 616; current.handlers.TimeUpdate()
  assert.equal(h.component.data.currentTime, 616)
  assert.equal(h.component._position, 616)
})

test('取链等待期间继续拖动，以用户最后选择的位置恢复', async () => {
  const h = await harness(longTracks()), current = h.start('a'), pending = deferred()
  current.currentTime = 615; current.handlers.TimeUpdate()
  h.respond(() => pending.promise)
  current.handlers.Error(); await flush()
  h.component.seek({ detail: { value: 90 } })
  assert.equal(current.seeks.length, 0)
  current.currentTime = 0; current.handlers.TimeUpdate()
  pending.resolve(longTracks('fresh')); await flush()
  current.handlers.Canplay()
  assert.equal(current.seeks.at(-1), 1080)
  assert.equal(h.component._position, 1080)
  assert.equal(h.component.data.timeText, '18:00')
})

test('canplay不是异步seek完成，随后零进度和错误不能丢失615秒手动恢复目标', async () => {
  const h = await harness(longTracks()), current = h.start('a')
  current.currentTime = 615; current.handlers.TimeUpdate()
  h.respond(async () => longTracks('fresh'))
  current.handlers.Error(); await flush()
  current.handlers.Canplay()
  assert.equal(current.seeks.at(-1), 615)
  // 本桩的seek只记录调用，不立即更新原生currentTime或伪造seeked。
  current.currentTime = 0; current.handlers.TimeUpdate()
  assert.equal(h.component._position, 615)
  current.handlers.Error(); await flush()
  h.respond(async () => longTracks('manual'))
  h.component.tap({ currentTarget: { dataset: { id: 'a' } } }); await flush()
  current.handlers.Canplay()
  assert.equal(current.seeks.at(-1), 615)
})

test('迟到canplay或零位置seeked不消费恢复目标，真实到达附近后才接受播放进度', async () => {
  const h = await harness(longTracks()), current = h.start('a'), pending = deferred()
  current.currentTime = 615; current.handlers.TimeUpdate()
  h.respond(() => pending.promise)
  current.handlers.Error(); await flush()
  current.handlers.Canplay()
  assert.equal(current.seeks.length, 0)
  pending.resolve(longTracks('fresh')); await flush()
  current.handlers.Canplay()
  current.currentTime = 0
  if (current.handlers.Seeked) current.handlers.Seeked()
  current.handlers.TimeUpdate()
  assert.equal(h.component._position, 615)
  current.currentTime = 615.25
  if (current.handlers.Seeked) current.handlers.Seeked()
  current.handlers.TimeUpdate()
  current.currentTime = 621.4; current.handlers.TimeUpdate()
  assert.equal(h.component._position, 621)
  assert.equal(h.component.data.currentTime, 621)
})

test('失败等待手动重试期间拖动只改目标，不能继续seek失效地址', async () => {
  const h = await harness(longTracks()), current = h.start('a')
  current.currentTime = 615; current.handlers.TimeUpdate()
  h.respond(async () => { throw new Error('临时取链失败') })
  current.handlers.Error(); await flush()
  h.component.seek({ detail: { value: 90 } })
  assert.equal(current.seeks.length, 0)
  assert.equal(h.component._position, 1080)
  assert.equal(h.component.data.timeText, '18:00')
  h.respond(async () => longTracks('manual'))
  h.component.tap({ currentTarget: { dataset: { id: 'a' } } }); await flush()
  current.handlers.Canplay()
  assert.equal(current.seeks.at(-1), 1080)
})

test('异步seek完成通知延迟超过两秒时仍接受真实向前进度，不永久锁在恢复目标', async () => {
  let now = 10000
  class TestDate extends Date { static now() { return now } }
  const h = await harness(longTracks(), TestDate), current = h.start('a')
  current.currentTime = 600; current.handlers.TimeUpdate()
  h.respond(async () => longTracks('fresh'))
  current.handlers.Error(); await flush(); current.handlers.Canplay()
  current.currentTime = 0; current.handlers.TimeUpdate()
  assert.equal(h.component._position, 600)
  now += 3400; current.currentTime = 603.4
  current.handlers.Seeked(); current.handlers.TimeUpdate()
  assert.equal(h.component._position, 603)
  now += 21600; current.currentTime = 625; current.handlers.TimeUpdate()
  assert.equal(h.component._position, 625)
  assert.equal(h.component.data.currentTime, 625)
})

test('延迟完成窗口拒绝旧远端位置，用户新seek以新发出时间和目标为准', async () => {
  let now = 10000
  class TestDate extends Date { static now() { return now } }
  const h = await harness(longTracks(), TestDate), current = h.start('a')
  current.currentTime = 600; current.handlers.TimeUpdate()
  h.respond(async () => longTracks('fresh'))
  current.handlers.Error(); await flush(); current.handlers.Canplay()
  now += 3400; current.currentTime = 900
  current.handlers.Seeked(); current.handlers.TimeUpdate()
  assert.equal(h.component._position, 600)
  h.component.seek({ detail: { value: 90 } })
  assert.equal(current.seeks.at(-1), 1080)
  current.currentTime = 603.4; current.handlers.Seeked(); current.handlers.TimeUpdate()
  assert.equal(h.component._position, 1080)
  now += 3400; current.currentTime = 1083.4
  current.handlers.Seeked(); current.handlers.TimeUpdate()
  assert.equal(h.component._position, 1083)
})

test('接近末尾向后拖动时，旧结束事件不能清空目标或让取链后从零恢复', async () => {
  const h = await harness(longTracks()), current = h.start('a'), pending = deferred()
  current.currentTime = 1199.98; current.handlers.TimeUpdate()
  h.component.seek({ detail: { value: 50 } })
  current.handlers.Ended()
  assert.equal(h.component._position, 600)
  assert.equal(h.component.data.currentTime, 600)
  assert.equal(h.component.data.playing, true)
  h.respond(() => pending.promise)
  current.handlers.Error(); await flush()
  current.handlers.Ended()
  assert.equal(h.component._position, 600)
  pending.resolve(longTracks('fresh')); await flush()
  current.handlers.Canplay()
  assert.equal(current.seeks.at(-1), 600)
  current.currentTime = 600; current.handlers.Seeked(); current.handlers.TimeUpdate()
  current.currentTime = 601; current.handlers.TimeUpdate()
  assert.equal(h.component.data.currentTime, 601)
})

test('正常播至结尾或主动拖到结尾仍会停止并归零', async () => {
  for (const seekToEnd of [false, true]) {
    const h = await harness(longTracks()), current = h.start('a')
    if (seekToEnd) h.component.seek({ detail: { value: 100 } })
    current.currentTime = 1200
    if (!seekToEnd) current.handlers.TimeUpdate()
    current.handlers.Ended()
    assert.equal(h.component._position, 0)
    assert.equal(h.component._resumePosition, null)
    assert.equal(h.component.data.playing, false)
    assert.equal(h.component.data.currentTime, 0)
    assert.equal(h.component.data.percent, 0)
  }
  let now = 10000
  class TestDate extends Date { static now() { return now } }
  const h = await harness(longTracks(), TestDate), current = h.start('a')
  h.component.seek({ detail: { value: 50 } })
  now += 600000; current.currentTime = 1200
  current.handlers.Ended()
  assert.equal(h.component._position, 0)
  assert.equal(h.component._resumePosition, null)
  assert.equal(h.component.data.playing, false)
})

test('普通拖动只发一次seek，后续canplay不能重发跳转', async () => {
  const h = await harness(longTracks()), current = h.start('a')
  current.currentTime = 1195; current.handlers.TimeUpdate()
  h.component.seek({ detail: { value: 50 } })
  for (let i = 0; i < 12; i++) current.handlers.Canplay()
  assert.deepEqual(current.seeks, [600])
  current.currentTime = 600; current.handlers.Seeked(); current.handlers.TimeUpdate()
  current.handlers.Canplay()
  assert.deepEqual(current.seeks, [600])
})

test('换源后的恢复seek只执行一次，seek产生的canplay不会形成反馈循环', async () => {
  const h = await harness(longTracks()), current = h.start('a')
  current.currentTime = 615; current.handlers.TimeUpdate()
  h.respond(async () => longTracks('fresh'))
  current.handlers.Error(); await flush()
  for (let i = 0; i < 12; i++) current.handlers.Canplay()
  assert.deepEqual(current.seeks, [615])
})

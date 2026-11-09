const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')

const flush = () => new Promise(resolve => setImmediate(resolve))
const tracks = (suffix = 'original') => ['a', 'b'].map(id => ({ id, title: `受控讲解${id}`, durationSeconds: 120, url: `${id}-${suffix}.mp3` }))
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
async function harness() {
  let definition, response = async () => tracks()
  const contexts = [], requests = []
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/components/audio-panel/index.js'), 'utf8'), {
    Component: value => { definition = value },
    require: () => ({ media: value => value, request: url => { requests.push(url); return response() } }),
    wx: { createInnerAudioContext() {
      const handlers = {}, context = { src: '', currentTime: 0, duration: 120, seeks: [], playCalls: 0,
        play() { this.playCalls++ }, pause() {}, stop() {}, destroy() { this.destroyed = true }, seek(value) { this.seeks.push(value) }
      }
      for (const name of ['Canplay', 'Play', 'Pause', 'Stop', 'TimeUpdate', 'Ended', 'Error']) context['on' + name] = fn => { handlers[name] = fn }
      context.handlers = handlers; contexts.push(context); return context
    } }
  })
  const component = { ...definition.methods, data: { ...structuredClone(definition.data), spotId: 'fixture' }, setData(patch) { Object.assign(this.data, patch) } }
  definition.lifetimes.attached.call(component); await flush()
  const start = id => { component.play(id); const context = contexts.at(-1); context.handlers.Play(); return context }
  return { component, contexts, requests, start, respond: fn => { response = fn }, detach: () => definition.lifetimes.detached.call(component) }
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

test('当前实例仍可恢复一次，等待真实播放事件并保留进度', async () => {
  const h = await harness(), current = h.start('a')
  current.currentTime = 23; current.handlers.TimeUpdate(); h.respond(async () => tracks('fresh'))
  current.handlers.Error(); await flush()
  assert.equal(current.src, 'a-fresh.mp3')
  assert.equal(h.contexts.length, 1)
  assert.equal(h.component.data.playing, false)
  assert.equal(h.component.data.notice, '正在恢复播放…')
  current.handlers.Canplay(); assert.equal(current.seeks.at(-1), 23)
  assert.equal(h.component.data.notice, '正在恢复播放…')
  current.handlers.Play(); assert.equal(h.component.data.notice, '已恢复播放')
  current.handlers.Error(); await flush()
  assert.equal(h.requests.length, 2)
  assert.match(h.component.data.notice, /手动重试/)
})

for (const result of ['removed', 'not-found']) test(`当前讲解${result}时释放实例并结束恢复等待`, async () => {
  const h = await harness(), current = h.start('a')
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
})

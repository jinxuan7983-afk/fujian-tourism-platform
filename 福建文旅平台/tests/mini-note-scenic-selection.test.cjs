const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const flush = () => new Promise(resolve => setImmediate(resolve))
const spot = id => ({ id: String(id), name: '景点' + id, city: '福州' })
const firstPage = () => Array.from({ length: 50 }, (_, index) => spot(index + 1))
const note = (scenicId = '51', version = 1) => ({
  id: '9', version, status: 'DRAFT', title: '原有标题',
  content: '这是一篇用于关联景点回归测试的游记，正文应当保持完整。',
  scenicId, imageAssetIds: [], imageUrls: []
})

// All requests are settled by the test. No network, server, developer tool or UI is used.
function harness(id = '9') {
  const storage = new Map(), calls = [], writes = []
  const app = { globalData: { apiBase: 'http://fixture.invalid/api/v1', logoutVersion: 0 } }
  const wx = {
    getStorageSync: key => structuredClone(storage.get(key)),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: key => storage.delete(key),
    request: job => calls.push(job),
    showToast() {}, setNavigationBarTitle() {}, redirectTo() {},
    enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {}
  }
  const modules = {}
  function load(name) {
    if (modules[name]) return modules[name]
    const module = { exports: {} }
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/utils', name + '.js'), 'utf8'), {
      module, wx, getApp: () => app,
      require: target => target === './wechat-login'
        ? { getWechatCode() { throw new Error('No login in this VM') } }
        : load(target.slice(2))
    })
    return (modules[name] = module.exports)
  }
  const session = load('session')
  function identity(user = '101') {
    if (user === null) session.clear()
    else session.save({ subjectType: 'USER', token: 'fixture-' + user,
      expiresAt: new Date(Date.now() + 900000).toISOString(), profile: { id: user } })
  }
  identity()
  let definition
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/community/edit.js'), 'utf8'), {
    Page: value => { definition = value }, wx, getApp: () => app,
    getCurrentPages: () => [{}, {}], setTimeout: () => 1, clearTimeout() {},
    require: target => target === '../../utils/login-flow' ? { open() {} } : load(target.split('/').at(-1))
  })
  const page = { ...definition, options: id ? { id } : {}, data: structuredClone(definition.data),
    setData(values) { writes.push(structuredClone(values)); Object.assign(this.data, values) } }
  page.onLoad(page.options)
  page.onShow()
  function respond(job, data, statusCode = 200, code = 'OK') {
    assert.ok(job, 'Expected the application to issue this request')
    job.success({ statusCode, data: { code, data, message: code === 'OK' ? '成功' : '受控请求失败',
      requestId: 'fixture-' + code, serverTime: new Date().toISOString() } })
  }
  const latest = (suffix, method = 'GET') => calls.findLast(job => job.method === method && new URL(job.url).pathname.endsWith(suffix))
  const list = () => calls.findLast(job => new URL(job.url).pathname.endsWith('/spots'))
  return { page, calls, writes, app, identity, respond, latest, list }
}

async function boot({ id = '9', scenicId = '51', resolveTarget = true, items = firstPage(), total = 51 } = {}) {
  const h = harness(id)
  h.respond(h.list(), { items, total, page: 1, size: 50 })
  await flush()
  if (id) {
    h.respond(h.latest('/me/notes/' + id), note(scenicId))
    await flush()
    if (resolveTarget && scenicId && !items.some(row => String(row.id) === scenicId)) {
      h.respond(h.latest('/spots/' + scenicId), spot(scenicId))
      await flush()
    }
  }
  return h
}

function choose(h, id) {
  const index = h.page.data.spots.findIndex(row => row.id === id)
  assert.ok(index >= 0, 'Picker must expose scenic ID ' + id)
  h.page.scenicChange({ detail: { value: String(index + 1) } })
}
function search(h, keyword) {
  h.page.spotKeywordInput({ detail: { value: keyword } })
  return h.page.searchSpots()
}
function assertSelected(h, id) {
  assert.equal(h.page.data.scenicId, id)
  assert.ok(h.page.data.scenicIndex > 0)
  assert.equal(h.page.data.spots[h.page.data.scenicIndex - 1].id, id)
}
const query = job => new URL(job.url).searchParams

async function pendingRefresh() {
  const h = await boot({ scenicId: '3' })
  // A currently editable page starts a read; edits made while its target lookup
  // is pending must retain the existing author revision protection.
  h.refresh = h.page.loadNote({ ...h.page.context(), revision: h.page._revision })
  h.respond(h.latest('/me/notes/9'), note('51', 2))
  await flush()
  assert.ok(h.latest('/spots/51'))
  return h
}

test('已有游记关联第51项：补取真实名称，只改标题保存仍发送51', async () => {
  const h = await boot()
  assertSelected(h, '51')
  assert.match(h.page.data.spotNames[h.page.data.scenicIndex], /景点51/)
  assert.equal(h.page.data.dirty, false)
  h.page.titleInput({ detail: { value: '只修改标题' } })
  const saving = h.page.save(), job = h.latest('/me/notes/9', 'PUT')
  assert.equal(job.data.scenicId, '51')
  assert.equal(job.data.title, '只修改标题')
  h.respond(job, { ...note('51', 2), title: '只修改标题' })
  await saving
  assertSelected(h, '51')
  assert.equal(h.page.data.dirty, false)
})

test('新游记可以加载第二页并选择第51项，每次分页不超过50', async () => {
  const h = await boot({ id: '' })
  const loading = h.page.loadMoreSpots(), job = h.list()
  assert.equal(query(job).get('page'), '2')
  assert.equal(query(job).get('size'), '50')
  assert.equal(query(job).get('sort'), 'NAME')
  h.respond(job, { items: [spot(51)], total: 51, page: 2, size: 50 })
  await loading
  assert.equal(h.page.data.spotHasMore, false)
  assert.equal(h.page.data.dirty, false)
  choose(h, '51')
  assertSelected(h, '51')
  assert.equal(h.page.data.dirty, true)
})

test('新游记可以通过编码关键词选择第51项', async () => {
  const h = await boot({ id: '' }), pending = search(h, '福州 & 山海'), job = h.list()
  assert.equal(query(job).get('keyword'), '福州 & 山海')
  assert.equal(query(job).get('page'), '1')
  h.respond(job, { items: [spot(51)], total: 1, page: 1, size: 50 })
  await pending
  assert.equal(h.page.data.dirty, false)
  choose(h, '51')
  const saving = h.page.save(), write = h.latest('/me/notes', 'POST')
  assert.equal(write.data.scenicId, '51')
  h.respond(write, note('51'))
  await saving
})

test('搜索输入和返回不修改草稿，已选项不匹配时仍能在picker确认', async () => {
  const h = await boot(), revision = h.page._revision, pending = search(h, '别的景点')
  assertSelected(h, '51')
  assert.equal(h.page.data.dirty, false)
  h.respond(h.list(), { items: [spot(2)], total: 1, page: 1, size: 50 })
  await pending
  assertSelected(h, '51')
  assert.equal(h.page.data.dirty, false)
  assert.equal(h.page._revision, revision)
  assert.equal(h.page.data.spotLoadedCount, 1)
  assert.equal(h.page.data.spotTotal, 1)
  assert.equal(h.page.data.spotHasMore, false)
})

test('刚选中的候选在新搜索中不匹配，也必须保留关联和名称', async () => {
  const h = await boot({ id: '' })
  choose(h, '3')
  const pending = search(h, '另一个')
  h.respond(h.list(), { items: [spot(51)], total: 1, page: 1, size: 50 })
  await pending
  assertSelected(h, '3')
  assert.match(h.page.data.spotNames[h.page.data.scenicIndex], /景点3/)
  assert.equal(h.page.data.dirty, true)
})

test('加载更多失败不推进页码，重试同一页且保留原关联', async () => {
  const h = await boot(), pending = h.page.loadMoreSpots()
  h.respond(h.list(), null, 503, 'UPSTREAM_TIMEOUT')
  await pending
  assert.equal(h.page.data.spotPage, 1)
  assert.equal(h.page.data.spotHasMore, true)
  assert.ok(h.page.data.spotError)
  assertSelected(h, '51')
  const retry = h.page.loadMoreSpots()
  assert.equal(query(h.list()).get('page'), '2')
  h.respond(h.list(), { items: [spot(51)], total: 51, page: 2, size: 50 })
  await retry
  assert.equal(h.page.data.spotPage, 2)
  assert.equal(h.page.data.spotError, '')
  assert.equal(h.page.data.dirty, false)
})

test('输入未提交的新关键词后，加载更多仍使用已提交查询', async () => {
  const h = await boot({ id: '' }), pending = search(h, '已提交')
  h.respond(h.list(), { items: firstPage(), total: 51, page: 1, size: 50 })
  await pending
  h.page.spotKeywordInput({ detail: { value: '只是输入' } })
  const more = h.page.loadMoreSpots()
  assert.equal(query(h.list()).get('keyword'), '已提交')
  assert.equal(query(h.list()).get('page'), '2')
  h.respond(h.list(), { items: [spot(51)], total: 51, page: 2, size: 50 })
  await more
})

for (const failure of [false, true]) {
  test('旧搜索迟到' + (failure ? '失败' : '成功') + '不能覆盖更新搜索', async () => {
    const h = await boot({ id: '' }), old = search(h, '旧查询'), oldJob = h.list()
    const current = search(h, '新查询'), currentJob = h.list()
    assert.notEqual(currentJob, oldJob)
    h.respond(currentJob, { items: [spot(51)], total: 1, page: 1, size: 50 })
    await current
    const snapshot = structuredClone(h.page.data), writeCount = h.writes.length
    h.respond(oldJob, failure ? null : { items: [spot(1)], total: 1, page: 1, size: 50 }, failure ? 500 : 200, failure ? 'UPSTREAM_TIMEOUT' : 'OK')
    await old
    assert.deepEqual(structuredClone(h.page.data), snapshot)
    assert.equal(h.writes.length, writeCount)
  })
}

for (const failure of ['NOT_FOUND', 'UPSTREAM_TIMEOUT', 'NETWORK']) {
  test('原关联补取' + failure + '仍保留ID，保存草稿不隐式解除关联', async () => {
    const h = await boot({ resolveTarget: false }), job = h.latest('/spots/51')
    assert.ok(job)
    if (failure === 'NETWORK') job.fail({ errMsg: 'controlled failure' })
    else h.respond(job, null, failure === 'NOT_FOUND' ? 404 : 503, failure)
    await flush()
    assertSelected(h, '51')
    assert.ok(h.page.data.scenicNotice)
    assert.equal(h.page.data.dirty, false)
    assert.equal(h.page.data.loadFailed, false)
    h.page.titleInput({ detail: { value: '仍保留原关联' } })
    const saving = h.page.save(), write = h.latest('/me/notes/9', 'PUT')
    assert.equal(write.data.scenicId, '51')
    h.respond(write, { ...note('51', 2), title: '仍保留原关联' })
    await saving
  })
}

test('原关联补取迟到不能覆盖之后的选择、标题和正文', async () => {
  const h = await pendingRefresh(), target = h.latest('/spots/51')
  choose(h, '2')
  h.page.titleInput({ detail: { value: '新标题' } })
  h.page.contentInput({ detail: { value: '编辑期间已经写下的新正文，迟到的景点请求不得覆盖。' } })
  h.respond(target, spot(51))
  await h.refresh
  assertSelected(h, '2')
  assert.equal(h.page.data.title, '新标题')
  assert.equal(h.page.data.content, '编辑期间已经写下的新正文，迟到的景点请求不得覆盖。')
  assert.equal(h.page.data.dirty, true)
})

test('刷新原关联补取期间只修改正文，迟到读取仍保留当前正文与关联', async () => {
  const h = await pendingRefresh()
  h.page.contentInput({ detail: { value: '新正文保持不变' } })
  h.respond(h.latest('/spots/51'), spot(51))
  await h.refresh
  assertSelected(h, '3')
  assert.equal(h.page.data.content, '新正文保持不变')
  assert.equal(h.page.data.dirty, true)
})

for (const transition of ['switch', 'logout', 'unload']) {
  test('原关联补取在' + transition + '后到达不恢复前一作者内容', async () => {
    const h = await boot({ resolveTarget: false }), target = h.latest('/spots/51')
    if (transition === 'unload') h.page.onUnload()
    else {
      if (transition === 'logout') { h.app.globalData.logoutVersion++; h.identity(null) }
      else h.identity('102')
      h.page.onShow()
    }
    const snapshot = structuredClone(h.page.data), count = h.writes.length
    h.respond(target, spot(51))
    await flush()
    assert.deepEqual(structuredClone(h.page.data), snapshot)
    assert.equal(h.writes.length, count)
  })
}

test('只有显式选择不关联才清空ID，补取迟到也不能恢复', async () => {
  const h = await pendingRefresh()
  h.page.scenicChange({ detail: { value: '0' } })
  assert.equal(h.page.data.scenicId, '')
  assert.equal(h.page.data.scenicIndex, 0)
  assert.equal(h.page.data.dirty, true)
  h.respond(h.latest('/spots/51'), spot(51))
  await h.refresh
  assert.equal(h.page.data.scenicId, '')
  assert.equal(h.page.data.scenicIndex, 0)
  const saving = h.page.save(), write = h.latest('/me/notes/9', 'PUT')
  assert.equal(write.data.scenicId, '')
  h.respond(write, note('', 2))
  await saving
})

test('候选跨页去重，固定显示的原关联不计入已匹配数量', async () => {
  const h = await boot({ scenicId: '99', total: 52 })
  assertSelected(h, '99')
  assert.equal(h.page.data.spotLoadedCount, 50)
  assert.equal(h.page.data.spotTotal, 52)
  const more = h.page.loadMoreSpots()
  h.respond(h.list(), { items: [spot(50), spot(51)], total: 52, page: 2, size: 50 })
  await more
  const ids = Array.from(h.page.data.spots, row => row.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(h.page.data.spotLoadedCount, 51)
  assert.equal(ids.filter(id => id === '99').length, 1)
  assertSelected(h, '99')
})

test('关键词长度受Catalog API的50字符上限约束', async () => {
  const h = await boot({ id: '' }), pending = search(h, '景'.repeat(60))
  assert.equal(query(h.list()).get('keyword').length, 50)
  h.respond(h.list(), { items: [], total: 0, page: 1, size: 50 })
  await pending
  assert.equal(h.page.data.dirty, false)
})

test('retryScenic旧404不得覆盖移除后重新选中的同一景点', async () => {
  const h = await boot({ scenicId: '3' })
  const retry = h.page.retryScenic(), job = h.latest('/spots/3')
  assert.ok(job)
  h.page.scenicChange({ detail: { value: '0' } })
  choose(h, '3')
  assertSelected(h, '3')
  assert.equal(h.page.data.scenicChecking, false)
  const count = h.writes.length
  h.respond(job, null, 404, 'NOT_FOUND')
  await retry
  assertSelected(h, '3')
  assert.equal(h.page.data.spots[h.page.data.scenicIndex - 1].state, 'READY')
  assert.match(h.page.data.spotNames[h.page.data.scenicIndex], /景点3/)
  assert.equal(h.page.data.scenicNotice, '')
  assert.equal(h.page.data.dirty, true)
  assert.equal(h.writes.length, count)
})

test('retryScenic旧503不得覆盖新搜索返回的已选景点真实名称', async () => {
  const h = await boot({ scenicId: '3' })
  const retry = h.page.retryScenic(), job = h.latest('/spots/3')
  assert.ok(job)
  const pending = search(h, '景点3')
  h.respond(h.list(), { items: [{ ...spot(3), name: '景点3更新名称' }], total: 1, page: 1, size: 50 })
  await pending
  assert.equal(h.page.data.scenicChecking, false)
  const count = h.writes.length
  h.respond(job, null, 503, 'UPSTREAM_TIMEOUT')
  await retry
  assertSelected(h, '3')
  assert.equal(h.page.data.spots[h.page.data.scenicIndex - 1].state, 'READY')
  assert.match(h.page.data.spotNames[h.page.data.scenicIndex], /景点3更新名称/)
  assert.equal(h.page.data.scenicNotice, '')
  assert.equal(h.page.data.dirty, false)
  assert.equal(h.writes.length, count)
})

test('换号后清空景点候选、搜索词、分页计数和查询状态', async () => {
  const h = await boot({ scenicId: '3' }), pending = search(h, '福州')
  h.respond(h.list(), { items: [spot(3)], total: 1, page: 1, size: 50 })
  await pending
  h.identity('102')
  h.page.onShow()
  assert.equal(h.page.data.unavailable, true)
  assert.equal(h.page.data.scenicId, '')
  assert.equal(h.page.data.scenicIndex, 0)
  assert.equal(h.page.data.scenicNotice, '')
  assert.equal(h.page.data.scenicChecking, false)
  assert.equal(h.page.data.spots.length, 0)
  assert.deepEqual(Array.from(h.page.data.spotNames), ['不关联景点'])
  assert.equal(h.page.data.spotKeyword, '')
  assert.equal(h.page.data.spotPage, 0)
  assert.equal(h.page.data.spotTotal, 0)
  assert.equal(h.page.data.spotLoadedCount, 0)
  assert.equal(h.page.data.spotHasMore, false)
  assert.equal(h.page.data.spotLoading, false)
  assert.equal(h.page.data.spotError, '')
})

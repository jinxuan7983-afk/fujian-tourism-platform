const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')
const path = require('node:path')

function setup(deferCallbacks = false, pagePath = 'index/index') {
  const pending = [], scrolls = [], callbacks = [], navigation = []
  const app = { globalData: {}, viewer: null }
  let definition
  const original = Module._load
  Module._load = function (name, ...args) {
    if (name === '../../utils/session') return { get: () => app.viewer }
    if (name === '../../utils/api') return { request: url => new Promise((resolve, reject) => pending.push({ url, resolve, reject })), spot: x => x, media: x => x }
    return original.call(this, name, ...args)
  }
  global.Page = value => { definition = value }
  global.getApp = () => app
  global.wx = { stopPullDownRefresh() {}, pageScrollTo: options => scrolls.push(options), navigateTo: options => navigation.push(options) }
  const file = path.resolve(__dirname, '../miniprogram/pages', pagePath + '.js')
  delete require.cache[file]
  try { require(file) } finally { Module._load = original }
  const page = { ...definition, data: structuredClone(definition.data), setData(values, callback) { Object.assign(this.data, values); if (callback) { if (deferCallbacks) callbacks.push(callback); else callback() } } }
  return { page, pending, scrolls, callbacks, navigation, app }
}
const response = (name, total = 1) => ({ items: [{ id: name }], total })

test('failed first page for a new city cannot append the old city or skip page one', async () => {
  const { page, pending } = setup()
  Object.assign(page.data, { page: 2, items: [{ id: 'old' }], total: 35, hasMore: true })
  const changing = page.selectCity({ currentTarget: { id: 'result-city-picker' }, detail: { value: '2' } })
  pending.shift().reject(new Error('offline'))
  await changing
  page.onReachBottom()
  assert.equal(pending.length, 0)
  assert.deepEqual(page.data.items, [])
  page.retry()
  const first = pending.shift()
  assert.equal(new URLSearchParams(first.url.split('?')[1]).get('page'), '1')
  first.resolve(response('new'))
  await new Promise(setImmediate)
  assert.deepEqual(page.data.items, [{ id: 'new' }])
})

test('changing the activity filter disables pagination until its first page succeeds', async () => {
  const { page, pending } = setup(false, 'content/list')
  Object.assign(page.data, { type: 'activities', page: 2, items: [{ id: 'old' }], total: 35, hasMore: true })
  page.choosePhase({ currentTarget: { dataset: { value: 'ONGOING' } } })
  pending.shift().reject(new Error('offline'))
  await new Promise(setImmediate)
  page.onReachBottom()
  assert.equal(pending.length, 0)
  assert.deepEqual(page.data.items, [])
  page.retry()
  const first = pending.shift()
  const query = new URLSearchParams(first.url.split('?')[1])
  assert.equal(query.get('page'), '1')
  assert.equal(query.get('phase'), 'ONGOING')
  first.resolve(response('new', 11))
  await new Promise(setImmediate)
  page.onReachBottom()
  const next = pending.shift()
  assert.equal(new URLSearchParams(next.url.split('?')[1]).get('page'), '2')
  next.resolve(response('another'))
  await new Promise(setImmediate)
  assert.deepEqual(page.data.items.map(item => item.id), ['new', 'another'])
})

for (const route of ['index/index', 'content/list']) {
  test(`${route} keeps the current results and retries the failed page`, async () => {
    const { page, pending } = setup(false, route)
    Object.assign(page.data, { page: 1, items: [{ id: 'first' }], total: 11, hasMore: true, loading: false })
    page.loadMore()
    const failed = pending.shift()
    assert.equal(new URLSearchParams(failed.url.split('?')[1]).get('page'), '2')
    failed.reject(new Error('offline'))
    await new Promise(setImmediate)
    assert.equal(page.data.error, '')
    assert.equal(page.data.moreError, 'offline')
    assert.equal(page.data.page, 1)
    assert.deepEqual(page.data.items.map(item => item.id), ['first'])
    page.onReachBottom()
    assert.equal(pending.length, 0)
    page.loadMore()
    const retry = pending.shift()
    assert.equal(retry.url, failed.url)
    retry.resolve(response('next', 11))
    await new Promise(setImmediate)
    assert.equal(page.data.moreError, '')
    assert.equal(page.data.page, 2)
    assert.deepEqual(page.data.items.map(item => item.id), ['first', 'next'])
  })
}

test('return from the route retains the loaded search and restores its original scroll once', () => {
  const { page, pending, scrolls, navigation, app } = setup()
  Object.assign(page.data, { searched: true, searchKeyword: '西湖', cityIndex: 1, categoryId: '7', page: 2,
    items: [{ id: '92' }, { id: '93' }] })
  page.onPageScroll({ scrollTop: 638 })
  page.open({ currentTarget: { dataset: { id: '93', fromResults: true } } })
  const context = page.spotSearchFor('93')
  assert.equal(context.label, '返回搜索结果')
  assert.equal(page.spotSearchFor('92'), null)
  navigation[0].success()
  page.onHide()
  app.globalData.spotSearchReturn = context
  page.onShow()
  assert.deepEqual(scrolls, [{ scrollTop: 638, duration: 0 }])
  assert.equal(pending.length, 0)
  assert.deepEqual(page.data.items.map(item => item.id), ['92', '93'])
  assert.equal(page.data.page, 2)
  assert.equal(page.data.cityIndex, 1)
  assert.equal(page.data.categoryId, '7')
  assert.equal(page.data.searchKeyword, '西湖')
  assert.equal(context.active, false)
  assert.equal(app.globalData.spotSearchReturn, undefined)
  page.onShow()
  assert.equal(scrolls.length, 1)
})

test('initial loading stays put and explicit search scrolls to the submitted result', async () => {
  const { page, pending, scrolls } = setup()
  const initial = page.load(true)
  pending.shift().resolve(response('initial'))
  await initial
  assert.equal(scrolls.length, 0)
  page.keywordInput({ detail: { value: ' 厦门 ' } })
  page.search()
  assert.equal(page.data.searchKeyword, '厦门')
  assert.equal(scrolls[0].selector, '#search-results')
  pending.shift().resolve(response('search'))
  await new Promise(setImmediate)
  assert.equal(page.data.total, 1)
  assert.equal(page.data.items[0].id, 'search')
})

test('clear invalidates a pending search and returns to all filters', async () => {
  const { page, pending } = setup()
  page.data.cityIndex = 1
  page.data.categoryId = '7'
  page.keywordInput({ detail: { value: '鼓浪屿' } })
  page.search()
  page.clear()
  assert.equal(page.data.searched, false)
  assert.equal(page.data.keyword, '')
  assert.equal(page.data.cityIndex, 0)
  assert.equal(page.data.categoryId, '')
  assert.match(pending[1].url, /city=&categoryId=&keyword=$/)
  pending[1].resolve(response('all'))
  await new Promise(setImmediate)
  pending[0].resolve(response('stale'))
  await new Promise(setImmediate)
  assert.equal(page.data.items[0].id, 'all')
})

test('city selection loads its own list, scrolls to the results and ignores a repeated selection', async () => {
  const { page, pending, scrolls, callbacks } = setup(true)
  const event = { detail: { value: '1' } }
  const load = page.selectCity(event)
  page.selectCity(event)
  assert.equal(page.data.cityIndex, 1)
  assert.equal(pending.length, 1)
  assert.equal(new URLSearchParams(pending[0].url.split('?')[1]).get('city'), '福州')
  callbacks[0]()
  assert.deepEqual(scrolls.map(scroll => scroll.selector), ['#search-results'])
  pending.shift().resolve(response('福州景点'))
  await load
  assert.equal(page.data.items[0].id, '福州景点')
})

test('choosing a city preserves an unsubmitted draft without filtering by it', async () => {
  const { page, pending } = setup()
  page.keywordInput({ detail: { value: '西湖' } })
  const cityLoad = page.selectCity({ detail: { value: '1' } })
  const cityRequest = pending.shift()
  const cityQuery = new URLSearchParams(cityRequest.url.split('?')[1])
  assert.equal(cityQuery.get('city'), '福州')
  assert.equal(cityQuery.get('keyword'), '')
  assert.equal(page.data.keyword, '西湖')
  assert.equal(page.data.searched, false)
  cityRequest.resolve(response('福州景点'))
  await cityLoad

  const search = page.search()
  const searchRequest = pending.shift()
  assert.equal(new URLSearchParams(searchRequest.url.split('?')[1]).get('keyword'), '西湖')
  assert.equal(page.data.searchKeyword, '西湖')
  searchRequest.resolve(response('福州西湖公园'))
  await search
})

test('city selector beside the results keeps the submitted query, category and viewport', async () => {
  const { page, pending, scrolls } = setup()
  Object.assign(page.data, { cityIndex: 1, categoryId: '7', keyword: '西湖', searchKeyword: '西湖', searched: true })
  const load = page.selectCity({ currentTarget: { id: 'result-city-picker' }, detail: { value: '2' } })
  const request = pending.shift()
  const query = new URLSearchParams(request.url.split('?')[1])
  assert.equal(query.get('city'), '厦门')
  assert.equal(query.get('categoryId'), '7')
  assert.equal(query.get('keyword'), '西湖')
  assert.equal(page.data.keyword, '西湖')
  assert.equal(scrolls.length, 0)
  request.resolve({ items: [], total: 0 })
  await load
})

test('return from a result preserves loaded pages and keeps future refreshes available', () => {
  const { page, pending, scrolls, navigation } = setup()
  const items = [{ id: '92' }, { id: '97' }]
  Object.assign(page.data, { cityIndex: 1, categoryId: '7', keyword: '西湖', searchKeyword: '西湖', searched: true, items, page: 2 })
  page.open({ currentTarget: { dataset: { id: '97', fromResults: true } } })
  assert.equal(navigation[0].url, '/pages/spot/detail?id=97&from=results')
  navigation[0].success()
  page.onHide()
  page.onShow()
  assert.equal(pending.length, 0)
  assert.equal(page.data.items, items)
  assert.equal(page.data.page, 2)
  assert.equal(page.data.searchKeyword, '西湖')
  assert.equal(scrolls.length, 0)
  page.onShow()
  assert.equal(pending.length, 2)
})

test('an old result cannot open while its filters are changing', async () => {
  const { page, pending, navigation } = setup()
  const entry = { currentTarget: { dataset: { id: '92', fromResults: true } } }
  page.data.items = [{ id: '92' }]
  const changed = page.selectCity({ currentTarget: { id: 'result-city-picker' }, detail: { value: '2' } })
  page.open(entry)
  assert.equal(navigation.length, 0)
  pending.shift().resolve(response('93', 11))
  await changed
  page.loadMore()
  page.open({ currentTarget: { dataset: { id: '93', fromResults: true } } })
  assert.equal(navigation.length, 1)
})

test('clearing only the keyword keeps city and category and ignores an older search response', async () => {
  const { page, pending, scrolls, callbacks } = setup(true)
  page.data.cityIndex = 1
  page.data.categoryId = '7'
  page.keywordInput({ detail: { value: '西湖' } })
  const search = page.search()
  const clear = page.clearKeyword()
  assert.equal(page.data.searched, false)
  assert.equal(page.data.keyword, '')
  assert.equal(page.data.searchKeyword, '')
  assert.equal(page.data.cityIndex, 1)
  assert.equal(page.data.categoryId, '7')
  assert.equal(pending.length, 2)
  const query = new URLSearchParams(pending[1].url.split('?')[1])
  assert.equal(query.get('city'), '福州')
  assert.equal(query.get('categoryId'), '7')
  assert.equal(query.get('keyword'), '')
  callbacks[0]()
  assert.equal(scrolls.length, 0)
  pending[1].resolve(response('福州自然风光'))
  await clear
  pending[0].resolve(response('旧搜索'))
  await search
  assert.equal(page.data.items[0].id, '福州自然风光')
})

test('pagination keeps submitted search and stale errors cannot replace newer results', async () => {
  const { page, pending } = setup()
  page.keywordInput({ detail: { value: '海' } }); page.search()
  pending.shift().resolve(response('first', 11))
  await new Promise(setImmediate)
  page.keywordInput({ detail: { value: '山' } })
  page.loadMore()
  assert.match(pending[0].url, /keyword=%E6%B5%B7/)
  page.search()
  pending[1].resolve(response('new'))
  await new Promise(setImmediate)
  pending[0].reject(new Error('old error'))
  await new Promise(setImmediate)
  assert.equal(page.data.error, '')
  assert.equal(page.data.items[0].id, 'new')
})

test('edit keyword returns to the search input while keeping the query and filters', () => {
  const { page, pending, scrolls } = setup()
  page.data.cityIndex = 2
  page.data.categoryId = '7'
  page.keywordInput({ detail: { value: '鼓浪屿' } })
  page.search()
  page.editKeyword()
  assert.equal(scrolls[1].scrollTop, 0)
  scrolls[1].success()
  assert.equal(page.data.searchFocused, true)
  assert.equal(page.data.keyword, '鼓浪屿')
  assert.equal(page.data.searchKeyword, '鼓浪屿')
  assert.equal(page.data.cityIndex, 2)
  assert.equal(page.data.categoryId, '7')
  assert.equal(pending.length, 1)

  page.blurSearch()
  assert.equal(page.data.searchFocused, false)
  page.editKeyword()
  page.search()
  scrolls[2].success()
  assert.equal(page.data.searchFocused, false)
  assert.equal(scrolls[3].selector, '#search-results')
})

test('delayed search callback after clear cannot issue a request or scroll', () => {
  const { page, pending, scrolls, callbacks } = setup(true)
  page.keywordInput({ detail: { value: '海' } }); page.search(); page.clear()
  assert.equal(pending.length, 2)
  callbacks[0]()
  assert.equal(pending.length, 2)
  assert.equal(scrolls.length, 0)
})

test('only the newest search callback can scroll even in reverse order', () => {
  const { page, pending, scrolls, callbacks } = setup(true)
  page.keywordInput({ detail: { value: '海' } }); page.search()
  page.keywordInput({ detail: { value: '山' } }); page.search()
  assert.equal(pending.length, 2)
  assert.match(pending[0].url, /keyword=%E6%B5%B7/)
  assert.match(pending[1].url, /keyword=%E5%B1%B1/)
  callbacks[1](); callbacks[0]()
  assert.equal(pending.length, 2)
  assert.equal(scrolls.length, 1)
})

for (const lifecycle of ['onHide', 'onUnload']) {
  test(`${lifecycle} cancels deferred scrolling without affecting later refresh`, () => {
    const { page, pending, scrolls, callbacks } = setup(true)
    page.keywordInput({ detail: { value: '海' } }); page.search()
    page[lifecycle]()
    callbacks[0]()
    assert.equal(pending.length, 1)
    assert.equal(scrolls.length, 0)
    if (lifecycle === 'onHide') {
      page.onShow()
      assert.equal(pending.length, 3)
    }
  })

  test(`${lifecycle} cancels deferred focus when editing a keyword`, () => {
    const { page, scrolls } = setup()
    page.editKeyword()
    page[lifecycle]()
    scrolls[0].success()
    assert.equal(page.data.searchFocused, false)
  })
}

test('同条件下拉断网保留两页景点，暂停追加，重试成功后清除旧提示', async () => {
  const { page, pending } = setup()
  const first = page.load(true)
  pending.shift().resolve({ items: Array.from({ length: 10 }, (_, id) => ({ id: String(id) })), total: 23 })
  await first
  const second = page.loadMore()
  pending.shift().resolve(response('10', 23))
  await second
  const before = page.data.items
  const refreshed = page.onPullDownRefresh()
  assert.equal(page.data.items.length, 11)
  pending.shift().resolve([])
  pending.shift().reject(Object.assign(new Error('断网'), { requestId: 'failed-refresh' }))
  pending.shift().reject(new Error('推荐断网'))
  await refreshed
  assert.equal(page.data.items, before)
  assert.equal(page.data.page, 2)
  assert.equal(page.data.total, 23)
  assert.equal(page.data.error, '')
  assert.match(page.data.refreshError, /断网/)
  assert.match(page.data.updatedAt, /^\d{2}-\d{2} \d{2}:\d{2}$/)
  assert.equal(page.data.requestId, 'failed-refresh')
  page.onReachBottom()
  assert.equal(pending.length, 0)
  const retry = page.retry()
  const request = pending.shift()
  assert.match(request.url, /page=1/)
  request.resolve(response('updated'))
  await retry
  assert.equal(page.data.refreshError, '')
  assert.equal(page.data.requestId, '')
  assert.deepEqual(page.data.items, [{ id: 'updated' }])
})

for (const field of ['cityIndex', 'categoryId', 'searchKeyword', 'viewer']) {
  test('首页刷新失败不复用其他条件或身份的景点 ' + field, async () => {
    const { page, pending, app } = setup()
    const first = page.load(true)
    pending.shift().resolve(response('old'))
    await first
    if (field === 'viewer') app.viewer = { profile: { id: 'new-account' } }
    else page.data[field] = field === 'cityIndex' ? 2 : 'other'
    const retry = page.load(true)
    assert.equal(page.data.items.length, 0)
    pending.shift().reject(new Error('网络中断'))
    await retry
    assert.equal(page.data.refreshError, '')
    assert.equal(page.data.updatedAt, '')
    assert.match(page.data.error, /网络中断/)
    assert.deepEqual(page.data.items, [])
  })
}

test('刷新期间退出账号后丢弃旧景点和迟到的个性推荐', async () => {
  const { page, pending, app } = setup()
  app.viewer = { profile: { id: '1' } }
  const first = page.load(true)
  pending.shift().resolve(response('first'))
  await first
  const list = page.load(true), recommendations = page.loadRecommendations()
  app.viewer = null
  pending.shift().resolve(response('old'))
  pending.shift().resolve([{ spot: { id: 'previous-viewer' } }])
  await Promise.all([list, recommendations])
  assert.deepEqual(page.data.items, [])
  assert.deepEqual(page.data.recommendations, [])
  assert.equal(page.data.loading, false)
  assert.match(page.data.error, /登录状态/)
})

const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')
const path = require('node:path')

function setup(deferCallbacks = false) {
  const pending = [], scrolls = [], callbacks = []
  let definition
  const original = Module._load
  Module._load = function (name, ...args) {
    if (name === '../../utils/api') return { request: url => new Promise((resolve, reject) => pending.push({ url, resolve, reject })), spot: x => x }
    return original.call(this, name, ...args)
  }
  global.Page = value => { definition = value }
  global.wx = { pageScrollTo: options => scrolls.push(options) }
  const file = path.resolve(__dirname, '../miniprogram/pages/index/index.js')
  delete require.cache[file]
  try { require(file) } finally { Module._load = original }
  const page = { ...definition, data: structuredClone(definition.data), setData(values, callback) { Object.assign(this.data, values); if (callback) { if (deferCallbacks) callbacks.push(callback); else callback() } } }
  return { page, pending, scrolls, callbacks }
}
const response = (name, total = 1) => ({ items: [{ id: name }], total })

test('only an explicit search scrolls and records its submitted keyword', async () => {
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
  page.keywordInput({ detail: { value: '鼓浪屿' } })
  page.search()
  page.clear()
  assert.equal(page.data.searched, false)
  assert.equal(page.data.keyword, '')
  assert.match(pending[1].url, /keyword=$/)
  pending[1].resolve(response('all'))
  await new Promise(setImmediate)
  pending[0].resolve(response('stale'))
  await new Promise(setImmediate)
  assert.equal(page.data.items[0].id, 'all')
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

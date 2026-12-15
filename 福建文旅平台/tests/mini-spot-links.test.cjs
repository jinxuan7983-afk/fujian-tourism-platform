const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const links = require('../miniprogram/utils/spot-links')

const flush = () => new Promise(resolve => setImmediate(resolve))
const event = (kind, id, url) => ({ currentTarget: { dataset: { kind, id, url } } })
const spot = { id: '12', name: '鼓浪屿', favorite: false }
const sources = {
  hotels: { id: '5', name: '关联酒店', address: '示例路', coverUrl: '/images/5' },
  guides: { id: '7', title: '厦门攻略', category: 'GUIDE', summary: '从鼓浪屿出发' },
  notes: { id: '9', title: '岛上散步', excerpt: '海风', authorId: '不需回填到卡片' }
}

function harness(lan = false) {
  let page
  const calls = [], navigations = [], observers = []
  const api = {
    spot: value => ({ ...value }), media: url => 'local:' + url,
    request(url, options) {
      if (url === '/spots/12') return Promise.resolve(spot)
      if (url === '/spots/12/tickets') return Promise.resolve([{ id: '4' }])
      return new Promise((resolve, reject) => calls.push({ url, options, resolve, reject }))
    }
  }
  const deps = {
    '../../utils/api': api,
    '../../utils/session': { get: () => null },
    '../../utils/behavior': { uuid: () => 'test', recordPage() {} },
    '../../utils/spot-photo-credit': { splitPhotoCredit: () => ({ description: '' }) },
    '../../utils/spot-links': links
  }
  const wx = {
    setNavigationBarTitle() {}, hideShareMenu() {}, navigateTo: options => navigations.push(options.url),
    createIntersectionObserver() {
      const observer = {
        relativeToViewport() { return observer },
        observe(selector, show) { assert.equal(selector, '#spot-links'); observer.show = show },
        disconnect() { observer.done = true }
      }
      observers.push(observer)
      return observer
    }
  }
  const filename = path.join(__dirname, '../miniprogram/pages/spot/detail.js')
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: name => deps[name], Page: definition => { page = definition }, wx,
    getCurrentPages: () => [], getApp: () => ({ globalData: { deploymentMode: lan ? 'lan' : 'local' } })
  })
  page.setData = function(patch, complete) {
    for (const [key, value] of Object.entries(patch)) {
      const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.')
      const last = parts.pop()
      const target = parts.reduce((obj, part) => obj[part], this.data)
      target[last] = value
    }
    complete?.()
  }
  return { page, calls, navigations, observers, group: kind => page.data.linkGroups.find(group => group.kind === kind) }
}

test('临近详情底部才加载每类两条公开内容，重复触底不重发，三类入口均能跳转', async () => {
  const h = harness()
  await h.page.onLoad({ id: spot.id })
  assert.equal(h.calls.length, 0)
  assert.equal(h.page.data.ticketStatus, 'ready')
  h.observers[0].show({ intersectionRatio: 0 })
  assert.equal(h.calls.length, 0)
  h.observers[0].show({ intersectionRatio: 0.12 })
  assert.equal(h.observers[0].done, true)
  h.page.onReachBottom()
  assert.deepEqual(h.calls.map(row => row.url), [
    '/hotels?page=1&size=2&scenicId=12',
    '/articles?page=1&size=2&category=GUIDE&scenicId=12',
    '/notes?page=1&size=2&scenicId=12'
  ])
  for (const [index, item] of Object.values(sources).entries()) {
    assert.equal(h.calls[index].options.auth, false)
    h.calls[index].resolve({ items: [item] })
  }
  await flush()
  for (const [kind, item] of Object.entries(sources)) h.page.openLink(event(kind, item.id))
  h.page.openLink(event('hotels', '7'))
  h.page.openLink(event('guides', '7&other=1'))
  assert.deepEqual(h.navigations, ['/pages/hotel/detail?id=5', '/pages/content/detail?type=articles&id=7', '/pages/community/detail?id=9'])
  assert.equal(h.group('notes').items[0].authorId, undefined)
  h.page.linkImageError(event('hotels', '5', 'old'))
  assert.equal(h.group('hotels').items[0].coverUrl, 'local:/images/5')
  h.page.linkImageError(event('hotels', '5', 'local:/images/5'))
  assert.equal(h.group('hotels').items[0].coverUrl, '')
})

test('攻略不混入新闻或无关内容，过滤错配地点、重复数据和非法编号', () => {
  const guide = sources.guides
  const rows = links.cards('guides', { items: [
    { ...guide, id: '11', summary: '厦门泛游' }, { ...guide, id: '13', category: 'NEWS' },
    { ...guide, id: '15', scenicId: '88' }, { ...guide, id: '9?x' }, guide, guide,
    { ...guide, id: '8', title: '鼓浪屿一日游', summary: '小路' }, { ...guide, id: '9' }
  ] }, spot)
  assert.deepEqual(rows.map(row => row.id), ['7', '8'])
  assert.equal(links.listPath('hotels', '12&city=泉州'), '')
  assert.equal(links.listPath('unexpected', '12'), '')
})

test('一组服务异常、另一组暂无内容时保留可用卡片，单独重试不刷新门票', async () => {
  const h = harness()
  await h.page.onLoad({ id: '12' })
  h.page.onReachBottom()
  h.calls[0].resolve({ items: [] })
  h.calls[1].reject(new Error('不可用'))
  h.calls[2].resolve({ items: [sources.notes] })
  await flush()
  assert.equal(h.group('hotels').status, 'ready')
  assert.equal(h.group('hotels').items.length, 0)
  assert.equal(h.group('guides').status, 'error')
  assert.equal(h.group('notes').items[0].id, '9')
  assert.equal(h.page.data.error, '')
  assert.equal(h.page.data.tickets.length, 1)
  const retry = h.page.retryLinks(event('guides'))
  h.page.retryLinks(event('guides'))
  assert.equal(h.calls.length, 4)
  assert.equal(h.calls[3].url, h.calls[1].url)
  h.calls[3].resolve({ items: [sources.guides] })
  await retry
  assert.equal(h.group('guides').status, 'ready')
})

test('下拉刷新与离开详情后，旧观察器和请求不得覆盖新内容', async () => {
  const h = harness()
  await h.page.onLoad({ id: '12' })
  const old = h.page.loadLinkGroup('notes')
  await h.page.load()
  assert.equal(h.observers[0].done, true)
  h.observers[0].show({ intersectionRatio: 1 })
  assert.equal(h.calls.length, 1)
  h.calls[0].resolve({ items: [sources.notes] })
  await old
  assert.equal(h.group('notes').status, 'idle')
  const pending = h.page.loadLinkGroup('notes')
  h.page.onUnload()
  h.calls[1].resolve({ items: [sources.notes] })
  await pending
  assert.equal(h.group('notes').items.length, 0)
  assert.equal(h.observers[1].done, true)
})

test('局域网只读预览不加载酒店、攻略或社区，不注册观察器', async () => {
  const h = harness(true)
  await h.page.onLoad({ id: '12' })
  h.page.onReachBottom()
  await h.page.retryLinks(event('hotels'))
  h.page.openLink(event('notes', '9'))
  assert.equal(h.page.data.linkGroups.length, 0)
  assert.equal(h.observers.length + h.calls.length + h.navigations.length, 0)
})

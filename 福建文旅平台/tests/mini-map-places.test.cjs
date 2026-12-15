const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const places = require('../miniprogram/utils/map-places')

const source = ext => fs.readFileSync(path.join(__dirname, '../miniprogram/pages/map/index.' + ext), 'utf8')
const spot = { id: 7, name: '鼓山', latitude: 26.06, longitude: 119.38 }
const station = { name: '福州站', address: '福州市晋安区', latitude: 26.1158, longitude: 119.319 }
const tap = dataset => ({ currentTarget: { dataset } })
const keyword = value => ({ detail: { value } })
const profile = id => id ? { profile: { id, nickname: 'private-display-name' }, token: 'private-session' } : null
const flush = () => new Promise(resolve => setImmediate(resolve))

async function ready(id = 1, store = new Map()) {
  let definition
  const h = { store, id, calls: [], opened: [], notices: [], runtime: { apiBase: 'http://127.0.0.1:8081/api/v1' } }
  h.wx = {
    getStorageSync: key => structuredClone(store.get(key)),
    setStorageSync: (key, value) => store.set(key, structuredClone(value)),
    removeStorageSync: key => store.delete(key),
    openLocation: parameters => h.opened.push(parameters),
    showToast: event => h.notices.push(event.title),
    getLocation: event => event.success({ latitude: 26.2, longitude: 119.2 })
  }
  const api = {
    request(url) {
      h.calls.push(url)
      if (url === '/map/spots') return Promise.resolve({ items: [spot] })
      if (url.startsWith('/map/places?')) return Promise.resolve({ items: [station] })
      if (url.startsWith('/spots/')) return h.lookup(url)
      throw Error('Unexpected request ' + url)
    }
  }
  vm.runInNewContext(source('js'), {
    getApp: () => ({ globalData: h.runtime }), wx: h.wx, Page: value => { definition = value },
    require: name => name.endsWith('/api') ? api : name.endsWith('/session') ? { get: () => profile(h.id) }
      : require('../miniprogram/utils/' + path.basename(name))
  })
  h.p = { ...definition, data: structuredClone(definition.data), setData(patch) { Object.assign(this.data, patch) } }
  h.p.onLoad()
  h.p.onShow()
  await flush()
  return h
}

function searchSpot(p, field = 'target') {
  p.openPlaceSearch(tap({ field }))
  p.changePlaceKeyword(keyword('鼓'))
  p.pickPlaceResult(tap({ key: p.data.placeResults[0].key }))
}

test('仅保留用户点选的搜索结果，过滤定位、手动落点和未处理输入', async () => {
  const { p, store } = await ready()
  p.useCurrent()
  p.startPickOrigin()
  p.pickOrigin({ detail: { latitude: 26.8, longitude: 119.9 } })
  p.openPlaceSearch(tap({ field: 'target' }))
  p.changePlaceKeyword(keyword('未选择的地址'))
  p.closePlaceSearch()
  p.focusSpot(7)
  assert.equal(store.size, 0)
  searchSpot(p)
  searchSpot(p, 'origin')
  assert.equal(store.size, 1)
  assert.deepEqual([...store.values()][0].history, [{ id: '7', key: 'spot-7', name: '鼓山' }])
  assert.doesNotMatch(JSON.stringify([...store]), /private-|未选择|119\.9|latitude|longitude/)
  p.clearPlaceHistory()
  assert.equal(store.size, 0)
})

test('终点与搜索历史均有微信地图入口，无需先定位或请求路线', async () => {
  const { p, opened, calls, notices, wx } = await ready()
  const wxml = source('wxml')
  assert.match(wxml, /id="map-open-target"[^>]*bindtap="openInMap"/)
  assert.match(wxml, /bindtap="reusePlace"[^>]*data-navigate="{{true}}"/)
  assert.match(wxml, /bindtap="toggleSavedTarget"/)
  assert.match(wxml, /bindtap="openSavedPlaces"/)
  searchSpot(p)
  p.openInMap()
  p.clearTarget()
  p.openSavedPlaces()
  await p.reusePlace(tap({ key: 'spot-7', navigate: true }))
  assert.deepEqual(opened.map(value => value.name), ['鼓山', '鼓山'])
  assert.equal(p.data.origin, null)
  assert.equal(p.data.target, null)
  assert.deepEqual(calls, ['/map/spots'])
  opened[1].fail()
  assert.match(notices.pop(), /无法打开/)
  wx.openLocation = () => { throw Error('unavailable') }
  await p.reusePlace(tap({ key: 'spot-7', navigate: true }))
  assert.match(notices.pop(), /无法打开/)
})

test('地图地点跨页面恢复，历史与收藏各自可删除，重新用作起点或终点', async () => {
  const { p, store } = await ready()
  p.openPlaceSearch(tap({ field: 'target' }))
  p.changePlaceKeyword(keyword(station.name))
  await p.searchPlaces()
  const key = p.data.placeResults[0].key
  p.pickPlaceResult(tap({ key }))
  p.toggleSavedTarget()
  assert.equal(p.data.targetSaved, true)
  const h = await ready(1, store)
  const page = h.p
  page.openPlaceSearch(tap({ field: 'origin' }))
  page.clearPlaceHistory()
  assert.equal(page.data.placeShelf.favorites.length, 1)
  page.showPlaceTab(tap({ tab: 'favorites' }))
  await page.reusePlace(tap({ key }))
  assert.equal(page.data.originText, station.name)
  page.openSavedPlaces()
  await page.reusePlace(tap({ key }))
  assert.equal(page.data.targetSaved, true)
  assert.equal(page.data.sameEndpoints, true)
  assert.equal(page.data.target.address, station.address)
  assert.deepEqual(h.calls, ['/map/spots'])
  page.openSavedPlaces()
  page.removePlace(tap({ key }))
  assert.equal(page.data.targetSaved, false)
  assert.equal(page.data.placeShelf.history.length, 1)
  page.clearPlaceHistory()
  assert.equal(store.size, 0)
})

test('历史上限 8，地点收藏上限 20，重复选择提前且收藏满时不会挤掉旧项', async () => {
  const { p, notices } = await ready()
  for (let n = 1; n <= 21; n++) {
    const item = { ...spot, id: n, name: '地点' + n }
    p.rememberPlace(item)
    p.focusSpot(n, false, item)
    p.toggleSavedTarget()
  }
  assert.equal(p.data.placeShelf.history.length, 8)
  p.rememberPlace({ ...spot, id: 14 })
  assert.deepEqual(p.data.placeShelf.history.map(item => item.id), ['14', '21', '20', '19', '18', '17', '16', '15'])
  assert.equal(p.data.placeShelf.favorites.length, 20)
  assert.equal(p.data.placeShelf.favorites.at(-1).id, '1')
  assert.equal(p.data.targetSaved, false)
  assert.match(notices.pop(), /20/)
  p.focusSpot(7)
  p.toggleSavedTarget()
  assert.equal(p.data.placeShelf.favorites.length, 19)
  assert.equal(p.data.targetSaved, false)
})

test('游客只保留内存记录，切换账号、运行环境或退出时清空旧端点和路线', async () => {
  const h = await ready(null)
  const { p, store } = h
  searchSpot(p)
  p.toggleSavedTarget()
  assert.equal(p.data.placeShelf.favorites.length, 1)
  assert.equal(store.size, 0)
  h.id = 1
  p.onShow()
  assert.equal(p.data.placeShelf.favorites.length, 0)
  assert.equal(p.data.target, null)
  p.useCurrent()
  searchSpot(p)
  p.toggleSavedTarget()
  p.setData({ route: { points: [spot] }, polyline: [{ points: [spot] }] })
  h.id = 2
  p.onHide()
  p.onShow()
  assert.equal(p.data.placeShelf.history.length, 0)
  assert.equal(p.data.placeShelf.favorites.length, 0)
  assert.equal(p.data.targetSaved, false)
  assert.equal(p.data.target, null)
  assert.equal(p.data.origin, null)
  assert.equal(p.data.route, null)
  assert.equal(p.data.polyline.length, 0)
  h.id = 1
  p.onShow()
  assert.equal(p.data.placeShelf.favorites.length, 1)
  const original = h.runtime.apiBase
  h.runtime.apiBase = 'http://127.0.0.1:18080/api/v1'
  p.onShow()
  assert.equal(p.data.placeShelf.history.length, 0)
  h.runtime.apiBase = original
  p.onShow()
  p.openSavedPlaces()
  h.id = null
  await p.reusePlace(tap({ key: 'spot-7', navigate: true }))
  assert.equal(h.opened.length, 0)
  assert.equal(p.data.placeShelf.history.length, 0)
  assert.equal(store.size, 1)
})

test('缺失的景点需重新解析，过期响应、已下架和坐标异常不触发导航', async () => {
  const h = await ready()
  const { p, opened, notices } = h
  searchSpot(p)
  p.clearTarget()
  p.setData({ spots: [], cityIndex: 2 })
  p.openSavedPlaces()
  let release
  h.lookup = () => new Promise(resolve => { release = resolve })
  const event = tap({ key: 'spot-7', navigate: true })
  const pending = p.reusePlace(event)
  p.changePlaceKeyword(keyword('其他地方'))
  release(spot)
  await pending
  assert.equal(opened.length, 0)
  p.changePlaceKeyword(keyword(''))
  h.lookup = async () => { throw Object.assign(Error(), { statusCode: 404 }) }
  await p.reusePlace(event)
  assert.match(notices.pop(), /不可用/)
  h.lookup = async () => ({ ...spot, latitude: 99 })
  await p.reusePlace(event)
  assert.equal(opened.length, 0)
  h.lookup = async () => ({ ...spot, latitude: 26.35 })
  await p.reusePlace(event)
  assert.equal(opened[0].latitude, 26.35)
  assert.equal(p.data.target, null)
})

test('存储异常及损坏条目不能写入伪造收藏，也不会妨碍正常选点', async () => {
  const { p, wx, notices } = await ready()
  wx.setStorageSync = () => { throw Error('quota') }
  searchSpot(p)
  assert.equal(p.data.target.name, spot.name)
  assert.equal(p.data.placeShelf.history.length, 0)
  p.toggleSavedTarget()
  assert.equal(p.data.targetSaved, false)
  assert.match(notices.pop(), /保存失败/)
  const invalid = [null, { name: '伪造', id: '..' }, { ...station, isPlace: true, latitude: 80 }, { ...spot, id: -1 }]
  const parsed = places.read({ getStorageSync: () => ({ history: invalid, favorites: [...invalid, spot, spot] }) }, 'shelf')
  assert.deepEqual(parsed.history, [])
  assert.equal(parsed.favorites.length, 1)
})

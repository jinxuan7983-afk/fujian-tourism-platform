const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const maps = require('../miniprogram/utils/map')
const flush = () => new Promise(resolve => setImmediate(resolve))

const originSpot = { id: 1, name: '三坊七巷', latitude: 26.08, longitude: 119.29 }
const targetSpot = { id: 2, name: '鼓山', latitude: 26.06, longitude: 119.38 }
const station = { name: '福州站', address: '福州市晋安区华林路502号', latitude: 26.1158, longitude: 119.319 }
const fieldEvent = (field, value = '') => ({ currentTarget: { dataset: { field } }, detail: { value } })
const resultEvent = key => ({ currentTarget: { dataset: { key } } })

function setup() {
  let definition, location
  const requestUrls = [], searches = [], routes = [], navigations = [], locationsShown = []
  const api = {
    request(url) {
      requestUrls.push(url)
      if (url.startsWith('/map/spots')) return Promise.resolve({ items: [originSpot, targetSpot] })
      const queue = url.startsWith('/map/places') ? searches : routes
      return new Promise((resolve, reject) => queue.push({ resolve, reject }))
    }
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/map/index.js'), 'utf8'), {
    require: name => name.endsWith('/session') ? { get: () => null }
      : name.endsWith('/map-places') ? require('../miniprogram/utils/map-places')
      : name.endsWith('/spot-search-return') ? require('../miniprogram/utils/spot-search-return') : name.endsWith('/map') ? maps : api,
    Page: value => { definition = value },
    getApp: () => ({ globalData: {} }),
    wx: {
      getLocation: value => { location = value },
      showToast() {}, pageScrollTo() {}, hideKeyboard() {},
      navigateTo: value => navigations.push(value.url),
      openLocation: value => locationsShown.push(value)
    }
  })
  const page = {
    ...definition,
    data: structuredClone(definition.data),
    setData(patch, callback) { Object.assign(this.data, patch); callback?.() }
  }
  page.onLoad()
  return { page, requestUrls, searches, routes, navigations, locationsShown, location: () => location }
}

function enterName(page, field, value) {
  page.openPlaceSearch(fieldEvent(field))
  page.changePlaceKeyword(fieldEvent(field, value))
}

function pickName(page, name) {
  const result = page.data.placeResults.find(item => item.name === name)
  assert.ok(result, '可选择搜索结果 ' + name)
  page.pickPlaceResult(resultEvent(result.key))
}

test('输入景点名称即可选择两端、定位地图并保留已有浏览筛选和出行方式', async () => {
  const h = setup(), p = h.page; await flush()
  p.changeKeyword({ detail: { value: '自然' } })
  p.changeMode({ currentTarget: { dataset: { mode: 'DRIVING' } } })

  enterName(p, 'origin', ' 三坊 ')
  assert.deepEqual(Array.from(p.data.placeResults, item => item.spotId), [originSpot.id])
  p.pickPlaceResult(resultEvent('unknown-key'))
  assert.equal(p.data.origin, null)
  pickName(p, originSpot.name)
  assert.equal(p.data.originText, originSpot.name)
  assert.equal(p.data.latitude, originSpot.latitude)
  assert.equal(p.data.placeField, '')

  enterName(p, 'target', '鼓山')
  pickName(p, targetSpot.name)
  assert.equal(p.data.target.id, targetSpot.id)
  assert.equal(p.data.latitude, targetSpot.latitude)
  assert.equal(p.data.longitude, targetSpot.longitude)
  assert.equal(p.data.spotKeyword, '自然')
  assert.equal(p.data.mode, 'DRIVING')
  assert.deepEqual(h.requestUrls, ['/map/spots'])
})

test('地点搜索过滤无效坐标，选站点后保留终点并按坐标规划路线', async () => {
  const h = setup(), p = h.page; await flush()
  await p.changeCity({ detail: { value: '1' } })
  p.commitOrigin(originSpot, originSpot.name)
  enterName(p, 'target', ' 福州站 ')
  assert.equal(h.searches.length, 0)
  const query = p.searchPlaces()
  const params = new URL(h.requestUrls.at(-1), 'https://example.invalid').searchParams
  assert.equal(params.get('keyword'), '福州站')
  assert.equal(params.get('city'), '福州')
  assert.equal(p.data.placeStatus, 'loading')
  h.searches[0].resolve({ items: [
    station, { ...station, name: '纬度无效地点', latitude: 999 },
    { ...station, name: '经度不存在地点', longitude: null }
  ] })
  await query
  assert.equal(p.data.placeStatus, 'done')
  assert.deepEqual(Array.from(p.data.placeResults, item => item.name), [station.name])

  pickName(p, station.name)
  assert.equal(p.data.target.isPlace, true)
  assert.equal(p.data.target.name, station.name)
  assert.equal(p.data.placeField, '')
  assert.equal(p.data.latitude, station.latitude)
  assert.equal(p.data.longitude, station.longitude)
  assert.ok(p.data.markers.some(marker => Number.isInteger(marker.id) &&
    marker.latitude === station.latitude && marker.longitude === station.longitude))
  p.openSpot()
  assert.deepEqual(h.navigations, [])
  p.openInMap()
  assert.equal(h.locationsShown[0].address, station.address)

  await p.changeCity({ detail: { value: '0' } })
  assert.equal(p.data.target.name, station.name)
  const routePending = p.plan()
  const routeUrl = new URL(h.requestUrls.at(-1), 'https://example.invalid')
  assert.equal(routeUrl.pathname, '/routes')
  assert.equal(routeUrl.searchParams.has('toSpotId'), false)
  assert.equal(Number(routeUrl.searchParams.get('toLatitude')), station.latitude)
  assert.equal(Number(routeUrl.searchParams.get('toLongitude')), station.longitude)
  h.routes[0].resolve({ distanceMeters: 5100, durationSeconds: 900, points: [originSpot, station], steps: [] })
  await routePending
  assert.ok(p.data.route)
  assert.equal(p.data.polyline.length, 1)
})

test('在线搜索失败时保留可定位的已加载景点，清空名称不请求地图服务', async () => {
  const h = setup(), p = h.page; await flush()
  enterName(p, 'origin', '   ')
  await p.searchPlaces()
  assert.equal(h.searches.length, 0)
  enterName(p, 'origin', '三坊')
  const pending = p.searchPlaces()
  h.searches[0].reject(new Error('地图地点搜索暂时不可用'))
  await pending
  assert.equal(p.data.placeStatus, 'error')
  assert.ok(p.data.placeError)
  pickName(p, originSpot.name)
  assert.equal(p.data.originText, originSpot.name)
})

test('更改名称、另一端、城市或离开导览会忽略过时地点搜索结果', async t => {
  const changes = {
    输入新名称: p => p.changePlaceKeyword(fieldEvent('origin', '鼓山')),
    切换搜索端: p => enterName(p, 'target', '鼓山'),
    切换城市: p => p.changeCity({ detail: { value: '1' } }),
    离开导览: p => { p.onHide(); p.onShow() }
  }
  for (const [change, apply] of Object.entries(changes)) await t.test(change, async () => {
    const h = setup(), p = h.page; await flush()
    enterName(p, 'origin', '福州站')
    const pending = p.searchPlaces()
    await apply(p)
    h.searches[0].resolve({ items: [station] })
    await pending
    assert.notEqual(p.data.placeStatus, 'loading')
    assert.ok(!p.data.placeResults.some(item => item.name === station.name))
    assert.equal(p.data.origin, null)
    assert.equal(p.data.target, null)
  })
})

test('名称选起点会覆盖手动定位意图，旧定位与旧规划无法接管端点或视野', async () => {
  const h = setup(), p = h.page; await flush()
  p.focusSpot(2)
  p.commitOrigin(originSpot, originSpot.name)
  const pending = p.plan()
  p.useCurrent()
  enterName(p, 'origin', '福州站')
  const query = p.searchPlaces()
  h.searches[0].resolve({ items: [station] })
  await query
  pickName(p, station.name)
  h.location().success({ latitude: 26.2, longitude: 119.2 })
  h.routes[0].resolve({ distanceMeters: 5100, durationSeconds: 900, points: [originSpot, targetSpot], steps: [] })
  await pending
  assert.equal(p.data.originText, station.name)
  assert.equal(p.data.target.id, targetSpot.id)
  assert.equal(p.data.latitude, station.latitude)
  assert.equal(p.data.route, null)
})

test('打开任一名称搜索会停掉尚未返回的规划，取消搜索保留已有路线', async () => {
  const h = setup(), p = h.page; await flush()
  p.focusSpot(2); p.commitOrigin(originSpot, originSpot.name)
  const pending = p.plan(), viewport = p._viewportSequence
  enterName(p, 'target', '三坊')
  assert.equal(p.data.planning, false)
  assert.ok(p._viewportSequence > viewport)
  h.routes[0].resolve({ points: [originSpot, targetSpot], steps: [] })
  await pending
  assert.equal(p.data.route, null)
  assert.equal(p.data.placeField, 'target')
  assert.equal(p.data.plannerExpanded, true)
  p.closePlaceSearch()

  const completed = { provider: 'OSRM', points: [] }
  p.setData({ route: completed, routeText: { distanceText: '1公里' } })
  enterName(p, 'origin', '福州站')
  p.closePlaceSearch()
  assert.equal(p.data.route, completed)
  assert.equal(p.data.originText, originSpot.name)
  assert.equal(p.data.target.id, targetSpot.id)
})

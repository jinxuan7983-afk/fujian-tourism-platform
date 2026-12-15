const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const maps = require('../miniprogram/utils/map')

const read = file => fs.readFileSync(path.join(__dirname, '..', 'miniprogram', file), 'utf8')

test('定位声明符合微信权限键约定，手动选点不强制获取位置', () => {
  const config = JSON.parse(read('app.json'))
  assert.ok(config.permission['scope.userLocation'].desc.trim())
  assert.ok(config.permission['scope.userLocation'].desc.length <= 30)
  assert.equal(config.permission['.userLocation'], undefined)
  assert.ok(config.requiredPrivateInfos.includes('getLocation'))
})

test('地图工具统一距离与时长单位，边界不出现负数或猜测', () => {
  assert.equal(maps.formatDistance(0), '0 米')
  assert.equal(maps.formatDistance(999), '999 米')
  assert.equal(maps.formatDistance(1000), '1.0 公里')
  assert.equal(maps.formatDistance(1523.4), '1.5 公里')
  assert.equal(maps.formatDuration(1), '1 秒')
  assert.equal(maps.formatDuration(59.4), '59 秒')
  assert.equal(maps.formatDuration(60), '1 分钟')
  assert.equal(maps.formatDuration(1110), '19 分钟')
  assert.equal(maps.formatDuration(3600), '1 小时')
  assert.equal(maps.formatDuration(3900), '1 小时 5 分钟')
  assert.equal(maps.formatDuration(7199), '2 小时')
  assert.equal(maps.formatDuration(-3), '—')
  assert.equal(maps.validCoordinate(26.08, 119.29), true)
  assert.equal(maps.validCoordinate(2.9, 119.29), false)
  assert.equal(maps.validCoordinate(26.08, 137), false)
  assert.equal(maps.validCoordinate('x', 119), false)
  assert.equal(maps.inFujian(26.08, 119.29), true)
  assert.equal(maps.inFujian(22.54, 114.06), false)
  assert.equal(maps.coordinateText({ latitude: 26.0806, longitude: 119.2965 }), '26.080600, 119.296500')
  assert.ok(maps.distanceKm({ latitude: 26.0806, longitude: 119.2965 }, { latitude: 26.0908, longitude: 119.291 }) < 2)
  assert.ok(maps.distanceKm({ latitude: 22.54, longitude: 114.06 }, { latitude: 26.0908, longitude: 119.291 }) > 400)
  assert.equal(maps.routeQuery(null, { id: '1' }, 'WALKING'), '')
  assert.equal(maps.routeQuery({ latitude: 26.0806, longitude: 119.2965 }, { id: '1' }, 'FLYING'), '')
  assert.equal(maps.routeQuery({ latitude: 26.0806, longitude: 119.2965 }, { id: 'abc' }, 'WALKING'), '')
  assert.equal(maps.routeQuery({ latitude: 26.0806, longitude: 119.2965 }, { id: '494' }, 'WALKING'),
    '/routes?fromLatitude=26.080600&fromLongitude=119.296500&toSpotId=494&mode=WALKING')
})

function mapHarness(options = {}) {
  let definition
  const requests = [], toasts = [], navigations = [], locations = [], clipboards = [], app = { globalData: { mapTargetId: '' } }
  let responder = options.responder || (async url => url.startsWith('/map/spots')
    ? { items: [
      { id: '493', name: 'M4演示·三坊七巷', latitude: 26.0806, longitude: 119.2965, categoryName: '历史人文' },
      { id: '494', name: 'M4演示·福州西湖公园', latitude: 26.0908, longitude: 119.2910, categoryName: '自然风光' }
    ], truncated: false }
    : { mode: 'WALKING', distanceMeters: 1523, durationSeconds: 1110, points: [{ latitude: 26.0806, longitude: 119.2965 }, { latitude: 26.086, longitude: 119.294 }], steps: [{ instruction: '沿南后街向北步行', distanceMeters: 300 }] })
  vm.runInNewContext(read('pages/map/index.js'), {
    require: name => name.endsWith('/session') ? { get: () => null }
      : name.endsWith('/map-places') ? require('../miniprogram/utils/map-places')
      : name.endsWith('/spot-search-return') ? require('../miniprogram/utils/spot-search-return') : name.endsWith('/map') ? maps : { request: async (url) => { requests.push(url); return responder(url) }, media: value => value },
    Page: value => { definition = value },
    getApp: () => app,
    wx: {
      showToast: value => toasts.push(value.title), setClipboardData: value => clipboards.push(value.data),
      getLocation: value => options.location ? options.location(value) : value.success({ latitude: 26.079, longitude: 119.295 }),
      navigateTo: value => navigations.push(value.url), switchTab() {},
      openLocation: value => locations.push(value)
    },
    console
  })
  const page = { ...definition, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value) } }
  return { page, requests, toasts, navigations, locations, clipboards, app, respond: value => { responder = value } }
}
const flush = () => new Promise(resolve => setImmediate(resolve))

test('地图页按城市加载标注，超出上限时提示缩小范围', async () => {
  const h = mapHarness()
  h.page.onLoad(); await flush()
  assert.equal(h.page.data.markers.length, 2)
  assert.equal(h.page.data.markers[0].id, 493)
  assert.equal(h.page.data.origin, null)
  assert.equal(h.page.data.originText, '请选择起点')
  h.page.changeCity({ detail: { value: 1 } }); await flush()
  assert.equal(h.requests[1], '/map/spots?city=' + encodeURIComponent('福州'))
  h.respond(async () => ({ items: [], truncated: true }))
  h.page.changeCity({ detail: { value: 2 } }); await flush()
  assert.equal(h.page.data.truncated, true)
  assert.equal(h.page.data.spots.length, 0)
})

test('拒绝定位后仍可在地图手选起点，未选起点不发起路线请求', async () => {
  const h = mapHarness({ location: value => value.fail({ errMsg: 'auth deny' }) })
  h.page.onLoad(); await flush()
  h.page.useCurrent(); await flush()
  assert.match(h.toasts.pop(), /已拒绝定位/)
  assert.equal(h.page.data.origin, null)
  h.page.plan(); await flush()
  assert.match(h.toasts.pop(), /请先选择起点/)
  assert.equal(h.requests.filter(url => url.startsWith('/routes')).length, 0)
  assert.match(h.page.data.locationError, /手动选起点/)
  h.page.startPickOrigin()
  h.page.pickOrigin({ detail: { latitude: 26.081, longitude: 119.297 } })
  assert.equal(h.page.data.originText, '地图选点')
})

test('选择目标后规划路线显示距离耗时并绘制折线，失败时保留起终点', async () => {
  const h = mapHarness()
  h.page.onLoad(); await flush()
  h.page.useCurrent(); await flush()
  h.page.pickSpot({ currentTarget: { dataset: { id: '494' } } })
  assert.equal(h.page.data.target.name, 'M4演示·福州西湖公园')
  await h.page.plan()
  const routeUrl = h.requests.find(url => url.startsWith('/routes'))
  assert.match(routeUrl, /toSpotId=494/)
  assert.match(routeUrl, /mode=WALKING/)
  assert.equal(h.page.data.routeText.distanceText, '1.5 公里')
  assert.equal(h.page.data.routeText.durationText, '19 分钟')
  assert.equal(h.page.data.polyline.length, 1)
  assert.equal(h.page.data.polyline[0].points.length, 2)

  h.respond(async () => { throw Object.assign(new Error('两地之间暂未找到可行路线'), { code: 'NO_ROUTE', statusCode: 422, requestId: 'r-1' }) })
  await h.page.plan()
  assert.match(h.page.data.routeError, /暂未找到可行路线/)
  assert.equal(h.page.data.originText, '当前位置')
  assert.equal(h.page.data.target.id, '494')
  assert.equal(h.page.data.requestId, 'r-1')
  assert.equal(h.page.data.polyline.length, 0)
})

test('从景点详情进入导览时自动选中目标景点', async () => {
  const h = mapHarness()
  h.page.onLoad(); await flush()
  h.app.globalData.mapTargetId = '494'
  h.page.onShow()
  assert.equal(h.page.data.target.id, '494')
  assert.equal(h.page.data.scale, 14)
  assert.equal(h.app.globalData.mapTargetId, '')
})

test('列表截断时按编号取详情，断网重试仍能标出列表外的终点', async () => {
  let offline = true
  const h = mapHarness({ responder: async url => {
    if (url === '/map/spots') return { items: [], truncated: true }
    assert.equal(url, '/spots/201')
    if (offline) throw new Error('offline')
    return { id: '201', name: '目标景点', latitude: 26.09, longitude: 119.29 }
  } })
  h.app.globalData.mapTargetId = '201'
  h.page.onLoad(); h.page.onShow(); await flush()
  assert.equal(h.page.data.error, 'offline')
  offline = false
  await h.page.retry()
  assert.equal(h.page.data.target.id, '201')
  assert.equal(h.page.data.targetOutsideList, true)
  assert.equal(h.page.data.markers[0].id, 201)
})

test('截断地图中较旧的详情响应不会覆盖刚带入的新终点', async () => {
  const answers = {}
  const h = mapHarness({ responder: url => url === '/map/spots'
    ? Promise.resolve({ items: [], truncated: true })
    : new Promise(resolve => { answers[url] = resolve }) })
  h.app.globalData.mapTargetId = '201'
  h.page.onLoad(); h.page.onShow(); await flush()
  h.app.globalData.mapTargetId = '202'; h.page.onShow(); await flush()
  answers['/spots/202']({ id: '202', latitude: 26.09, longitude: 119.29 })
  await flush()
  answers['/spots/201']({ id: '201', latitude: 26.08, longitude: 119.28 })
  await flush()
  assert.equal(h.page.data.target.id, '202')
  assert.equal(h.page.data.loading, false)
})

test('首次进入地图等待列表后再选中景点，加载失败重试仍保留目标', async () => {
  let release
  const h = mapHarness({ responder: () => new Promise(resolve => { release = resolve }) })
  h.app.globalData.mapTargetId = '494'
  h.page.onLoad(); h.page.onShow()
  assert.equal(h.page.data.target, null)
  release({ items: [{ id: '494', latitude: 26.09, longitude: 119.29 }] }); await flush()
  assert.equal(h.page.data.target.id, '494')
  assert.equal(h.page.data.scale, 14)

  const retry = mapHarness({ responder: async () => { throw new Error('网络不可用') } })
  retry.app.globalData.mapTargetId = '494'
  retry.page.onLoad(); retry.page.onShow(); await flush()
  assert.match(retry.page.data.error, /网络不可用/)
  retry.respond(async () => ({ items: [{ id: '494', latitude: 26.09, longitude: 119.29 }] }))
  retry.page.retry(); await flush()
  assert.equal(retry.page.data.target.id, '494')
})

test('城市筛选不包含详情目标时重新取全省列表，过期响应不能覆盖新目标', async () => {
  const h = mapHarness()
  h.page.onLoad(); await flush()
  h.page.setData({ cityIndex: 2, spots: [] })
  h.app.globalData.mapTargetId = '494'; h.page.onShow(); await flush()
  assert.equal(h.page.data.cityIndex, 0)
  assert.equal(h.requests.at(-1), '/map/spots')
  assert.equal(h.page.data.target.id, '494')

  const pending = []
  h.respond(() => new Promise(resolve => pending.push(resolve)))
  h.page.changeCity({ detail: { value: 1 } })
  h.app.globalData.mapTargetId = '494'; h.page.onShow()
  pending[1]({ items: [{ id: '494', latitude: 26.09, longitude: 119.29 }] }); await flush()
  pending[0]({ items: [{ id: '1', latitude: 26.09, longitude: 119.29 }] }); await flush()
  assert.equal(h.page.data.spots[0].id, '494')
  assert.equal(h.page.data.target.id, '494')
  assert.equal(h.page.data.cityIndex, 0)
})

const mapRoute = (mode = 'WALKING') => ({ mode, provider: 'CONTROLLED_TEST', distanceMeters: 1200, durationSeconds: 600,
  points: [{ latitude: 26.08, longitude: 119.29 }, { latitude: 26.09, longitude: 119.30 }], steps: [] })
async function pendingMapRoute() {
  const h = mapHarness(), jobs = []
  h.page.onLoad(); await flush()
  h.page.startPickOrigin()
  h.page.pickOrigin({ detail: { latitude: 26.08, longitude: 119.29 } })
  h.page.focusSpot('493')
  h.respond(url => url.startsWith('/map/spots') ? Promise.resolve({ items: h.page.data.spots })
    : new Promise((resolve, reject) => jobs.push({ resolve, reject })))
  return { ...h, jobs }
}

test('更换路线输入后，迟到的旧路线不能显示在新的选择下', async t => {
  const edits = {
    '目标': page => page.focusSpot('494'),
    '起点': page => { page.startPickOrigin(); page.pickOrigin({ detail: { latitude: 26.082, longitude: 119.292 } }) },
    '方式': page => page.changeMode({ currentTarget: { dataset: { mode: 'DRIVING' } } }),
    '清除目标': page => page.clearTarget(),
    '清除起点': page => page.clearOrigin(),
    '城市': page => page.changeCity({ detail: { value: 1 } })
  }
  for (const [name, edit] of Object.entries(edits)) await t.test(name, async () => {
    const h = await pendingMapRoute(), old = h.page.plan()
    edit(h.page); h.jobs[0].resolve(mapRoute()); await old; await flush()
    assert.equal(h.page.data.route, null)
    assert.equal(h.page.data.routeText, null)
    assert.equal(h.page.data.polyline.length, 0)
    assert.equal(h.page.data.planning, false)
  })
})

test('旧路线的失败不覆盖更换目标后的页面和追踪编号', async () => {
  const h = await pendingMapRoute(), old = h.page.plan()
  h.page.focusSpot('494')
  h.jobs[0].reject(Object.assign(new Error('旧请求已超时'), { requestId: 'obsolete-request' }))
  await old
  assert.equal(h.page.data.target.id, '494')
  assert.equal(h.page.data.routeError, '')
  assert.equal(h.page.data.requestId, '')
})

test('输入改变后可立即重新规划，旧请求结束不清除新请求的等待状态', async () => {
  const h = await pendingMapRoute(), old = h.page.plan()
  h.page.changeMode({ currentTarget: { dataset: { mode: 'DRIVING' } } })
  const latest = h.page.plan()
  h.jobs[0].resolve(mapRoute()); await old
  assert.equal(h.jobs.length, 2)
  assert.equal(h.page.data.planning, true)
  assert.equal(h.page.data.route, null)
  h.jobs[1].resolve(mapRoute('DRIVING')); await latest
  assert.equal(h.page.data.planning, false)
  assert.equal(h.page.data.route.mode, 'DRIVING')
})

test('地图列表与路线错误分别保留追踪编号，修改路线不清除列表错误的编号', async () => {
  const h = mapHarness(); h.page.onLoad(); await flush()
  h.respond(async () => { throw Object.assign(new Error('列表加载失败'), { requestId: 'list-request' }) })
  await h.page.load(true)
  h.page.focusSpot('493')
  h.page.startPickOrigin()
  h.page.pickOrigin({ detail: { latitude: 26.08, longitude: 119.29 } })
  h.page.changeMode({ currentTarget: { dataset: { mode: 'DRIVING' } } })
  assert.equal(h.page.data.error, '列表加载失败')
  assert.equal(h.page.data.listRequestId, 'list-request')
  h.page.copyListRequestId()
  h.respond(async () => { throw Object.assign(new Error('路线加载失败'), { requestId: 'route-request' }) })
  await h.page.plan()
  h.page.copyRequestId(); h.page.copyListRequestId()
  assert.equal(h.page.data.requestId, 'route-request')
  assert.equal(h.page.data.listRequestId, 'list-request')
  assert.deepEqual(h.clipboards, ['list-request', 'route-request', 'list-request'])
})

test('新路线先完成后，迟到的旧成功和旧失败都不能覆盖它', async t => {
  for (const result of ['success', 'failure']) await t.test(result, async () => {
    const h = await pendingMapRoute(), old = h.page.plan()
    h.page.changeMode({ currentTarget: { dataset: { mode: 'DRIVING' } } })
    const latest = h.page.plan()
    // Resolve every pending promise even on the buggy implementation.
    if (h.jobs[1]) h.jobs[1].resolve(mapRoute('DRIVING'))
    await latest
    if (result === 'success') h.jobs[0].resolve(mapRoute())
    else h.jobs[0].reject(Object.assign(new Error('旧请求失败'), { requestId: 'obsolete-request' }))
    await old
    assert.equal(h.page.data.route?.mode, 'DRIVING')
    assert.equal(h.page.data.routeError, '')
    assert.equal(h.page.data.requestId, '')
  })
})

function audioHarness(options = {}) {
  let definition
  const contexts = [], requests = []
  let responder = async url => url.includes('/spots/493/audios')
    ? [
      { id: '1', title: '三坊七巷·坊巷格局', transcript: '第一段文字稿', durationSeconds: 25, mimeType: 'audio/mpeg', url: '/api/v1/media/1?scope=PUBLIC_AUDIO&exp=1&signature=a' },
      { id: '2', title: '三坊七巷·南后街', transcript: '第二段文字稿', durationSeconds: 22, mimeType: 'audio/mpeg', url: '/api/v1/media/2?scope=PUBLIC_AUDIO&exp=2&signature=b' }
    ]
    : []
  const createContext = () => {
    const handlers = {}
    const context = {
      src: '', currentTime: 0, duration: 25, destroyed: false,
      play() { this.playing = true; if (!options.deferPlayEvent) handlers.play?.() }, pause() { this.playing = false; handlers.pause?.() },
      stop() { this.playing = false; handlers.stop?.() }, destroy() { this.destroyed = true },
      seek(value) { this.currentTime = value }, onCanplay(fn) { handlers.canplay = fn }, onPlay(fn) { handlers.play = fn },
      onPause(fn) { handlers.pause = fn }, onStop(fn) { handlers.stop = fn }, onTimeUpdate(fn) { handlers.timeupdate = fn },
      onEnded(fn) { handlers.ended = fn }, onError(fn) { handlers.error = fn }, handlers
    }
    contexts.push(context); return context
  }
  vm.runInNewContext(read('components/audio-panel/index.js'), {
    require: name => ({ request: async url => { requests.push(url); return responder(url) }, media: value => 'http://127.0.0.1:8081' + value }),
    Component: value => { definition = value }, wx: { createInnerAudioContext: createContext, setClipboardData() {} }, console
  })
  const instance = {
    ...definition.methods, data: { ...structuredClone(definition.data), spotId: '493' },
    setData(value) { Object.assign(this.data, value) }, properties: { spotId: '493' }
  }
  definition.lifetimes.attached.call(instance)
  return { definition, instance, contexts, requests, respond: value => { responder = value } }
}

test('讲解面板只保留一个播放实例，切换讲解会停止上一段', async () => {
  const h = audioHarness(); await flush()
  assert.equal(h.instance.data.audios.length, 2)
  assert.equal(h.instance.data.audios[0].timeText, '0:25')
  h.instance.tap({ currentTarget: { dataset: { id: '1' } } })
  assert.equal(h.contexts.length, 1)
  assert.equal(h.contexts[0].playing, true)
  h.instance.tap({ currentTarget: { dataset: { id: '2' } } })
  assert.equal(h.contexts.length, 2)
  assert.equal(h.contexts[0].destroyed, true)
  assert.equal(h.contexts[0].playing, false)
  assert.equal(h.instance.data.currentId, '2')
  h.instance.tap({ currentTarget: { dataset: { id: '2' } } })
  assert.equal(h.contexts[1].playing, false)
  assert.equal(h.instance.data.playing, false)
})

test('播放时间更新进度，拖动与结束回到起点', async () => {
  const h = audioHarness(); await flush()
  h.instance.tap({ currentTarget: { dataset: { id: '1' } } })
  const context = h.contexts[0]
  context.currentTime = 12; context.handlers.timeupdate()
  assert.equal(h.instance.data.timeText, '0:12')
  assert.equal(h.instance.data.percent, 48)
  h.instance.seek({ detail: { value: 80 } })
  assert.equal(context.currentTime, 20)
  assert.equal(h.instance.data.timeText, '0:20')
  context.handlers.timeupdate()
  context.currentTime = 25; context.handlers.timeupdate()
  context.handlers.ended()
  assert.equal(h.instance.data.timeText, '0:00')
  assert.equal(h.instance.data.playing, false)
})

test('播放事件和原生进度都到达新地址的恢复位置后才显示成功', async () => {
  const h = audioHarness({ deferPlayEvent: true }); await flush()
  h.instance.tap({ currentTarget: { dataset: { id: '1' } } })
  const context = h.contexts[0]
  context.handlers.play()
  context.currentTime = 18; context.handlers.timeupdate()
  context.handlers.error(); await flush()
  assert.equal(h.instance.data.playing, false)
  assert.equal(h.instance.data.notice, '正在恢复播放…')
  context.handlers.canplay()
  assert.equal(h.instance.data.notice, '正在恢复播放…')
  context.handlers.play()
  assert.equal(h.instance.data.playing, true)
  assert.equal(h.instance.data.notice, '正在恢复播放…')
  context.handlers.timeupdate()
  assert.equal(h.instance.data.notice, '已恢复播放')
})

test('链接过期时重新取链并恢复进度，一次播放只自动恢复一次', async () => {
  const h = audioHarness(); await flush()
  h.instance.tap({ currentTarget: { dataset: { id: '1' } } })
  const context = h.contexts[0]
  context.currentTime = 18; context.handlers.timeupdate()
  context.handlers.error()
  await flush()
  assert.equal(h.requests.filter(url => url.includes('/spots/493/audios')).length, 2)
  context.handlers.canplay()
  context.handlers.timeupdate()
  assert.equal(h.instance.data.notice, '已恢复播放')
  assert.match(context.src, /media\/1/)
  assert.equal(context.playing, true)
  context.handlers.error(); await flush()
  assert.equal(h.requests.filter(url => url.includes('/spots/493/audios')).length, 2)
  assert.match(h.instance.data.notice, /加载失败/)
})

test('讲解下架后停止恢复并清空当前讲解，退出页面释放实例', async () => {
  const h = audioHarness(); await flush()
  h.instance.tap({ currentTarget: { dataset: { id: '1' } } })
  h.respond(async () => [])
  h.contexts[0].handlers.error(); await flush()
  assert.equal(h.instance.data.currentId, '')
  assert.match(h.instance.data.notice, /停止提供/)
  assert.equal(h.contexts[0].destroyed, true)

  const second = audioHarness(); await flush()
  second.instance.tap({ currentTarget: { dataset: { id: '1' } } })
  second.definition.lifetimes.detached.call(second.instance)
  assert.equal(second.contexts[0].destroyed, true)
  assert.equal(second.contexts[0].playing, false)
})

test('切换文字稿只展开当前条目，重复点击收起', async () => {
  const h = audioHarness(); await flush()
  h.instance.toggleTranscript({ currentTarget: { dataset: { id: '1' } } })
  assert.equal(h.instance.data.transcriptId, '1')
  assert.equal(h.instance.data.transcript, '第一段文字稿')
  h.instance.toggleTranscript({ currentTarget: { dataset: { id: '1' } } })
  assert.equal(h.instance.data.transcriptId, '')
})

test('地图页可把目标点交给微信内置地图，未选目标时只提示', async () => {
  const h = mapHarness()
  h.page.onLoad(); await flush()
  h.page.openInMap()
  assert.match(h.toasts.pop(), /请先选择目的地/)
  assert.equal(h.locations.length, 0)
  h.page.pickSpot({ currentTarget: { dataset: { id: '494' } } })
  h.page.openInMap()
  assert.equal(h.locations.length, 1)
  assert.equal(h.locations[0].name, 'M4演示·福州西湖公园')
  assert.equal(h.locations[0].latitude, 26.0908)
  assert.equal(h.locations[0].longitude, 119.291)
  assert.equal(h.locations[0].scale, 16)
})

function loadPage(file, wx) {
  let definition
  const stub = new Proxy({}, { get: () => () => ({}) })
  vm.runInNewContext(read(file), { require: () => stub, Page: value => { definition = value }, getApp: () => ({ globalData: {} }), wx, console })
  return definition
}

test('景点与酒店详情都把坐标交给微信内置地图，不依赖路线服务', () => {
  const locations = []
  const wx = { openLocation: value => locations.push(value), showToast() {} }
  const spot = loadPage('pages/spot/detail.js', wx)
  const spotPage = { ...spot, data: { spot: { id: '493', name: 'M4演示·三坊七巷', city: '福州', address: '福州市鼓楼区南后街', latitude: 26.0806, longitude: 119.2965 } }, setData() {} }
  spotPage.openLocation()
  assert.equal(locations[0].latitude, 26.0806)
  assert.equal(locations[0].longitude, 119.2965)
  assert.match(locations[0].address, /南后街/)

  const hotel = loadPage('pages/hotel/detail.js', wx)
  const hotelPage = { ...hotel, data: { hotel: { id: '21', name: 'M4演示·山海客栈', address: '福州市鼓楼区演示路1号', latitude: 26.08, longitude: 119.29 } }, setData() {} }
  hotelPage.openLocation()
  assert.equal(locations[1].name, 'M4演示·山海客栈')
  assert.equal(locations[1].latitude, 26.08)
})

test('模拟器定位落在省外时不采用该点，提示手动选点', async () => {
  const h = mapHarness({ location: value => value.success({ latitude: 22.5431, longitude: 114.0579 }) })
  h.page.onLoad(); await flush()
  h.page.useCurrent(); await flush()
  assert.match(h.toasts.pop(), /不在福建境内/)
  assert.match(h.page.data.locationError, /手动选起点/)
  assert.equal(h.page.data.origin, null)
  assert.equal(h.page.data.originCoords, '')
})

test('起点与目标相距过远时先拦截，不发起路线请求', async () => {
  const h = mapHarness()
  h.page.onLoad(); await flush()
  h.page.pickSpot({ currentTarget: { dataset: { id: '494' } } })
  h.page.startPickOrigin()
  h.page.pickOrigin({ detail: { latitude: 22.5431, longitude: 114.0579 } })
  await h.page.plan()
  assert.match(h.page.data.routeError, /公里.*确认定位/)
  assert.equal(h.requests.filter(url => url.startsWith('/routes')).length, 0)
  assert.equal(h.page.data.originCoords, '22.543100, 114.057900')
  h.page.backToSpot()
  assert.equal(h.page.data.originCoords, '22.543100, 114.057900')
  assert.match(h.page.data.routeError, /公里.*确认定位/)
  assert.equal(h.page.data.latitude, 26.0908)
})

test('备用路线源返回时提示 OpenStreetMap，正常路线不提示', async () => {
  const h = mapHarness({ responder: async url => url.startsWith('/routes')
    ? { provider: 'OSRM', mode: 'WALKING', distanceMeters: 1615, durationSeconds: 1292, points: [{ latitude: 26.08, longitude: 119.29 }], steps: [] }
    : { items: [{ id: '494', name: 'M4演示·福州西湖公园', latitude: 26.0908, longitude: 119.2910, categoryName: '自然风光' }], truncated: false } })
  h.page.onLoad(); await flush()
  h.page.pickSpot({ currentTarget: { dataset: { id: '494' } } })
  h.page.startPickOrigin()
  h.page.pickOrigin({ detail: { latitude: 26.0806, longitude: 119.2965 } })
  await h.page.plan()
  assert.match(h.page.data.routeNotice, /OpenStreetMap/)
  assert.equal(h.page.data.routeText.distanceText, '1.6 公里')
})

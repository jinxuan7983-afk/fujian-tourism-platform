const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const maps = require('../miniprogram/utils/map')
const searchReturn = require('../miniprogram/utils/spot-search-return')

const spots = [
  { id: '101', name: '三坊七巷', latitude: 26.0806, longitude: 119.2965, categoryName: '历史人文' },
  { id: '102', name: '福州西湖公园', latitude: 26.0908, longitude: 119.2910, categoryName: '自然风光' },
  { id: '103', name: '鼓山', latitude: 26.062, longitude: 119.382, categoryName: '自然风光' },
  { id: '104', name: '烟台山', latitude: 26.033, longitude: 119.309, categoryName: '历史人文' },
  { id: '105', name: '上下杭', latitude: 26.047, longitude: 119.302, categoryName: '历史人文' },
  { id: '106', name: '乌山', latitude: 26.072, longitude: 119.291, categoryName: '自然风光' },
  { id: '107', name: '福建博物院', latitude: 26.100, longitude: 119.292, categoryName: '历史人文' },
  { id: '108', name: '福州植物园', latitude: 26.142, longitude: 119.303, categoryName: '科普教育' }
]
const origin = { latitude: 26.079, longitude: 119.295 }
const geometry = [
  { latitude: 26.070, longitude: 119.310 },
  { latitude: 26.150, longitude: 119.320 },
  { latitude: 26.090, longitude: 119.410 },
  { latitude: 26.010, longitude: 119.330 },
  { latitude: 26.080, longitude: 119.220 },
  { latitude: 26.090, longitude: 119.310 }
]
const route = (patch = {}) => ({
  provider: 'CONTROLLED_TEST', mode: 'WALKING', distanceMeters: 1600, durationSeconds: 1200,
  points: structuredClone(geometry),
  steps: Array.from({ length: 5 }, (_, index) => ({ instruction: '第' + (index + 1) + '段步行', distanceMeters: 100 })),
  ...patch
})
const flush = () => new Promise(resolve => setImmediate(resolve))
const tap = point => ({ detail: { type: 'tap', ...point } })
const modeEvent = mode => ({ currentTarget: { dataset: { mode } } })
const fieldEvent = (field, value = '') => ({ currentTarget: { dataset: { field } }, detail: { value } })
const plain = value => JSON.parse(JSON.stringify(value))

function harness() {
  let definition
  let responder = async url => url.startsWith('/map/spots') ? { items: structuredClone(spots) } : route()
  const requests = [], toasts = [], locationJobs = [], fitCalls = [], contexts = [], ticks = [], nativeFitCalls = [], navigations = []
  const template = fs.readFileSync(path.join(__dirname, '..', 'miniprogram/pages/map/index.wxml'), 'utf8')
  const mapTag = template.match(/<map\b(?:[^>"']|"[^"]*"|'[^']*')*>/)[0]
  const includeBinding = mapTag.match(/\binclude-points="([^"]*)"/)
  let lastBoundPoints = Symbol('not rendered')
  // Observe the actual WXML boundary as well as MapContext calls. This models
  // property changes only; it does not emulate Tencent's native map renderer.
  const renderMap = data => {
    if (!includeBinding) return
    const expression = includeBinding[1].match(/^\{\{([\s\S]*)\}\}$/)
    const points = expression ? vm.runInNewContext(expression[1], plain(data)) : includeBinding[1]
    const serialized = JSON.stringify(points)
    if (serialized !== lastBoundPoints) {
      lastBoundPoints = serialized
      nativeFitCalls.push({ source: 'attribute', points: points === undefined ? undefined : plain(points) })
    }
  }
  const app = { globalData: { mapTargetId: '' } }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'miniprogram/pages/map/index.js'), 'utf8'), {
    require: name => name.endsWith('/session') ? { get: () => null }
      : name.endsWith('/map-places') ? require('../miniprogram/utils/map-places')
      : name.endsWith('/spot-search-return') ? searchReturn : name.endsWith('/map') ? maps : {
      request: async url => { requests.push(url); return responder(url) }, media: value => value
    },
    Page: value => { definition = value }, getApp: () => app, console,
    wx: {
      showToast: value => toasts.push(value.title), getLocation: value => locationJobs.push(value),
      nextTick: callback => ticks.push(callback),
      createMapContext: (id, owner) => {
        contexts.push({ id, owner })
        return { includePoints: value => {
          fitCalls.push(plain(value))
          nativeFitCalls.push({ source: 'context', ...plain(value) })
        } }
      },
      navigateTo: value => navigations.push(value.url), openLocation() {}, setClipboardData() {}
    }
  })
  const page = {
    ...definition, data: structuredClone(definition.data),
    setData(value, callback) { Object.assign(this.data, value); renderMap(this.data); callback?.() }
  }
  renderMap(page.data)
  return {
    page, app, requests, toasts, locationJobs, fitCalls, contexts, nativeFitCalls, navigations,
    respond: value => { responder = value },
    runTicks() { while (ticks.length) ticks.shift()() }
  }
}

async function ready() {
  const h = harness()
  h.page.onLoad(); h.page.onShow(); h.page.onReady?.()
  await flush(); h.runTicks()
  h.fitCalls.length = 0
  return h
}
function chooseEndpoints(page, target = '102') {
  page.startPickOrigin()
  page.pickOrigin(tap(origin))
  page.pickSpot({ currentTarget: { dataset: { id: target } } })
}
function selectOriginByName(page, spot) {
  page.openPlaceSearch(fieldEvent('origin'))
  page.changePlaceKeyword(fieldEvent('origin', spot.name))
  const result = page.data.placeResults.find(item => String(item.spotId) === String(spot.id))
  assert.ok(result, '应能按名称查找景点 ' + spot.name)
  page.pickPlaceResult({ currentTarget: { dataset: { key: result.key } } })
}
function pointKey(point) { return Number(point.latitude) + ',' + Number(point.longitude) }
function bounds(points) {
  return [
    Math.min(...points.map(point => Number(point.latitude))), Math.max(...points.map(point => Number(point.latitude))),
    Math.min(...points.map(point => Number(point.longitude))), Math.max(...points.map(point => Number(point.longitude)))
  ]
}

// Evaluate the button bindings as WXML would so an available method alone does
// not hide a missing entry point or an enabled button during an async action.
function buttonView(page, handler) {
  const template = fs.readFileSync(path.join(__dirname, '..', 'miniprogram/pages/map/index.wxml'), 'utf8')
  const buttons = template.match(/<button\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/button>/g) || []
  const button = buttons.find(value => value.includes('bindtap="' + handler + '"'))
  assert.ok(button, '页面应提供 ' + handler + ' 按钮')
  const opening = button.match(/^<button\b(?:[^>"']|"[^"]*"|'[^']*')*>/)[0]
  const data = plain(page.data)
  const evaluate = expression => vm.runInNewContext(expression, data)
  const binding = name => {
    const attribute = opening.match(new RegExp('\\b' + name + '="([^"]*)"'))
    if (!attribute) return undefined
    const expression = attribute[1].match(/^\{\{([\s\S]*)\}\}$/)
    return expression ? evaluate(expression[1]) : attribute[1]
  }
  const items = binding('wx:for')
  if (Array.isArray(items) && items.length) data.item = items[0]
  const condition = binding('wx:if')
  const text = button.slice(opening.length, -'</button>'.length)
    .replace(/\{\{([\s\S]*?)\}\}/g, (_, expression) => String(evaluate(expression)))
    .replace(/<[^>]*>/g, '').trim()
  return { visible: condition === undefined || Boolean(condition), disabled: Boolean(binding('disabled')), text }
}

function nextStepText(page) {
  const template = fs.readFileSync(path.join(__dirname, '..', 'miniprogram/pages/map/index.wxml'), 'utf8')
  const hint = template.match(/<view\b[^>]*\bid="map-next-step"[^>]*>([\s\S]*?)<\/view>/)
  assert.ok(hint, '导览应显示下一步提示')
  const evaluate = expression => vm.runInNewContext(expression, plain(page.data))
  for (const branch of hint[1].matchAll(/<block wx:(?:if|elif|else)(?:="\{\{(.+?)\}\}")?>(.*?)<\/block>/g)) {
    if (!branch[1] || evaluate(branch[1])) {
      return branch[2].replace(/\{\{(.*?)\}\}/g, (_, expression) => evaluate(expression))
    }
  }
  assert.fail('应有一条对应当前状态的提示')
}

test('search return follows only the originating target and cannot revive after another target', async () => {
  const { page, app } = await ready()
  const context = { active: true, spotId: '102', scrollTop: 480, label: '返回搜索结果' }
  app.globalData.mapTargetId = '102'
  app.globalData.mapTargetSearchReturn = context
  page.onShow()
  assert.equal(page.spotSearchFor('102'), context)
  assert.equal(page.spotSearchFor('101'), null)
  assert.match(buttonView(page, 'backToSearch').text, /返回搜索结果/)
  assert.equal(buttonView(page, 'backToSearch').visible, true)
  page.focusSpot('101')
  page.focusSpot('102')
  assert.equal(page.spotSearchFor('102'), null)
  assert.equal(buttonView(page, 'backToSearch').visible, false)
})

test('the map hides a consumed search return when it becomes visible again', async () => {
  const { page, app } = await ready()
  const context = { active: true, spotId: '102', label: '返回景点列表' }
  app.globalData.mapTargetId = '102'
  app.globalData.mapTargetSearchReturn = context
  page.onShow()
  assert.equal(buttonView(page, 'backToSearch').visible, true)
  page.onHide()
  context.active = false
  page.onShow()
  assert.equal(buttonView(page, 'backToSearch').visible, false)
})

test('导览根据景点带入的终点和出发点状态提示下一步', async () => {
  const h = await ready()
  assert.match(nextStepText(h.page), /起终点|出发地.*目的地/)

  h.app.globalData.mapTargetId = '102'
  h.page.onShow()
  assert.equal(h.page.data.target.id, '102')
  assert.match(nextStepText(h.page), /已选福州西湖公园为终点.*选择出发地/)

  h.page.startPickOrigin()
  assert.match(nextStepText(h.page), /点地图空白处或景点标记/)
  h.page.cancelPickOrigin()
  h.page.openPlaceSearch(fieldEvent('origin'))
  assert.equal(h.page.data.placeField, 'origin')
  const emptySearch = buttonView(h.page, 'searchPlaces')
  assert.ok(!emptySearch.visible || emptySearch.disabled)
  h.page.changePlaceKeyword(fieldEvent('origin', '没有这个景点'))
  const readySearch = buttonView(h.page, 'searchPlaces')
  assert.ok(readySearch.visible && !readySearch.disabled)
  h.page.closePlaceSearch()
  h.page.useCurrent()
  assert.match(nextStepText(h.page), /正在获取当前位置/)
  h.locationJobs[0].success(origin)
  h.locationJobs[0].complete()
  assert.match(nextStepText(h.page), /选择步行或驾车/)

  const pending = h.page.plan()
  assert.match(nextStepText(h.page), /正在规划路线/)
  await pending
  assert.match(nextStepText(h.page), /路线已规划.*查看全程/)
  h.page.changeMode(modeEvent('DRIVING'))
  assert.match(nextStepText(h.page), /选择步行或驾车/)
  h.page.clearTarget()
  assert.match(nextStepText(h.page), /起点已选.*(终点|目的地)/)
})

test('地图上方的两个名称输入框保留定位、手动选起点和取消选点入口', async () => {
  const h = await ready()
  const template = fs.readFileSync(path.join(__dirname, '..', 'miniprogram/pages/map/index.wxml'), 'utf8')
  const actions = template.match(/<view [^>]*class="origin-actions">([\s\S]*?)<\/view>/)
  assert.ok(actions && actions.index < template.indexOf('<map id="tour-map"'))
  for (const handler of ['useCurrent', 'startPickOrigin', 'cancelPickOrigin']) {
    assert.equal(Array.from(template.matchAll(new RegExp('bindtap="' + handler + '"', 'g'))).length, 1)
    assert.match(actions[1], new RegExp('bindtap="' + handler + '"'))
  }
  assert.equal(buttonView(h.page, 'useCurrent').text, '用当前位置')
  assert.equal(buttonView(h.page, 'startPickOrigin').text, '手动选起点')
  for (const field of ['origin', 'target']) {
    const input = Array.from(template.matchAll(/<input\b(?:[^>"']|"[^"]*"|'[^']*')*>/g))
      .find(([tag]) => tag.includes('id="map-' + field + '-input"'))
    assert.ok(input && input.index < template.indexOf('<map id="tour-map"'))
    assert.ok(input[0].includes('data-field="' + field + '"'))
    for (const [event, handler] of [['focus', 'openPlaceSearch'], ['input', 'changePlaceKeyword'], ['confirm', 'searchPlaces']]) {
      assert.ok(input[0].includes('bind' + event + '="' + handler + '"'))
    }
  }
  assert.match(template, /id="map-search-places"[^>]+bindtap="searchPlaces"/)
  assert.match(template, /id="map-cancel-place-search"[^>]+bindtap="closePlaceSearch"/)
  assert.equal(buttonView(h.page, 'cancelPickOrigin').visible, false)
  h.page.startPickOrigin()
  assert.equal(buttonView(h.page, 'cancelPickOrigin').visible, true)
  h.page.cancelPickOrigin()
  assert.equal(buttonView(h.page, 'cancelPickOrigin').visible, false)
})

test('地图上方的景点详情入口在规划前、规划成功和规划失败时均可用', async () => {
  const h = await ready()
  const detail = () => buttonView(h.page, 'openSpot')
  assert.equal(detail().visible, false)
  h.page.openSpot()
  assert.deepEqual(h.navigations, [])

  h.app.globalData.mapTargetId = '102'
  h.page.onShow()
  assert.deepEqual(detail(), { visible: true, disabled: false, text: '返回景点详情' })
  h.page.openSpot()
  assert.equal(h.navigations.at(-1), '/pages/spot/detail?id=102')

  chooseEndpoints(h.page)
  await h.page.plan()
  assert.equal(h.page.data.plannerExpanded, false)
  assert.equal(detail().text, '返回景点详情')
  h.page.openSpot()
  assert.equal(h.navigations.at(-1), '/pages/spot/detail?id=102')
  h.respond(async () => { throw new Error('暂无可行路线') })
  await h.page.plan()
  assert.equal(h.page.data.routeError, '暂无可行路线')
  assert.equal(detail().visible, true)
  h.page.openSpot()
  assert.equal(h.navigations.at(-1), '/pages/spot/detail?id=102')

  h.page.focusSpot('101')
  assert.equal(detail().text, '查看景点详情')
  h.page.openSpot()
  assert.equal(h.navigations.at(-1), '/pages/spot/detail?id=101')
  h.page.clearTarget()
  assert.equal(detail().visible, false)
  assert.equal(h.page.data.targetFromDetail, false)
})

test('地图下方只提供一组出行方式和规划，选点期间不可提交', async () => {
  const template = fs.readFileSync(path.join(__dirname, '..', 'miniprogram/pages/map/index.wxml'), 'utf8')
  const controls = template.match(/<\/map>\s*<view class="map-panel">\s*<view wx:if="\{\{(.+?)\}\}" class="route-controls">([\s\S]*?)<view class="map-toolbar">/)
  assert.ok(controls, '出行方式和规划按钮应紧接地图')
  assert.match(controls[2], /<button[^>]+bindtap="changeMode"/)
  assert.match(controls[2], /<button[^>]+bindtap="plan"/)
  assert.equal(Array.from(template.matchAll(/bindtap="plan"/g)).length, 1)
  const h = await ready()
  const visible = () => Boolean(vm.runInNewContext(controls[1], plain(h.page.data)))
  assert.equal(visible(), false)
  chooseEndpoints(h.page)
  assert.equal(visible(), true)
  assert.equal(buttonView(h.page, 'plan').disabled, false)
  h.page.startPickOrigin()
  assert.equal(buttonView(h.page, 'plan').disabled, true)
  h.page.cancelPickOrigin()
  for (const field of ['origin', 'target']) {
    h.page.openPlaceSearch(fieldEvent(field))
    assert.equal(buttonView(h.page, 'plan').disabled, true)
    assert.equal(buttonView(h.page, 'changeMode').disabled, true)
    h.page.closePlaceSearch()
    assert.equal(buttonView(h.page, 'plan').disabled, false)
  }
})

test('结果在出行步骤前提示核对可能需要的船班，并保留备用来源说明', async () => {
  const template = fs.readFileSync(path.join(__dirname, '..', 'miniprogram/pages/map/index.wxml'), 'utf8')
  const note = template.match(/<view class="result-note route-travel-note">([\s\S]+?)<\/view>/)
  assert.ok(note)
  assert.ok(note.index < template.indexOf('class="steps"'))
  const h = await ready()
  chooseEndpoints(h.page)
  const text = () => note[1].replace(/\{\{(.+?)\}\}/g, (_, expr) => vm.runInNewContext(expr, plain(h.page.data)))
  await h.page.plan()
  assert.match(text(), /路线和耗时为地图估算。如需乘船，请先核对码头、班次和购票要求。/)
  h.respond(async () => route({ provider: 'OSRM' }))
  await h.page.plan()
  assert.match(text(), /OpenStreetMap[\s\S]*如需乘船/)
})

test('同一景点作起终点时不请求路线，重选起点后保留目的地并恢复规划', async () => {
  const h = await ready()
  h.page.focusSpot('102')
  selectOriginByName(h.page, spots[1])
  assert.equal(h.page.data.originText, spots[1].name)
  assert.equal(h.page.data.target.id, '102')
  assert.match(nextStepText(h.page), /起点和终点相同/)
  assert.equal(buttonView(h.page, 'plan').disabled, true)
  assert.match(buttonView(h.page, 'plan').text, /请选择不同的出发点/)

  const requestCount = h.requests.length
  await h.page.plan()
  assert.equal(h.requests.length, requestCount)
  assert.equal(h.page.data.target.id, '102')
  assert.equal(h.page.data.originText, spots[1].name)

  selectOriginByName(h.page, spots[0])
  assert.equal(h.page.data.target.id, '102')
  assert.equal(h.page.data.originText, spots[0].name)
  assert.equal(buttonView(h.page, 'plan').disabled, false)
  await h.page.plan()
  assert.match(h.requests.at(-1), /^\/routes\?.*&toSpotId=102&mode=WALKING$/)
  assert.ok(h.page.data.route)
})

test('地图渲染边界在初次选点、清除和路线重置时不收到空适配命令', async () => {
  const h = await ready()
  chooseEndpoints(h.page)
  await h.page.plan(); h.runTicks()
  h.page.changeMode(modeEvent('DRIVING'))
  h.page.startPickOrigin(); h.page.pickOrigin(tap({ latitude: 26.12, longitude: 119.32 }))
  h.page.clearOrigin(); h.page.clearTarget()
  assert.ok(h.nativeFitCalls.length > 0, '实际经过地图视野适配入口')
  for (const command of h.nativeFitCalls) {
    assert.ok(Array.isArray(command.points) && command.points.length > 0,
      command.source + ' 不应把空坐标集合交给原生地图计算边界')
    for (const point of command.points) {
      assert.equal(typeof point.latitude, 'number')
      assert.equal(typeof point.longitude, 'number')
      assert.ok(maps.validCoordinate(point.latitude, point.longitude))
    }
  }
})

test('从景点聚焦切回全部景点时只发送一次原生适配命令', async () => {
  const h = await ready()
  h.page.focusSpot('102'); h.runTicks()
  h.nativeFitCalls.length = 0
  h.page.fitSpots(); h.runTicks()
  assert.equal(h.nativeFitCalls.length, 1, '属性绑定与 MapContext 不应重复控制同一次视野适配')
  assert.deepEqual(bounds(h.nativeFitCalls[0].points), bounds(spots))
})

test('景点列表先于地图就绪时保留适配需求，就绪后只执行一次', async () => {
  const h = harness()
  h.page.onLoad(); h.page.onShow()
  await flush(); h.runTicks()
  assert.equal(h.page.data.loading, false)
  assert.equal(h.fitCalls.length, 0)
  h.page.onReady(); h.runTicks()
  assert.equal(h.fitCalls.length, 1)
  assert.deepEqual(bounds(h.fitCalls[0].points), bounds(spots))
  h.page.onShow(); h.runTicks(); h.runTicks()
  assert.equal(h.fitCalls.length, 1, '后续显示和时间片不应重复消费已完成适配')
})

test('地图就绪前多次列表更新只适配最新景点范围', async () => {
  const h = harness()
  h.page.onLoad(); h.page.onShow()
  await flush()
  const latest = spots.slice(0, 2)
  h.respond(async () => ({ items: structuredClone(latest) }))
  await h.page.load(false)
  h.page.onReady(); h.runTicks()
  assert.equal(h.fitCalls.length, 1)
  assert.deepEqual(bounds(h.fitCalls[0].points), bounds(latest))
})

test('早到的适配在就绪前或已排队后被新操作取消，不能恢复旧视野', async t => {
  const actions = {
    focus: page => page.backToSpot(),
    reset: page => page.changeMode(modeEvent('DRIVING')),
    hide: page => page.onHide(),
    hideAndShow: page => { page.onHide(); page.onShow() },
    startPickOrigin: page => page.startPickOrigin(),
    unload: page => page.onUnload()
  }
  for (const timing of ['beforeReady', 'beforeNextTick']) {
    for (const [action, perform] of Object.entries(actions)) await t.test(timing + '/' + action, async () => {
      const h = harness()
      h.page.onLoad(); h.page.onShow()
      await flush()
      assert.equal(h.fitCalls.length, 0)
      if (timing === 'beforeNextTick') h.page.onReady()
      perform(h.page)
      const snapshot = plain(h.page.data)
      if (timing === 'beforeReady') h.page.onReady()
      h.runTicks()
      assert.equal(h.fitCalls.length, 0, '被取消的旧范围不能通过就绪重放或旧时间片复活')
      assert.deepEqual(plain(h.page.data), snapshot)
    })
  }
})

test('空或无效坐标不调用原生适配，单个有效坐标保持居中与缩放', async () => {
  const h = await ready()
  const previous = { latitude: h.page.data.latitude, longitude: h.page.data.longitude, scale: h.page.data.scale }
  h.page.fitBounds([])
  h.page.fitBounds([null, undefined, {}, { latitude: NaN, longitude: 119.3 }, { latitude: 26.1, longitude: Infinity }])
  h.runTicks()
  assert.equal(h.fitCalls.length, 0)
  assert.deepEqual({ latitude: h.page.data.latitude, longitude: h.page.data.longitude, scale: h.page.data.scale }, previous)
  h.page.fitBounds([null, { latitude: '26.123', longitude: '119.456' }, { latitude: -1, longitude: 119.3 }])
  h.runTicks()
  assert.equal(h.fitCalls.length, 0)
  assert.equal(h.page.data.latitude, 26.123)
  assert.equal(h.page.data.longitude, 119.456)
  assert.equal(h.page.data.scale, 14)
})

test('还未选起点、取消选点或清除起点后，轻点地图空白处保留当前浏览状态', async () => {
  const h = await ready()
  const assertBrowseTap = () => {
    const data = plain(h.page.data), fitCount = h.nativeFitCalls.length
    assert.equal(data.origin, null)
    assert.equal(data.pickingOrigin, false)
    h.page.pickOrigin(tap(origin))
    h.runTicks()
    assert.deepEqual(plain(h.page.data), data)
    assert.equal(h.nativeFitCalls.length, fitCount)
  }

  assertBrowseTap()
  h.page.startPickOrigin()
  h.page.cancelPickOrigin()
  assertBrowseTap()
  chooseEndpoints(h.page)
  h.page.clearOrigin()
  h.runTicks()
  assert.equal(h.page.data.target.id, '102')
  assertBrowseTap()
})

test('显式选点后普通点击保留路线，重新进入选点模式可取消或更新起点', async () => {
  const h = await ready()
  assert.equal(h.page.data.pickingOrigin, false)
  chooseEndpoints(h.page)
  await h.page.plan(); h.runTicks()
  const completed = h.page.data.route
  h.page.pickOrigin(tap({ latitude: 26.12, longitude: 119.32 }))
  assert.deepEqual(plain(h.page.data.origin), origin)
  assert.equal(h.page.data.route, completed)
  h.page.startPickOrigin()
  assert.equal(h.page.data.pickingOrigin, true)
  h.page.cancelPickOrigin()
  assert.equal(h.page.data.pickingOrigin, false)
  assert.deepEqual(plain(h.page.data.origin), origin)
  h.page.startPickOrigin()
  h.page.pickOrigin(tap({ latitude: 'invalid', longitude: 119.32 }))
  assert.equal(h.page.data.pickingOrigin, true)
  const next = { latitude: 26.12, longitude: 119.32 }
  h.page.pickOrigin(tap(next))
  assert.deepEqual(plain(h.page.data.origin), next)
  assert.equal(h.page.data.pickingOrigin, false)
  assert.equal(h.page.data.route, null)
})

test('明确选起点时点击景点标记采用其坐标，保留原目标和独立起点标记', async () => {
  const h = await ready()
  chooseEndpoints(h.page, '101')
  h.page.startPickOrigin()
  h.page.pickMarker({ detail: { markerId: 102 } })
  assert.equal(h.page.data.target.id, '101')
  assert.deepEqual(plain(h.page.data.origin), { latitude: spots[1].latitude, longitude: spots[1].longitude })
  assert.equal(h.page.data.pickingOrigin, false)
  assert.equal(h.page.data.markers.filter(marker => Number(marker.id) === 0).length, 1)
  h.page.pickMarker({ detail: { markerId: 0 } })
  assert.equal(h.page.data.target.id, '101')
})

test('手动选点会取消旧定位，迟到的定位成功、失败和完成均无副作用', async () => {
  const h = await ready()
  h.page.useCurrent()
  const old = h.locationJobs[0]
  h.page.startPickOrigin(); h.page.pickOrigin(tap(origin))
  const snapshot = plain(h.page.data), toastCount = h.toasts.length
  old.success({ latitude: 26.15, longitude: 119.35 })
  old.fail({ errMsg: 'auth deny' }); old.complete()
  assert.deepEqual(plain(h.page.data), snapshot)
  assert.equal(h.toasts.length, toastCount)
})

test('清除起点后可重新定位，旧complete不能清除新定位的等待状态', async () => {
  const h = await ready()
  h.page.useCurrent()
  const old = h.locationJobs[0]
  h.page.clearOrigin(); h.page.useCurrent()
  assert.equal(h.locationJobs.length, 2)
  old.success({ latitude: 26.15, longitude: 119.35 }); old.complete()
  assert.equal(h.page.data.locating, true)
  assert.equal(h.page.data.origin, null)
  h.locationJobs[1].success(origin); h.locationJobs[1].complete()
  assert.deepEqual(plain(h.page.data.origin), origin)
  assert.equal(h.page.data.locating, false)
})

test('已有起终点时等待新定位也不能规划，定位完成后使用新起点恢复规划', async () => {
  const h = await ready()
  chooseEndpoints(h.page)
  await h.page.plan()
  const routeRequests = () => h.requests.filter(url => url.startsWith('/routes'))
  const requestCount = routeRequests().length
  h.page.useCurrent()
  assert.equal(h.page.data.locating, true)
  assert.equal(buttonView(h.page, 'plan').disabled, true)
  assert.match(buttonView(h.page, 'plan').text, /正在定位/)
  await h.page.plan()
  assert.equal(routeRequests().length, requestCount)
  const latest = { latitude: 26.085, longitude: 119.300 }
  h.locationJobs[0].success(latest); h.locationJobs[0].complete()
  assert.equal(buttonView(h.page, 'plan').disabled, false)
  await h.page.plan()
  assert.equal(routeRequests().length, requestCount + 1)
  assert.match(routeRequests().at(-1), /fromLatitude=26\.085000&fromLongitude=119\.300000/)
})

test('隐藏或卸载页面后旧定位不更新数据，重新显示也不会接收旧回调', async t => {
  for (const lifecycle of ['onHide', 'onUnload', 'hideAndShow']) await t.test(lifecycle, async () => {
    const h = await ready()
    h.page.useCurrent()
    const job = h.locationJobs[0]
    if (lifecycle === 'hideAndShow') { h.page.onHide(); h.page.onShow() }
    else h.page[lifecycle]()
    const snapshot = plain(h.page.data), toastCount = h.toasts.length
    job.success(origin); job.fail({ errMsg: 'auth deny' }); job.complete()
    assert.deepEqual(plain(h.page.data), snapshot)
    assert.equal(h.toasts.length, toastCount)
  })
})

test('规划成功的视野覆盖整条路线的四向极值和起终点，查看全程不重复请求', async () => {
  const h = await ready()
  chooseEndpoints(h.page)
  await h.page.plan(); h.runTicks()
  assert.equal(h.fitCalls.length, 1)
  assert.ok(h.contexts.some(context => context.id === 'tour-map' && context.owner === h.page))
  const expected = [...geometry, origin, spots[1]], fitted = h.fitCalls[0].points
  assert.deepEqual(bounds(fitted), bounds(expected))
  assert.ok(fitted.some(point => pointKey(point) === pointKey(origin)))
  assert.ok(fitted.some(point => pointKey(point) === pointKey(spots[1])))
  const requestCount = h.requests.length
  h.page.fitRoute(); h.runTicks()
  assert.equal(h.requests.length, requestCount)
  assert.deepEqual(bounds(h.fitCalls.at(-1).points), bounds(expected))
})

test('路线没有几何时仍能把起终点完整纳入视野', async () => {
  const h = await ready()
  chooseEndpoints(h.page)
  h.respond(async () => route({ points: [] }))
  await h.page.plan(); h.runTicks()
  assert.equal(h.fitCalls.length, 1)
  assert.deepEqual(bounds(h.fitCalls[0].points), bounds([origin, spots[1]]))
})

test('旧路线晚到的成功或失败不覆盖新路线，也不改变新路线视野', async t => {
  for (const result of ['success', 'failure']) await t.test(result, async () => {
    const h = await ready(), jobs = []
    chooseEndpoints(h.page)
    h.respond(() => new Promise((resolve, reject) => jobs.push({ resolve, reject })))
    const old = h.page.plan()
    h.page.changeMode(modeEvent('DRIVING'))
    const latest = h.page.plan()
    assert.equal(jobs.length, 2)
    const latestGeometry = [{ latitude: 26.08, longitude: 119.29 }, { latitude: 26.10, longitude: 119.30 }]
    jobs[1].resolve(route({ mode: 'DRIVING', points: latestGeometry })); await latest
    h.runTicks()
    const lastFit = plain(h.fitCalls), current = h.page.data.route
    if (result === 'success') jobs[0].resolve(route())
    else jobs[0].reject(Object.assign(new Error('旧请求失败'), { requestId: 'obsolete' }))
    await old; h.runTicks()
    assert.equal(h.page.data.route, current)
    assert.equal(h.page.data.route.mode, 'DRIVING')
    assert.equal(h.page.data.routeError, '')
    assert.equal(h.page.data.requestId, '')
    assert.equal(h.page.data.planning, false)
    assert.deepEqual(plain(h.fitCalls), lastFit)
  })
})

test('已排队的旧视野调整在改变路线或离开页面后失效', async t => {
  for (const action of ['changeMode', 'backToSpot', 'onHide', 'onUnload', 'hideAndShow']) await t.test(action, async () => {
    const h = await ready()
    chooseEndpoints(h.page)
    await h.page.plan()
    if (action === 'changeMode') h.page.changeMode(modeEvent('DRIVING'))
    else if (action === 'hideAndShow') { h.page.onHide(); h.page.onShow() }
    else h.page[action]()
    h.runTicks()
    assert.equal(h.fitCalls.length, 0)
  })
})

test('景点搜索覆盖折叠列表外的名称与分类，展开和清空均在本地完成', async () => {
  const h = await ready(), requestCount = h.requests.length
  assert.equal(h.page.data.visibleSpots.length, 6)
  assert.equal(h.page.data.filteredSpots.length, spots.length)
  h.page.changeKeyword({ detail: { value: '  植物  ' } })
  assert.deepEqual(plain(h.page.data.filteredSpots).map(spot => spot.id), ['108'])
  assert.deepEqual(plain(h.page.data.visibleSpots).map(spot => spot.id), ['108'])
  h.page.changeKeyword({ detail: { value: '历史人文' } })
  assert.deepEqual(plain(h.page.data.filteredSpots).map(spot => spot.id), ['101', '104', '105', '107'])
  h.page.clearKeyword()
  assert.equal(h.page.data.spotKeyword, '')
  assert.equal(h.page.data.visibleSpots.length, 6)
  h.page.toggleSpots()
  assert.equal(h.page.data.showAllSpots, true)
  assert.equal(h.page.data.visibleSpots.length, spots.length)
  h.page.toggleSpots()
  assert.equal(h.page.data.visibleSpots.length, 6)
  assert.equal(h.requests.length, requestCount)
})

test('搜索超过六项时仍提供展开入口，计数与展示均采用匹配结果', async () => {
  const h = await ready()
  const items = spots.map((spot, index) => ({ ...spot, categoryName: index < 7 ? '风景体验' : '科普教育' }))
  h.respond(async () => ({ items }))
  await h.page.load(true)
  const requestCount = h.requests.length
  h.page.changeKeyword({ detail: { value: '风景体验' } })
  assert.equal(h.page.data.filteredSpots.length, 7)
  assert.equal(h.page.data.visibleSpots.length, 6)
  const expand = buttonView(h.page, 'toggleSpots')
  assert.equal(expand.visible, true)
  assert.match(expand.text, /7\s*个景点/)
  h.page.toggleSpots()
  assert.deepEqual(plain(h.page.data.visibleSpots).map(spot => spot.id), items.slice(0, 7).map(spot => spot.id))
  assert.equal(buttonView(h.page, 'toggleSpots').visible, true)
  assert.match(buttonView(h.page, 'toggleSpots').text, /收起/)
  h.page.toggleSpots()
  assert.equal(h.page.data.visibleSpots.length, 6)
  assert.equal(h.requests.length, requestCount)
})

test('路线步骤默认预览三条，展开收起不请求并在路线改变后恢复折叠', async () => {
  const h = await ready()
  chooseEndpoints(h.page)
  await h.page.plan()
  assert.equal(h.page.data.stepsExpanded, false)
  assert.equal(h.page.data.visibleSteps.length, 3)
  const requestCount = h.requests.length
  h.page.toggleSteps()
  assert.equal(h.page.data.stepsExpanded, true)
  assert.equal(h.page.data.visibleSteps.length, 5)
  h.page.toggleSteps()
  assert.equal(h.page.data.stepsExpanded, false)
  assert.equal(h.page.data.visibleSteps.length, 3)
  h.page.toggleSteps(); h.page.changeMode(modeEvent('DRIVING'))
  assert.equal(h.page.data.stepsExpanded, false)
  assert.equal(h.page.data.visibleSteps.length, 0)
  assert.equal(h.requests.length, requestCount)
})

test('切换城市时只更换候选，原终点与已经生成的路线仍然可用', async () => {
  const h = await ready()
  chooseEndpoints(h.page)
  await h.page.plan()
  const completed = h.page.data.route, target = h.page.data.target
  let release
  h.respond(() => new Promise(resolve => { release = resolve }))
  const loading = h.page.changeCity({ detail: { value: 2 } })
  assert.equal(h.page.data.target, target)
  assert.equal(h.page.data.spots.length, 0)
  assert.equal(h.page.data.visibleSpots.length, 0)
  assert.deepEqual(Array.from(h.page.data.markers, marker => marker.id), [102, 0])
  assert.equal(h.page.data.loading, true)
  const routeRequests = h.requests.filter(url => url.startsWith('/routes')).length
  await h.page.plan()
  assert.equal(h.requests.filter(url => url.startsWith('/routes')).length, routeRequests)
  release({ items: [spots[0]] }); await loading
  assert.equal(h.page.data.target, target)
  assert.equal(h.page.data.route, completed)
  assert.equal(h.page.data.polyline.length, 1)
  assert.deepEqual(plain(h.page.data.origin), origin)
  assert.equal(h.page.data.targetOutsideList, true)
  assert.deepEqual(Array.from(h.page.data.visibleSpots, item => item.id), ['101'])
  assert.equal(h.page.data.markers.find(marker => marker.id === 102).callout.content, '终点 · 福州西湖公园')
  assert.equal(h.page.data.loading, false)

  h.respond(async () => ({ items: [spots[1]] }))
  await h.page.changeCity({ detail: { value: 1 } })
  assert.equal(h.page.data.target.id, '102')
  assert.equal(h.page.data.route, completed)
  assert.equal(h.page.data.targetOutsideList, false)
  assert.equal(h.page.data.markers.filter(marker => marker.id === 102).length, 1)
})

test('全省列表截断时保留已选终点，完整列表确认其不可用后才清除', async () => {
  const h = await ready()
  chooseEndpoints(h.page)
  await h.page.plan()
  const completed = h.page.data.route
  h.respond(async () => ({ items: [spots[0]], truncated: true }))
  await h.page.retry()
  assert.equal(h.page.data.target.id, '102')
  assert.equal(h.page.data.route, completed)
  h.respond(async () => ({ items: [spots[0]], truncated: false }))
  await h.page.retry()
  assert.equal(h.page.data.target, null)
  assert.equal(h.page.data.route, null)
  assert.match(h.page.data.routeError, /原终点暂不可用/)
})

test('同城重新加载期间禁止规划，失败保留目标与已有路线供重试', async () => {
  const h = await ready()
  chooseEndpoints(h.page)
  await h.page.plan()
  const completed = h.page.data.route
  let reject
  h.respond(() => new Promise((resolve, fail) => { reject = fail }))
  const loading = h.page.load(true), requestCount = h.requests.length
  await h.page.plan()
  assert.equal(h.requests.length, requestCount)
  reject(new Error('列表暂时无法加载')); await loading
  assert.equal(h.page.data.target.id, '102')
  assert.equal(h.page.data.route, completed)
  assert.match(h.page.data.error, /列表暂时无法加载/)
})

test('同城列表更新后校验目标，已移除或坐标变化的目标不能沿用旧路线', async t => {
  for (const change of ['removed', 'moved']) await t.test(change, async () => {
    const h = await ready()
    chooseEndpoints(h.page)
    await h.page.plan()
    const items = structuredClone(spots)
    if (change === 'removed') items.splice(1, 1)
    else items[1].latitude += 0.02
    h.respond(async () => ({ items }))
    await h.page.load(true)
    assert.equal(h.page.data.route, null)
    assert.equal(h.page.data.polyline.length, 0)
    if (change === 'removed') assert.equal(h.page.data.target, null)
    else assert.equal(Number(h.page.data.target.latitude), items[1].latitude)
  })
})

test('重复选择同一景点与回到景点仅调整视野，保留已完成路线和起点', async () => {
  const h = await ready()
  chooseEndpoints(h.page)
  await h.page.plan(); h.runTicks()
  const completed = h.page.data.route, requestCount = h.requests.length
  h.page.focusSpot('102')
  assert.equal(h.page.data.route, completed)
  h.page.backToSpot()
  assert.equal(h.page.data.route, completed)
  assert.deepEqual(plain(h.page.data.origin), origin)
  assert.equal(h.page.data.latitude, spots[1].latitude)
  assert.equal(h.page.data.longitude, spots[1].longitude)
  assert.equal(h.requests.length, requestCount)
})

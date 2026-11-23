const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path')
const maps = require('../miniprogram/utils/map')
const flush = () => new Promise(resolve => setImmediate(resolve))
const a = { id: 1, name: '三坊七巷', latitude: 26.08, longitude: 119.29 }
const b = { id: 2, name: '鼓山', latitude: 26.06, longitude: 119.38 }
function setup() {
  let def, location, resolveRoute
  const api = { request: url => url.startsWith('/map/spots') ? Promise.resolve({ items: [a, b] }) : new Promise(resolve => { resolveRoute = resolve }) }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/map/index.js'), 'utf8'), { require: n => n.endsWith('/spot-search-return') ? require('../miniprogram/utils/spot-search-return') : n.endsWith('/map') ? maps : api, Page: x => { def = x }, getApp: () => ({ globalData: {} }), wx: { getLocation: x => { location = x }, showToast() {}, pageScrollTo() {} } })
  const page = { ...def, data: structuredClone(def.data), setData(p) { Object.assign(this.data, p) } }
  page.onLoad()
  return { page, location: () => location, resolveRoute: x => resolveRoute(x) }
}
const event = id => ({ currentTarget: { dataset: { id } } })
test('origin search filters names, preserves destination and mode, rejects invalid choices', async () => {
  const { page } = setup(); await flush()
  page.focusSpot(2); page.changeKeyword({ detail: { value: '自然' } }); page.changeMode({ currentTarget: { dataset: { mode: 'DRIVING' } } })
  page.toggleOriginSearch(); page.changeOriginKeyword({ detail: { value: '三坊' } })
  assert.equal(page.data.originResults.length, 1)
  page.pickOriginSpot(event(2)); assert.equal(page.data.origin, null)
  page.data.originResults[0].latitude = 999; page.pickOriginSpot(event(1)); assert.equal(page.data.origin, null)
  page.data.originResults[0].latitude = 26.08; page.pickOriginSpot(event(1))
  assert.equal(page.data.originText, '三坊七巷'); assert.equal(page.data.target.id, 2)
  assert.equal(page.data.spotKeyword, '自然'); assert.equal(page.data.mode, 'DRIVING'); assert.equal(page.data.originSearchOpen, false)
})
test('old city choices and late location and route cannot overwrite selected origin', async () => {
  const h = setup(), p = h.page; await flush(); p.focusSpot(2); p.commitOrigin(a, 'old')
  p.plan(); p.useCurrent(); p.toggleOriginSearch(); p.pickOriginSpot(event(2))
  h.location().success({ latitude: 26.2, longitude: 119.2 }); h.resolveRoute({ points: [], steps: [] }); await flush()
  assert.equal(p.data.originText, '鼓山'); assert.equal(p.data.route, null)
  p.toggleOriginSearch(); const old = p.data.originResults; p.changeCity({ detail: { value: '1' } }); p.data.originSearchOpen = true; p.data.originResults = old
  p.pickOriginSpot(event(1)); assert.equal(p.data.originText, '鼓山')
  p.onHide(); assert.equal(p.data.originSearchOpen, false); assert.equal(p.data.originKeyword, '')
})

test('opening origin search invalidates pending route before a choice and closing preserves completed route', async () => {
  const h = setup(), p = h.page; await flush(); p.focusSpot(2); p.commitOrigin(a, '三坊七巷')
  const pending = p.plan(), viewport = p._viewportSequence
  p.toggleOriginSearch()
  assert.equal(p.data.planning, false)
  assert.ok(p._viewportSequence > viewport)
  h.resolveRoute({ points: [{ latitude: 26.08, longitude: 119.29 }, { latitude: 26.06, longitude: 119.38 }], steps: [] })
  await pending
  assert.equal(p.data.route, null)
  assert.equal(p.data.originSearchOpen, true)
  assert.equal(p.data.plannerExpanded, true)
  p.toggleOriginSearch()
  p.setData({ route: { provider: 'OSRM', points: [] }, routeText: { distanceText: '1公里' } })
  const completed = p.data.route
  p.toggleOriginSearch(); p.toggleOriginSearch()
  assert.equal(p.data.route, completed)
})

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const flow = require('../miniprogram/utils/login-flow')
const purpose = require('../miniprogram/utils/login-purpose')
const GENERAL = '登录后可查看和管理订单、收藏景点、保存和管理游记，也可以设置头像和昵称。'

// Run the production login page and real return-route validation. The API fixture
// rejects every business operation so a navigation test cannot silently submit one.
function harness(options = {}, previous = []) {
  const calls = [], mappedTargets = []
  let definition, resolveLogin, rejectLogin, accepts
  const pages = [...previous, { route: 'pages/auth/index' }]
  global.getCurrentPages = () => pages
  global.wx = Object.fromEntries(['navigateBack', 'redirectTo', 'switchTab'].map(method => [method, value => calls.push([method, value])]))
  const api = new Proxy({ login(accept) {
    calls.push(['login']); accepts = accept
    return new Promise((resolve, reject) => { resolveLogin = resolve; rejectLogin = reject })
  } }, { get(target, key) { if (!(key in target)) throw Error('Unexpected business API: ' + String(key)); return target[key] } })
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/auth/index.js'), 'utf8'), {
    Page: value => { definition = value }, wx: global.wx,
    require: name => {
      const dependencies = {
        '../../utils/api': api, '../../utils/login-flow': flow,
        '../../utils/login-purpose': { forTarget(target) { mappedTargets.push(target); return purpose.forTarget(target) } }
      }
      assert.ok(name in dependencies, 'Unknown dependency: ' + name)
      return dependencies[name]
    }
  })
  const page = { ...definition, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value) } }
  page.onLoad(options)
  return { page, calls, mappedTargets, resolve: () => resolveLogin(), reject: error => rejectLogin(error), accepts: () => accepts() }
}

const cases = [
  ['/pages/me/edit', '登录后可修改头像和昵称。'],
  ['/pages/orders/index', '登录后可查看和管理你的订单。'],
  ['/pages/orders/detail?orderNo=T' + 'a'.repeat(32), '登录后可查看和管理你的订单。'],
  ['/pages/spot/detail?id=8', '登录后可收藏这个景点，方便下次查看。'],
  ['/pages/booking/index?ticketProductId=2&scenicId=8', '登录后可继续门票预订。'],
  ['/pages/hotel/booking?hotelId=8&roomTypeId=2&checkIn=2026-12-01&checkOut=2026-12-02&quantity=1', '登录后可继续住宿预订。'],
  ['/pages/community/edit', '登录后可保存和管理你的游记。'],
  ['/pages/community/edit?id=8', '登录后可保存和管理你的游记。'],
  ['/pages/community/mine', '登录后可保存和管理你的游记。'],
  ['/pages/community/detail?id=8', '登录后可为游记点赞、发表评论。'],
  ['/pages/community/comments', '登录后可查看和管理你的评论。'],
  ['/pages/community/favorites', '登录后可查看和管理你收藏的景点。']
]

for (const [target, expected] of cases) test('固定登录用途：' + target.split('?')[0] + (target.includes('edit?') ? '（编辑）' : ''), () => {
  for (const returnTo of [target, encodeURIComponent(target)]) {
    const h = harness({ returnTo })
    assert.equal(h.page.data.loginPurpose, expected)
    assert.equal(h.mappedTargets.at(-1), flow.safeReturn(returnTo))
    assert.deepEqual(h.calls, [])
  }
})

test('无目标、普通浏览与未知目标均使用通用说明', () => {
  for (const returnTo of [undefined, '', '/pages/me/index', '/pages/index/index', '/pages/community/list', '/pages/content/list?type=articles', '/pages/unknown/index']) {
    assert.equal(harness({ returnTo }).page.data.loginPurpose, GENERAL)
  }
  assert.equal(purpose.forTarget(), GENERAL)
})

test('恶意或无效 returnTo 先被安全路由拒绝，不按路径前缀显示专用文案或回显输入', () => {
  for (const returnTo of [null, {}, ['x'], 'https://example.com/secret', '//example.com', '%zz', '/pages/../auth/index',
    '/pages/orders/index?token=secret', '/pages/me/edit?token=secret', '/pages/spot/detail?id=8&token=secret', '/pages/spot/detail?id=8&id=9',
    '/pages/spot/detail?id=0', '/pages/community/edit?title=secret', '/pages/community/comments?userId=secret',
    '/pages/booking/index?scenicId=8&ticketProductId=2&token=secret', '/pages/community/detail?id=8#secret',
    '/pages/community/favorites?__proto__=secret', '/pages/hotel/booking?hotelId=8']) {
    const h = harness({ returnTo })
    assert.equal(h.page._target, '/pages/index/index')
    assert.equal(h.mappedTargets.at(-1), '/pages/index/index')
    assert.equal(h.page.data.loginPurpose, GENERAL)
    assert.equal(JSON.stringify(h.page.data).includes('secret'), false)
    assert.deepEqual(h.calls, [])
  }
})

test('成功后回到原预订页并保留草稿，不自动提交订单', async () => {
  const original = { route: 'pages/booking/index', options: { scenicId: '8', ticketProductId: '2' }, draft: '未提交联系人' }
  const h = harness({ returnTo: encodeURIComponent('/pages/booking/index?ticketProductId=2&scenicId=8') }, [original])
  const pending = h.page.login()
  assert.equal(h.page.data.busy, true); assert.equal(h.accepts(), true)
  await h.page.login(); h.page.cancel()
  assert.deepEqual(h.calls, [['login']])
  h.resolve(); await pending
  assert.deepEqual(h.calls, [['login'], ['navigateBack', { delta: 1 }]])
  assert.equal(original.draft, '未提交联系人'); assert.equal(h.page.data.busy, false)
})

test('独立登录成功按安全目标导航，非法目标仅回首页', async () => {
  for (const [returnTo, method, url] of [
    ['/pages/me/index', 'switchTab', '/pages/me/index'],
    ['/pages/community/edit?id=8', 'redirectTo', '/pages/community/edit?id=8'],
    ['/pages/orders/index?token=secret', 'switchTab', '/pages/index/index']
  ]) {
    const h = harness({ returnTo }), pending = h.page.login()
    h.resolve(); await pending
    assert.deepEqual(h.calls, [['login'], [method, { url }]])
  }
})

test('取消只返回浏览，独立页取消回首页且不请求登录', () => {
  const h = harness({ returnTo: '/pages/community/edit' }, [{ route: 'pages/community/list' }])
  h.page.cancel(); assert.deepEqual(h.calls, [['navigateBack', { delta: 1 }]])
  const standalone = harness(); standalone.page.cancel()
  assert.deepEqual(standalone.calls, [['switchTab', { url: '/pages/index/index' }]])
})

test('登录失败保留用途和原目标，结束等待并允许取消', async () => {
  const h = harness({ returnTo: '/pages/community/edit?id=8' }), pending = h.page.login()
  h.reject({ message: '登录暂不可用', requestId: 'fixture-trace' }); await pending
  assert.equal(h.page.data.error, '登录暂不可用'); assert.equal(h.page.data.requestId, 'fixture-trace')
  assert.equal(h.page.data.busy, false)
  assert.equal(h.page.data.loginPurpose, '登录后可保存和管理你的游记。')
  assert.equal(h.page._target, '/pages/community/edit?id=8')
  assert.deepEqual(h.calls, [['login']])
  h.page.cancel(); assert.equal(h.calls.at(-1)[0], 'switchTab')
})

test('卸载后的迟到登录完成不更新页面或导航', async () => {
  for (const fail of [false, true]) {
    const h = harness({ returnTo: '/pages/orders/index' }), pending = h.page.login()
    h.page.onUnload(); const before = structuredClone(h.page.data)
    assert.equal(h.accepts(), false)
    if (fail) h.reject({ message: '迟到错误' }); else h.resolve()
    await pending
    assert.deepEqual(h.page.data, before); assert.deepEqual(h.calls, [['login']])
  }
})

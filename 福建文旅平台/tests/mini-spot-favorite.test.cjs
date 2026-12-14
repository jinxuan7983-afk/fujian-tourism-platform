const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const id = '97'
const spotPath = '/spots/' + id
const flush = () => new Promise(resolve => setImmediate(resolve))

function harness(initialToken = null) {
  const calls = [], toasts = [], logins = []
  let token = initialToken, definition
  const api = {
    request(url, options) {
      return new Promise((resolve, reject) => calls.push({ url, options, token, resolve, reject }))
    },
    spot: item => ({ ...item })
  }
  const dependencies = {
    '../../utils/api': api,
    '../../utils/session': { get: () => token ? { token } : null },
    '../../utils/behavior': { uuid: () => 'fixture-event', recordPage() {} },
    '../../utils/login-flow': { open: (target, onFailure) => logins.push({ target, onFailure }) },
    '../../utils/spot-search-return': {},
    '../../utils/spot-photo-credit': require('../miniprogram/utils/spot-photo-credit')
  }
  const wx = { setNavigationBarTitle() {}, stopPullDownRefresh() {}, showToast: options => toasts.push(options.title) }
  const filename = path.join(__dirname, '../miniprogram/pages/spot/detail.js')
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: name => dependencies[name], Page: page => { definition = page }, wx, getCurrentPages: () => [], getApp: () => ({ globalData: {} })
  })
  const page = {
    ...definition, data: structuredClone(definition.data),
    setData(patch) {
      for (const [key, value] of Object.entries(patch)) {
        if (key === 'spot.favorite') this.data.spot.favorite = value
        else this.data[key] = value
      }
    }
  }
  const detail = favorite => ({ id, name: '三坊七巷', favorite })
  const read = () => calls.filter(call => call.url === spotPath).at(-1)
  async function open(favorite = false) {
    const pending = page.onLoad({ id })
    page.onShow()
    read().resolve(detail(favorite))
    await flush()
    const tickets = calls.find(call => call.url === spotPath + '/tickets')
    assert.ok(tickets)
    tickets.resolve([])
    await pending
  }
  return { page, calls, toasts, logins, detail, read, open, signInAs: value => { token = value } }
}

test('收藏入口取消登录保留游客态，允许再次打开登录页', async () => {
  const h = harness()
  await h.open()
  await h.page.toggleFavorite()
  await h.page.toggleFavorite()
  assert.equal(h.logins.length, 1)
  assert.equal(h.logins[0].target, '/pages/spot/detail?id=' + id)
  h.page.onHide()
  await h.page.onShow()
  assert.equal(h.page.data.spot.favorite, false)
  assert.equal(h.page.data.favoriteNotice, '')
  assert.equal(h.calls.length, 2)
  await h.page.toggleFavorite()
  assert.equal(h.logins.length, 2)
})

test('从收藏登录返回时显示该账号已保存的实际状态', async () => {
  const h = harness()
  await h.open()
  await h.page.toggleFavorite()
  h.page.onHide()
  h.signInAs('guest-a')
  const refresh = h.page.onShow()
  assert.equal(h.page.data.favoriteStatus, 'checking')
  assert.equal(h.read().token, 'guest-a')
  await h.page.toggleFavorite()
  assert.equal(h.calls.length, 3)
  h.read().resolve(h.detail(true))
  await refresh
  assert.equal(h.page.data.spot.favorite, true)
  assert.equal(h.page.data.favoriteStatus, 'ready')
  assert.equal(h.page.data.favoriteNotice, '')
})

test('登录后尚未收藏时明确提示，再点一次只收藏该景点一次', async () => {
  const h = harness()
  await h.open()
  await h.page.toggleFavorite()
  h.page.onHide()
  h.signInAs('guest-a')
  const refresh = h.page.onShow()
  h.read().resolve(h.detail(false))
  await refresh
  assert.match(h.page.data.favoriteNotice, /完成收藏/)
  const write = h.page.toggleFavorite()
  const request = h.calls.at(-1)
  assert.equal(request.url, '/me/favorites/' + id)
  assert.equal(request.options.data.favorite, true)
  await h.page.toggleFavorite()
  assert.equal(h.calls.at(-1), request)
  request.resolve({ favorite: true })
  await write
  assert.equal(h.page.data.spot.favorite, true)
  assert.equal(h.page.data.favoriteNotice, '')
  assert.deepEqual(h.toasts, ['已收藏'])
})

test('查询失败时重试查询，避免把未知收藏状态当作可切换状态', async () => {
  const h = harness('guest-a')
  await h.open(true)
  h.page.onHide()
  const refresh = h.page.onShow()
  h.read().reject(new Error('网络未连接'))
  await refresh
  assert.equal(h.page.data.favoriteStatus, 'error')
  const retry = h.page.toggleFavorite()
  assert.equal(h.calls.at(-1).url, spotPath)
  h.read().resolve(h.detail(true))
  await retry
  assert.equal(h.page.data.spot.favorite, true)
  assert.equal(h.page.data.favoriteStatus, 'ready')
  assert.equal(h.page.data.favoriteNotice, '')
})

test('会话换成另一账号时清除旧界面状态，旧查询不能覆盖新响应', async () => {
  const h = harness('guest-a')
  await h.open(true)
  h.page.onHide()
  const first = h.page.onShow(), old = h.read()
  h.page.onHide()
  h.signInAs('guest-b')
  const second = h.page.onShow(), latest = h.read()
  assert.equal(h.page.data.spot.favorite, false)
  assert.equal(latest.token, 'guest-b')
  latest.resolve(h.detail(false))
  await second
  old.resolve(h.detail(true))
  await first
  assert.equal(h.page.data.spot.favorite, false)
})

test('切换账号前发出的收藏保存结果不更新新账号状态', async () => {
  const h = harness('guest-a')
  await h.open(false)
  const write = h.page.toggleFavorite(), old = h.calls.at(-1)
  h.page.onHide()
  h.signInAs('guest-b')
  const read = h.page.onShow()
  h.read().resolve(h.detail(false))
  await read
  old.resolve({ favorite: true })
  await write
  assert.equal(h.page.data.spot.favorite, false)
  assert.equal(h.page.data.favoriteBusy, false)
  assert.deepEqual(h.toasts, [])
})

test('同一账号保存期间返回仍等待原操作，刷新不能抢先套用旧状态', async () => {
  const h = harness('guest-a')
  await h.open(false)
  const write = h.page.toggleFavorite(), active = h.calls.at(-1)
  h.page.onHide()
  await h.page.onShow()
  assert.equal(h.calls.at(-1), active)
  assert.equal(h.page.data.favoriteBusy, true)
  active.resolve({ favorite: true })
  await write
  assert.equal(h.page.data.favoriteBusy, false)
  assert.equal(h.page.data.spot.favorite, true)
})

test('全页加载晚于收藏保存返回时，重新查当前状态而不套用旧数据', async () => {
  const h = harness('guest-a')
  await h.open(false)
  const write = h.page.toggleFavorite(), active = h.calls.at(-1)
  const pull = h.page.load(), olderDetail = h.read()
  active.resolve({ favorite: true })
  await write
  olderDetail.resolve(h.detail(false))
  await flush()
  const statusRead = h.read(), tickets = h.calls.at(-1)
  assert.notEqual(statusRead, olderDetail)
  assert.equal(h.page.data.spot.favorite, true)
  statusRead.resolve(h.detail(true))
  assert.equal(tickets.url, spotPath + '/tickets')
  tickets.resolve([])
  await pull
  assert.equal(h.page.data.spot.favorite, true)
})

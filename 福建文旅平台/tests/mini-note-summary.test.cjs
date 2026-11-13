const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'miniprogram/pages/community/mine.js'), 'utf8')
const community = require('../miniprogram/utils/community')

function boot() {
  let definition
  let viewer = { profile: { id: '1' }, token: 'token' }
  const calls = []
  const api = { request(url) { return new Promise((resolve, reject) => calls.push({ url, resolve, reject })) } }
  const session = { get: () => viewer }
  const dependencies = { '../../utils/api': api, '../../utils/session': session, '../../utils/community': community, '../../utils/login-flow': {} }
  vm.runInNewContext(source, { require: name => dependencies[name], Page: value => { definition = value }, wx: {} })
  const page = Object.assign({}, definition, { data: { ...definition.data }, setData(values) { Object.assign(this.data, values) } })
  return { page, calls, changeViewer(value) { viewer = value } }
}
const response = (items, total = items.length) => ({ items, total })
const note = (id, status, excerpt, version = 1) => ({ id, status, excerpt, version, title: '旅程', updatedAt: '2026-11-13', imageAssetIds: [] })

test('列表使用接口摘要呈现草稿与提交后的正文，不请求详情', async () => {
  const h = boot()
  const text = '福建山海风光与旅行体验'.repeat(8)
  let pending = h.page.load(true)
  h.calls[0].resolve(response([note('9', 'DRAFT', text)]))
  await pending
  assert.equal(h.page.data.items[0].excerptText, community.excerpt(text, 60))
  pending = h.page.load(true)
  h.calls[1].resolve(response([note('9', 'PENDING', text, 2)]))
  await pending
  assert.equal(h.page.data.items[0].excerptText, community.excerpt(text, 60))
  assert.equal(h.page.data.items[0].version, 2)
  assert.deepEqual(h.calls.map(call => call.url), ['/me/notes?page=1&size=10&status=', '/me/notes?page=1&size=10&status='])
})

test('空正文与缺失摘要按状态区分，避免把待审核游记称为草稿', async () => {
  const h = boot()
  const pending = h.page.load(true)
  h.calls[0].resolve(response([note('1', 'DRAFT', ''), note('2', 'PENDING', '  '), note('3', 'PUBLISHED', undefined)]))
  await pending
  assert.deepEqual(Array.from(h.page.data.items, item => item.excerptText), ['草稿还没有正文内容', '暂无正文内容', '摘要暂不可用'])
})

test('分页去重并忽略过期响应和切换身份后的响应', async () => {
  const h = boot()
  let pending = h.page.load(true)
  h.calls[0].resolve(response([note('1', 'DRAFT', '第一页')], 11))
  await pending
  assert.equal(h.page.data.hasMore, true)
  pending = h.page.load(false)
  h.calls[1].resolve(response([note('1', 'DRAFT', '重复'), note('2', 'DRAFT', '第二页')], 11))
  await pending
  assert.deepEqual(Array.from(h.page.data.items, item => item.excerptText), ['第一页', '第二页'])
  assert.equal(h.page.data.hasMore, false)
  const old = h.page.load(true)
  const latest = h.page.load(true)
  h.calls[3].resolve(response([note('3', 'PENDING', '最新')]))
  await latest
  h.calls[2].resolve(response([note('4', 'DRAFT', '过期')]))
  await old
  assert.equal(h.page.data.items[0].excerptText, '最新')
  const previousViewer = h.page.load(true)
  h.changeViewer({ profile: { id: '2' }, token: 'other' })
  h.calls[4].resolve(response([note('5', 'DRAFT', '旧用户')]))
  await previousViewer
  assert.equal(h.page.data.items[0].excerptText, '最新')
})

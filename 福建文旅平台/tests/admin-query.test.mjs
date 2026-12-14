import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { useOrderQueue } from '../admin/src/useOrderQueue.js'
import { toQuery } from '../admin/src/api/query.js'

test('清除下拉后的 undefined 不应进入查询串', () => {
  assert.equal(toQuery({ page: 1, size: 10, city: undefined, categoryId: undefined, status: undefined }), 'page=1&size=10')
})

test('空字符串与 null 被跳过，0 与 false 保留', () => {
  assert.equal(toQuery({ keyword: '', city: null, categoryId: '', page: 2 }), 'page=2')
  assert.equal(toQuery({ page: 0, flag: false }), 'page=0&flag=false')
})

test('字符串去空白，中文按 URL 编码', () => {
  assert.equal(toQuery({ city: ' 福州 ', keyword: ' 三坊七巷 ' }), 'city=%E7%A6%8F%E5%B7%9E&keyword=%E4%B8%89%E5%9D%8A%E4%B8%83%E5%B7%B7')
})

test('清空分类后请求不再携带 categoryId', () => {
  const query = toQuery({ page: 1, size: 10, keyword: '', city: '福州', categoryId: undefined, status: '' })
  assert.equal(query, 'page=1&size=10&city=%E7%A6%8F%E5%B7%9E')
  assert.ok(!query.includes('undefined'))
})

const { effectScope, reactive } = createRequire(new URL('../admin/package.json', import.meta.url))('vue')
function queueFixture(t) {
  const scope = effectScope()
  t.after(() => scope.stop())
  const pending = []
  const queue = scope.run(() => useOrderQueue(url => new Promise((resolve, reject) => {
    pending.push({ url, resolve, reject })
  })))
  return { queue, pending, scope }
}

test('切换待办失败即撤下旧订单，重试只打开当前结果，兼容表格代理和卡片行', async t => {
  const { queue, pending } = queueFixture(t)
  const ticket = { orderNo: 'ticket' }
  const first = queue.task('TICKET', 'CONFIRMED')
  pending[0].resolve({ total: 1, items: [ticket] })
  await first
  queue.openOrder(reactive(ticket))
  assert.equal(queue.selected.value.orderNo, ticket.orderNo)
  queue.selected.value = null
  const switching = queue.task()
  assert.deepEqual(queue.rows.value, [])
  queue.openOrder(ticket, true)
  assert.equal(queue.selected.value, null)
  assert.match(pending[1].url, /refundStatus=PENDING/)
  assert.doesNotMatch(pending[1].url, /TICKET|serviceDate/)
  pending[1].reject(new Error('断网'))
  await switching
  assert.match(queue.error.value, /断网/)
  assert.equal(queue.total.value, 0)
  queue.openOrder(ticket, true)
  assert.equal(queue.selected.value, null)
  const retry = queue.load()
  assert.equal(pending[2].url, pending[1].url)
  const refund = { orderNo: 'refund' }
  pending[2].resolve({ total: 1, items: [refund] })
  await retry
  assert.equal(queue.error.value, '')
  queue.openOrder(ticket, true)
  assert.equal(queue.selected.value, null)
  queue.openOrder(refund, true)
  assert.deepEqual(queue.selected.value, { orderNo: 'refund', actionsOnly: true })
})

test('订单待办忽略旧响应，条件变动后禁止操作，翻页失败重试保留页码', async t => {
  const { queue, pending, scope } = queueFixture(t)
  const old = queue.task('TICKET', 'CONFIRMED')
  const latest = queue.task('HOTEL', 'CHECKED_IN', true)
  const hotel = { orderNo: 'hotel' }
  pending[1].resolve({ total: 11, items: [hotel] })
  await latest
  pending[0].reject(new Error('迟到的请求'))
  await old
  assert.equal(queue.error.value, '')
  assert.deepEqual(queue.rows.value, [hotel])
  const next = queue.load(2)
  pending[2].reject(new Error('超时'))
  await next
  const retry = queue.load()
  assert.equal(pending[2].url, pending[3].url)
  assert.match(pending[3].url, /page=2.*dateKind=CHECK_OUT/)
  pending[3].resolve({ total: 10, items: [] })
  await new Promise(setImmediate)
  assert.match(pending[4].url, /page=1/)
  pending[4].resolve({ total: 10, items: [hotel] })
  await retry
  assert.equal(queue.page.value, 1)
  queue.filters.orderNo = ' 12345 ABCDE '
  queue.openOrder(hotel)
  assert.equal(queue.selected.value, null)
  const search = queue.search()
  assert.match(pending[5].url, /orderNo=12345ABCDE/)
  scope.stop()
  pending[5].resolve({ total: 1, items: [hotel] })
  await search
  assert.deepEqual(queue.rows.value, [])
})

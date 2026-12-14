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

test('酒店逾期待处理清空旧筛选，只查询服务端判定的逾期订单，两个状态均通过人工弹窗处理', async t => {
  const { queue, pending } = queueFixture(t)
  Object.assign(queue.filters, {
    orderNo: 'prev', type: 'TICKET', status: 'CANCELLED', refundStatus: 'PENDING',
    serviceDate: '2026-01-02', dateKind: 'CHECK_OUT', userId: '9', startDate: '2026-01-01'
  })
  const overdue = queue.overdueTask()
  assert.equal(queue.overdue.value, true)
  assert.equal(pending[0].url, '/admin/orders?page=1&size=10&type=HOTEL&overdue=true')
  const awaiting = { orderNo: 'expected', orderType: 'HOTEL', status: 'CONFIRMED' }
  const staying = { orderNo: 'checked', orderType: 'HOTEL', status: 'CHECKED_IN' }
  pending[0].resolve({ total: 2, items: [awaiting, staying] })
  await overdue
  assert.equal(queue.overdueHint(awaiting), '标记未入住')
  assert.equal(queue.overdueHint(staying), '完成住宿')
  assert.equal(queue.overdueHint({ orderType: 'TICKET', status: 'CONFIRMED' }), '')
  assert.equal(queue.overdueHint({ orderType: 'HOTEL', status: 'COMPLETED' }), '')
  assert.equal(queue.selected.value, null)
  for (const row of [awaiting, reactive(staying)]) {
    queue.openOrder(row, true)
    assert.deepEqual(queue.selected.value, { orderNo: row.orderNo, actionsOnly: true })
    queue.selected.value = null
  }
  assert.equal(pending.length, 1)
})

test('酒店逾期查询支持细筛、翻页、原页重试和处理后自动回退，重置及其他待办均清除逾期条件', async t => {
  const { queue, pending } = queueFixture(t)
  const initial = queue.overdueTask()
  pending[0].resolve({ total: 12, items: [] })
  await initial
  Object.assign(queue.filters, { status: 'CHECKED_IN', userId: '8', serviceDate: '2026-12-13', dateKind: 'CHECK_OUT' })
  assert.equal(queue.filtersChanged.value, true)
  const filter = queue.search()
  assert.match(pending[1].url, /userId=8.*type=HOTEL.*status=CHECKED_IN.*serviceDate=2026-12-13.*dateKind=CHECK_OUT.*overdue=true/)
  pending[1].resolve({ total: 11, items: [] })
  await filter
  const second = queue.load(2)
  pending[2].reject(new Error('断网'))
  await second
  const retry = queue.load()
  assert.equal(pending[3].url, pending[2].url)
  assert.match(pending[3].url, /page=2.*overdue=true/)
  pending[3].resolve({ total: 10, items: [] })
  await new Promise(setImmediate)
  assert.match(pending[4].url, /page=1.*overdue=true/)
  pending[4].resolve({ total: 10, items: [] })
  await retry
  const today = queue.task('HOTEL', 'CHECKED_IN', true)
  assert.equal(queue.overdue.value, false)
  assert.equal(queue.overdueHint({ orderType: 'HOTEL', status: 'CHECKED_IN' }), '')
  assert.doesNotMatch(pending[5].url, /overdue|userId=/)
  pending[5].resolve({ total: 0, items: [] })
  await today
  const stale = queue.overdueTask()
  const reset = queue.reset()
  assert.equal(pending[7].url, '/admin/orders?page=1&size=10')
  pending[7].resolve({ total: 0, items: [] })
  pending[6].resolve({ total: 1, items: [{ orderNo: 'old' }] })
  await Promise.all([stale, reset])
  assert.equal(queue.overdue.value, false)
  assert.deepEqual(queue.rows.value, [])
})

test('清除酒店类型、切换门票、选择非待办状态或筛选退款时均退出逾期模式', async t => {
  for (const field of [{ type: undefined }, { type: 'TICKET' }, { status: 'COMPLETED' }, { refundStatus: 'PENDING' }]) {
    const { queue, pending } = queueFixture(t)
    const first = queue.overdueTask()
    const row = { orderNo: 'old', orderType: 'HOTEL', status: 'CONFIRMED' }
    pending[0].resolve({ total: 1, items: [row] })
    await first
    queue.filters.status = 'CONFIRMED'
    queue.filters.status = undefined
    assert.equal(queue.overdue.value, true)
    Object.assign(queue.filters, field)
    if ('type' in field) queue.changeType(field.type)
    assert.equal(queue.overdue.value, false)
    assert.equal(queue.filtersChanged.value, true)
    queue.openOrder(row, true)
    assert.equal(queue.selected.value, null)
    const query = queue.search()
    assert.doesNotMatch(pending[1].url, /overdue|undefined/)
    pending[1].resolve({ total: 0, items: [] })
    await query
  }
})

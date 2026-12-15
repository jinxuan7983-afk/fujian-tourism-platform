import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { rangeError, addDays, money, dailyRows, orderTrend, rateCards, taskCards } from '../admin/src/analytics.js'
import { useAnalytics } from '../admin/src/useAnalytics.js'

const { effectScope } = createRequire(new URL('../admin/package.json', import.meta.url))('vue')

test('统计自然日区间含首尾，允许闰年366天，拒绝虚假日期与367天', () => {
  assert.equal(rangeError('2080-01-01','2080-12-31'),'')
  assert.notEqual(rangeError('2080-01-01','2081-01-01'),'')
  assert.notEqual(rangeError('2026-02-30','2026-03-01'),'')
  assert.notEqual(rangeError('2026-10-21','2026-10-20'),'')
  assert.notEqual(rangeError('','2026-10-20'),'')
  assert.equal(rangeError('','',true),'')
})
test('金额按分转元保留两位，跨月跨年日期正确', () => {
  assert.equal(money(0),'¥0.00'); assert.equal(money(12345),'¥123.45')
  assert.equal(addDays('2026-12-31',1),'2027-01-01'); assert.equal(addDays('2080-03-01',-1),'2080-02-29')
})

test('七项待办保持导航约定，未返回数据与真实零值分开', () => {
  const tasks = taskCards({ hotel: 90, ticket: 0, checkIn: 2, checkOut: 3, overdue: 4, refund: 5, notes: 6, inventory: 7 })
  assert.deepEqual(tasks.map(task => task.key), ['ticket', 'checkIn', 'checkOut', 'overdue', 'refund', 'notes', 'inventory'])
  assert.deepEqual(tasks.map(task => task.count), [0, 2, 3, 4, 5, 6, 7])
  assert.equal(taskCards({})[0].count, null)
})

test('比率按单数显示百分比与分子分母，区分无样本、零命中、非法数据', () => {
  const [refund, ticket, hotel] = rateCards({
    refund: { numerator: 1, denominator: 3 },
    ticket: { numerator: 0, denominator: 0 },
    hotel: { numerator: 0, denominator: 7 }
  })
  assert.equal(refund.text, '33.3%')
  assert.equal(refund.numerator, 1)
  assert.equal(refund.denominator, 3)
  assert.equal(ticket.text, '无样本')
  assert.equal(ticket.ratio, null)
  assert.equal(hotel.text, '0.0%')
  assert.equal(hotel.ratio, 0)
  assert.equal(rateCards({ ticket: { numerator: 7, denominator: 7 } })[1].text, '100.0%')
  assert.equal(rateCards({ hotel: { numerator: 4, denominator: 2 } })[2].text, '暂无数据')
  assert.ok(rateCards().every(rate => rate.text === '暂无数据'))
})

test('逐日表独立合并用户和订单记录，失败一侧的数值不补零', () => {
  const orders = [{ date: '2026-12-03', createdCount: 0 }, { date: '2026-12-02', createdCount: 3 }]
  const users = [{ date: '2026-12-01', activeUserCount: 0 }, { date: '2026-12-02', activeUserCount: 8 }]
  assert.deepEqual(dailyRows([], users), users)
  assert.deepEqual(dailyRows(orders, []), [orders[1], orders[0]])
  assert.deepEqual(dailyRows(orders, users), [users[0], { ...users[1], ...orders[1] }, orders[0]])
})

test('订单趋势使用同一纵轴，单日、全零和全年记录坐标有效', () => {
  const zero = { createdCount: 0, confirmedCount: 0 }
  assert.deepEqual(orderTrend([]).points, [])
  assert.equal(orderTrend([zero]).created, '50,100')
  const trend = orderTrend([{ ...zero, createdCount: 2 }, { ...zero, confirmedCount: 4 }])
  assert.equal(trend.peak, 4)
  assert.equal(trend.created, '0,50 100,100')
  assert.equal(trend.confirmed, '0,100 100,0')
  const year = orderTrend(Array(366).fill(zero))
  assert.equal(year.points.length, 366)
  assert.ok(year.points.every(point => point.x >= 0 && point.x <= 100 && point.createdY === 100 && point.confirmedY === 100))
})

function fixture(t) {
  const scope = effectScope()
  t.after(() => scope.stop())
  const pending = []
  const dashboard = scope.run(() => useAnalytics((url, { signal }) => new Promise((resolve, reject) => {
    pending.push({ url, signal, resolve, reject })
  })))
  Object.assign(dashboard.dates, { startDate: '2026-12-01', endDate: '2026-12-07' })
  return { ...dashboard, scope, pending }
}

test('景点热度失败不影响概览、趋势、用户，失败分区可单独重试', async t => {
  const { panels, pending, load, retry } = fixture(t)
  const loading = load()
  assert.equal(pending.length, 4)
  assert.equal(pending[3].url, '/admin/stats/hot-spots?days=30&limit=10')
  pending[0].resolve({ inventoryAlerts: [{ productId: '1' }], tasks: { refund: 2 } })
  pending[3].reject(Object.assign(new Error('暂不可用'), { requestId: 'trace-id' }))
  await Promise.resolve()
  assert.equal(panels.overview.data.tasks.refund, 2)
  assert.equal(panels.orders.loading, true)
  assert.match(panels.hot.error, /暂不可用.*trace-id/)
  const existing = panels.overview
  const hotspot = retry('hot')
  assert.equal(pending.length, 5)
  assert.equal(pending[4].url, pending[3].url)
  pending[4].resolve([{ spotId: '5' }])
  pending[1].resolve([{ createdCount: 4 }])
  pending[2].resolve([{ newUserCount: 1 }])
  await Promise.all([loading, hotspot])
  assert.equal(panels.overview, existing)
  assert.equal(panels.overview.data.inventoryAlerts[0].productId, '1')
  assert.equal(panels.orders.data[0].createdCount, 4)
  assert.equal(panels.users.data[0].newUserCount, 1)
  assert.deepEqual(panels.hot.data, [{ spotId: '5' }])
  assert.equal(panels.hot.error, '')
})

test('分区重试使用生效区间，未提交的日期与校验错误不能污染已展示数据', async t => {
  const { dates, applied, panels, pending, load, retry, validation } = fixture(t)
  const loading = load()
  pending[0].reject(new Error('概览错误'))
  pending[1].resolve({ invalid: true })
  pending[2].resolve([{ activeUserCount: 4 }])
  pending[3].resolve([])
  await loading
  assert.match(panels.orders.error, /格式不正确/)
  assert.equal(panels.overview.data, null)
  assert.equal(panels.users.data[0].activeUserCount, 4)
  dates.endDate = '2026-11-15'
  await load()
  assert.ok(validation.value)
  assert.equal(pending.length, 4)
  assert.equal(applied.value.endDate, '2026-12-07')
  const refresh = retry('overview')
  assert.equal(pending[4].url, '/admin/stats/overview?startDate=2026-12-01&endDate=2026-12-07')
  pending[4].resolve({ createdOrderCount: 0 })
  await refresh
  assert.equal(panels.overview.data.createdOrderCount, 0)
  assert.equal(panels.users.data[0].activeUserCount, 4)
  assert.match(panels.orders.error, /格式不正确/)
})

test('切换区间清空旧数据，迟到回包、旧分区重试和页面卸载后回调都不覆盖新结果', async t => {
  const { scope, dates, panels, pending, load, retry } = fixture(t)
  const first = load()
  dates.startDate = '2026-12-03'
  const second = load()
  assert.ok(pending.slice(0, 4).every(call => call.signal.aborted))
  assert.match(pending[5].url, /startDate=2026-12-03/)
  const third = retry('users')
  assert.equal(pending[6].signal.aborted, true)
  pending[8].resolve([{ activeUserCount: 1 }])
  pending[4].resolve({ totalUserCount: 7 })
  pending[5].resolve([])
  pending[7].resolve([])
  pending[6].reject(new Error('旧重试失败'))
  pending[0].resolve({ totalUserCount: 100 })
  pending[1].reject(new Error('旧区间失败'))
  pending[2].resolve([])
  pending[3].resolve([])
  await Promise.all([first, second, third])
  assert.equal(panels.overview.data.totalUserCount, 7)
  assert.deepEqual(panels.users.data, [{ activeUserCount: 1 }])
  assert.ok(Object.values(panels).every(panel => !panel.loading && !panel.error))
  const detached = retry('orders')
  scope.stop()
  assert.equal(pending[9].signal.aborted, true)
  pending[9].resolve([{ createdCount: 1 }])
  await detached
  assert.equal(panels.orders.data, null)
})

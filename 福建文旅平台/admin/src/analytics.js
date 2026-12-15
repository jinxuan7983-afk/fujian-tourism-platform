export function today() { return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date()) }
export function addDays(value, count) { const date = new Date(value + 'T00:00:00Z'); date.setUTCDate(date.getUTCDate() + count); return date.toISOString().slice(0, 10) }
export function rangeError(start, end, optional = false) {
  if (optional && !start && !end) return ''
  const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value
  if (!valid(start) || !valid(end)) return '请选择有效的开始与结束日期'
  const days = (Date.parse(end) - Date.parse(start)) / 86400000 + 1
  return days < 1 || days > 366 ? '日期区间须为1至366天，结束日期不能早于开始日期' : ''
}
export const money = cents => '¥' + (Number(cents || 0) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const dateTime = value => value ? value.slice(0, 19).replace('T', ' ') : '—'
export const errorText = error => `${error.message}${error.requestId ? `（追踪编号 ${error.requestId}）` : ''}`

const taskLabels = [
  ['ticket', '今日待核销'], ['checkIn', '今日待入住'], ['checkOut', '今日待退房'],
  ['overdue', '逾期酒店'], ['refund', '退款待审核'], ['notes', '待审核游记'], ['inventory', '库存不足']
]

export function taskCards(tasks) {
  return taskLabels.map(([key, label]) => ({ key, label, count: tasks?.[key] ?? null }))
}

const rateLabels = [
  ['refund', '退款率', '区间内支付的订单中，已退款的占比'],
  ['ticket', '门票核销率', '按使用日，已支付且未取消的门票订单中，已核销的占比'],
  ['hotel', '酒店入住率', '按入住日，已支付且未取消的住宿订单中，已登记入住的占比']
]

export function rateCards(rates) {
  return rateLabels.map(([key, label, note]) => {
    const { numerator, denominator } = rates?.[key] ?? {}
    const valid = Number.isSafeInteger(numerator) && Number.isSafeInteger(denominator) &&
      numerator >= 0 && numerator <= denominator
    const ratio = valid && denominator ? numerator / denominator : null
    const text = ratio == null ? (valid ? '无样本' : '暂无数据') : `${(ratio * 100).toFixed(1)}%`
    return { key, label, note, text, ratio, numerator, denominator }
  })
}

// 订单、用户统计可独立到达或失败。缺失列留空，不能将未返回的统计写成 0。
export function dailyRows(orders, users) {
  const byDate = new Map()
  for (const row of [...orders, ...users]) byDate.set(row.date, { ...byDate.get(row.date), ...row })
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
}

export function orderTrend(rows) {
  const peak = Math.max(1, ...rows.map(row => Math.max(row.createdCount, row.confirmedCount)))
  const points = rows.map((row, index) => ({
    ...row, x: rows.length === 1 ? 50 : 100 * index / (rows.length - 1),
    createdY: 100 - 100 * row.createdCount / peak,
    confirmedY: 100 - 100 * row.confirmedCount / peak
  }))
  const line = key => points.map(point => `${point.x},${point[key]}`).join(' ')
  return { peak, points, created: line('createdY'), confirmed: line('confirmedY') }
}

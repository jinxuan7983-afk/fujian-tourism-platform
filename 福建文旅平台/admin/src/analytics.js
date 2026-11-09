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

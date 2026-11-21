const api = require('./api')
const labels = { PENDING_PAYMENT: '待支付', CONFIRMED: '已确认', COMPLETED: '已完成', CANCELLED: '已取消', EXPIRED: '已过期' }
function day(offset = 0) { return new Date(api.serverNow() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10) }
function money(cents) { return cents == null ? '未配置' : '¥' + (Number(cents) / 100).toFixed(2) }
function contactNameError(value) {
  const name = value.trim()
  if (!name) return '请填写联系人姓名'
  if (name.length > 32) return '联系人姓名最多32个字符'
  return /[\x00-\x1f\x7f-\x9f]/.test(name) ? '请填写有效的联系人姓名' : ''
}
function contactPhoneError(value) { return /^1[3-9]\d{9}$/.test(value) ? '' : '请输入有效的11位大陆手机号' }
function dateTime(value) {
  if (!value) return '—'
  const instant = Date.parse(value)
  if (!Number.isFinite(instant)) return '时间暂不可用'
  const china = new Date(instant + 8 * 3600000).toISOString()
  return `${china.slice(0, 4)}年${china.slice(5, 7)}月${china.slice(8, 10)}日 ${china.slice(11, 16)}`
}
function inventoryText(state, status) {
  const messages = {
    'HELD/PENDING_PAYMENT': '待付款，暂为你保留',
    'SOLD/CONFIRMED': '预订已确认',
    'SOLD/COMPLETED': '订单已完成',
    'RELEASED/CANCELLED': '订单已取消，不再保留',
    'RELEASED/EXPIRED': '付款超时，不再保留'
  }
  return messages[state + '/' + status] || '请以上方订单状态为准'
}
function order(row) {
  const timestamps = {}
  const timeFields = ['expiresAt', 'createdAt', 'cancelDeadline', 'confirmedAt', 'cancelledAt', 'expiredAt', 'completedAt']
  timeFields.forEach(key => { timestamps[key] = dateTime(row[key]) })
  return Object.assign({}, row, { timestamps, statusText: labels[row.status] || row.status, dateText: row.orderType === 'HOTEL' ? `${row.checkIn}入住至${row.checkOut}离店（${row.nightCount}晚）` : row.useDate, quantityText: `${row.quantity}${row.orderType === 'HOTEL' ? '间' : '份'}`, unitLabel: row.orderType === 'HOTEL' ? '间' : '份', amountText: money(row.amountCents), coverUrl: api.media(row.coverUrl), inventoryLines: (row.inventoryLines || []).map(line => Object.assign({}, line, { unitText: money(line.unitPriceCents), subtotalText: money(line.subtotalCents), stateText: inventoryText(line.state, row.status) })) }) }
function confirm(options) { return new Promise(resolve => wx.showModal(Object.assign({}, options, { success: result => resolve(result.confirm), fail: () => resolve(false) }))) }
function actionPrompt(row, action) {
  const dates = row.orderType === 'HOTEL' ? `${row.checkIn}入住至${row.checkOut}离店，共${row.nightCount}晚，每晚${row.quantity}间` : `${row.useDate} · ${row.quantity}份`
  const product = `${row.resourceName} · ${row.productName} · ${dates} · ${money(row.amountCents)}`
  return action === 'demo-pay'
    ? { title: '模拟支付', content: `${product}。本次操作仅确认演示订单，不扣款。`, confirmText: '确认模拟' }
    : { title: '取消演示订单', content: `${product}。取消后释放演示库存，不涉及真实退款。`, cancelText: '保留订单', confirmText: '确认取消' }
}
module.exports = { day, money, dateTime, order, labels, confirm, actionPrompt, contactNameError, contactPhoneError }

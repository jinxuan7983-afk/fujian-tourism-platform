const api = require('./api')
const labels = { PENDING_PAYMENT: '待支付', CONFIRMED: '已确认', CHECKED_IN: '已入住', COMPLETED: '已完成', NO_SHOW: '未入住', UNUSED: '未使用', CANCELLED: '已取消', EXPIRED: '已过期' }
const paidStatuses = ['CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW', 'UNUSED']
const refundLabels = { NOT_REQUESTED: '待申请退款', PENDING: '退款待审核', REJECTED: '退款申请已拒绝', REFUNDED: '已模拟退款' }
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
    'SOLD/CHECKED_IN': '已办理入住',
    'SOLD/COMPLETED': '订单已完成',
    'SOLD/NO_SHOW': '预订已结束，未办理入住',
    'SOLD/UNUSED': '使用日期已过，门票未核销',
    'RELEASED/CANCELLED': '订单已取消，不再保留',
    'RELEASED/EXPIRED': '付款超时，不再保留'
  }
  return messages[state + '/' + status] || '请以上方订单状态为准'
}
function paymentApplied(row) {
  return Boolean(row && (row.confirmedAt || paidStatuses.includes(row.status) || Object.prototype.hasOwnProperty.call(refundLabels, row.refundStatus)))
}
function checkInApplied(row) {
  return row?.orderType === 'HOTEL' && (row.status === 'CHECKED_IN' || (row.status === 'COMPLETED' && Boolean(row.checkedInAt)))
}
function orderProgress(row) {
  const paid = paymentApplied(row)
  const refundText = refundLabels[row.refundStatus] || (row.status === 'CANCELLED' && !paid ? '无需退款' : '')
  if (row.orderType !== 'HOTEL') {
    return { refundStatusText: row.orderType === 'TICKET' && row.refundStatus ? refundText : '' }
  }
  return {
    paymentStatusText: paid ? '已模拟支付' : '未支付',
    lodgingStatusText: checkInApplied(row) ? '已入住' : row.status === 'COMPLETED' ? '未登记入住' : '未入住',
    refundStatusText: refundText || '未发起退款'
  }
}
function statusLabel(type, status) {
  if (type === 'TICKET') {
    const ticket = { CONFIRMED: '待使用', COMPLETED: '已核销', UNUSED: '已过期未使用' }
    if (ticket[status]) return ticket[status]
  }
  if (type === 'HOTEL' && status === 'CONFIRMED') return '待入住'
  return labels[status] || status
}
function order(row) {
  const timestamps = {}
  const timeFields = ['expiresAt', 'createdAt', 'cancelDeadline', 'confirmedAt', 'checkedInAt', 'cancelledAt', 'refundRequestedAt', 'refundRejectedAt', 'refundedAt', 'expiredAt', 'completedAt', 'noShowAt', 'unusedAt']
  timeFields.forEach(key => { timestamps[key] = dateTime(row[key]) })
  const hotel = row.orderType === 'HOTEL'
  const unitLabel = hotel ? '间' : '份'
  return {
    ...row, ...orderProgress(row), timestamps, unitLabel,
    statusText: statusLabel(row.orderType, row.status),
    dateText: hotel ? `${row.checkIn}入住至${row.checkOut}离店（${row.nightCount}晚）` : row.useDate,
    quantityText: `${row.quantity}${unitLabel}`,
    amountText: money(row.amountCents),
    refundedAmountText: row.refundStatus === 'REFUNDED' && row.refundedAmountCents != null ? money(row.refundedAmountCents) : '',
    coverUrl: api.media(row.coverUrl),
    inventoryLines: (row.inventoryLines || []).map(line => ({
      ...line, unitText: money(line.unitPriceCents), subtotalText: money(line.subtotalCents), stateText: inventoryText(line.state, row.status)
    }))
  }
}
function confirm(options) { return new Promise(resolve => wx.showModal(Object.assign({}, options, { success: result => resolve(result.confirm), fail: () => resolve(false) }))) }
function actionPrompt(row, action) {
  const dates = row.orderType === 'HOTEL' ? `${row.checkIn}入住至${row.checkOut}离店，共${row.nightCount}晚，每晚${row.quantity}间` : `${row.useDate} · ${row.quantity}份`
  const product = `${row.resourceName} · ${row.productName} · ${dates} · ${money(row.amountCents)}`
  if (action === 'demo-pay') return { title: '模拟支付', content: `${product}。本次操作仅确认演示订单，不扣款。`, confirmText: '确认模拟' }
  if (action === 'check-in') return { title: '确认入住', content: `${product}。确认后，演示订单将标记为已入住，不能再取消。`, confirmText: '确认入住', cancelText: '暂不入住' }
  const paid = paymentApplied(row)
  const inventory = row.orderType === 'HOTEL' ? '房量' : '演示库存'
  const cancellation = paid ? `取消后释放${inventory}。你可以在订单详情填写原因并提交模拟退款申请。` : '取消后释放演示库存，'
  return { title: '取消演示订单', content: `${product}。${cancellation}不涉及真实退款。`, cancelText: '保留订单', confirmText: '确认取消' }
}
module.exports = { day, money, dateTime, order, labels, statusLabel, refundLabels, confirm, actionPrompt, orderProgress, paymentApplied, checkInApplied, contactNameError, contactPhoneError }

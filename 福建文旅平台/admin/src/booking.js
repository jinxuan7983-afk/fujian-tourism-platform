export const orderStates = { PENDING_PAYMENT: '待支付', CONFIRMED: '已确认', CHECKED_IN: '已入住', COMPLETED: '已完成', NO_SHOW: '未入住结束', UNUSED: '未使用', CANCELLED: '已取消', EXPIRED: '已过期' }
export const refundStates = { NOT_REQUESTED: '未申请退款', PENDING: '退款申请已提交', REJECTED: '退款申请已拒绝', REFUNDED: '已模拟退款' }
export const money = cents => cents == null ? '未配置' : `¥${(Number(cents) / 100).toFixed(2)}`
export const bookingError = error => `${error.message}${error.requestId ? `（追踪编号 ${error.requestId}）` : ''}`
export const businessDay = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
export function addDays(date, days) { return new Date(Date.parse(`${date}T00:00:00+08:00`) + days * 86400000 + 8 * 3600000).toISOString().slice(0, 10) }

export const orderDates = order => order.orderType === 'HOTEL' ? `${order.checkIn} 入住 — ${order.checkOut} 离店（${order.nightCount}晚）` : order.useDate
export const orderQuantity = order => `${order.quantity}${order.orderType === 'HOTEL' ? '间' : '份'}`
export const refundLabel = order => refundStates[order.refundStatus] || '无退款'

export function statusLabel(type, status) {
  if (type === 'TICKET') {
    const ticket = { CONFIRMED: '待使用', COMPLETED: '已核销', UNUSED: '已过期未使用' }
    if (ticket[status]) return ticket[status]
  }
  if (type === 'HOTEL' && status === 'CONFIRMED') return '待入住'
  return orderStates[status] || status
}

export function orderStatusFilters(type) {
  const excluded = type === 'TICKET' ? ['CHECKED_IN', 'NO_SHOW'] : type === 'HOTEL' ? ['UNUSED'] : []
  return Object.fromEntries(Object.entries(orderStates).filter(([status]) => !excluded.includes(status)).map(([status]) => [status, statusLabel(type, status)]))
}

export function orderRefundInformation(order) {
  if (!order) return {}
  return {
    退款状态: refundLabel(order),
    ...(order.refundAttempt > 0 ? { 申请批次: `第 ${order.refundAttempt} 次` } : {}),
    ...(order.refundRequestedAt ? { 退款申请时间: order.refundRequestedAt } : {}),
    ...(order.refundRequestReason ? { 游客申请原因: order.refundRequestReason } : {}),
    ...(order.refundRejectedAt ? { 拒绝退款时间: order.refundRejectedAt } : {}),
    ...(order.refundRejectionReason ? { 拒绝原因: order.refundRejectionReason } : {}),
    ...(order.refundedAt ? { 模拟退款时间: order.refundedAt } : {}),
    ...(order.refundedAmountCents != null ? { 模拟退款金额: money(order.refundedAmountCents) } : {})
  }
}

export function canReviewRefund(order) {
  return (order?.orderType === 'HOTEL' || order?.orderType === 'TICKET') && order.refundStatus === 'PENDING' &&
    Number.isSafeInteger(order.refundAttempt) && order.refundAttempt > 0
}

function hotelStayLabel(order) {
  if (order.status === 'CHECKED_IN') return '已入住'
  if (order.status === 'COMPLETED') return order.checkedInAt ? '已离店' : '未登记入住'
  return '未入住'
}

export function orderInformation(order) {
  if (!order) return {}
  const hotel = order.orderType === 'HOTEL'
  const product = hotel
    ? { 酒店: order.resourceName, 房型: order.productName, 入住日期: order.checkIn, 离店日期: order.checkOut, 住宿晚数: order.nightCount, 每晚间数: order.quantity }
    : { 景点: order.resourceName, 票种: order.productName, 使用日期: order.useDate, 份数: order.quantity }
  const fulfillment = hotel ? {
    入住状态: hotelStayLabel(order),
    模拟支付: order.confirmedAt ? '已支付' : '未支付',
    ...(order.checkedInAt ? { 办理入住时间: order.checkedInAt } : {}),
    ...(order.noShowAt ? { 未入住结束时间: order.noShowAt } : {})
  } : {
    模拟支付: order.confirmedAt ? '已支付' : '未支付',
    ...(order.unusedAt ? { 标记未使用时间: order.unusedAt } : {})
  }
  return { ...product, ...fulfillment, 演示金额: money(order.amountCents), 用户编号: order.userId, 联系人: order.contactName, 联系电话: order.contactPhone || order.contactPhoneMasked, 创建时间: order.createdAt, 支付截止: order.expiresAt, 取消截止: order.cancelDeadline, 确认时间: order.confirmedAt, 取消时间: order.cancelledAt, [hotel ? '完成时间' : '核销时间']: order.completedAt, 过期时间: order.expiredAt, 取消原因: order.cancelReason }
}

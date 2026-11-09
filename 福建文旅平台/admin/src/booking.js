export const orderStates = { PENDING_PAYMENT: '待支付', CONFIRMED: '已确认', COMPLETED: '已完成', CANCELLED: '已取消', EXPIRED: '已过期' }
export const money = cents => cents == null ? '未配置' : `¥${(Number(cents) / 100).toFixed(2)}`
export const bookingError = error => `${error.message}${error.requestId ? `（追踪编号 ${error.requestId}）` : ''}`
export const businessDay = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
export function addDays(date, days) { return new Date(Date.parse(`${date}T00:00:00+08:00`) + days * 86400000 + 8 * 3600000).toISOString().slice(0, 10) }

export const orderDates = order => order.orderType === 'HOTEL' ? `${order.checkIn} 入住 — ${order.checkOut} 离店（${order.nightCount}晚）` : order.useDate
export const orderQuantity = order => `${order.quantity}${order.orderType === 'HOTEL' ? '间' : '份'}`
export function orderInformation(order) {
  if (!order) return {}
  const product = order.orderType === 'HOTEL' ? { 酒店: order.resourceName, 房型: order.productName, 入住日期: order.checkIn, 离店日期: order.checkOut, 住宿晚数: order.nightCount, 每晚间数: order.quantity } : { 景点: order.resourceName, 票种: order.productName, 使用日期: order.useDate, 份数: order.quantity }
  return { ...product, 演示金额: money(order.amountCents), 用户编号: order.userId, 联系人: order.contactName, 联系电话: order.contactPhone, 创建时间: order.createdAt, 支付截止: order.expiresAt, 取消截止: order.cancelDeadline, 确认时间: order.confirmedAt, 取消时间: order.cancelledAt, 完成时间: order.completedAt, 过期时间: order.expiredAt, 取消原因: order.cancelReason }
}

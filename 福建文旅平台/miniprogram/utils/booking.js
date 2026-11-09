const api = require('./api')
const labels = { PENDING_PAYMENT: '待支付', CONFIRMED: '已确认', COMPLETED: '已完成', CANCELLED: '已取消', EXPIRED: '已过期' }
function day(offset = 0) { return new Date(api.serverNow() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10) }
function money(cents) { return cents == null ? '未配置' : '¥' + (Number(cents) / 100).toFixed(2) }
function order(row) { return Object.assign({}, row, { statusText: labels[row.status] || row.status, dateText: row.orderType === 'HOTEL' ? `${row.checkIn}入住至${row.checkOut}离店（${row.nightCount}晚）` : row.useDate, quantityText: `${row.quantity}${row.orderType === 'HOTEL' ? '间' : '份'}`, unitLabel: row.orderType === 'HOTEL' ? '间' : '份', amountText: money(row.amountCents), coverUrl: api.media(row.coverUrl), inventoryLines: (row.inventoryLines || []).map(line => Object.assign({}, line, { unitText: money(line.unitPriceCents), subtotalText: money(line.subtotalCents), stateText: { HELD: '待支付占用', SOLD: '已售', RELEASED: '已释放' }[line.state] })) }) }
function confirm(options) { return new Promise(resolve => wx.showModal(Object.assign({}, options, { success: result => resolve(result.confirm), fail: () => resolve(false) }))) }
function actionPrompt(row, action) {
  const dates = row.orderType === 'HOTEL' ? `${row.checkIn}入住至${row.checkOut}离店，共${row.nightCount}晚，每晚${row.quantity}间` : `${row.useDate} · ${row.quantity}份`
  const product = `${row.resourceName} · ${row.productName} · ${dates} · ${money(row.amountCents)}`
  return action === 'demo-pay'
    ? { title: '模拟支付', content: `${product}。本次操作仅确认演示订单，不扣款。`, confirmText: '确认模拟' }
    : { title: '取消演示订单', content: `${product}。取消后释放演示库存，不涉及真实退款。`, confirmText: '确认取消' }
}
module.exports = { day, money, order, labels, confirm, actionPrompt }

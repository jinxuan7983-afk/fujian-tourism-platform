const { test } = require('node:test')
const assert = require('node:assert/strict')
const booking = require('../miniprogram/utils/booking')

test('订单时间按北京时间显示并正确跨日，原始到期值仍用于计时', () => {
  assert.equal(booking.dateTime('2026-11-12T16:30:00Z'), '2026年11月13日 00:30')
  assert.equal(booking.dateTime('2026-11-13T01:30:00+09:00'), '2026年11月13日 00:30')
  const expiresAt = '2026-11-13T01:15:30+08:00'
  const original = { status: 'PENDING_PAYMENT', expiresAt, amountCents: 1200, allowedActions: { demoPay: true, cancel: true } }
  const display = booking.order(original)
  assert.equal(display.expiresAt, expiresAt)
  assert.equal(Date.parse(display.expiresAt), Date.parse(expiresAt))
  assert.equal(display.timestamps.expiresAt, '2026年11月13日 01:15')
  assert.equal(original.timestamps, undefined)
  assert.deepEqual(display.allowedActions, original.allowedActions)
})

test('未发生的状态时间与异常时间不显示undefined或原始ISO串', () => {
  const display = booking.order({ status: 'CANCELLED', createdAt: '2026-11-13T01:00:00+08:00', confirmedAt: null, cancelledAt: 'bad-time' })
  assert.equal(display.timestamps.createdAt, '2026年11月13日 01:00')
  assert.equal(display.timestamps.confirmedAt, '—')
  assert.equal(display.timestamps.cancelledAt, '时间暂不可用')
})

test('取消订单弹窗明确保留和取消，文案保留模拟库存与无真实退款说明', () => {
  const prompt = booking.actionPrompt({ orderType: 'TICKET', resourceName: '隔离景点', productName: '演示票', useDate: '2026-11-15', quantity: 1, amountCents: 1200 }, 'cancel')
  assert.equal(prompt.cancelText, '保留订单')
  assert.equal(prompt.confirmText, '确认取消')
  assert.ok(prompt.cancelText.length <= 4 && prompt.confirmText.length <= 4)
  assert.match(prompt.content, /释放演示库存/)
  assert.match(prompt.content, /不涉及真实退款/)
})

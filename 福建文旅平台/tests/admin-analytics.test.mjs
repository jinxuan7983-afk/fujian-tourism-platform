import test from 'node:test'
import assert from 'node:assert/strict'
import { rangeError, addDays, money } from '../admin/src/analytics.js'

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

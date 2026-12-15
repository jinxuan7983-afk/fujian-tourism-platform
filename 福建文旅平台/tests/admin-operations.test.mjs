import test from 'node:test'
import assert from 'node:assert/strict'
import { stockStatus } from '../admin/src/inventoryStatus.js'
import { actionName } from '../admin/src/auditAction.js'

test('未配置日、待保存日、暂停日和余量边界不混淆', () => {
  const day = { saleStatus: 'OPEN', totalCount: 10, heldCount: 2, soldCount: 2 }
  assert.equal(stockStatus(day), 'missing')
  assert.equal(stockStatus(day, true), 'available')
  assert.equal(stockStatus({ ...day, filled: true }), 'available')
  for (const [soldCount, state] of [[2, 'available'], [3, 'low'], [7, 'low'], [8, 'sold']]) {
    assert.equal(stockStatus({ ...day, version: 0, soldCount }), state)
  }
  assert.equal(stockStatus({ ...day, version: 2, saleStatus: 'CLOSED' }), 'paused')
})
test('相同完成动作区分门票核销与退房，保留未来未知动作', () => {
  const action = 'ORDER_COMPLETE'
  assert.equal(actionName({ action, targetId: 'T1' }), '核销门票')
  assert.equal(actionName({ action, targetId: 'H1' }), '办理退房')
  assert.equal(actionName({ action: 'ORDER_DEMO_REFUND' }), '同意模拟退款')
  assert.equal(actionName({ action: 'SPOT_STATUS' }), '变更景点状态')
  assert.equal(actionName({ action: 'FUTURE_CREATE' }), 'FUTURE_CREATE')
})

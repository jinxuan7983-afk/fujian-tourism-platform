// Persist only the request ID. The authenticated backend owns the order and its contact details.
function storageKey(runtime, owner, resource) {
  const mode = runtime.deploymentMode || 'local'
  // Both ports are aliases for the same database in the normal Windows launcher.
  const origin = mode === 'local' && runtime.apiBase === 'http://127.0.0.1:18081/api/v1'
    ? 'http://127.0.0.1:8081/api/v1' : runtime.apiBase || ''
  return ['fujian-pending-order', mode, runtime.sessionNamespace || '', origin, owner, resource].map(encodeURIComponent).join(':')
}

function claim(page, storage, key, requestId) {
  const stored = storage.getStorageSync(key)
  const observed = page._bookingReceipt
  const prior = (observed?.key === key ? observed.requestId : '') || stored
  const claimed = prior || requestId
  if (!stored) storage.setStorageSync(key, claimed)
  page._bookingReceipt = { key, requestId: claimed }
  return { requestId: claimed, reused: Boolean(prior) }
}

function forget(page, storage, key, requestId) {
  try {
    if (storage.getStorageSync(key) === requestId) storage.removeStorageSync(key)
    if (page._bookingReceipt?.key === key && page._bookingReceipt.requestId === requestId) page._bookingReceipt = null
  } catch (_) {
    // A still-stored receipt remains safe to recover on the next visit.
  }
}

function openOrder(page, wx, key, requestId, orderNo, current) {
  if (!/^[TH][a-f0-9]{32}$/.test(orderNo || '')) throw new Error('订单编号不正确')
  page.setData({ openingOrder: true })
  wx.redirectTo({
    url: '/pages/orders/detail?orderNo=' + encodeURIComponent(orderNo),
    success: () => {
      forget(page, wx, key, requestId)
      if (current()) page.setData({ openingOrder: false })
    },
    fail: () => {
      if (current()) page.setData({ openingOrder: false, recoveryError: '订单已创建，点击重新打开订单' })
    }
  })
}

async function recover(page, wx, key, api, current) {
  const generation = page._recoveryGeneration = (page._recoveryGeneration || 0) + 1
  const active = () => generation === page._recoveryGeneration && current()
  try {
    const observed = page._bookingReceipt
    // The earlier page may have received the order after this page first observed the request.
    const requestId = wx.getStorageSync(key) || (observed?.key === key ? observed.requestId : '')
    if (!requestId) {
      if (page.data.recoveryError) page.setData({ recoveryError: '' })
      return
    }
    page._bookingReceipt = { key, requestId }
    page.setData({ recovering: true, recoveryError: '' })
    const receipt = await api.request('/me/orders?page=1&size=1&clientRequestId=' + encodeURIComponent(requestId))
    if (receipt.clientRequestId !== requestId || !Array.isArray(receipt.items)) throw new Error('订单查询版本不兼容')
    // An empty result can race an in-flight commit. Keep its ID for the next POST.
    if (active() && receipt.items.length) openOrder(page, wx, key, requestId, receipt.items[0].orderNo, active)
  } catch (error) {
    if (active()) page.setData({ recoveryError: '未能核对上次预订，请重试' })
  } finally {
    if (generation === page._recoveryGeneration && page._alive && page._visible) {
      page.syncUser()
      page.setData({ recovering: false })
    }
  }
}

module.exports = { storageKey, claim, forget, openOrder, recover }

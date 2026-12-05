// Persist only an opaque request ID for one account and operation.
function slot(runtime, owner, target) {
  const mode = runtime.deploymentMode || 'local'
  const origin = mode === 'local' && runtime.apiBase === 'http://127.0.0.1:18081/api/v1'
    ? 'http://127.0.0.1:8081/api/v1' : runtime.apiBase || ''
  return ['fujian-community-creation', mode, runtime.sessionNamespace || '', origin, owner, target].map(encodeURIComponent).join(':')
}

function read(storage, address) {
  const value = storage.getStorageSync(address)
  return typeof value === 'string' && value ? value : ''
}

function claim(storage, address, makeKey, observed = '') {
  const stored = read(storage, address)
  const existing = observed || stored
  const key = existing || makeKey()
  if (!stored) storage.setStorageSync(address, key)
  return { address, key, reused: Boolean(existing) }
}

function clear(storage, receipt) {
  try {
    if (read(storage, receipt.address) === receipt.key) storage.removeStorageSync(receipt.address)
  } catch (_) {
    // A retained request ID lets the next visit safely verify the same submission.
  }
}

function rejected(error) {
  return error.statusCode >= 400 && error.statusCode < 500 && ![401, 408, 429].includes(error.statusCode)
    && error.code !== 'IDEMPOTENCY_CONFLICT'
}

async function lookup(api, list, key) {
  const result = await api.request(list + '?creationKey=' + encodeURIComponent(key))
  if (result?.creationKey !== key || !(result.result === null || /^[1-9]\d{0,18}$/.test(result.result?.id || ''))) {
    throw new Error('上次提交结果暂时无法确认，请重试')
  }
  return result.result
}

module.exports = { slot, read, claim, clear, rejected, lookup }

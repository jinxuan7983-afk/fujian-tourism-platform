const KEY = 'fujian-tourism-user-session'
function storageKey() {
  const app = typeof getApp === 'function' ? getApp() : null
  const runtime = app && app.globalData
  if (runtime?.deploymentMode === 'lan') return null
  if (!runtime || runtime.deploymentMode !== 'cloud') return KEY
  if (typeof runtime.sessionNamespace !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(runtime.sessionNamespace)
    || typeof runtime.apiBase !== 'string' || !/^https:\/\/[^/?#@\s]+\/api\/v1$/.test(runtime.apiBase)) {
    const error = new Error('云环境会话配置不完整，请重新生成云端小程序')
    error.code = 'INVALID_DEPLOYMENT_CONFIG'
    throw error
  }
  // Include the origin even if two cloud copies accidentally reuse a namespace.
  return KEY + ':cloud:' + runtime.sessionNamespace + ':' + encodeURIComponent(runtime.apiBase)
}
function get() {
  const key = storageKey()
  if (!key) return null
  const value = wx.getStorageSync(key)
  if (!value || value.subjectType !== 'USER' || !value.token || Date.parse(value.expiresAt) <= Date.now() || !Number.isFinite(Date.parse(value.expiresAt))) { clear(); return null }
  return value
}
function save(value) {
  const key = storageKey()
  if (key) wx.setStorageSync(key, value)
}
function clear(expectedToken) {
  const key = storageKey()
  if (!key) return
  if (!expectedToken || (wx.getStorageSync(key) || {}).token === expectedToken) wx.removeStorageSync(key)
}
function updateProfile(profile, expectedToken) { const value = get(); if (value && (!expectedToken || value.token === expectedToken)) save(Object.assign({}, value, { profile })) }
module.exports = { get, save, clear, updateProfile }

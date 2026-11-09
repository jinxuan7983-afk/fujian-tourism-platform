const KEY = 'fujian-tourism-user-session'
function get() {
  const value = wx.getStorageSync(KEY)
  if (!value || value.subjectType !== 'USER' || !value.token || Date.parse(value.expiresAt) <= Date.now() || !Number.isFinite(Date.parse(value.expiresAt))) { clear(); return null }
  return value
}
function save(value) { wx.setStorageSync(KEY, value) }
function clear(expectedToken) {
  if (!expectedToken || (wx.getStorageSync(KEY) || {}).token === expectedToken) wx.removeStorageSync(KEY)
}
function updateProfile(profile, expectedToken) { const value = get(); if (value && (!expectedToken || value.token === expectedToken)) save(Object.assign({}, value, { profile })) }
module.exports = { get, save, clear, updateProfile }

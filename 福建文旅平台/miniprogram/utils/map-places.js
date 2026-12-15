const maps = require('./map')
const HISTORY_LIMIT = 8
const FAVORITE_LIMIT = 20

// Guests have an in-memory shelf. Never put an access token or a profile in storage keys.
function storageKey(runtime, user) {
  const owner = String(user?.profile?.id || '')
  if (!/^[1-9]\d{0,18}$/.test(owner) || !runtime?.apiBase || runtime.deploymentMode === 'lan') return ''
  return ['fujian-map-places-v1', runtime.deploymentMode || 'local', runtime.sessionNamespace || '', runtime.apiBase, owner]
    .map(encodeURIComponent).join(':')
}

// Only named search results and catalog destinations qualify. Resolve catalog coordinates again on use.
function entry(point) {
  const name = typeof point?.name === 'string' ? point.name.trim().slice(0, 100) : ''
  if (!name) return null
  if (point.isPlace === true) {
    const latitude = Number(point.latitude), longitude = Number(point.longitude)
    if (!maps.inFujian(latitude, longitude)) return null
    const address = typeof point.address === 'string' ? point.address.trim().slice(0, 200) : ''
    const key = 'place-' + latitude.toFixed(6) + ',' + longitude.toFixed(6) + ':' + name
    return { key, isPlace: true, latitude, longitude, name, address }
  }
  const id = String(point.id || '')
  return /^[1-9]\d{0,18}$/.test(id) ? { key: 'spot-' + id, id, name } : null
}

function clean(items, limit) {
  if (!Array.isArray(items)) return []
  const unique = new Map()
  for (const candidate of items) {
    const point = entry(candidate)
    if (point && !unique.has(point.key)) unique.set(point.key, point)
    if (unique.size >= limit) break
  }
  return [...unique.values()]
}

function read(storage, key) {
  const saved = key ? storage.getStorageSync(key) : null
  return { history: clean(saved?.history, HISTORY_LIMIT), favorites: clean(saved?.favorites, FAVORITE_LIMIT) }
}

function write(storage, key, shelf) {
  if (!key) return
  if (shelf.history.length || shelf.favorites.length) storage.setStorageSync(key, shelf)
  else storage.removeStorageSync(key)
}

function recent(history, point) { return clean([point, ...history], HISTORY_LIMIT) }
function isSaved(favorites, target) {
  const key = entry(target)?.key
  return favorites.some(point => point.key === key)
}
module.exports = { FAVORITE_LIMIT, storageKey, entry, read, write, recent, isSaved }

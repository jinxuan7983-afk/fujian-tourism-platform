const CITIES = ['全部城市', '福州', '厦门', '泉州', '漳州', '莆田', '三明', '南平', '龙岩', '宁德']
const MODES = [{ value: 'WALKING', label: '步行' }, { value: 'DRIVING', label: '驾车' }]
const FUJIAN = { south: 23.0, north: 28.8, west: 115.3, east: 121.0 }
function formatDistance(meters) {
  const value = Number(meters)
  if (!Number.isFinite(value) || value < 0) return '—'
  return value < 1000 ? Math.round(value) + ' 米' : (value / 1000).toFixed(1) + ' 公里'
}
function formatDuration(seconds) {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value < 60) return Math.max(1, Math.round(value)) + ' 秒'
  if (value < 3600) return Math.round(value / 60) + ' 分钟'
  const totalMinutes = Math.round(value / 60)
  const hours = Math.floor(totalMinutes / 60), minutes = totalMinutes % 60
  return minutes ? hours + ' 小时 ' + minutes + ' 分钟' : hours + ' 小时'
}
function validCoordinate(latitude, longitude) {
  const lat = Number(latitude), lng = Number(longitude)
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= 3 && lat <= 54 && lng >= 73 && lng <= 136
}
function inFujian(latitude, longitude) {
  const lat = Number(latitude), lng = Number(longitude)
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= FUJIAN.south && lat <= FUJIAN.north && lng >= FUJIAN.west && lng <= FUJIAN.east
}
function distanceKm(from, to) {
  if (!from || !to) return Infinity
  const rad = value => value * Math.PI / 180
  const dLat = rad(Number(to.latitude) - Number(from.latitude)), dLng = rad(Number(to.longitude) - Number(from.longitude))
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(Number(from.latitude))) * Math.cos(rad(Number(to.latitude))) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}
function coordinateText(point) {
  if (!point) return ''
  return Number(point.latitude).toFixed(6) + ', ' + Number(point.longitude).toFixed(6)
}
function routeQuery(origin, target, mode) {
  if (!origin || !target || !validCoordinate(origin.latitude, origin.longitude)) return ''
  if (!MODES.some(item => item.value === mode)) return ''
  const from = '/routes?fromLatitude=' + Number(origin.latitude).toFixed(6) + '&fromLongitude=' + Number(origin.longitude).toFixed(6)
  if (target.isPlace) {
    if (!inFujian(target.latitude, target.longitude)) return ''
    return from + '&toLatitude=' + Number(target.latitude).toFixed(6) + '&toLongitude=' + Number(target.longitude).toFixed(6) + '&mode=' + mode
  }
  if (!/^\d+$/.test(String(target.id))) return ''
  return from + '&toSpotId=' + target.id + '&mode=' + mode
}
function summary(route) {
  if (!route || !Number.isFinite(Number(route.distanceMeters))) return null
  return { distanceText: formatDistance(route.distanceMeters), durationText: formatDuration(route.durationSeconds), mode: route.mode }
}
// Preserve all four geometry extremes, including detours, with at most six points.
function viewportPoints(points, origin, target) {
  const valid = [origin, target].concat(points || []).filter(p => p && validCoordinate(p.latitude, p.longitude))
    .map(p => ({ latitude: Number(p.latitude), longitude: Number(p.longitude) }))
  if (!valid.length) return []
  const extremes = [valid.reduce((a, b) => a.latitude < b.latitude ? a : b), valid.reduce((a, b) => a.latitude > b.latitude ? a : b),
    valid.reduce((a, b) => a.longitude < b.longitude ? a : b), valid.reduce((a, b) => a.longitude > b.longitude ? a : b)]
  const result = [], seen = new Set()
  for (const p of [origin, target].concat(extremes)) {
    if (!p || !validCoordinate(p.latitude, p.longitude)) continue
    const value = { latitude: Number(p.latitude), longitude: Number(p.longitude) }, key = value.latitude + ',' + value.longitude
    if (!seen.has(key)) { seen.add(key); result.push(value) }
  }
  return result
}
module.exports = { CITIES, MODES, FUJIAN, formatDistance, formatDuration, validCoordinate, inFujian, distanceKm, coordinateText, routeQuery, summary, viewportPoints }

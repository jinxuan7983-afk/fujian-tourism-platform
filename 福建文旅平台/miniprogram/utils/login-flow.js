const session = require('./session')
const hotel = require('./hotel')
const HOME = '/pages/index/index'
const TABS = [HOME, '/pages/community/list', '/pages/me/index']
const ROUTES = [...TABS, '/pages/me/edit', '/pages/me/messages', '/pages/spot/detail', '/pages/content/list', '/pages/content/detail', '/pages/booking/index', '/pages/orders/index', '/pages/orders/detail', '/pages/hotel/list', '/pages/hotel/detail', '/pages/hotel/booking', '/pages/community/detail', '/pages/community/edit', '/pages/community/mine', '/pages/community/comments', '/pages/community/favorites']
function validId(id) { return /^[1-9]\d{0,18}$/.test(id || '') && !(id.length === 19 && id > '9223372036854775807') }
function normalize(value) {
  if (typeof value !== 'string') return null
  try { if (value.startsWith('%')) value = decodeURIComponent(value) } catch (_) { return null }
  const parts = value.split('?'); if (parts.length > 2 || !ROUTES.includes(parts[0])) return null
  const route = parts[0], query = Object.create(null)
  if (parts[1]) for (const part of parts[1].split('&')) {
    const pair = part.split('='); if (pair.length !== 2) return null
    let key, text; try { key = decodeURIComponent(pair[0]); text = decodeURIComponent(pair[1]) } catch (_) { return null }
    if (Object.prototype.hasOwnProperty.call(query, key) || /[\u0000-\u001f\u007f]/.test(text)) return null
    query[key] = text
  }
  if (route === '/pages/hotel/booking') return Object.keys(query).length === 5 && Object.keys(query).every(key => ['hotelId','roomTypeId','checkIn','checkOut','quantity'].includes(key)) ? hotel.bookingTarget(query) : null
  if (route === '/pages/hotel/detail') return Object.keys(query).length === 1 && validId(query.id) ? route + '?id=' + query.id : null
  if (route === '/pages/hotel/list') {
    if (!Object.keys(query).every(key => ['scenicId','city','keyword'].includes(key)) || query.scenicId && !validId(query.scenicId) || (query.city || '').length > 32 || (query.keyword || '').length > 100) return null
    const params = ['scenicId','city','keyword'].filter(key => query[key]).map(key => key + '=' + encodeURIComponent(query[key])); return route + (params.length ? '?' + params.join('&') : '')
  }
  if (TABS.includes(route) || route === '/pages/me/edit' || route === '/pages/me/messages') return Object.keys(query).length ? null : route
  if (route === '/pages/community/detail') return Object.keys(query).every(key => key === 'id') && validId(query.id) ? route + '?id=' + query.id : null
  if (route === '/pages/community/edit') return Object.keys(query).length === 0 ? route : Object.keys(query).length === 1 && validId(query.id) ? route + '?id=' + query.id : null
  if (['/pages/community/mine', '/pages/community/comments', '/pages/community/favorites'].includes(route)) return Object.keys(query).length ? null : route
  if (route === '/pages/orders/index') return Object.keys(query).length ? null : route
  if (route === '/pages/orders/detail') return Object.keys(query).length === 1 && /^[TH][a-f0-9]{32}$/.test(query.orderNo || '') ? route + '?orderNo=' + query.orderNo : null
  if (route === '/pages/booking/index') {
    if (!validId(query.scenicId) || !Object.keys(query).every(key => ['scenicId','ticketProductId'].includes(key)) || ('ticketProductId' in query && !validId(query.ticketProductId))) return null
    return route + '?scenicId=' + query.scenicId + (query.ticketProductId ? '&ticketProductId=' + query.ticketProductId : '')
  }
  const id = query.id
  if (route.endsWith('/detail') && (!/^[1-9]\d{0,18}$/.test(id || '') || (id.length === 19 && id > '9223372036854775807'))) return null
  if (route === '/pages/spot/detail') return Object.keys(query).every(k => k === 'id') ? route + '?id=' + id : null
  if (!['articles', 'activities'].includes(query.type)) return null
  if (route === '/pages/content/detail') return Object.keys(query).every(k => ['type','id'].includes(k)) ? route + '?type=' + query.type + '&id=' + id : null
  if (!Object.keys(query).every(k => ['type','category','phase','city'].includes(k))) return null
  if (query.category && !['NEWS','GUIDE'].includes(query.category)) return null
  if (query.phase && !['UPCOMING','ONGOING','ENDED'].includes(query.phase)) return null
  if ((query.city || '').length > 32) return null
  return route + '?type=' + query.type + ['category','phase','city'].filter(key => query[key]).map(key => '&' + key + '=' + encodeURIComponent(query[key])).join('')
}
function safeReturn(value) { return normalize(value) || HOME }
function pageUrl(page) {
  const path = '/' + String(page.route || '').replace(/^\//, '')
  if (TABS.includes(path) || path === '/pages/me/edit' || path === '/pages/me/messages') return path
  const options = page.options || {}
  if (['/pages/orders/index','/pages/community/mine','/pages/community/comments','/pages/community/favorites'].includes(path)) return path
  const keys = path === '/pages/hotel/booking' ? ['hotelId','roomTypeId','checkIn','checkOut','quantity'] : path === '/pages/hotel/list' ? ['scenicId','city','keyword'] : ['/pages/hotel/detail','/pages/spot/detail','/pages/community/detail','/pages/community/edit'].includes(path) ? ['id'] : path === '/pages/booking/index' ? ['scenicId','ticketProductId'] : path === '/pages/orders/detail' ? ['orderNo'] : path === '/pages/content/detail' ? ['type','id'] : ['type','category','phase','city']
  return normalize(path + '?' + keys.filter(key => options[key]).map(key => key + '=' + encodeURIComponent(options[key])).join('&'))
}
function open(target, onNavigationFailure) {
  if (session.get()) return true
  const options = { url: '/pages/auth/index?returnTo=' + encodeURIComponent(safeReturn(target)) }
  if (onNavigationFailure) options.fail = onNavigationFailure
  wx.navigateTo(options)
  return false
}
function finish(target) {
  const url = safeReturn(target), pages = getCurrentPages(), previous = pages[pages.length - 2]
  if (previous && pageUrl(previous) === url) wx.navigateBack({ delta: 1 })
  else if (TABS.includes(url)) wx.switchTab({ url })
  else wx.redirectTo({ url })
}
function cancel() { if (getCurrentPages().length > 1) wx.navigateBack({ delta: 1 }); else wx.switchTab({ url: HOME }) }
module.exports = { safeReturn, open, finish, cancel }

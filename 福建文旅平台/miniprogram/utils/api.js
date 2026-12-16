const session = require('./session')
const { getWechatCode } = require('./wechat-login')
const localImages = require('./local-images')
let serverOffset = 0
function serverNow() { return Date.now() + serverOffset }
function lanReadOnlyError() {
  return Object.assign(new Error('局域网调试版仅支持浏览已发布景点'), { code: 'LAN_READ_ONLY' })
}
function result(res, token) {
  let body = res.data
  if (typeof body === 'string') { try { body = JSON.parse(body) } catch (error) { body = {} } }
  body = body || {}
  if (Number.isFinite(Date.parse(body.serverTime))) serverOffset = Date.parse(body.serverTime) - Date.now()
  if (res.statusCode >= 200 && res.statusCode < 300 && body.code === 'OK') return body.data
  if (token && ((res.statusCode === 401 && body.code !== 'MEDIA_LINK_EXPIRED') || body.code === 'ACCOUNT_DISABLED')) session.clear(token)
  const error = new Error(body.message || '加载失败，请稍后重试')
  error.code = body.code; error.statusCode = res.statusCode; error.requestId = body.requestId
  error.details = body.errorDetails
  throw error
}
function request(path, options = {}) {
  const { apiBase, deploymentMode } = getApp().globalData
  const lan = deploymentMode === 'lan'
  const method = options.method || 'GET'
  if (lan && (method !== 'GET' || !/^\/(?:categories|recommendations|spots(?:\/[1-9]\d*)?)(?:\?[^#\r\n]*)?$/.test(path))) {
    return Promise.reject(lanReadOnlyError())
  }
  const current = lan || options.auth === false ? null : session.get()
  const token = current && current.token
  return new Promise((resolve, reject) => {
    wx.request({
      url: apiBase + path,
      method, data: lan ? undefined : options.data,
      header: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(!lan && options.creationKey ? { 'Idempotency-Key': options.creationKey } : {}) },
      timeout: 10000,
      success(res) {
        try { resolve(localImages.prepare(result(res, token), apiBase, /^\/(articles|activities)\/[1-9]\d*(\?|$)/.test(path), deploymentMode, path)) } catch (error) { reject(error) }
      },
      fail(cause) {
        if (!lan) {
          const local = /^http:\/\/127\.0\.0\.1:/.test(apiBase)
          const hint = local ? '请确认电脑后端已启动。安卓手机需通过 USB 连接，并运行“启动真机调试”。' : '请检查网络或稍后重试。'
          reject(new Error('网络连接失败。' + hint))
          return
        }
        const address = apiBase.split('/')[2]
        const detail = String(cause?.errMsg || '请求失败').split(/[?#]/)[0].slice(0, 100)
        const code = Number.isInteger(cause?.errno) ? ' [' + cause.errno + ']' : ''
        reject(new Error(`无法连接 ${address}。请确认电脑与手机处于同一网络，局域网或热点调试服务仍在运行。微信提示：${detail}${code}`))
      }
    })
  })
}
function login(accept = () => true) {
  if (getApp().globalData.deploymentMode === 'lan') return Promise.reject(lanReadOnlyError())
  const cancelled = () => Object.assign(new Error('已取消微信登录'), { code: 'WECHAT_LOGIN_CANCELLED' })
  return getWechatCode()
    .then(code => { if (!accept()) throw cancelled(); return request('/auth/wechat', { method: 'POST', data: { code }, auth: false }) })
    .then(async value => {
      if (!accept()) {
        // 用户已离开登录页，不保存迟到的会话；仅撤销本次新建会话，不影响其他登录。
        await new Promise(resolve => wx.request({ url: getApp().globalData.apiBase + '/auth/logout', method: 'POST', timeout: 5000, header: { Authorization: 'Bearer ' + value.token }, success: resolve, fail: resolve }))
        throw cancelled()
      }
      session.save(value); return value
    })
}
function upload(filePath, purpose) {
  if (getApp().globalData.deploymentMode === 'lan') return Promise.reject(lanReadOnlyError())
  const current = session.get()
  if (!current) return Promise.reject(new Error('请先登录'))
  return new Promise((resolve, reject) => wx.uploadFile({
    url: getApp().globalData.apiBase + '/assets', filePath, name: 'file', formData: { purpose }, timeout: 20000,
    header: { Authorization: 'Bearer ' + current.token },
    success(res) { try { resolve(localImages.prepare(result(res, current.token), getApp().globalData.apiBase)) } catch (error) { reject(error) } },
    fail() { reject(new Error('图片上传失败，请稍后重试')) }
  }))
}
function media(url) { return url && url.startsWith('/') ? getApp().globalData.apiBase.replace(/\/api\/v1$/, '') + url : url }
function spot(item) {
  const price = item.startingPriceCents
  const ticketLabel = item.ticketAvailability === 'AVAILABLE' && Number.isSafeInteger(price)
    ? (price === 0 ? '免费可订' : '¥' + (price / 100).toFixed(2).replace(/\.00$/, '') + ' 起')
    : ({ SOLD_OUT: '已售罄', UNAVAILABLE: '暂未开放' })[item.ticketAvailability] || ''
  return { ...item, ticketLabel, coverUrl: media(item.coverUrl), galleryUrls: (item.galleryUrls || []).map(media) }
}
function hotel(item) { return Object.assign({}, item, { coverUrl: media(item.coverUrl), galleryUrls: (item.galleryUrls || []).map(media), roomTypes: (item.roomTypes || []).map(room => Object.assign({}, room, { coverUrl: media(room.coverUrl) })) }) }
module.exports = { request, media, spot, hotel, login, upload, serverNow }

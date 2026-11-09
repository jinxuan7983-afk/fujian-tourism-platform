const api = require('./api')
const session = require('./session')
function uuid() { return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.floor(Math.random() * 16); return (c === 'x' ? r : (r & 3) | 8).toString(16) }) }
function send(targetType, targetId, eventId) {
  const app = getApp()
  if (!app.globalData.visitorKey) app.globalData.visitorKey = uuid()
  return api.request('/behaviors', { method: 'POST', data: { eventId, targetType, targetId, eventType: 'VIEW', visitorKey: app.globalData.visitorKey } })
}
// 同一次展示的网络重试复用事件编号；切换身份后新展示由页面生成新编号。
function record(targetType, targetId, eventId) { return send(targetType, targetId, eventId).catch(() => send(targetType, targetId, eventId)).catch(() => null) }
function recordPage(page, targetType, targetId) {
  const current = session.get()
  const subject = current ? 'USER:' + current.profile.id : 'VISITOR'
  if (page._eventSubject !== subject) { page._eventSubject = subject; page._eventId = uuid() }
  return record(targetType, targetId, page._eventId)
}
module.exports = { uuid, record, recordPage }

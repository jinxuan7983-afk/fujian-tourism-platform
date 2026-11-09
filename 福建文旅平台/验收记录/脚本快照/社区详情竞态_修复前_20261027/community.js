const api = require('./api')
const STATUS = { DRAFT: '草稿', PENDING: '待审核', PUBLISHED: '已发布', REJECTED: '已驳回', HIDDEN: '已下架', DELETED: '已删除' }
function note(item) {
  if (!item) return item
  return Object.assign({}, item, {
    coverUrl: api.media(item.coverUrl),
    authorAvatarUrl: api.media(item.authorAvatarUrl),
    imageUrls: (item.imageUrls || []).map(api.media)
  })
}
function dateText(value) {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const pad = number => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
function excerpt(text, limit = 70) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim()
  return flat.length <= limit ? flat : flat.slice(0, limit) + '…'
}
// 只在页面内比较当前身份，避免退出/换账号后迟到响应填回本人草稿与评论。
function identityKey(value) { return value && value.profile ? String(value.profile.id) + ':' + (value.token || '') : '' }
module.exports = { note, dateText, excerpt, STATUS, identityKey }

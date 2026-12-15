const titles = {
  CREATE: '订单已创建', DEMO_PAY: '模拟支付成功', CANCEL: '订单已取消', EXPIRE: '订单已超时',
  CHECK_IN: '已登记入住', NO_SHOW: '已登记未入住', MARK_UNUSED: '门票未使用',
  REFUND_REQUEST: '退款申请已提交', REFUND_REJECT: '退款申请未通过', DEMO_REFUND: '已完成模拟退款',
  PUBLISHED: '游记审核通过', HIDDEN: '游记已下架', REJECTED: '游记需要修改'
}
function key(runtime, owner) {
  if (!runtime.apiBase || runtime.deploymentMode === 'lan' || !owner) return ''
  return ['fujian-message-reads-v1', runtime.sessionNamespace || '', runtime.apiBase, owner].map(encodeURIComponent).join(':')
}
const validId = id => /^(NOTE|ORDER)-[0-9]{1,20}-[0-9]{1,10}$/.test(id)
function readIds(storage, runtime, owner) {
  const name = key(runtime, owner)
  try {
    const values = name && storage.getStorageSync(name)
    if (Array.isArray(values)) return new Set(values.filter(validId).slice(-500))
  } catch (_) {}
  return new Set()
}
function mark(storage, runtime, owner, ids) {
  const name = key(runtime, owner)
  if (!name) return false
  const read = readIds(storage, runtime, owner)
  for (const id of ids) {
    if (!validId(id)) continue
    read.delete(id)
    read.add(id)
  }
  try {
    storage.setStorageSync(name, [...read].slice(-500))
    return true
  } catch (_) { return false }
}
function message(row, read) {
  const { id, kind, target, action, createdAt } = row
  if (typeof action !== 'string' || !validId(id) || !id.startsWith(kind + '-') || typeof target !== 'string') return null
  const date = String(createdAt || '').replace('T', ' ').slice(0, 16)
  const title = Object.prototype.hasOwnProperty.call(titles, action) ? titles[action] : '状态已更新'
  const base = { id, title, date, unread: !read.has(id) }
  if (kind === 'NOTE' && /^[1-9][0-9]{0,18}$/.test(target)) {
    const published = action === 'PUBLISHED'
    return { ...base, tag: '游记', caption: published ? '查看已发布的游记' : '查看并修改游记',
      url: '/pages/community/' + (published ? 'detail' : 'edit') + '?id=' + target }
  }
  if (kind !== 'ORDER' || !/^[TH][a-f0-9]{32}$/.test(target)) return null
  const hotel = target.startsWith('H')
  if (action === 'COMPLETE') base.title = hotel ? '已办理退房' : '门票已核销'
  return { ...base, tag: action.includes('REFUND') ? '退款' : hotel ? '住宿' : '门票',
    caption: (hotel ? '住宿' : '门票') + '订单 · 尾号 ' + target.slice(-6),
    url: '/pages/orders/detail?orderNo=' + target }
}
module.exports = { readIds, mark, message }

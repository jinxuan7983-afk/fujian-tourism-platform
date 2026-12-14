const api = require('../../utils/api')
const session = require('../../utils/session')
const community = require('../../utils/community')
const loginFlow = require('../../utils/login-flow')
const FILTERS = [
  { key: '', label: '全部' }, { key: 'PENDING', label: '待审核' }, { key: 'PUBLISHED', label: '已公开' },
  { key: 'REJECTED', label: '已驳回' }, { key: 'HIDDEN', label: '已下架' }
]
Page({
  data: { filters: FILTERS, status: '', items: [], total: 0, page: 1, hasMore: false, loading: false, error: '', requestId: '', errorPage: 0, loggedIn: false, busyId: '' },
  onShow() {
    const viewer = community.identityKey(session.get())
    if (this._viewer !== viewer) { this._serial = (this._serial || 0) + 1; this.setData({ items: [], total: 0, hasMore: false, error: '', errorPage: 0, busyId: '' }) }
    this._viewer = viewer
    this.setData({ loggedIn: !!viewer })
    if (viewer) this.load(true)
  },
  onHide() { this._serial = (this._serial || 0) + 1; this.setData({ loading: false }) },
  onUnload() { this._serial = (this._serial || 0) + 1 },
  onPullDownRefresh() { this.load(true).finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading && !this.data.error) return this.load(false) },
  async load(reset) {
    const viewer = community.identityKey(session.get())
    if (!viewer) return
    const serial = (this._serial || 0) + 1; this._serial = serial
    const page = reset ? 1 : this.data.page + 1
    this.setData({ loading: true, error: '', requestId: '', errorPage: 0 })
    try {
      const data = await api.request(`/me/comments?page=${page}&size=10&status=${this.data.status}`)
      if (serial !== this._serial || viewer !== community.identityKey(session.get())) return
      const mapped = data.items.map(item => Object.assign({}, item, {
        statusText: community.STATUS[item.status] || item.status,
        noteStatusText: community.STATUS[item.noteStatus] || item.noteStatus,
        createdText: community.dateText(item.createdAt),
        avatarUrl: api.media(item.avatarUrl)
      }))
      const items = (reset ? [] : this.data.items).concat(mapped).filter((item, index, all) => all.findIndex(other => other.id === item.id) === index)
      this.setData({ items, total: data.total, page, hasMore: page * 10 < data.total })
    } catch (error) { if (serial === this._serial && viewer === community.identityKey(session.get())) this.setData({ error: error.message, requestId: error.requestId || '', errorPage: page }) }
    finally { if (serial === this._serial && viewer === community.identityKey(session.get())) this.setData({ loading: false }) }
  },
  filter(event) {
    const status = event.currentTarget.dataset.key || ''
    if (status === this.data.status) return
    this.setData({ status, items: [], page: 1, total: 0, hasMore: false })
    return this.load(true)
  },
  login() { loginFlow.open('/pages/community/comments') },
  browseNotes() { wx.switchTab({ url: '/pages/community/list' }) },
  openNote(event) { if (event.currentTarget.dataset.state !== 'PUBLISHED') return wx.showToast({ title: '这篇游记已不可公开阅读', icon: 'none' }); wx.navigateTo({ url: '/pages/community/detail?id=' + event.currentTarget.dataset.id }) },
  async remove(event) {
    const viewer = community.identityKey(session.get())
    if (!viewer) return
    const { id, version } = event.currentTarget.dataset
    const confirmed = await new Promise(resolve => wx.showModal({
      title: '删除评论', content: '删除后评论不会再公开，且不能恢复。', confirmText: '确认删除', confirmColor: '#a33a3a', success: res => resolve(res.confirm), fail: () => resolve(false)
    }))
    if (!confirmed || this.data.busyId || viewer !== community.identityKey(session.get())) return
    this.setData({ busyId: id, error: '', errorPage: 0 })
    try {
      await api.request(`/me/comments/${id}?version=${version}`, { method: 'DELETE' })
      if (viewer !== community.identityKey(session.get())) return
      wx.showToast({ title: '已删除', icon: 'success' }); await this.load(true)
    } catch (error) { if (viewer === community.identityKey(session.get())) this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { if (viewer === community.identityKey(session.get())) this.setData({ busyId: '' }) }
  },
  retry() { if (!this.data.loading) return this.load(this.data.errorPage <= 1) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() { return { title: '山海闽行 · 旅途分享', path: '/pages/community/list' } }
})

const api = require('../../utils/api')
const session = require('../../utils/session')
const community = require('../../utils/community')
const loginFlow = require('../../utils/login-flow')
Page({
  data: { items: [], total: 0, page: 1, hasMore: false, loading: false, error: '', requestId: '', errorPage: 0, loggedIn: false, busyId: '' },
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
      const data = await api.request(`/me/favorites?page=${page}&size=10`)
      if (serial !== this._serial || viewer !== community.identityKey(session.get())) return
      const mapped = data.items.map(item => Object.assign({}, item, {
        coverUrl: api.media(item.coverUrl),
        favoritedText: community.dateText(item.favoritedAt)
      }))
      const items = (reset ? [] : this.data.items).concat(mapped).filter((item, index, all) => all.findIndex(other => other.spotId === item.spotId) === index)
      this.setData({ items, total: data.total, page, hasMore: page * 10 < data.total })
    } catch (error) { if (serial === this._serial && viewer === community.identityKey(session.get())) this.setData({ error: error.message, requestId: error.requestId || '', errorPage: page }) }
    finally { if (serial === this._serial && viewer === community.identityKey(session.get())) this.setData({ loading: false }) }
  },
  login() { loginFlow.open('/pages/community/favorites') },
  open(event) {
    const item = this.data.items[event.currentTarget.dataset.index]
    if (!item) return
    if (!item.available) return wx.showToast({ title: '这处景点暂未开放浏览', icon: 'none' })
    wx.navigateTo({ url: '/pages/spot/detail?id=' + item.spotId })
  },
  async remove(event) {
    const viewer = community.identityKey(session.get())
    if (!viewer) return
    const spotId = event.currentTarget.dataset.id
    if (this.data.busyId) return
    this.setData({ busyId: spotId, error: '', errorPage: 0 })
    try {
      await api.request(`/me/favorites/${spotId}`, { method: 'PUT', data: { favorite: false } })
      if (viewer !== community.identityKey(session.get())) return
      wx.showToast({ title: '已取消收藏', icon: 'success' }); await this.load(true)
    } catch (error) { if (viewer === community.identityKey(session.get())) this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { if (viewer === community.identityKey(session.get())) this.setData({ busyId: '' }) }
  },
  coverError(event) {
    const { index, id, url } = event.currentTarget.dataset
    const item = this.data.items[index]
    if (item && String(item.spotId) === String(id) && item.coverUrl === url) {
      this.setData({ [`items[${index}].coverFailed`]: true })
    }
  },
  explore() { wx.switchTab({ url: '/pages/index/index' }) },
  retry() { if (!this.data.loading) return this.load(this.data.errorPage <= 1) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() { return { title: '山海闽行 · 我的福建收藏', path: '/pages/index/index' } }
})

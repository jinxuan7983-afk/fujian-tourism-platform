const api = require('../../utils/api')
const community = require('../../utils/community')
const loginFlow = require('../../utils/login-flow')
const session = require('../../utils/session')
Page({
  data: { items: [], page: 1, total: 0, loading: true, error: '', requestId: '', hasMore: false, loggedIn: false },
  onShow() { this.load(true) },
  onPullDownRefresh() { this.load(true).finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading) this.load(false) },
  async load(reset) {
    const serial = (this._serial || 0) + 1; this._serial = serial
    const page = reset ? 1 : this.data.page + 1
    this.setData({ loading: true, error: '', requestId: '', loggedIn: !!session.get() })
    try {
      const data = await api.request(`/notes?page=${page}&size=10`)
      if (serial !== this._serial) return
      const mapped = data.items.map(item => Object.assign(community.note(item), { publishedText: community.dateText(item.publishedAt) }))
      const items = (reset ? [] : this.data.items).concat(mapped).filter((item, index, all) => all.findIndex(other => other.id === item.id) === index)
      this.setData({ items, page, total: data.total, hasMore: page * 10 < data.total })
    } catch (error) { if (serial === this._serial) this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { if (serial === this._serial) this.setData({ loading: false }) }
  },
  retry() { this.load(true) },
  write() { if (!loginFlow.open('/pages/community/edit')) return; wx.navigateTo({ url: '/pages/community/edit' }) },
  browseSpots() { wx.switchTab({ url: '/pages/index/index' }) },
  mine() { if (loginFlow.open('/pages/community/mine')) wx.navigateTo({ url: '/pages/community/mine' }) },
  comments() { if (loginFlow.open('/pages/community/comments')) wx.navigateTo({ url: '/pages/community/comments' }) },
  favorites() { if (loginFlow.open('/pages/community/favorites')) wx.navigateTo({ url: '/pages/community/favorites' }) },
  open(event) { wx.navigateTo({ url: '/pages/community/detail?id=' + event.currentTarget.dataset.id }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  imageError(event) { this.setData({ [`items[${event.currentTarget.dataset.index}].coverFailed`]: true }) },
  onShareAppMessage() { return { title: '山海闽行 · 旅途分享', path: '/pages/community/list' } }
})

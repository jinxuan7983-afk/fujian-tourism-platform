const api = require('../../utils/api')
const behavior = require('../../utils/behavior')
const rich = require('../../utils/rich-content')
Page({
  data: { type: 'articles', item: null, loading: true, error: '', requestId: '', coverFailed: false, phases: { UPCOMING: '即将开始', ONGOING: '进行中', ENDED: '已结束' } },
  onLoad(options) { this._id = options.id; this._eventId = behavior.uuid(); this.setData({ type: options.type === 'activities' ? 'activities' : 'articles' }); this.load() },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    if (!this._id || !/^\d+$/.test(this._id)) { this.setData({ loading: false, error: '内容编号不正确' }); return }
    this.setData({ loading: true, error: '', requestId: '' })
    try {
      const data = await api.request('/' + this.data.type + '/' + this._id)
      const item = Object.assign({}, data, { coverUrl: api.media(data.coverUrl), content: rich.render(data.content, api.media), published: (data.publishedAt || '').slice(0,16).replace('T',' '), start: (data.startAt || '').slice(0,16).replace('T',' '), end: (data.endAt || '').slice(0,16).replace('T',' ') })
      this.setData({ item, coverFailed: false }); wx.setNavigationBarTitle({ title: data.title })
      behavior.recordPage(this, this.data.type === 'articles' ? 'ARTICLE' : 'ACTIVITY', this._id)
    } catch (error) { this.setData({ item: null, error: error.message, requestId: error.requestId || '' }) }
    finally { this.setData({ loading: false }) }
  },
  retry() { this.load() },
  coverError() { this.setData({ coverFailed: true }) },
  openSpot() { if (this.data.item && this.data.item.scenicId) wx.navigateTo({ url: '/pages/spot/detail?id=' + this.data.item.scenicId }) },
  backList() { wx.redirectTo({ url: '/pages/content/list?type=' + this.data.type }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() { return { title: this.data.item ? this.data.item.title + ' · 山海闽行' : '山海闽行', path: `/pages/content/detail?type=${this.data.type}&id=${this._id}` } }
})

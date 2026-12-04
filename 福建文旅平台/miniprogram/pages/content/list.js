const api = require('../../utils/api')
Page({
  data: { type: 'articles', items: [], loading: true, error: '', requestId: '', page: 1, total: 0, hasMore: false, category: '', phase: '', cities: ['全部城市','福州','厦门','泉州','漳州','莆田','三明','南平','龙岩','宁德'], cityIndex: 0, phases: { UPCOMING: '即将开始', ONGOING: '进行中', ENDED: '已结束' } },
  onLoad(options) {
    const type = options.type === 'activities' ? 'activities' : 'articles'
    const category = ['NEWS','GUIDE'].includes(options.category) ? options.category : ''
    const phase = ['UPCOMING','ONGOING','ENDED'].includes(options.phase) ? options.phase : ''
    const cityIndex = Math.max(0, this.data.cities.indexOf(options.city || ''))
    this.setData({ type, category, phase, cityIndex }); wx.setNavigationBarTitle({ title: type === 'articles' ? '福建文旅资讯' : '福建文旅活动' }); this.load(true)
  },
  onPullDownRefresh() { this.load(true).finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading) this.load(false) },
  async load(reset) {
    const current = (this._serial || 0) + 1; this._serial = current
    const page = reset ? 1 : this.data.page + 1
    this.setData({ loading: true, error: '', requestId: '',
      ...(reset ? { items: [], page: 0, total: 0, hasMore: false } : {}) })
    const query = `?page=${page}&size=10&category=${this.data.category}&phase=${this.data.phase}&city=${encodeURIComponent(this.data.cityIndex ? this.data.cities[this.data.cityIndex] : '')}`
    try {
      const result = await api.request('/' + this.data.type + query)
      if (current !== this._serial) return
      const fresh = result.items.map(item => Object.assign({}, item, { coverUrl: api.media(item.coverUrl), time: (item.publishedAt || item.startAt || '').slice(0,16).replace('T',' '), end: (item.endAt || '').slice(0,16).replace('T',' ') }))
      const merged = (reset ? [] : this.data.items).concat(fresh)
      this.setData({ items: merged.filter((item,index,all) => all.findIndex(other => other.id === item.id) === index), page, total: result.total, hasMore: page * 10 < result.total })
    } catch (error) { if (current === this._serial) this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { if (current === this._serial) this.setData({ loading: false }) }
  },
  chooseCategory(event) { this.setData({ category: event.currentTarget.dataset.value }); this.load(true) },
  choosePhase(event) { this.setData({ phase: event.currentTarget.dataset.value }); this.load(true) },
  chooseCity(event) { this.setData({ cityIndex: Number(event.detail.value) }); this.load(true) },
  retry() { this.load(true) },
  loadMore() { if (this.data.hasMore && !this.data.loading) this.load(false) },
  open(event) { wx.navigateTo({ url: `/pages/content/detail?type=${this.data.type}&id=${event.currentTarget.dataset.id}` }) },
  imageError(event) { this.setData({ [`items[${event.currentTarget.dataset.index}].imageFailed`]: true }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() { return { title: this.data.type === 'articles' ? '福建文旅资讯 · 山海闽行' : '福建文旅活动 · 山海闽行', path: `/pages/content/list?type=${this.data.type}&category=${this.data.category}&phase=${this.data.phase}&city=${encodeURIComponent(this.data.cityIndex ? this.data.cities[this.data.cityIndex] : '')}` } }
})

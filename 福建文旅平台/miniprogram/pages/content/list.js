const api = require('../../utils/api')
Page({
  data: { type: 'articles', items: [], loading: true, error: '', moreError: '', requestId: '', page: 1, total: 0, hasMore: false, category: '', phase: '', cities: ['全部城市','福州','厦门','泉州','漳州','莆田','三明','南平','龙岩','宁德'], cityIndex: 0, phases: { UPCOMING: '即将开始', ONGOING: '进行中', ENDED: '已结束' } },
  onLoad(options = {}) {
    const type = options.type === 'activities' ? 'activities' : 'articles'
    const category = ['NEWS','GUIDE'].includes(options.category) ? options.category : ''
    const phase = ['UPCOMING','ONGOING','ENDED'].includes(options.phase) ? options.phase : ''
    const cityIndex = Math.max(0, this.data.cities.indexOf(options.city || ''))
    this.setData({ type, category, phase, cityIndex })
    this.updateTitle(type)
    return this.load(true)
  },
  onUnload() { this._serial = (this._serial || 0) + 1 },
  onPullDownRefresh() { this.load(true).finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (!this.data.moreError) this.loadMore() },
  updateTitle(type) { wx.setNavigationBarTitle({ title: type === 'articles' ? '福建文旅资讯' : '福建文旅活动' }) },
  switchType(event) {
    const type = event.currentTarget.dataset.type
    if (!['articles', 'activities'].includes(type) || type === this.data.type) return
    this.setData({ type })
    this.updateTitle(type)
    return this.load(true)
  },
  async load(reset) {
    const current = (this._serial || 0) + 1; this._serial = current
    const page = reset ? 1 : this.data.page + 1
    const { type, category, phase, cityIndex, cities } = this.data
    this.setData({ loading: true, error: '', moreError: '', requestId: '',
      ...(reset ? { items: [], page: 0, total: 0, hasMore: false } : {}) })
    const filter = type === 'articles' ? `&category=${category}` : `&phase=${phase}&city=${encodeURIComponent(cityIndex ? cities[cityIndex] : '')}`
    try {
      const result = await api.request(`/${type}?page=${page}&size=10${filter}`)
      if (current !== this._serial) return
      const fresh = result.items.map(item => ({ ...item, coverUrl: api.media(item.coverUrl),
        time: (item.publishedAt || item.startAt || '').slice(0, 16).replace('T', ' '),
        end: (item.endAt || '').slice(0, 16).replace('T', ' '),
        venue: [item.city, item.location].filter(Boolean).join(' · ') }))
      const merged = (reset ? [] : this.data.items).concat(fresh)
      this.setData({ items: merged.filter((item,index,all) => all.findIndex(other => other.id === item.id) === index), page, total: result.total, hasMore: page * 10 < result.total })
    } catch (error) {
      if (current === this._serial) this.setData({ [reset ? 'error' : 'moreError']: error.message || '暂时无法加载内容', requestId: error.requestId || '' })
    }
    finally { if (current === this._serial) this.setData({ loading: false }) }
  },
  chooseCategory(event) {
    const category = event.currentTarget.dataset.value
    if (!['', 'NEWS', 'GUIDE'].includes(category) || category === this.data.category) return
    this.setData({ category })
    return this.load(true)
  },
  choosePhase(event) {
    const phase = event.currentTarget.dataset.value
    if (!['', 'UPCOMING', 'ONGOING', 'ENDED'].includes(phase) || phase === this.data.phase) return
    this.setData({ phase })
    return this.load(true)
  },
  chooseCity(event) {
    const cityIndex = Number(event.detail.value)
    if (!Number.isInteger(cityIndex) || cityIndex < 0 || cityIndex >= this.data.cities.length || cityIndex === this.data.cityIndex) return
    this.setData({ cityIndex })
    return this.load(true)
  },
  resetFilters() {
    this.setData(this.data.type === 'articles' ? { category: '' } : { phase: '', cityIndex: 0 })
    return this.load(true)
  },
  retry() { this.load(true) },
  loadMore() { if (this.data.hasMore && !this.data.loading) this.load(false) },
  open(event) { wx.navigateTo({ url: `/pages/content/detail?type=${this.data.type}&id=${event.currentTarget.dataset.id}` }) },
  imageError(event) {
    const { index, id } = event.currentTarget.dataset
    if (this.data.items[index]?.id === id) this.setData({ [`items[${index}].imageFailed`]: true })
  },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() {
    const { type, category, phase, cities, cityIndex } = this.data
    const filter = type === 'articles' ? `&category=${category}` : `&phase=${phase}&city=${encodeURIComponent(cityIndex ? cities[cityIndex] : '')}`
    return { title: type === 'articles' ? '福建文旅资讯 · 山海闽行' : '福建文旅活动 · 山海闽行', path: `/pages/content/list?type=${type}${filter}` }
  }
})

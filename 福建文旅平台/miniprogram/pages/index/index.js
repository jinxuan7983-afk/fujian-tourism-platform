const api = require('../../utils/api')
Page({
  openHotels() { wx.navigateTo({ url: '/pages/hotel/list' }) },
  data: { recommendations: [], recommendationsLoading: true, recommendationsError: '', cities: ['全部城市','福州','厦门','泉州','漳州','莆田','三明','南平','龙岩','宁德'], cityIndex: 0, categories: [], categoryId: '', keyword: '', searchFocused: false, searched: false, searchKeyword: '', items: [], page: 1, total: 0, loading: true, error: '', requestId: '', hasMore: false },
  onLoad() { this.loadCategories() },
  onShow() { this.load(true); this.loadRecommendations() },
  onHide() {
    this._scrollIntent = (this._scrollIntent || 0) + 1
    this.blurSearch()
  },
  onUnload() { this._scrollIntent = (this._scrollIntent || 0) + 1 },
  onPullDownRefresh() { Promise.all([this.loadCategories(), this.load(true), this.loadRecommendations()]).finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading) this.load(false) },
  async loadCategories() { try { this.setData({ categories: await api.request('/categories') }) } catch (error) { wx.showToast({ title: '分类加载失败，可下拉重试', icon: 'none' }) } },
  async load(reset) {
    const serial = (this._serial || 0) + 1; this._serial = serial
    const page = reset ? 1 : this.data.page + 1
    this.setData({ loading: true, error: '', requestId: '' })
    const city = this.data.cityIndex ? this.data.cities[this.data.cityIndex] : ''
    const query = `?page=${page}&size=10&city=${encodeURIComponent(city)}&categoryId=${this.data.categoryId}&keyword=${encodeURIComponent(this.data.searchKeyword)}`
    try {
      const data = await api.request('/spots' + query)
      if (serial !== this._serial) return
      const merged = (reset ? [] : this.data.items).concat(data.items.map(api.spot))
      const items = merged.filter((item, index, all) => all.findIndex(other => other.id === item.id) === index)
      this.setData({ items, page, total: data.total, hasMore: page * 10 < data.total })
    } catch (error) { if (serial === this._serial) this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { if (serial === this._serial) this.setData({ loading: false }) }
  },
  keywordInput(event) { this.setData({ keyword: event.detail.value }) },
  blurSearch() {
    if (this.data.searchFocused) this.setData({ searchFocused: false })
  },
  async loadRecommendations() {
    const serial = (this._recommendSerial || 0) + 1; this._recommendSerial = serial
    this.setData({ recommendationsLoading: true, recommendationsError: '' })
    try {
      const rows = await api.request('/recommendations?limit=4')
      if (serial === this._recommendSerial) this.setData({ recommendations: rows.map(row => ({ ...row, id: row.spot.id, spot: api.spot(row.spot) })) })
    } catch (error) { if (serial === this._recommendSerial) this.setData({ recommendations: [], recommendationsError: error.message }) }
    finally { if (serial === this._recommendSerial) this.setData({ recommendationsLoading: false }) }
  },
  recommendationImageError(event) { this.setData({ [`recommendations[${event.currentTarget.dataset.index}].imageFailed`]: true }) },
  loadAndScrollResults(filters) {
    const intent = (this._scrollIntent || 0) + 1; this._scrollIntent = intent
    this.setData({ ...filters, searchFocused: false }, () => {
      if (intent === this._scrollIntent) wx.pageScrollTo({ selector: '#search-results', duration: 300 })
    })
    return this.load(true)
  },
  search() { return this.loadAndScrollResults({ searched: true, searchKeyword: this.data.keyword.trim() }) },
  editKeyword() {
    const intent = (this._scrollIntent || 0) + 1
    this._scrollIntent = intent
    wx.pageScrollTo({
      scrollTop: 0,
      duration: 0,
      success: () => {
        if (intent === this._scrollIntent) this.setData({ searchFocused: true })
      }
    })
  },
  retry() { this.load(true) },
  loadMore() { if (this.data.hasMore && !this.data.loading) this.load(false) },
  selectCity(event) {
    const cityIndex = Number(event.detail.value)
    if (!Number.isInteger(cityIndex) || cityIndex < 0 || cityIndex >= this.data.cities.length || cityIndex === this.data.cityIndex) return
    return this.loadAndScrollResults({ cityIndex })
  },
  selectCategory(event) { this.setData({ categoryId: event.currentTarget.dataset.id }); this.load(true) },
  clearKeyword() { return this.resetSearch({}) },
  clear() { return this.resetSearch({ cityIndex: 0, categoryId: '' }) },
  resetSearch(filters) {
    this._scrollIntent = (this._scrollIntent || 0) + 1
    this.setData({ ...filters, keyword: '', searchFocused: false, searched: false, searchKeyword: '' })
    return this.load(true)
  },
  openContent(event) { wx.navigateTo({ url: '/pages/content/list?type=' + event.currentTarget.dataset.type }) },
  open(event) { wx.navigateTo({ url: `/pages/spot/detail?id=${event.currentTarget.dataset.id}` }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  imageError(event) { this.setData({ [`items[${event.currentTarget.dataset.index}].imageFailed`]: true }) },
  onShareAppMessage() { return { title: '一程山海，万般福建 · 山海闽行', path: '/pages/index/index' } }
})

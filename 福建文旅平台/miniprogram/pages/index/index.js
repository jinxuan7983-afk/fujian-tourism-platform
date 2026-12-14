const api = require('../../utils/api')
const session = require('../../utils/session')
const emptyResults = { items: [], page: 0, total: 0, hasMore: false, updatedAt: '', refreshError: '' }

function updatedAt() {
  const date = new Date(Date.now() + 8 * 3600000)
  return date.toISOString().slice(5, 16).replace('T', ' ')
}
Page({
  openHotels() { wx.navigateTo({ url: '/pages/hotel/list' }) },
  data: { lanDebug: false, recommendations: [], recommendationsLoading: true, recommendationsError: '', cities: ['全部城市','福州','厦门','泉州','漳州','莆田','三明','南平','龙岩','宁德'], cityIndex: 0, categories: [], categoryId: '', categoryError: false, keyword: '', searchFocused: false, searched: false, searchKeyword: '', ...emptyResults, loading: true, refreshingResults: false, error: '', moreError: '', requestId: '' },
  onLoad() {
    if (getApp()?.globalData?.deploymentMode === 'lan') {
      this.setData({ lanDebug: true })
      wx.hideShareMenu?.()
    }
    this.loadCategories()
  },
  viewer() { return this.data.lanDebug ? '' : session.get()?.profile?.id || '' },
  onShow() {
    if (this._listOwner !== undefined && this._listOwner !== this.viewer()) {
      this._returningFromSpot = false
      this.clearSpotSearch()
    }
    const globalData = getApp()?.globalData
    const returnTo = globalData?.spotSearchReturn
    if (returnTo) {
      delete globalData.spotSearchReturn
      if (returnTo.active && returnTo === this._spotSearchReturn) {
        this.clearSpotSearch()
        this._returningFromSpot = false
        const intent = this._scrollIntent = (this._scrollIntent || 0) + 1
        this.setData({ searchFocused: false }, () => {
          if (intent === this._scrollIntent) wx.pageScrollTo({ scrollTop: returnTo.scrollTop, duration: 0 })
        })
        return
      }
    }
    if (this._returningFromSpot) {
      this._returningFromSpot = false
      this.clearSpotSearch()
      return
    }
    this.clearSpotSearch()
    this.load(true)
    this.loadRecommendations()
  },
  onHide() {
    this._scrollIntent = (this._scrollIntent || 0) + 1
    this.blurSearch()
  },
  onUnload() {
    this._scrollIntent = (this._scrollIntent || 0) + 1
    this._serial = (this._serial || 0) + 1
    this._recommendSerial = (this._recommendSerial || 0) + 1
    this._categorySerial = (this._categorySerial || 0) + 1
    this.clearSpotSearch()
  },
  onPageScroll({ scrollTop }) { this._scrollTop = scrollTop },
  onPullDownRefresh() {
    this.clearSpotSearch()
    return Promise.all([this.loadCategories(), this.load(true), this.loadRecommendations()]).finally(() => wx.stopPullDownRefresh())
  },
  clearSpotSearch() {
    if (this._spotSearchReturn) this._spotSearchReturn.active = false
    this._spotSearchReturn = null
  },
  spotSearchFor(id) {
    return this._spotSearchReturn?.spotId === String(id) ? this._spotSearchReturn : null
  },
  onReachBottom() { if (!this.data.moreError) this.loadMore() },
  async loadCategories() {
    const serial = this._categorySerial = (this._categorySerial || 0) + 1
    try {
      const categories = await api.request('/categories')
      if (serial === this._categorySerial) this.setData({ categories, categoryError: false })
    } catch (_) {
      if (serial === this._categorySerial) this.setData({ categoryError: true })
    }
  },
  async load(reset) {
    const serial = this._serial = (this._serial || 0) + 1
    const owner = this.viewer()
    const city = this.data.cityIndex ? this.data.cities[this.data.cityIndex] : ''
    const filter = `city=${encodeURIComponent(city)}&categoryId=${this.data.categoryId}&keyword=${encodeURIComponent(this.data.searchKeyword)}`
    // 仅复用当前页面、同一用户和相同筛选条件下已成功读取的列表。
    const sameList = owner === this._listOwner && filter === this._listFilter
    const keep = reset && sameList && this.data.items.length > 0
    if (!reset && this._listOwner !== undefined && !sameList) return this.load(true)
    const page = reset ? 1 : this.data.page + 1
    this.setData({ loading: true, refreshingResults: reset, error: '', moreError: '', requestId: '',
      ...(reset && !keep ? emptyResults : {}) })
    const current = () => {
      if (serial !== this._serial) return false
      if (owner === this.viewer()) return true
      this.setData({ ...emptyResults, error: '登录状态已变化，请重新加载景点。' })
      return false
    }
    try {
      const data = await api.request(`/spots?page=${page}&size=10&${filter}`)
      if (!current()) return
      const merged = (reset ? [] : this.data.items).concat(data.items.map(api.spot))
      const items = merged.filter((item, index, all) => all.findIndex(other => other.id === item.id) === index)
      this._listOwner = owner
      this._listFilter = filter
      this.setData({ items, page, total: data.total, hasMore: page * 10 < data.total,
        refreshError: '', updatedAt: reset ? updatedAt() : this.data.updatedAt })
    } catch (error) {
      if (!current()) return
      const field = !reset ? 'moreError' : keep ? 'refreshError' : 'error'
      this.setData({ [field]: error.message || '暂时无法加载景点', requestId: error.requestId || '' })
    } finally {
      if (serial === this._serial) this.setData({ loading: false, refreshingResults: false })
    }
  },
  keywordInput(event) { this.setData({ keyword: event.detail.value }) },
  blurSearch() {
    if (this.data.searchFocused) this.setData({ searchFocused: false })
  },
  async loadRecommendations() {
    const serial = (this._recommendSerial || 0) + 1; this._recommendSerial = serial
    const owner = this.viewer()
    this.setData({ recommendationsLoading: true, recommendationsError: '', recommendations: [] })
    try {
      const rows = await api.request('/recommendations?limit=4')
      if (serial === this._recommendSerial && owner === this.viewer()) this.setData({ recommendations: rows.map(row => ({ ...row, id: row.spot.id, spot: api.spot(row.spot) })) })
    } catch (error) { if (serial === this._recommendSerial) this.setData({ recommendations: [], recommendationsError: error.message }) }
    finally { if (serial === this._recommendSerial) this.setData({ recommendationsLoading: false }) }
  },
  recommendationImageError(event) {
    const { index, id } = event.currentTarget.dataset
    if (this.data.recommendations[index]?.id === id) this.setData({ [`recommendations[${index}].imageFailed`]: true })
  },
  loadResults(filters, scrollToResults = true) {
    this.clearSpotSearch()
    const intent = (this._scrollIntent || 0) + 1; this._scrollIntent = intent
    this.setData({ ...filters, searchFocused: false }, () => {
      if (scrollToResults && intent === this._scrollIntent) wx.pageScrollTo({ selector: '#search-results', duration: 300 })
    })
    return this.load(true)
  },
  search() { return this.loadResults({ searched: true, searchKeyword: this.data.keyword.trim() }) },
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
  retry() { this.clearSpotSearch(); return this.load(true) },
  loadMore() { if (this.data.hasMore && !this.data.loading && !this.data.refreshError) return this.load(false) },
  selectCity(event) {
    const cityIndex = Number(event.detail.value)
    if (!Number.isInteger(cityIndex) || cityIndex < 0 || cityIndex >= this.data.cities.length || cityIndex === this.data.cityIndex) return
    return this.loadResults({ cityIndex }, event.currentTarget?.id !== 'result-city-picker')
  },
  selectCategory(event) {
    const categoryId = event.currentTarget.dataset.id
    if (categoryId !== this.data.categoryId) return this.loadResults({ categoryId }, false)
  },
  clearKeyword() { return this.resetSearch({}) },
  clear() { return this.resetSearch({ cityIndex: 0, categoryId: '' }) },
  resetSearch(filters) {
    this.clearSpotSearch()
    this._scrollIntent = (this._scrollIntent || 0) + 1
    this.setData({ ...filters, keyword: '', searchFocused: false, searched: false, searchKeyword: '' })
    return this.load(true)
  },
  openContent(event) { wx.navigateTo({ url: '/pages/content/list?type=' + event.currentTarget.dataset.type }) },
  open(event) {
    const { id, fromResults } = event.currentTarget.dataset
    if (fromResults && this.data.refreshingResults) return
    const previous = this._spotSearchReturn
    const context = fromResults ? {
      active: true, spotId: String(id), scrollTop: Math.max(0, this._scrollTop || 0),
      label: this.data.searched || this.data.cityIndex || this.data.categoryId ? '返回搜索结果' : '返回景点列表'
    } : null
    this._spotSearchReturn = context
    wx.navigateTo({
      url: `/pages/spot/detail?id=${id}${fromResults ? '&from=results' : ''}`,
      success: () => {
        if (previous) previous.active = false
        this._returningFromSpot = true
      },
      fail: () => {
        if (context) context.active = false
        if (this._spotSearchReturn === context) this._spotSearchReturn = previous
      }
    })
  },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  imageError(event) {
    const { index, id } = event.currentTarget.dataset
    if (this.data.items[index]?.id === id) this.setData({ [`items[${index}].imageFailed`]: true })
  },
  onShareAppMessage() { return { title: '一程山海，万般福建 · 山海闽行', path: '/pages/index/index' } }
})

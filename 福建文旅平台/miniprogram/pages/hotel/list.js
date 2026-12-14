const api = require('../../utils/api')
const booking = require('../../utils/booking')
const ranges = require('../../utils/hotel')
const emptySuggestion = { suggestion: null, suggestionLoading: false, suggestionNotice: '' }

function stayQuery(query) {
  return `keyword=${encodeURIComponent(query.keyword)}&city=${encodeURIComponent(query.city)}&scenicId=${query.scenicId}&checkIn=${query.checkIn}&checkOut=${query.checkOut}&quantity=${query.quantity}`
}

Page({
  data: { items: [], page: 0, total: 0, bookableCount: 0, unknownQuoteCount: 0, loading: false, hasMore: false, error: '', requestId: '', keyword: '', activeKeyword: '', city: '', cityIndex: 0, cities: ['全部城市', '福州', '厦门', '泉州', '漳州', '莆田', '三明', '南平', '龙岩', '宁德'], scenicId: '', scenicName: '', checkIn: '', checkOut: '', quantity: 1, nightCount: 1, minDate: '', maxDate: '', minCheckout: '', maxCheckout: '', dateNotice: '', ...emptySuggestion },
  onLoad(options = {}) {
    this._alive = true; this._visible = true; this._sequence = 0
    const city = ranges.decodeQuery(options.city), keyword = ranges.decodeQuery(options.keyword)
    const today = booking.day(), stay = ranges.staySelection(options, today)
    const scenicId = ranges.validId(options.scenicId) ? options.scenicId : ''
    this.setData({ ...stay, ...ranges.stayDates(stay?.checkIn, stay?.checkOut, today), scenicId,
      keyword: keyword.slice(0, 100), cityIndex: Math.max(0, this.data.cities.indexOf(city)),
      city: this.data.cities.includes(city) && city !== '全部城市' ? city : '' })
    this.load('replace', this.data.keyword.trim())
    if (scenicId) this.loadScenicName(scenicId)
  },
  onShow() {
    this._visible = true
    if (this._needsRefresh) { this._needsRefresh = false; return this.load('refresh') }
  },
  onHide() { this._visible = false; this._needsRefresh = true; ++this._sequence; this.setData({ loading: false, suggestionLoading: false }) },
  onUnload() { this._alive = false; this._visible = false; ++this._sequence },
  onPullDownRefresh() { return this.load('refresh').finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading && this._failedMode !== 'refresh') return this.load('append') },
  async loadScenicName(scenicId) {
    try {
      const spot = await api.request('/spots/' + scenicId, { auth: false })
      if (this._alive && this.data.scenicId === scenicId && spot.id === scenicId && typeof spot.name === 'string') {
        this.setData({ scenicName: spot.name.trim() })
      }
    } catch (_) {
      // The hotel filter remains usable even if the public spot lookup fails.
    }
  },
  isCurrent(sequence) { return this._alive && this._visible && sequence === this._sequence },
  async load(mode = 'replace', keyword = this.data.activeKeyword) {
    if (!this._alive || !this._visible || (mode === 'append' && (this.data.loading || !this.data.hasMore || !this._query))) return
    const today = booking.day(), dates = ranges.stayDates(this.data.checkIn, this.data.checkOut, today)
    this.setData(dates)
    if (dates.dateNotice || !this._query) mode = 'replace'
    const current = ++this._sequence
    this._failedMode = null
    const stay = ranges.staySelection(this.data, today)
    if (!stay) { this._query = null; this.setData({ items: [], page: 0, total: 0, bookableCount: 0, unknownQuoteCount: 0, hasMore: false, loading: false, error: '请选择1至14晚、每晚1至5间，全部住宿日期须在90天预订窗口内', requestId: '', ...emptySuggestion }); return }
    const query = mode === 'replace' ? { ...stay, keyword, city: this.data.city, scenicId: this.data.scenicId } : this._query
    const firstPage = mode === 'append' ? this.data.page + 1 : 1
    const lastPage = mode === 'refresh' ? Math.max(1, this.data.page) : firstPage
    const existing = new Map(this.data.items.map(item => [item.id, item]))
    const results = mode === 'append' ? new Map(existing) : new Map()
    this._query = query
    const start = { loading: true, error: '', requestId: '', suggestionLoading: false }
    if (mode === 'replace') Object.assign(start, { items: [], page: 0, total: 0, bookableCount: 0, unknownQuoteCount: 0, hasMore: false, nightCount: stay.nightCount, activeKeyword: query.keyword, ...emptySuggestion })
    this.setData(start)
    try {
      let total, page
      for (let requested = firstPage; requested <= lastPage; requested++) {
        const data = await api.request(`/hotels?page=${requested}&size=10&${stayQuery(query)}`)
        if (!this.isCurrent(current)) return
        total = data.total; page = requested
        for (const item of data.items) {
          const row = api.hotel(item), previous = existing.get(item.id)
          const imageFailed = Boolean(previous?.imageFailed && previous.coverUrl === row.coverUrl)
          results.set(item.id, { ...row, imageFailed, quoteView: ranges.stayQuoteView(item.stayQuote, query, booking.money) })
        }
        if (!data.items.length || results.size >= total) break
      }
      const items = [...results.values()]
      const bookableCount = items.filter(item => item.quoteView.available).length
      const unknownQuoteCount = items.filter(item => !item.quoteView.status).length
      this.setData({ items, page, total, bookableCount, unknownQuoteCount, hasMore: items.length < total, ...emptySuggestion })
    } catch (error) {
      if (this.isCurrent(current)) {
        this._failedMode = mode
        this.setData({ error: error.message, requestId: error.requestId || '' })
      }
    } finally {
      if (this.isCurrent(current)) this.setData({ loading: false })
    }
  },
  keywordInput(event) { this.setData({ keyword: event.detail.value }) },
  search() { return this.load('replace', this.data.keyword.trim()) },
  clearSearchFilters() {
    this.setData({ keyword: '', city: '', cityIndex: 0 })
    return this.load('replace', '')
  },
  retry() { return this.load(this._failedMode === 'append' ? 'append' : 'refresh') },
  selectCity(event) { const cityIndex = Number(event.detail.value); if (!Number.isInteger(cityIndex) || cityIndex < 0 || cityIndex >= this.data.cities.length) return; this.setData({ cityIndex, city: cityIndex ? this.data.cities[cityIndex] : '' }); return this.load() },
  allHotels() { this.setData({ scenicId: '', scenicName: '' }); return this.load() },
  adjustDates() { wx.pageScrollTo({ selector: '#hotel-list-dates', duration: 250 }) },
  async findSuggestedStay() {
    const { items, bookableCount, unknownQuoteCount, loading, error, suggestionLoading, suggestion } = this.data
    if (!this._query || !this._alive || !this._visible || !items.length || bookableCount || unknownQuoteCount || loading || error || suggestionLoading || suggestion) return
    const query = this._query, current = this._sequence
    this.setData({ suggestionLoading: true, suggestionNotice: '' })
    try {
      const result = await api.request(`/hotels/next-stay?${stayQuery(query)}`, { auth: false })
      if (!this.isCurrent(current)) return
      if (result?.status === 'CURRENT_AVAILABLE') {
        const refresh = this.load('refresh')
        const refreshed = this._sequence
        await refresh
        if (this.isCurrent(refreshed) && !this.data.error && !this.data.bookableCount && this.data.hasMore) {
          this.setData({ suggestionNotice: '原日期可能在其他酒店有房，可继续查看。' })
        }
        return
      }
      if (result?.status === 'UNAVAILABLE') {
        this.setData({ suggestionNotice: '当前预订窗口内未找到符合条件的其他日期，可调整日期或间数。' })
        return
      }
      const value = result?.suggestion, stay = value && ranges.staySelection(value, booking.day())
      if (result?.status !== 'SUGGESTED' || !stay || stay.checkIn <= query.checkIn || stay.nightCount !== query.nightCount ||
        value.nightCount !== stay.nightCount || stay.quantity !== query.quantity || !Number.isSafeInteger(value.amountCents) || value.amountCents < 0) {
        throw new Error('建议报价无效')
      }
      this.setData({ suggestion: { ...stay, amountText: booking.money(value.amountCents) } })
    } catch (_) {
      if (this.isCurrent(current)) this.setData({ suggestionNotice: '暂时无法查询其他日期，可重试或手动调整。' })
    } finally {
      if (this.isCurrent(current)) this.setData({ suggestionLoading: false })
    }
  },
  applySuggestedStay() {
    const { suggestion, loading, suggestionLoading, error } = this.data
    if (!suggestion || !this._query || !this._alive || !this._visible || loading || suggestionLoading || error) return
    const today = booking.day()
    if (!ranges.staySelection(suggestion, today)) {
      this.setData({ suggestion: null, suggestionNotice: '建议日期已失效，请重新查询。' })
      return
    }
    const dates = ranges.stayDates(suggestion.checkIn, suggestion.checkOut, today)
    this.setData({ ...dates, dateNotice: '已换到建议日期，报价将按新日期重新计算。' })
    return this.load()
  },
  checkInChanged(event) { return this.changeDate('checkIn', event.detail.value) },
  checkOutChanged(event) { return this.changeDate('checkOut', event.detail.value) },
  changeDate(field, value) {
    const dates = ranges.stayDateChange(field, value, this.data, booking.day())
    this.setData(dates)
    if (dates.checkIn) return this.load()
  },
  quantityChanged(event) { const quantity = Number(event.currentTarget.dataset.value); if (!Number.isInteger(quantity) || quantity < 1 || quantity > 5) return; this.setData({ quantity }); return this.load() },
  open(event) {
    const item = this.data.items.find(row => row.id === event.currentTarget.dataset.id), query = this._query
    if (!item || !query || !ranges.validId(item.id)) return
    const room = item.quoteView.roomTypeId ? '&roomTypeId=' + item.quoteView.roomTypeId : ''
    wx.navigateTo({ url: `/pages/hotel/detail?id=${item.id}&checkIn=${query.checkIn}&checkOut=${query.checkOut}&quantity=${query.quantity}${room}` })
  },
  imageError(event) { const { index, id } = event.currentTarget.dataset; if (this.data.items[index]?.id === id) this.setData({ [`items[${index}].imageFailed`]: true }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

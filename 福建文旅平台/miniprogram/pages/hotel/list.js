const api = require('../../utils/api')
const booking = require('../../utils/booking')
const ranges = require('../../utils/hotel')
Page({
  data: { items: [], page: 0, total: 0, bookableCount: 0, unknownQuoteCount: 0, loading: false, hasMore: false, error: '', requestId: '', keyword: '', activeKeyword: '', city: '', cityIndex: 0, cities: ['全部城市', '福州', '厦门', '泉州', '漳州', '莆田', '三明', '南平', '龙岩', '宁德'], scenicId: '', scenicName: '', checkIn: '', checkOut: '', quantity: 1, nightCount: 1, minDate: '', maxDate: '', minCheckout: '', maxCheckout: '', dateNotice: '' },
  onLoad(options = {}) {
    this._alive = true; this._visible = true; this._sequence = 0
    const city = ranges.decodeQuery(options.city), keyword = ranges.decodeQuery(options.keyword)
    const today = booking.day(), stay = ranges.staySelection(options, today)
    const scenicId = ranges.validId(options.scenicId) ? options.scenicId : ''
    this.setData({ ...stay, ...ranges.stayDates(stay?.checkIn, stay?.checkOut, today), scenicId,
      keyword: keyword.slice(0, 100), cityIndex: Math.max(0, this.data.cities.indexOf(city)),
      city: this.data.cities.includes(city) && city !== '全部城市' ? city : '' })
    this.load(true)
    if (scenicId) this.loadScenicName(scenicId)
  },
  onShow() {
    this._visible = true
    if (this._needsRefresh) { this._needsRefresh = false; this.load(true) }
  },
  onHide() { this._visible = false; this._needsRefresh = true; ++this._sequence; this.setData({ loading: false }) },
  onUnload() { this._alive = false; this._visible = false; ++this._sequence },
  onPullDownRefresh() { this.load(true).finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading) this.load(false) },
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
  async load(reset) {
    if (!this._alive || !this._visible || (!reset && (this.data.loading || !this.data.hasMore || !this._query))) return
    const today = booking.day(), dates = ranges.stayDates(this.data.checkIn, this.data.checkOut, today)
    this.setData(dates)
    if (dates.dateNotice) reset = true
    const current = ++this._sequence
    const stay = ranges.staySelection(this.data, today)
    if (!stay) { this._query = null; this.setData({ items: [], page: 0, total: 0, bookableCount: 0, unknownQuoteCount: 0, hasMore: false, loading: false, error: '请选择1至14晚、每晚1至5间，全部住宿日期须在90天预订窗口内', requestId: '' }); return }
    const query = reset ? Object.assign({}, stay, { keyword: this.data.keyword.trim(), city: this.data.city, scenicId: this.data.scenicId }) : this._query
    const page = reset ? 1 : this.data.page + 1
    this._query = query
    this.setData(Object.assign({ loading: true, error: '', requestId: '' }, reset ? { items: [], page: 0, total: 0, bookableCount: 0, unknownQuoteCount: 0, hasMore: false, nightCount: stay.nightCount, activeKeyword: query.keyword } : {}))
    try {
      const data = await api.request(`/hotels?page=${page}&size=10&keyword=${encodeURIComponent(query.keyword)}&city=${encodeURIComponent(query.city)}&scenicId=${query.scenicId}&checkIn=${query.checkIn}&checkOut=${query.checkOut}&quantity=${query.quantity}`)
      if (!this._alive || !this._visible || current !== this._sequence) return
      const rows = data.items.map(item => Object.assign(api.hotel(item), { quoteView: ranges.stayQuoteView(item.stayQuote, query, booking.money) }))
      const items = (reset ? [] : this.data.items).concat(rows)
      const bookableCount = items.filter(item => item.quoteView.available).length
      const unknownQuoteCount = items.filter(item => !item.quoteView.status).length
      this.setData({ items, page, total: data.total, bookableCount, unknownQuoteCount, hasMore: items.length < data.total })
    } catch (error) {
      if (this._alive && this._visible && current === this._sequence) this.setData({ error: error.message, requestId: error.requestId || '' })
    } finally {
      if (this._alive && this._visible && current === this._sequence) this.setData({ loading: false })
    }
  },
  keywordInput(event) { this.setData({ keyword: event.detail.value }) },
  search() { return this.load(true) },
  selectCity(event) { const cityIndex = Number(event.detail.value); if (!Number.isInteger(cityIndex) || cityIndex < 0 || cityIndex >= this.data.cities.length) return; this.setData({ cityIndex, city: cityIndex ? this.data.cities[cityIndex] : '' }); this.load(true) },
  allHotels() { this.setData({ scenicId: '', scenicName: '' }); this.load(true) },
  adjustDates() { wx.pageScrollTo({ selector: '#hotel-list-dates', duration: 250 }) },
  checkInChanged(event) { return this.changeDate('checkIn', event.detail.value) },
  checkOutChanged(event) { return this.changeDate('checkOut', event.detail.value) },
  changeDate(field, value) {
    const dates = ranges.stayDateChange(field, value, this.data, booking.day())
    this.setData(dates)
    if (dates.checkIn) return this.load(true)
  },
  quantityChanged(event) { const quantity = Number(event.currentTarget.dataset.value); if (!Number.isInteger(quantity) || quantity < 1 || quantity > 5) return; this.setData({ quantity }); this.load(true) },
  open(event) {
    const item = this.data.items.find(row => row.id === event.currentTarget.dataset.id), query = this._query
    if (!item || !query || !ranges.validId(item.id)) return
    const room = item.quoteView.roomTypeId ? '&roomTypeId=' + item.quoteView.roomTypeId : ''
    wx.navigateTo({ url: `/pages/hotel/detail?id=${item.id}&checkIn=${query.checkIn}&checkOut=${query.checkOut}&quantity=${query.quantity}${room}` })
  },
  imageError(event) { const { index, id } = event.currentTarget.dataset; if (this.data.items[index]?.id === id) this.setData({ [`items[${index}].imageFailed`]: true }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

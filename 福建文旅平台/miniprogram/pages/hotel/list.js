const api = require('../../utils/api')
const booking = require('../../utils/booking')
const ranges = require('../../utils/hotel')
Page({
  data: { items: [], page: 0, total: 0, loading: false, hasMore: false, error: '', requestId: '', keyword: '', activeKeyword: '', city: '', cityIndex: 0, cities: ['全部城市', '福州', '厦门', '泉州', '漳州', '莆田', '三明', '南平', '龙岩', '宁德'], scenicId: '', checkIn: '', checkOut: '', quantity: 1, nightCount: 1, minDate: '', maxDate: '', maxCheckout: '' },
  onLoad(options) {
    this._alive = true; this._visible = true; this._sequence = 0
    const city = ranges.decodeQuery(options.city), keyword = ranges.decodeQuery(options.keyword)
    const stay = ranges.staySelection(options, booking.day()) || { checkIn: booking.day(1), checkOut: booking.day(2), quantity: 1, nightCount: 1 }
    this.setData(Object.assign({}, stay, { scenicId: ranges.validId(options.scenicId) ? options.scenicId : '', keyword: keyword.slice(0, 100), cityIndex: Math.max(0, this.data.cities.indexOf(city)), city: this.data.cities.includes(city) && city !== '全部城市' ? city : '', minDate: booking.day(), maxDate: booking.day(89), maxCheckout: booking.day(90) }))
    this.load(true)
  },
  onShow() {
    this._visible = true
    if (this._needsRefresh) { this._needsRefresh = false; this.setData({ minDate: booking.day(), maxDate: booking.day(89), maxCheckout: booking.day(90) }); this.load(true) }
  },
  onHide() { this._visible = false; this._needsRefresh = true; ++this._sequence; this.setData({ loading: false }) },
  onUnload() { this._alive = false; this._visible = false; ++this._sequence },
  onPullDownRefresh() { this.load(true).finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading) this.load(false) },
  async load(reset) {
    if (!this._alive || !this._visible || (!reset && (this.data.loading || !this.data.hasMore || !this._query))) return
    this.setData({ minDate: booking.day(), maxDate: booking.day(89), maxCheckout: booking.day(90) })
    const current = ++this._sequence
    const stay = ranges.staySelection(this.data, booking.day())
    if (!stay) { this._query = null; this.setData({ items: [], page: 0, total: 0, hasMore: false, loading: false, error: '请选择1至14晚、每晚1至5间，全部住宿日期须在90天预订窗口内', requestId: '' }); return }
    const query = reset ? Object.assign({}, stay, { keyword: this.data.keyword.trim(), city: this.data.city, scenicId: this.data.scenicId }) : this._query
    const page = reset ? 1 : this.data.page + 1
    this._query = query
    this.setData(Object.assign({ loading: true, error: '', requestId: '' }, reset ? { items: [], page: 0, total: 0, hasMore: false, nightCount: stay.nightCount, activeKeyword: query.keyword } : {}))
    try {
      const data = await api.request(`/hotels?page=${page}&size=10&keyword=${encodeURIComponent(query.keyword)}&city=${encodeURIComponent(query.city)}&scenicId=${query.scenicId}&checkIn=${query.checkIn}&checkOut=${query.checkOut}&quantity=${query.quantity}`)
      if (!this._alive || !this._visible || current !== this._sequence) return
      const rows = data.items.map(item => Object.assign(api.hotel(item), { quoteView: ranges.stayQuoteView(item.stayQuote, query, booking.money) }))
      const items = (reset ? [] : this.data.items).concat(rows)
      this.setData({ items, page, total: data.total, hasMore: items.length < data.total })
    } catch (error) {
      if (this._alive && this._visible && current === this._sequence) this.setData({ error: error.message, requestId: error.requestId || '' })
    } finally {
      if (this._alive && this._visible && current === this._sequence) this.setData({ loading: false })
    }
  },
  keywordInput(event) { this.setData({ keyword: event.detail.value }) },
  search() { return this.load(true) },
  selectCity(event) { const cityIndex = Number(event.detail.value); if (!Number.isInteger(cityIndex) || cityIndex < 0 || cityIndex >= this.data.cities.length) return; this.setData({ cityIndex, city: cityIndex ? this.data.cities[cityIndex] : '' }); this.load(true) },
  allHotels() { this.setData({ scenicId: '' }); this.load(true) },
  checkInChanged(event) { const checkIn = event.detail.value; if (!ranges.validDate(checkIn)) return; let checkOut = this.data.checkOut; if (checkOut <= checkIn || ranges.nights(checkIn, checkOut) > 14) checkOut = ranges.addDays(checkIn, 1); this.setData({ checkIn, checkOut }); this.load(true) },
  checkOutChanged(event) { this.setData({ checkOut: event.detail.value }); this.load(true) },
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

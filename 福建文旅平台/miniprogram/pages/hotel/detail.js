const api = require('../../utils/api')
const booking = require('../../utils/booking')
const ranges = require('../../utils/hotel')
Page({
  data: { hotel: null, room: null, roomIndex: 0, availability: null, loading: true, quoteLoading: false, error: '', requestId: '', selectionNotice: '', dateNotice: '', checkIn: '', checkOut: '', quantity: 1, minDate: '', maxDate: '', minCheckout: '', maxCheckout: '', nightCount: 1 },
  onLoad(options) {
    this._alive = true; this._visible = true; this._scrollIntent = 0; this._sequence = 0; this._quoteSequence = 0
    this._id = options.id; this._focusDates = options.edit === '1'
    this._preferredRoom = ranges.validId(options.roomTypeId) ? options.roomTypeId : ''
    const today = booking.day(), selected = ranges.staySelection(options, today)
    const hasStay = ['checkIn','checkOut','quantity'].some(key => options[key] !== undefined)
    this.setData({ ...selected, ...ranges.stayDates(selected?.checkIn, selected?.checkOut, today),
      selectionNotice: hasStay && !selected ? '原日期或间数已失效，已恢复默认日期，请重新选择。' : '' })
    this.load()
  },
  onShow() {
    this._visible = true
    if (this.data.hotel && this.data.room) {
      const intent = this._focusDates ? ++this._scrollIntent : null
      this._focusDates = false
      this.quote().then(() => { if (intent !== null) this.scrollToDates(intent) })
    } else {
      this.setData(ranges.stayDates(this.data.checkIn, this.data.checkOut, booking.day()))
    }
  },
  onHide() { this._visible = false; this._focusDates = false; ++this._scrollIntent },
  onPageScroll() { ++this._scrollIntent },
  onUnload() { this._alive = false; this._visible = false; this._focusDates = false; ++this._scrollIntent; ++this._sequence; ++this._quoteSequence },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    if (!ranges.validId(this._id)) { this.setData({ loading: false, error: '酒店编号不正确' }); return }
    const current = ++this._sequence, intent = ++this._scrollIntent, focus = this._focusDates; this._focusDates = false; ++this._quoteSequence; this.setData({ loading: true, quoteLoading: false, availability: null, error: '', requestId: '' })
    try { const hotel = api.hotel(await api.request('/hotels/' + this._id)); if (!this._alive || current !== this._sequence) return; const wanted = this._preferredRoom || this.data.room?.id; const found = hotel.roomTypes.findIndex(room => room.id === wanted); const index = Math.max(0, found); const notice = wanted && found < 0 ? (this._preferredRoom ? '列表中的起价房型已不可用，请重新选择房型并核对报价。' : '原先选择的房型已不可用，请重新选择房型并核对报价。') : this.data.selectionNotice; this._preferredRoom = ''; this.setData({ hotel, roomIndex: index, room: hotel.roomTypes[index] || null, selectionNotice: notice }); if (hotel.roomTypes.length) { await this.quote(); if (focus && current === this._sequence) this.scrollToDates(intent) } }
    catch (error) { if (this._alive && current === this._sequence) this.setData({ hotel: null, error: error.message, requestId: error.requestId || '' }) }
    finally { if (this._alive && current === this._sequence) this.setData({ loading: false }) }
  },
  async quote() {
    if (!this.data.room) return
    const today = booking.day(), dates = ranges.stayDates(this.data.checkIn, this.data.checkOut, today)
    const stay = ranges.staySelection({ ...dates, quantity: this.data.quantity }, today)
    const current = ++this._quoteSequence
    if (!stay) { this.setData({ ...dates, availability: null, error: '请选择1至14晚及1至5间，全部住宿日期须在90天预订窗口内', quoteLoading: false }); return }
    this.setData({ ...dates, quoteLoading: true, availability: null, error: '', requestId: '', nightCount: stay.nightCount })
    try { const data = await api.request(`/room-types/${this.data.room.id}/availability?checkIn=${this.data.checkIn}&checkOut=${this.data.checkOut}&quantity=${this.data.quantity}`); if (this._alive && current === this._quoteSequence) this.setData({ availability: ranges.availabilityView(data, booking.money) }) }
    catch (error) { if (this._alive && current === this._quoteSequence) this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { if (this._alive && current === this._quoteSequence) this.setData({ quoteLoading: false }) }
  },
  scrollToDates(intent) { if (!this._alive || !this._visible || intent !== this._scrollIntent) return; this.setData({}, () => { if (this._alive && this._visible && intent === this._scrollIntent) wx.pageScrollTo({ selector: '#stay-options', duration: 300 }) }) },
  focusDates() { this.scrollToDates(++this._scrollIntent) },
  roomChanged(event) { const index = Number(event.currentTarget.dataset.index); this.setData({ roomIndex: index, room: this.data.hotel.roomTypes[index], selectionNotice: '' }); this.quote() },
  checkInChanged(event) { return this.changeDate('checkIn', event.detail.value) },
  checkOutChanged(event) { return this.changeDate('checkOut', event.detail.value) },
  changeDate(field, value) {
    const dates = ranges.stayDateChange(field, value, this.data, booking.day())
    this.setData(dates)
    if (!dates.dateNotice) return this.quote()
  },
  quantityChanged(event) { const quantity = Math.max(1,Math.min(5,Number(event.currentTarget.dataset.value))); this.setData({ quantity }); this.quote() },
  book() { if (this.data.loading || !this.data.room || !this.data.availability?.bookable || this.data.quoteLoading) return; const target = ranges.bookingTarget({ hotelId: this._id, roomTypeId: this.data.room.id, checkIn: this.data.checkIn, checkOut: this.data.checkOut, quantity: this.data.quantity }); if (target) wx.navigateTo({ url: target }) },
  /** 交互借鉴：地址信息旁提供不依赖行程规划的查看位置入口。 */
  openLocation() {
    const hotel = this.data.hotel
    if (!hotel || !wx.openLocation) { wx.showToast({ title: '当前微信版本不支持地图导航', icon: 'none' }); return }
    wx.openLocation({ latitude: Number(hotel.latitude), longitude: Number(hotel.longitude), name: hotel.name, address: hotel.address, scale: 16 })
  },
  copyAddress() { if (this.data.hotel) wx.setClipboardData({ data: this.data.hotel.address }) },
  preview() { if (this.data.hotel) wx.previewImage({ urls: [this.data.hotel.coverUrl,...this.data.hotel.galleryUrls] }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() { return { title: this.data.hotel?.name || '留宿福建', path: '/pages/hotel/detail?id=' + this._id } }
})

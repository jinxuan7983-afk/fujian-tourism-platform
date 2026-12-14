const api = require('../../utils/api')
const booking = require('../../utils/booking')
const ranges = require('../../utils/hotel')

const COMPARISON_CONCURRENCY = 3
const EMPTY_SUGGESTION = { suggestion: null, suggestionLoading: false, suggestionNotice: '' }

function comparisonPrice(availability) {
  if (availability.bookable) return { amountText: availability.amountText }
  if (availability.cutoffReached) return { statusText: '所选入住日已结束' }
  if (availability.affectedDays.some(day => day.saleStatus === 'UNCONFIGURED')) return { statusText: '部分日期暂无报价' }
  if (availability.affectedDays.some(day => day.saleStatus !== 'OPEN')) return { statusText: '部分日期暂未开放预订' }
  return { statusText: '所选日期或间数暂无房' }
}

Page({
  data: { hotel: null, coverFailed: false, room: null, roomIndex: 0, roomQuotes: {}, quoteFailed: false, availability: null, loading: true, quoteLoading: false, error: '', requestId: '', selectionNotice: '', dateNotice: '', checkIn: '', checkOut: '', quantity: 1, minDate: '', maxDate: '', minCheckout: '', maxCheckout: '', nightCount: 1, ...EMPTY_SUGGESTION },
  onLoad(options) {
    this._alive = true; this._visible = true; this._scrollIntent = 0; this._sequence = 0; this._quoteSequence = 0
    this._suggestionSequence = 0
    this._roomQuotes = new Map()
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
    if (!this.data.loading && this.data.hotel && this.data.room) {
      const intent = this._focusDates ? ++this._scrollIntent : null
      this._focusDates = false
      this.quote().then(() => { if (intent !== null) this.scrollToDates(intent) })
    } else {
      this.setData(ranges.stayDates(this.data.checkIn, this.data.checkOut, booking.day()))
    }
  },
  onHide() { this._visible = false; this._focusDates = false; ++this._scrollIntent; ++this._quoteSequence; ++this._suggestionSequence },
  onPageScroll() { ++this._scrollIntent },
  onUnload() { this._alive = false; this._visible = false; this._focusDates = false; ++this._scrollIntent; ++this._sequence; ++this._quoteSequence; ++this._suggestionSequence },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    if (!ranges.validId(this._id)) { this.setData({ loading: false, error: '酒店编号不正确' }); return }
    const current = ++this._sequence, intent = ++this._scrollIntent, focus = this._focusDates
    this._focusDates = false
    ++this._quoteSequence
    ++this._suggestionSequence
    this._roomQuotes.clear()
    this.setData({ loading: true, quoteLoading: false, roomQuotes: {}, quoteFailed: false, availability: null, error: '', requestId: '', ...EMPTY_SUGGESTION })
    try {
      const hotel = api.hotel(await api.request('/hotels/' + this._id))
      if (!this._alive || current !== this._sequence) return
      const wanted = this._preferredRoom || this.data.room?.id
      const found = hotel.roomTypes.findIndex(room => room.id === wanted)
      const index = Math.max(0, found)
      const notice = wanted && found < 0
        ? (this._preferredRoom ? '列表中的起价房型已不可用，请重新选择房型并核对报价。' : '原先选择的房型已不可用，请重新选择房型并核对报价。')
        : this.data.selectionNotice
      this._preferredRoom = ''
      this.setData({ hotel, coverFailed: false, roomIndex: index, room: hotel.roomTypes[index] || null, selectionNotice: notice, loading: false })
      if (hotel.roomTypes.length) {
        await this.quote()
        if (focus && current === this._sequence) this.scrollToDates(intent)
      }
    } catch (error) {
      if (this._alive && current === this._sequence) this.setData({ hotel: null, room: null, loading: false, error: error.message, requestId: error.requestId || '' })
    }
  },
  async quote() {
    const { hotel, room, checkIn, checkOut, quantity } = this.data
    if (!hotel || !room || !this._visible) return
    const today = booking.day(), dates = ranges.stayDates(checkIn, checkOut, today)
    const stay = ranges.staySelection({ ...dates, quantity }, today)
    const current = ++this._quoteSequence
    ++this._suggestionSequence
    this._roomQuotes.clear()
    const reset = { ...dates, roomQuotes: {}, quoteFailed: false, availability: null, error: '', requestId: '', ...EMPTY_SUGGESTION }
    if (!stay) {
      this.setData({ ...reset, error: '请选择1至14晚及1至5间，全部住宿日期须在90天预订窗口内', quoteLoading: false })
      return
    }
    this.setData({ ...reset, quoteLoading: true, nightCount: stay.nightCount })
    const active = () => this._alive && this._visible && current === this._quoteSequence
    const selectedQuote = this.fetchRoomQuote(room.id, stay, active)
    const comparisons = hotel.roomTypes.filter(option => option.id !== room.id)
    this.fetchComparisonQuotes(comparisons, stay, active)
    await selectedQuote
  },
  async fetchComparisonQuotes(rooms, stay, active) {
    for (let offset = 0; offset < rooms.length && active(); offset += COMPARISON_CONCURRENCY) {
      const batch = rooms.slice(offset, offset + COMPARISON_CONCURRENCY)
      await Promise.all(batch.map(room => this.fetchRoomQuote(room.id, stay, active)))
    }
  },
  async fetchRoomQuote(roomId, stay, active) {
    const { checkIn, checkOut, quantity, nightCount } = stay
    let result, price
    try {
      const data = await api.request(`/room-types/${roomId}/availability?checkIn=${checkIn}&checkOut=${checkOut}&quantity=${quantity}`, { auth: false })
      if (!active()) return
      if (!data || !Array.isArray(data.days) || !Array.isArray(data.unavailableDates) ||
          data.roomTypeId !== roomId || data.checkIn !== checkIn || data.checkOut !== checkOut || data.quantity !== quantity ||
          data.nightCount !== nightCount || typeof data.bookable !== 'boolean' ||
          (data.bookable && (!Number.isSafeInteger(data.amountCents) || data.amountCents < 0))) {
        throw new Error('房价数据暂不可用，请重新查询')
      }
      result = { availability: ranges.availabilityView(data, booking.money) }
      price = comparisonPrice(result.availability)
    } catch (error) {
      if (!active()) return
      result = { error: error.message, requestId: error.requestId || '' }
      price = { statusText: '报价加载失败' }
    }
    this._roomQuotes.set(roomId, result)
    const update = { roomQuotes: { ...this.data.roomQuotes, [roomId]: price }, quoteFailed: this.data.quoteFailed || !!result.error }
    if (this.data.room?.id === roomId) Object.assign(update, this.selectedQuoteData(roomId))
    this.setData(update)
  },
  selectedQuoteData(roomId) {
    const quote = this._roomQuotes.get(roomId)
    return { availability: quote?.availability || null, quoteLoading: !quote, error: quote?.error || '', requestId: quote?.requestId || '' }
  },
  async findSuggestedStay() {
    const { room, availability, loading, quoteLoading, suggestionLoading, suggestion } = this.data
    if (!this._alive || !this._visible || !room || availability?.bookable !== false || loading || quoteLoading || suggestionLoading || suggestion) return
    const hotelId = this._id, roomTypeId = room.id
    const { checkIn, checkOut, quantity, nightCount } = availability
    const current = this._suggestionSequence
    const active = () => this._alive && this._visible && current === this._suggestionSequence
    this.setData({ suggestionLoading: true, suggestionNotice: '' })
    try {
      const result = await api.request(`/hotels/next-stay?hotelId=${hotelId}&roomTypeId=${roomTypeId}&checkIn=${checkIn}&checkOut=${checkOut}&quantity=${quantity}`, { auth: false })
      if (!active()) return
      if (result?.hotelId !== hotelId || result.roomTypeId !== roomTypeId) throw new Error('建议房型不匹配')
      if (result.status === 'CURRENT_AVAILABLE') return this.quote()
      if (result.status === 'UNAVAILABLE') {
        this.setData({ suggestionNotice: '预订窗口内暂无符合条件的其他日期，可调整间数或选择其他房型。' })
        return
      }
      const value = result.suggestion, stay = value && ranges.staySelection(value, booking.day())
      if (result.status !== 'SUGGESTED' || !stay || stay.checkIn <= checkIn || stay.nightCount !== nightCount ||
          value.nightCount !== nightCount || stay.quantity !== quantity || !Number.isSafeInteger(value.amountCents) || value.amountCents < 0) {
        throw new Error('建议报价无效')
      }
      this.setData({ suggestion: { ...stay, amountText: booking.money(value.amountCents) } })
    } catch (_) {
      if (active()) this.setData({ suggestionNotice: '暂时无法查询其他日期，可重试或手动调整。' })
    } finally {
      if (active()) this.setData({ suggestionLoading: false })
    }
  },
  applySuggestedStay() {
    const { suggestion, loading, quoteLoading, suggestionLoading, availability } = this.data
    if (!this._alive || !this._visible || !suggestion || loading || quoteLoading || suggestionLoading || availability?.bookable !== false) return
    const today = booking.day()
    if (!ranges.staySelection(suggestion, today)) {
      this.setData({ suggestion: null, suggestionNotice: '建议日期已失效，请重新查询。' })
      return
    }
    this.setData({ ...ranges.stayDates(suggestion.checkIn, suggestion.checkOut, today), dateNotice: '已换到建议日期，报价按新日期重新核对。' })
    return this.quote()
  },
  scrollToDates(intent) { if (!this._alive || !this._visible || intent !== this._scrollIntent) return; this.setData({}, () => { if (this._alive && this._visible && intent === this._scrollIntent) wx.pageScrollTo({ selector: '#stay-options', duration: 300 }) }) },
  focusDates() { this.scrollToDates(++this._scrollIntent) },
  roomChanged(event) {
    const index = Number(event.currentTarget.dataset.index)
    const room = this.data.hotel?.roomTypes[index]
    if (!room || index === this.data.roomIndex) return
    ++this._suggestionSequence
    this.setData({ roomIndex: index, room, selectionNotice: '', ...this.selectedQuoteData(room.id), ...EMPTY_SUGGESTION })
  },
  checkInChanged(event) { return this.changeDate('checkIn', event.detail.value) },
  checkOutChanged(event) { return this.changeDate('checkOut', event.detail.value) },
  changeDate(field, value) {
    const dates = ranges.stayDateChange(field, value, this.data, booking.day())
    this.setData(dates)
    if (dates.checkIn) return this.quote()
  },
  quantityChanged(event) {
    const quantity = Number(event.currentTarget.dataset.value)
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 5 || quantity === this.data.quantity) return
    this.setData({ quantity })
    return this.quote()
  },
  book() { if (this.data.loading || !this.data.room || !this.data.availability?.bookable || this.data.quoteLoading) return; const target = ranges.bookingTarget({ hotelId: this._id, roomTypeId: this.data.room.id, checkIn: this.data.checkIn, checkOut: this.data.checkOut, quantity: this.data.quantity }); if (target) wx.navigateTo({ url: target }) },
  /** 交互借鉴：地址信息旁提供不依赖行程规划的查看位置入口。 */
  openLocation() {
    const hotel = this.data.hotel
    if (!hotel || !wx.openLocation) { wx.showToast({ title: '当前微信版本不支持地图导航', icon: 'none' }); return }
    wx.openLocation({ latitude: Number(hotel.latitude), longitude: Number(hotel.longitude), name: hotel.name, address: hotel.address, scale: 16 })
  },
  copyAddress() { if (this.data.hotel) wx.setClipboardData({ data: this.data.hotel.address }) },
  coverError(event) {
    if (this._alive && event.currentTarget.dataset.url === this.data.hotel?.coverUrl) this.setData({ coverFailed: true })
  },
  browseHotels() { wx.redirectTo({ url: '/pages/hotel/list' }) },
  preview() {
    const { hotel, coverFailed } = this.data
    if (!hotel) return
    const urls = [coverFailed ? '' : hotel.coverUrl, ...(hotel.galleryUrls || [])].filter(Boolean)
    if (urls.length) wx.previewImage({ urls })
  },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() { return { title: this.data.hotel?.name || '留宿福建', path: '/pages/hotel/detail?id=' + this._id } }
})

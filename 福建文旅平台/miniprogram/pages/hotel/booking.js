const api = require('../../utils/api')
const session = require('../../utils/session')
const flow = require('../../utils/login-flow')
const booking = require('../../utils/booking')
const ranges = require('../../utils/hotel')
const { uuid } = require('../../utils/behavior')
Page({
  data: { hotel: null, room: null, availability: null, loading: true, submitting: false, uncertain: false, loggedIn: false, checkIn: '', checkOut: '', quantity: 1, contactName: '', contactPhone: '', contactNameError: '', contactPhoneError: '', amountText: '', priceNotice: '', error: '', requestId: '' },
  onLoad(options) { this._target = ranges.bookingTarget(options); this._options = options; this._alive = true; this._visible = true; this._sequence = 0; this._userId = session.get()?.profile.id; this._logoutVersion = getApp().globalData.logoutVersion || 0; if (!this._target) { this.setData({ loading: false, error: '住宿预订参数不正确' }); return } this.setData({ checkIn: options.checkIn, checkOut: options.checkOut, quantity: Number(options.quantity) }); this.load() },
  onShow() {
    this._visible = true
    const current = session.get(), version = getApp().globalData.logoutVersion || 0
    const loggedIn = Boolean(current)
    if (version !== this._logoutVersion || current && this._userId && current.profile.id !== this._userId) {
      this._request = null
      this.setData({ loggedIn, contactName: '', contactPhone: '', contactNameError: '', contactPhoneError: '', uncertain: false })
    } else if (this.data.loggedIn !== loggedIn) {
      this.setData({ loggedIn })
    }
    this._logoutVersion = version
    if (current) this._userId = current.profile.id
  },
  onHide() { this._visible = false },
  onUnload() { this._alive = false; ++this._sequence; this._request = null },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    if (!this._target || this.data.uncertain || this.data.submitting) return
    const current = ++this._sequence; this.setData({ loading: true, error: '', requestId: '' })
    try { const hotel = api.hotel(await api.request('/hotels/' + this._options.hotelId)); if (!this._alive || current !== this._sequence) return; const room = hotel.roomTypes.find(row => row.id === this._options.roomTypeId); if (!room) throw new Error('该房型已停用，请返回重新选择'); this.setData({ hotel, room }); await this.quote() }
    catch (error) { if (this._alive && current === this._sequence) this.setData({ availability: null, error: error.message, requestId: error.requestId || '' }) }
    finally { if (this._alive && current === this._sequence) this.setData({ loading: false }) }
  },
  async quote() {
    const data = await api.request(`/room-types/${this._options.roomTypeId}/availability?checkIn=${this.data.checkIn}&checkOut=${this.data.checkOut}&quantity=${this.data.quantity}`)
    if (!this._alive) return
    const availability = ranges.availabilityView(data, booking.money)
    this.setData({ availability, amountText: availability.amountText })
  },
  nameChanged(event) {
    if (this.data.uncertain || this.data.submitting || this._confirming) return
    const contactName = event.detail.value
    this._request = null
    this.setData({ contactName, contactNameError: this.data.contactNameError ? booking.contactNameError(contactName) : '' })
  },
  phoneChanged(event) {
    if (this.data.uncertain || this.data.submitting || this._confirming) return
    const contactPhone = event.detail.value
    this._request = null
    this.setData({ contactPhone, contactPhoneError: this.data.contactPhoneError ? booking.contactPhoneError(contactPhone) : '' })
  },
  async submit() {
    if (this.data.submitting || this._confirming || this.data.loading || !this._target) return
    if (!flow.open(this._target)) return
    if (!this.data.uncertain && !this.data.availability?.bookable) { this.setData({ error: '部分住宿日期不可预订，请返回调整日期或间数' }); return }
    const { contactName, contactPhone } = this.data
    const contactNameError = booking.contactNameError(contactName)
    const contactPhoneError = booking.contactPhoneError(contactPhone)
    if (contactNameError || contactPhoneError) {
      const selector = contactNameError ? '#hotel-contact-name-field' : '#hotel-contact-phone-field'
      this.setData({ contactNameError, contactPhoneError }, () => {
        if (this._alive && this._visible) wx.pageScrollTo({ selector, duration: 250 })
      })
      return
    }
    const owner = session.get()?.profile.id, active = () => this._alive && this._visible && owner === session.get()?.profile.id
    if (!this._request) {
      this._confirming = true
      let accepted
      try { accepted = await booking.confirm({ title: '确认演示住宿', content: `${this.data.hotel.name} · ${this.data.room.name} · ${this.data.checkIn}入住至${this.data.checkOut}离店 · ${this.data.availability.nightCount}晚，每晚${this.data.quantity}间 · ${this.data.amountText}。不产生真实入住凭证或扣款。`, confirmText: '确认预订' }) }
      finally { this._confirming = false }
      if (!accepted || !active()) return
      this._request = { clientRequestId: uuid(), orderType: 'HOTEL', roomTypeId: this._options.roomTypeId, checkIn: this.data.checkIn, checkOut: this.data.checkOut, quantity: this.data.quantity, contactName: contactName.trim(), contactPhone, expectedAmountCents: this.data.availability.amountCents }
    }
    this.setData({ submitting: true, error: '', requestId: '' })
    try { const order = await api.request('/orders', { method: 'POST', data: this._request }); if (!active()) { if (this._alive && owner === session.get()?.profile.id) this.setData({ uncertain: true, error: '订单结果已返回，请到我的订单核对；重试仍复用原预订请求。' }); return } this._request = null; this.setData({ contactName: '', contactPhone: '', contactNameError: '', contactPhoneError: '', uncertain: false }); wx.redirectTo({ url: '/pages/orders/detail?orderNo=' + order.orderNo }) }
    catch (error) {
      if (!active()) return
      const uncertain = !error.code || error.code === 'RETRY_LATER' || error.statusCode >= 500
      this.setData({ uncertain, error: error.message, requestId: error.requestId || '' })
      if (error.code === 'PRICE_CHANGED') { const old = this.data.amountText; this._request = null; try { await this.quote(); if (active()) { const current = this.data.availability; this.setData({ priceNotice: !current.bookable ? `价格发生变化：此前 ${old}，当前所选日期不可预订，请调整日期或间数。` : !current.hasAmount ? `价格发生变化：此前 ${old}，当前无法计算总价，请重新加载报价。` : `价格发生变化：此前 ${old}，当前总价 ${this.data.amountText}。请核对逐晚明细后再次确认。` }) } } catch (_) { if (active()) this.setData({ availability: null, priceNotice: '价格已变化，请重新加载住宿报价后再确认。' }) } }
      else if (!uncertain && !['UNAUTHENTICATED','ACCOUNT_DISABLED'].includes(error.code)) { this._request = null; if (error.code === 'STOCK_INSUFFICIENT') try { await this.quote() } catch (_) {} }
    }
    finally { if (this._alive) this.setData({ submitting: false }) }
  },
  adjust() { if (!this.data.submitting && !this.data.uncertain && !this._confirming) { const pages = getCurrentPages(), previous = pages[pages.length - 2]; if (previous && previous.route === 'pages/hotel/detail' && previous._id === this._options.hotelId) { previous._focusDates = true; wx.navigateBack() } else wx.redirectTo({ url: '/pages/hotel/detail?id=' + this._options.hotelId + '&edit=1' }) } },
  viewOrders() { wx.navigateTo({ url: '/pages/orders/index' }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

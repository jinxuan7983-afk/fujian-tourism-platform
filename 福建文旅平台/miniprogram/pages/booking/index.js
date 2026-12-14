const api = require('../../utils/api')
const pendingBooking = require('../../utils/pending-booking')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const { uuid } = require('../../utils/behavior')
const booking = require('../../utils/booking')
const ticketView = require('../../utils/ticket-availability')
Page({
  data: { recovering: false, openingOrder: false, recoveryError: '', loading: true, submitting: false, loggedIn: false, scenicName: '', ticketListFailed: false, tickets: [], ticketIndex: 0, calendar: [], calendarStatus: 'idle', suggestedDates: [], selected: null, selectionBookable: false, quantity: 1, contactName: '', contactPhone: '', contactNameError: '', contactPhoneError: '', amountText: '暂无报价', error: '', requestId: '', priceNotice: '', uncertain: false, minDate: '', maxDate: '' },
  onLoad(options) {
    this._scenicId = options.scenicId
    this._productId = options.ticketProductId
    this._userId = session.get()?.profile.id
    this._logoutVersion = getApp().globalData.logoutVersion || 0
    this._alive = true
    this._visible = true
    this._sequence = 0
    this._calendarSequence = 0
    return this.load()
  },
  onShow() {
    this._visible = true
    this._openingLogin = false
    this.syncUser()
    this.recoverBooking()
    if (this.data.calendarStatus === 'ready' && !this.data.submitting && !this.data.uncertain && !this._confirming) this.recalculate()
  },
  receiptKey(owner) {
    return pendingBooking.storageKey(getApp().globalData, owner, 'ticket:' + this._scenicId)
  },
  recoverBooking() {
    const owner = session.get()?.profile.id
    if (!owner || !/^[1-9]\d{0,18}$/.test(this._scenicId || '') || this._request || this.data.submitting || this.data.openingOrder) return
    const version = getApp().globalData.logoutVersion || 0
    return pendingBooking.recover(this, wx, this.receiptKey(owner), api, () =>
      this._alive && this._visible && session.get()?.profile.id === owner && (getApp().globalData.logoutVersion || 0) === version)
  },
  syncUser() {
    const current = session.get()
    const logoutVersion = getApp().globalData.logoutVersion || 0
    const loggedIn = Boolean(current)
    if (logoutVersion !== this._logoutVersion || current && this._userId && current.profile.id !== this._userId) {
      this._request = null
      this._bookingReceipt = null
      this.setData({ loggedIn, recovering: false, openingOrder: false, recoveryError: '', contactName: '', contactPhone: '', contactNameError: '', contactPhoneError: '', uncertain: false, priceNotice: '' })
    } else if (this.data.loggedIn !== loggedIn) {
      this.setData({ loggedIn, ...(!loggedIn ? { recovering: false, openingOrder: false, recoveryError: '' } : {}) })
    }
    this._logoutVersion = logoutVersion
    if (current) this._userId = current.profile.id
  },
  onHide() {
    this._visible = false
    this._recoveryGeneration = (this._recoveryGeneration || 0) + 1
    this.setData({ recovering: false, openingOrder: false })
    this._visibilityVersion = (this._visibilityVersion || 0) + 1
  },
  onUnload() { this._alive = false; ++this._sequence; ++this._calendarSequence; this._request = null },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    if (this.data.uncertain || this.data.submitting || this._confirming) return
    ++this._calendarSequence
    if (!/^[1-9]\d{0,18}$/.test(this._scenicId || '')) { this.setData({ loading: false, error: '景点编号不正确' }); return }
    const current = ++this._sequence
    this.setData({ loading: true, ticketListFailed: false, calendarStatus: 'loading', suggestedDates: [], selectionBookable: false, amountText: '暂无报价', error: '', requestId: '' })
    try {
      const [spot, tickets] = await Promise.all([
        api.request(`/spots/${this._scenicId}`, { auth: false }),
        api.request(`/spots/${this._scenicId}/tickets`)
      ])
      if (!this._alive || current !== this._sequence) return
      const scenicName = typeof spot?.name === 'string' ? spot.name.trim() : ''
      if (!scenicName || !Array.isArray(tickets)) throw new Error('暂时无法取得景点门票信息')
      const selectedId = this.data.tickets[this.data.ticketIndex]?.id || this._productId
      const ticketIndex = Math.max(0, tickets.findIndex(item => item.id === selectedId))
      this.setData({ scenicName, tickets, ticketIndex })
      if (tickets.length) {
        // loadCalendar surfaces errors and discards stale responses for its own request.
        try { await this.loadCalendar() } catch (_) {}
      } else {
        this.setData({ calendar: [], selected: null, calendarStatus: 'ready' })
      }
    } catch (error) {
      if (this._alive && current === this._sequence) this.setData({ ticketListFailed: true, calendarStatus: 'error', error: error.message, requestId: error.requestId || '' })
    }
    finally {
      if (this._alive && current === this._sequence) this.setData({ loading: false, loggedIn: Boolean(session.get()) })
    }
  },
  async loadCalendar(acceptQuote = null) {
    const ticket = this.data.tickets[this.data.ticketIndex]; if (!ticket) return
    const current = (this._calendarSequence || 0) + 1; this._calendarSequence = current
    const start = booking.day(), end = booking.day((ticket.bookingWindowDays ?? 90) - 1)
    this.setData({ calendarStatus: 'loading', suggestedDates: [], selectionBookable: false, amountText: '暂无报价', minDate: start, maxDate: end })
    try {
      const calendar = await api.request(`/tickets/${ticket.id}/calendar?startDate=${start}&endDate=${end}`)
      if (!this._alive || current !== this._calendarSequence) return
      if (acceptQuote && !acceptQuote()) return this.loadCalendar()
      const today = booking.day()
      const formatted = calendar.map(item => ticketView.format(item, booking.money, today))
      const previousDate = this.data.selected?.date
      const selected = previousDate
        ? (formatted.find(item => item.date === previousDate) || { date: previousDate, bookable: false, statusText: '所选日期暂无报价，请更换日期', priceText: '暂无报价' })
        : (ticketView.suggestedDates(formatted, this.data.quantity, today)[0] || formatted.find(item => item.bookable) || formatted[0] || null)
      this.recalculate({ calendar: formatted, selected, calendarStatus: 'ready', error: '', requestId: '' })
    } catch (error) {
      if (!this._alive || current !== this._calendarSequence) return
      if (acceptQuote && !acceptQuote()) return this.loadCalendar()
      this.setData({ calendarStatus: 'error', amountText: '暂无报价', error: error.message, requestId: error.requestId || '' })
      throw error
    }
  },
  async retryCalendar() { if (this.data.submitting || this.data.uncertain || this._confirming || this.data.calendarStatus === 'loading') return; try { await this.loadCalendar() } catch (_) {} },
  async ticketChanged(event) { if (this.data.submitting || this.data.uncertain || this._confirming) return; const index = Number(event.detail.value); if (!Number.isInteger(index) || index < 0 || index >= this.data.tickets.length) return; this._request = null; this.setData({ ticketIndex: index, selected: null, error: '', priceNotice: '' }); try { await this.loadCalendar() } catch (_) {} },
  dateChanged(event) { this.selectDate(event.detail.value) },
  selectSuggestedDate(event) {
    const { date, ticketId } = event.currentTarget.dataset
    if (ticketId !== this.data.tickets[this.data.ticketIndex]?.id) return
    this.selectDate(date, true)
  },
  selectDate(date, suggested = false) {
    if (!this._alive || this.data.loading || this.data.submitting || this.data.uncertain || this._confirming || this.data.calendarStatus !== 'ready') return
    const today = booking.day()
    if (suggested && !this.data.suggestedDates.some(day => day.date === date && ticketView.canBook(day, this.data.quantity, today))) {
      this.recalculate()
      return
    }
    const selected = this.data.calendar.find(day => day.date === date) || { date, bookable: false, statusText: '所选日期暂无报价，请更换日期', priceText: '暂无报价' }
    this._request = null
    this.recalculate({ selected, error: '', priceNotice: '' })
  },
  quantityChanged(event) { if (this.data.submitting || this.data.uncertain || this._confirming) return; const value = Number(event.currentTarget.dataset.value); if (!Number.isInteger(value)) return; const quantity = Math.max(1, Math.min(5, value)); this._request = null; this.recalculate({ quantity, error: '', priceNotice: '' }) },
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
  recalculate(changes = {}) {
    const { calendar, calendarStatus, quantity, selected: day } = { ...this.data, ...changes }
    const today = booking.day()
    const selected = day?.bookable && day.date <= today ? ticketView.format(day, booking.money, today) : day
    const ready = calendarStatus === 'ready'
    const selectionBookable = ready && ticketView.canBook(selected, quantity, today)
    this.setData({
      ...changes,
      selected,
      suggestedDates: ready ? ticketView.suggestedDates(calendar, quantity, today) : [],
      selectionBookable,
      amountText: selectionBookable ? booking.money(selected.priceCents * quantity) : '暂无报价'
    })
  },
  openLogin() {
    if (this.data.loading || this.data.ticketListFailed || this.data.submitting || this._confirming || this._openingLogin) return false
    // Match the original page options so login returns to the existing form after a product change.
    const target = `/pages/booking/index?scenicId=${this._scenicId}` + (this._productId ? `&ticketProductId=${this._productId}` : '')
    this._openingLogin = true
    const loggedIn = loginFlow.open(target, () => { this._openingLogin = false })
    if (loggedIn) this._openingLogin = false
    else if (this.data.loggedIn) this.setData({ loggedIn: false })
    return loggedIn
  },
  async submit() {
    if (!this._visible) return
    this.syncUser()
    if (this.data.recovering || this.data.openingOrder || this.data.recoveryError) return
    if (!this.openLogin()) return
    const { selected, quantity, contactName, contactPhone } = this.data
    if (!this.data.uncertain && (this.data.calendarStatus !== 'ready' || !ticketView.canBook(selected, quantity, booking.day()))) {
      this.recalculate()
      this.setData({ error: '请选择有足够余票的日期与数量' })
      return
    }
    const contactNameError = booking.contactNameError(contactName)
    const contactPhoneError = booking.contactPhoneError(contactPhone)
    if (contactNameError || contactPhoneError) {
      const selector = contactNameError ? '#ticket-contact-name-field' : '#ticket-contact-phone-field'
      this.setData({ contactNameError, contactPhoneError }, () => {
        if (this._alive && this._visible) wx.pageScrollTo({ selector, duration: 250 })
      })
      return
    }
    const owner = session.get()?.profile.id
    if (!owner) return
    const logoutVersion = getApp().globalData.logoutVersion || 0
    const visibilityVersion = this._visibilityVersion
    const sameUser = (allowSignedOut = false) => {
      if (!this._alive || this._userId !== owner || logoutVersion !== (getApp().globalData.logoutVersion || 0)) return false
      const current = session.get()?.profile.id
      return current === owner || (allowSignedOut && !current)
    }
    const stillOnForm = () => this._visible && visibilityVersion === this._visibilityVersion && sameUser()
    if (!this._request) {
      this._confirming = true
      let accepted
      try { accepted = await booking.confirm({ title: '确认演示预订', content: `${this.data.scenicName} · ${this.data.tickets[this.data.ticketIndex].name} · ${selected.date} · ${quantity}份 · ${this.data.amountText}。这是演示数据，不产生真实门票或扣款。`, confirmText: '确认预订' }) }
      finally { this._confirming = false }
      if (!accepted || !stillOnForm()) return
      if (!ticketView.canBook(selected, quantity, booking.day())) {
        this.recalculate()
        this.setData({ error: '所选日期已过预订截止时间，请更换日期' })
        return
      }
      this._request = { clientRequestId: uuid(), orderType: 'TICKET', ticketProductId: this.data.tickets[this.data.ticketIndex].id, useDate: selected.date, quantity, contactName: contactName.trim(), contactPhone, expectedAmountCents: selected.priceCents * quantity }
    }
    const key = this.receiptKey(owner)
    const request = this._request
    let claim
    try {
      claim = pendingBooking.claim(this, wx, key, request.clientRequestId)
      request.clientRequestId = claim.requestId
    }
    catch { this.setData({ error: '无法保存预订请求号，请检查微信存储空间后重试' }); return }
    this.setData({ submitting: true, error: '', requestId: '' })
    try {
      const order = await api.request('/orders', { method: 'POST', data: request })
      if (!sameUser(true)) return
      if (!stillOnForm()) {
        this.setData({ uncertain: true, loggedIn: Boolean(session.get()) })
        return
      }
      pendingBooking.openOrder(this, wx, key, request.clientRequestId, order.orderNo, stillOnForm)
      this._request = null
      this.setData({ contactName: '', contactPhone: '', contactNameError: '', contactPhoneError: '', uncertain: false })
    }
    catch (error) {
      if (!sameUser(true)) return
      const rejectedAuth = ['UNAUTHENTICATED', 'ACCOUNT_DISABLED'].includes(error.code)
      const uncertain = (rejectedAuth && this.data.uncertain) || !error.code || error.code === 'RETRY_LATER'
        || [408, 429].includes(error.statusCode) || error.statusCode >= 500
      this.setData({ error: error.message, requestId: error.requestId || '', uncertain })
      if (error.code === 'IDEMPOTENCY_CONFLICT') {
        this._request = null
        this.setData({ recoveryError: '已有相同请求号的预订，请先核对上次结果' })
        return
      }
      if (!claim.reused && !uncertain) pendingBooking.forget(this, wx, key, request.clientRequestId)
      if (rejectedAuth) this.setData({ loggedIn: Boolean(session.get()) })
      if (error.code === 'PRICE_CHANGED') {
        const old = this.data.amountText
        this._request = null
        try {
          await this.loadCalendar(() => sameUser(true))
          if (sameUser(true)) this.setData({ priceNotice: this.data.selected?.bookable && this.data.amountText !== '暂无报价' ? `价格发生变化：此前 ${old}，当前总价 ${this.data.amountText}。请查看新价格后再次确认。` : '价格发生变化，所选日期或数量不可预订，请调整后再次确认。' })
        } catch (_) {
          if (sameUser(true)) this.setData({ priceNotice: '价格已变化，重新加载后核对价格再提交。' })
        }
      }
      else if (!uncertain && !rejectedAuth) { this._request = null; if (error.code === 'STOCK_INSUFFICIENT') try { await this.loadCalendar(() => sameUser(true)) } catch (_) {} }
    }
    finally { if (this._alive) this.setData({ submitting: false }) }
  },
  viewOrders() { wx.navigateTo({ url: '/pages/orders/index' }) },
  browseSpots() { wx.switchTab({ url: '/pages/index/index' }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

const api = require('../../utils/api')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const { uuid } = require('../../utils/behavior')
const booking = require('../../utils/booking')
const ticketView = require('../../utils/ticket-availability')
Page({
  data: { loading: true, submitting: false, loggedIn: false, scenicName: '', ticketListFailed: false, tickets: [], ticketIndex: 0, calendar: [], calendarStatus: 'idle', selected: null, quantity: 1, contactName: '', contactPhone: '', amountText: '暂无报价', error: '', requestId: '', priceNotice: '', uncertain: false, minDate: '', maxDate: '' },
  onLoad(options) {
    this._scenicId = options.scenicId
    this._productId = options.ticketProductId
    this._userId = session.get()?.profile.id
    this._logoutVersion = getApp().globalData.logoutVersion || 0
    this._alive = true
    this._sequence = 0
    this._calendarSequence = 0
    return this.load()
  },
  onShow() {
    const current = session.get()
    const logoutVersion = getApp().globalData.logoutVersion || 0
    const loggedIn = Boolean(current)
    if (logoutVersion !== this._logoutVersion || current && this._userId && current.profile.id !== this._userId) {
      this._request = null
      this.setData({ loggedIn, contactName: '', contactPhone: '', uncertain: false })
    } else if (this.data.loggedIn !== loggedIn) {
      this.setData({ loggedIn })
    }
    this._logoutVersion = logoutVersion
    if (current) this._userId = current.profile.id
  },
  onUnload() { this._alive = false; ++this._sequence; ++this._calendarSequence; this._request = null },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    if (this.data.uncertain || this.data.submitting || this._confirming) return
    ++this._calendarSequence
    if (!/^[1-9]\d{0,18}$/.test(this._scenicId || '')) { this.setData({ loading: false, error: '景点编号不正确' }); return }
    const current = ++this._sequence
    this.setData({ loading: true, ticketListFailed: false, calendarStatus: 'loading', amountText: '暂无报价', error: '', requestId: '' })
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
  async loadCalendar() {
    const ticket = this.data.tickets[this.data.ticketIndex]; if (!ticket) return
    const current = (this._calendarSequence || 0) + 1; this._calendarSequence = current
    const start = booking.day(), end = booking.day(89)
    this.setData({ calendarStatus: 'loading', amountText: '暂无报价', minDate: start, maxDate: end })
    try {
      const calendar = await api.request(`/tickets/${ticket.id}/calendar?startDate=${start}&endDate=${end}`)
      if (!this._alive || current !== this._calendarSequence) return
      const formatted = calendar.map(item => ticketView.format(item, booking.money))
      const previousDate = this.data.selected?.date
      const selected = previousDate ? (formatted.find(item => item.date === previousDate) || { date: previousDate, bookable: false, statusText: '所选日期暂无报价，请更换日期', priceText: '暂无报价' }) : (formatted.find(item => item.bookable) || formatted[0] || null)
      this.setData({ calendar: formatted, selected, calendarStatus: 'ready', error: '', requestId: '' }); this.recalculate()
    } catch (error) {
      if (!this._alive || current !== this._calendarSequence) return
      this.setData({ calendarStatus: 'error', amountText: '暂无报价', error: error.message, requestId: error.requestId || '' })
      throw error
    }
  },
  async retryCalendar() { if (this.data.submitting || this.data.uncertain || this._confirming || this.data.calendarStatus === 'loading') return; try { await this.loadCalendar() } catch (_) {} },
  async ticketChanged(event) { if (this.data.submitting || this.data.uncertain || this._confirming) return; const index = Number(event.detail.value); if (!Number.isInteger(index) || index < 0 || index >= this.data.tickets.length) return; this._request = null; this.setData({ ticketIndex: index, selected: null, error: '', priceNotice: '' }); try { await this.loadCalendar() } catch (_) {} },
  dateChanged(event) { if (this.data.submitting || this.data.uncertain || this._confirming || this.data.calendarStatus !== 'ready') return; const selected = this.data.calendar.find(day => day.date === event.detail.value) || { date: event.detail.value, bookable: false, statusText: '所选日期暂无报价，请更换日期', priceText: '暂无报价' }; this._request = null; this.setData({ selected, error: '', priceNotice: '' }); this.recalculate() },
  quantityChanged(event) { if (this.data.submitting || this.data.uncertain || this._confirming) return; const value = Number(event.currentTarget.dataset.value); if (!Number.isInteger(value)) return; const quantity = Math.max(1, Math.min(5, value)); this._request = null; this.setData({ quantity, error: '', priceNotice: '' }); this.recalculate() },
  nameChanged(event) { if (this.data.uncertain || this.data.submitting || this._confirming) return; this._request = null; this.setData({ contactName: event.detail.value }) },
  phoneChanged(event) { if (this.data.uncertain || this.data.submitting || this._confirming) return; this._request = null; this.setData({ contactPhone: event.detail.value }) },
  recalculate() { const day = this.data.selected; this.setData({ amountText: this.data.calendarStatus === 'ready' && day?.bookable && day.priceCents != null && day.availableCount >= this.data.quantity ? booking.money(day.priceCents * this.data.quantity) : '暂无报价' }) },
  async submit() {
    if (this.data.loading || this.data.ticketListFailed || this.data.submitting || this._confirming) return
    // Match the original page options so login returns to the existing form after a product change.
    const target = `/pages/booking/index?scenicId=${this._scenicId}` + (this._productId ? `&ticketProductId=${this._productId}` : '')
    if (!loginFlow.open(target)) { this.setData({ loggedIn: false }); return }
    const { selected, quantity, contactName, contactPhone } = this.data
    if (!this.data.uncertain && (this.data.calendarStatus !== 'ready' || !selected?.bookable || selected.priceCents == null || selected.availableCount < quantity)) { this.setData({ error: '请选择有足够余票的日期与数量' }); return }
    if (!contactName.trim() || contactName.trim().length > 32 || !/^1[3-9]\d{9}$/.test(contactPhone)) { this.setData({ error: '请填写联系人和有效的11位手机号' }); return }
    if (!this._request) {
      this._confirming = true
      let accepted
      try { accepted = await booking.confirm({ title: '确认演示预订', content: `${this.data.scenicName} · ${this.data.tickets[this.data.ticketIndex].name} · ${selected.date} · ${quantity}份 · ${this.data.amountText}。这是演示数据，不产生真实门票或扣款。`, confirmText: '确认预订' }) }
      finally { this._confirming = false }
      if (!accepted || !this._alive) return
      this._request = { clientRequestId: uuid(), orderType: 'TICKET', ticketProductId: this.data.tickets[this.data.ticketIndex].id, useDate: selected.date, quantity, contactName: contactName.trim(), contactPhone, expectedAmountCents: selected.priceCents * quantity }
    }
    this.setData({ submitting: true, error: '', requestId: '' })
    try { const order = await api.request('/orders', { method: 'POST', data: this._request }); if (!this._alive) return; this._request = null; this.setData({ contactName: '', contactPhone: '', uncertain: false }); wx.redirectTo({ url: '/pages/orders/detail?orderNo=' + order.orderNo }) }
    catch (error) {
      if (!this._alive) return
      const uncertain = !error.code || error.code === 'RETRY_LATER' || error.statusCode >= 500
      this.setData({ error: error.message, requestId: error.requestId || '', uncertain })
      if (['UNAUTHENTICATED', 'ACCOUNT_DISABLED'].includes(error.code)) this.setData({ loggedIn: Boolean(session.get()) })
      if (error.code === 'PRICE_CHANGED') { const old = this.data.amountText; this._request = null; try { await this.loadCalendar(); this.setData({ priceNotice: this.data.selected?.bookable && this.data.amountText !== '暂无报价' ? `价格发生变化：此前 ${old}，当前总价 ${this.data.amountText}。请查看新价格后再次确认。` : '价格发生变化，所选日期或数量不可预订，请调整后再次确认。' }) } catch (_) { this.setData({ priceNotice: '价格已变化，重新加载后核对价格再提交。' }) } }
      else if (!uncertain && !['UNAUTHENTICATED', 'ACCOUNT_DISABLED'].includes(error.code)) { this._request = null; if (error.code === 'STOCK_INSUFFICIENT') try { await this.loadCalendar() } catch (_) {} }
    }
    finally { if (this._alive) this.setData({ submitting: false }) }
  },
  viewOrders() { wx.navigateTo({ url: '/pages/orders/index' }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

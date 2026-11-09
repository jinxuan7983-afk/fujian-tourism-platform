const api = require('../../utils/api')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const { uuid } = require('../../utils/behavior')
const booking = require('../../utils/booking')
Page({
  data: { loading: true, submitting: false, tickets: [], ticketIndex: 0, calendar: [], selected: null, quantity: 1, contactName: '', contactPhone: '', amountText: '', error: '', requestId: '', priceNotice: '', uncertain: false, minDate: '', maxDate: '' },
  onLoad(options) { this._scenicId = options.scenicId; this._productId = options.ticketProductId; this._userId = session.get()?.profile.id; this._logoutVersion = getApp().globalData.logoutVersion || 0; this._alive = true; this._sequence = 0; this.load() },
  onShow() { const current = session.get(), logoutVersion = getApp().globalData.logoutVersion || 0; if (logoutVersion !== this._logoutVersion || current && this._userId && current.profile.id !== this._userId) { this._request = null; this.setData({ contactName: '', contactPhone: '', uncertain: false }) } this._logoutVersion = logoutVersion; if (current) this._userId = current.profile.id },
  onUnload() { this._alive = false; ++this._sequence; this._request = null },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    if (this.data.uncertain) return
    if (!/^[1-9]\d{0,18}$/.test(this._scenicId || '')) { this.setData({ loading: false, error: '景点编号不正确' }); return }
    const current = ++this._sequence; this.setData({ loading: true, error: '', requestId: '' })
    try { const tickets = await api.request(`/spots/${this._scenicId}/tickets`); if (!this._alive || current !== this._sequence) return; let index = tickets.findIndex(item => item.id === this._productId); if (index < 0) index = 0; this.setData({ tickets, ticketIndex: index }); if (tickets.length) await this.loadCalendar() }
    catch (error) { if (this._alive && current === this._sequence) this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { if (this._alive && current === this._sequence) this.setData({ loading: false }) }
  },
  async loadCalendar() {
    const ticket = this.data.tickets[this.data.ticketIndex]; if (!ticket) return
    const current = (this._calendarSequence || 0) + 1; this._calendarSequence = current
    const start = booking.day(), end = booking.day(89)
    const calendar = await api.request(`/tickets/${ticket.id}/calendar?startDate=${start}&endDate=${end}`)
    if (!this._alive || current !== this._calendarSequence) return
    const formatted = calendar.map(item => Object.assign({}, item, { priceText: booking.money(item.priceCents) }))
    const selected = formatted.find(item => item.date === this.data.selected?.date) || formatted.find(item => item.bookable) || null
    this.setData({ calendar: formatted, selected, minDate: start, maxDate: end }); this.recalculate()
  },
  async ticketChanged(event) { if (this.data.submitting || this.data.uncertain) return; this._request = null; this.setData({ ticketIndex: Number(event.detail.value), selected: null, error: '', priceNotice: '' }); try { await this.loadCalendar() } catch (error) { this.setData({ error: error.message, requestId: error.requestId || '' }) } },
  dateChanged(event) { if (this.data.submitting || this.data.uncertain) return; const selected = this.data.calendar.find(day => day.date === event.detail.value); this._request = null; this.setData({ selected: selected || null, error: '', priceNotice: '' }); this.recalculate() },
  quantityChanged(event) { if (this.data.submitting || this.data.uncertain) return; const quantity = Math.max(1, Math.min(5, Number(event.currentTarget.dataset.value))); this._request = null; this.setData({ quantity, error: '', priceNotice: '' }); this.recalculate() },
  nameChanged(event) { if (this.data.uncertain) return; this._request = null; this.setData({ contactName: event.detail.value }) },
  phoneChanged(event) { if (this.data.uncertain) return; this._request = null; this.setData({ contactPhone: event.detail.value }) },
  recalculate() { const day = this.data.selected; this.setData({ amountText: day && day.priceCents != null ? booking.money(day.priceCents * this.data.quantity) : '未配置' }) },
  async submit() {
    if (this.data.submitting || this._confirming) return
    const target = `/pages/booking/index?scenicId=${this._scenicId}&ticketProductId=${this.data.tickets[this.data.ticketIndex]?.id || this._productId}`
    if (!loginFlow.open(target)) return
    const { selected, quantity, contactName, contactPhone } = this.data
    if (!this.data.uncertain && (!selected?.bookable || selected.availableCount < quantity)) { this.setData({ error: '请选择有足够余票的日期与数量' }); return }
    if (!contactName.trim() || contactName.trim().length > 32 || !/^1[3-9]\d{9}$/.test(contactPhone)) { this.setData({ error: '请填写联系人和有效的11位手机号' }); return }
    if (!this._request) {
      this._confirming = true
      let accepted
      try { accepted = await booking.confirm({ title: '确认演示预订', content: `${this.data.tickets[this.data.ticketIndex].name} · ${selected.date} · ${quantity}份 · ${this.data.amountText}。这是演示数据，不产生真实门票或扣款。`, confirmText: '确认预订' }) }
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
      if (error.code === 'PRICE_CHANGED') { const old = this.data.amountText; this._request = null; try { await this.loadCalendar(); this.setData({ priceNotice: `价格发生变化：此前 ${old}，当前总价 ${booking.money(error.details.currentAmountCents)}。请查看新价格后再次确认。` }) } catch (_) { this.setData({ priceNotice: '价格已变化，重新加载后核对价格再提交。' }) } }
      else if (!uncertain && !['UNAUTHENTICATED', 'ACCOUNT_DISABLED'].includes(error.code)) { this._request = null; if (error.code === 'STOCK_INSUFFICIENT') try { await this.loadCalendar() } catch (_) {} }
    }
    finally { if (this._alive) this.setData({ submitting: false }) }
  },
  viewOrders() { wx.navigateTo({ url: '/pages/orders/index' }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

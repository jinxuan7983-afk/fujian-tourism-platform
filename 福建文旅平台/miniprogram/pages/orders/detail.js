const api = require('../../utils/api')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const booking = require('../../utils/booking')
Page({
  data: { order: null, loading: true, busy: false, error: '', requestId: '', remaining: '', payEnabled: false },
  onLoad(options) { this._number = options.orderNo; this._alive = true; this._visible = false; this._sequence = 0 },
  onShow() { this._visible = true; if (loginFlow.open('/pages/orders/detail?orderNo=' + this._number)) this.load() },
  onHide() { this._visible = false; clearInterval(this._timer); ++this._sequence; this.setData({ order: null, remaining: '', payEnabled: false }) },
  onUnload() { this._alive = false; ++this._sequence; clearInterval(this._timer) },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    if (!this._alive || !this._visible) return
    clearInterval(this._timer)
    if (!/^[TH][a-f0-9]{32}$/.test(this._number || '')) { this.setData({ loading: false, error: '订单编号不正确' }); return }
    if (!session.get()) { this.setData({ order: null, loading: false }); return }
    const current = ++this._sequence, owner = session.get()?.profile.id; this.setData({ loading: true, error: '', requestId: '' })
    try { const data = await api.request('/me/orders/' + this._number); if (this._alive && this._visible && current === this._sequence && owner === session.get()?.profile.id) { this.setData({ order: booking.order(data) }); this._refreshedExpiry = false; this.tick(); this._timer = setInterval(() => this.tick(), 1000) } }
    catch (error) { if (this._alive && current === this._sequence) this.setData({ order: null, error: error.message, requestId: error.requestId || '' }) }
    finally { if (this._alive && current === this._sequence) this.setData({ loading: false }) }
  },
  tick() {
    const order = this.data.order; if (!order) return
    const seconds = Math.max(0, Math.ceil((Date.parse(order.expiresAt) - api.serverNow()) / 1000))
    const pending = order.status === 'PENDING_PAYMENT'
    this.setData({ remaining: pending ? `${Math.floor(seconds / 60)}分${seconds % 60}秒` : '', payEnabled: Boolean(order.allowedActions.demoPay && seconds > 0) })
    if (pending && seconds <= 0 && !this._refreshedExpiry) { this._refreshedExpiry = true; this.refreshExpired() }
  },
  async refreshExpired() { const current = this._sequence, owner = session.get()?.profile.id; try { const data = await api.request('/me/orders/' + this._number); if (this._alive && this._visible && current === this._sequence && owner === session.get()?.profile.id) this.setData({ order: booking.order(data), payEnabled: false }) } catch (error) { if (this._alive && this._visible && current === this._sequence) this.setData({ error: error.message, requestId: error.requestId || '' }) } },
  async pay() {
    if (this.data.busy || this._confirming || !this.data.payEnabled) return
    await this.confirmAndAct('demo-pay', booking.actionPrompt(this.data.order, 'demo-pay'), null)
  },
  async cancel() {
    if (this.data.busy || this._confirming || !this.data.order?.allowedActions.cancel) return
    await this.confirmAndAct('cancel', booking.actionPrompt(this.data.order, 'cancel'), { reason: '用户取消' })
  },
  async confirmAndAct(action, prompt, data) { const owner = session.get()?.profile.id; this._confirming = true; try { if (await booking.confirm(prompt) && this._alive && this._visible && owner === session.get()?.profile.id) await this.act(action, data) } finally { this._confirming = false } },
  async act(action, data) {
    this.setData({ busy: true, error: '', requestId: '' })
    try { await api.request(`/me/orders/${this._number}/${action}`, { method: 'POST', data: data || undefined }); if (this._alive && this._visible) { await this.load(); if (this._alive && this._visible && wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 200 }) } }
    catch (error) { if (!this._alive || !this._visible) return; const text = error.message; const trace = error.requestId || ''; await this.load(); if (this._alive && this._visible) this.setData({ error: this.data.order?.status === 'CONFIRMED' && action === 'demo-pay' ? '' : text, requestId: trace }) }
    finally { if (this._alive) this.setData({ busy: false }) }
  },
  allOrders() { wx.navigateTo({ url: '/pages/orders/index' }) },
  copyOrderNo() { wx.setClipboardData({ data: this._number }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

const api = require('../../utils/api')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const booking = require('../../utils/booking')
Page({
  data: { loggedIn: false, order: null, loading: true, busy: false, error: '', requestId: '', remaining: '', payEnabled: false, returnToList: false },
  onLoad(options) {
    this._number = options.orderNo
    this._alive = true
    this._visible = false
    this._sequence = 0
    this.setData({ returnToList: this.hasOriginalList() })
  },
  hasOriginalList() {
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    return !!this._number && previous?.route === 'pages/orders/index' && previous._openedOrder === this._number
  },
  onShow() { this._visible = true; return this.load() },
  onHide() { this._visible = false; clearInterval(this._timer); ++this._sequence; this.setData({ order: null, remaining: '', payEnabled: false }) },
  onUnload() { this._alive = false; ++this._sequence; clearInterval(this._timer) },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  showSignedOut() {
    clearInterval(this._timer)
    this.setData({ loggedIn: false, order: null, loading: false, error: '', requestId: '', remaining: '', payEnabled: false })
  },
  login() { if (loginFlow.open('/pages/orders/detail?orderNo=' + this._number)) return this.load() },
  async load() {
    if (!this._alive || !this._visible) return
    clearInterval(this._timer)
    const current = ++this._sequence, owner = session.get()?.profile.id, number = this._number
    if (!/^[TH][a-f0-9]{32}$/.test(number || '')) { this.setData({ loggedIn: !!owner, loading: false, error: '订单编号不正确' }); return }
    if (!owner) { this.showSignedOut(); return }
    const isCurrent = () => this._alive && this._visible && current === this._sequence && number === this._number
    this.setData({ loggedIn: true, loading: true, error: '', requestId: '' })
    try {
      const data = await api.request('/me/orders/' + number)
      if (!isCurrent() || owner !== session.get()?.profile.id) return
      if (data?.orderNo !== number) throw new Error('订单详情与请求不一致')
      const order = booking.order(data)
      this.setData({ order })
      this._refreshedExpiry = false
      this.tick()
      this._timer = setInterval(() => this.tick(), 1000)
      return order
    } catch (error) {
      if (isCurrent() && owner === session.get()?.profile.id) this.setData({ order: null, error: error.message, requestId: error.requestId || '' })
    } finally {
      if (isCurrent()) {
        if (!session.get()) this.showSignedOut()
        else this.setData({ loading: false })
      }
    }
  },
  tick() {
    const order = this.data.order; if (!order) return
    const seconds = Math.max(0, Math.ceil((Date.parse(order.expiresAt) - api.serverNow()) / 1000))
    const pending = order.status === 'PENDING_PAYMENT'
    this.setData({ remaining: pending ? `${Math.floor(seconds / 60)}分${seconds % 60}秒` : '', payEnabled: Boolean(order.allowedActions.demoPay && seconds > 0) })
    if (pending && seconds <= 0 && !this._refreshedExpiry) { this._refreshedExpiry = true; this.refreshExpired() }
  },
  async refreshExpired() {
    const current = this._sequence, owner = session.get()?.profile.id
    if (!owner) { this.showSignedOut(); return }
    const isCurrent = () => this._alive && this._visible && current === this._sequence
    try {
      const data = await api.request('/me/orders/' + this._number)
      if (isCurrent() && owner === session.get()?.profile.id) this.setData({ order: booking.order(data), payEnabled: false })
    } catch (error) {
      if (!isCurrent()) return
      const viewer = session.get()?.profile.id
      if (!viewer) this.showSignedOut()
      else if (viewer === owner) this.setData({ error: error.message, requestId: error.requestId || '' })
    }
  },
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
    const owner = session.get()?.profile.id, number = this._number
    if (!owner) return
    const visible = () => this._alive && this._visible && number === this._number
    const isCurrent = () => visible() && owner === session.get()?.profile.id
    this.setData({ busy: true, error: '', requestId: '' })
    try {
      let failure
      try {
        await api.request(`/me/orders/${number}/${action}`, { method: 'POST', data: data || undefined })
      } catch (error) {
        failure = error
      }
      if (!visible()) return
      if (!session.get()) { this.showSignedOut(); return }
      if (!isCurrent()) return
      const refresh = this.load(), current = this._sequence
      const latest = await refresh
      if (!isCurrent() || current !== this._sequence) return
      if (failure) {
        const applied = action === 'demo-pay'
          ? ['CONFIRMED', 'COMPLETED'].includes(latest?.status)
          : action === 'cancel' && latest?.status === 'CANCELLED'
        if (!applied) {
          this.setData({ error: failure.message, requestId: failure.requestId || '' })
          return
        }
      }
      if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 200 })
    } finally { if (this._alive) this.setData({ busy: false }) }
  },
  allOrders() {
    if (this.hasOriginalList()) wx.navigateBack({ delta: 1 })
    else wx.navigateTo({ url: '/pages/orders/index' })
  },
  copyOrderNo() { wx.setClipboardData({ data: this._number }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

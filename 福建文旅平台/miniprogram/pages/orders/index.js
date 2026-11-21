const api = require('../../utils/api')
const loginFlow = require('../../utils/login-flow')
const session = require('../../utils/session')
const booking = require('../../utils/booking')
Page({
  data: { loggedIn: false, loading: false, items: [], page: 1, hasMore: false, type: '', status: '', statusIndex: 0, statusOptions: ['全部状态', ...Object.values(booking.labels)], error: '', requestId: '', actingOrderNo: '' },
  onLoad() { this._alive = true; this._sequence = 0 },
  onShow() { this._visible = true; return this.load(true) },
  onHide() { this._visible = false; ++this._sequence; this.setData({ items: [], loading: false }) },
  onUnload() { this._alive = false; ++this._sequence },
  onPullDownRefresh() { this.load(true).finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading) this.load(false) },
  showSignedOut() {
    this.setData({ loggedIn: false, loading: false, items: [], page: 1, hasMore: false, error: '', requestId: '' })
  },
  login() { if (loginFlow.open('/pages/orders/index')) return this.load(true) },
  async load(reset = true) {
    if (!this._alive || !this._visible) return
    const current = ++this._sequence, owner = session.get()?.profile.id
    if (!owner) { this.showSignedOut(); return }
    const page = reset ? 1 : this.data.page + 1
    const isCurrent = () => this._alive && this._visible && current === this._sequence
    this.setData({ loggedIn: true, loading: true, error: '', requestId: '' })
    try {
      const data = await api.request(`/me/orders?page=${page}&size=10&type=${this.data.type}&status=${this.data.status}`)
      if (isCurrent() && owner === session.get()?.profile.id) {
        const items = (reset ? [] : this.data.items).concat(data.items.map(booking.order))
        this.setData({ items, page, hasMore: items.length < data.total })
        return items
      }
    } catch (error) {
      if (isCurrent() && owner === session.get()?.profile.id) this.setData({ error: error.message, requestId: error.requestId || '' })
    } finally {
      if (isCurrent()) {
        if (!session.get()) this.showSignedOut()
        else this.setData({ loading: false })
      }
    }
  },
  filter(event) { const index = Number(event.detail.value); this.setData({ statusIndex: index, status: index ? Object.keys(booking.labels)[index - 1] : '' }); this.load(true) },
  typeChanged(event) { this.setData({ type: event.currentTarget.dataset.type }); this.load(true) },
  clearFilters() {
    this.setData({ type: '', status: '', statusIndex: 0 })
    return this.load(true)
  },
  browseSpots() { wx.switchTab({ url: '/pages/index/index' }) },
  browseHotels() { wx.navigateTo({ url: '/pages/hotel/list' }) },
  open(event) { wx.navigateTo({ url: '/pages/orders/detail?orderNo=' + event.currentTarget.dataset.number }) },
  async act(event) {
    if (this.data.actingOrderNo || this._confirming || !this._visible) return
    const { number, action } = event.currentTarget.dataset
    if (!['demo-pay', 'cancel'].includes(action)) return
    const row = this.data.items.find(item => item.orderNo === number), owner = session.get()?.profile.id
    if (!owner || !row?.allowedActions?.[action === 'demo-pay' ? 'demoPay' : 'cancel']) return
    const active = () => this._alive && this._visible && owner === session.get()?.profile.id
    this._confirming = true
    try {
      if (!await booking.confirm(booking.actionPrompt(row, action)) || !active()) return
      this.setData({ actingOrderNo: number, error: '', requestId: '' })
      try {
        await api.request(`/me/orders/${number}/${action}`, { method: 'POST', data: action === 'cancel' ? { reason: '用户取消' } : undefined })
        if (active()) await this.load(true)
      } catch (error) {
        if (!active()) return
        const refresh = this.load(true), current = this._sequence
        const isCurrent = () => active() && current === this._sequence
        const items = await refresh
        if (!isCurrent()) return
        // A status change or pagination can move this order off the refreshed page.
        const latest = items?.find(item => item.orderNo === number) || await api.request(`/me/orders/${number}`).catch(() => null)
        if (!isCurrent()) return
        const matchesOrder = latest?.orderNo === number
        if (!items && matchesOrder) {
          const { status, allowedActions, orderType } = latest
          const matchesFilter = (!this.data.status || this.data.status === status) && (!this.data.type || this.data.type === orderType)
          const recoveredItems = matchesFilter
            ? this.data.items.map(item => item.orderNo === number ? { ...item, status, statusText: booking.labels[status] || status, allowedActions } : item)
            : this.data.items.filter(item => item.orderNo !== number)
          this.setData({ items: recoveredItems })
        }
        const applied = matchesOrder && (action === 'demo-pay'
          ? ['CONFIRMED', 'COMPLETED'].includes(latest.status)
          : latest.status === 'CANCELLED')
        if (!applied) this.setData({ error: error.message, requestId: error.requestId || '' })
      }
    } finally {
      this._confirming = false
      if (this._alive) this.setData({ actingOrderNo: '' })
      if (this._alive && this._visible && !session.get()) this.showSignedOut()
    }
  },
  retry() { this.load(true) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

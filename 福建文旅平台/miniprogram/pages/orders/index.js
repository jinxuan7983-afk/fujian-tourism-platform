const api = require('../../utils/api')
const loginFlow = require('../../utils/login-flow')
const session = require('../../utils/session')
const booking = require('../../utils/booking')
Page({
  data: { loading: false, items: [], page: 1, hasMore: false, type: '', status: '', statusIndex: 0, statusOptions: ['全部状态', ...Object.values(booking.labels)], error: '', requestId: '', actingOrderNo: '' },
  onLoad() { this._alive = true; this._sequence = 0 },
  onShow() { this._visible = true; if (loginFlow.open('/pages/orders/index')) this.load(true); else this.setData({ items: [], error: '' }) },
  onHide() { this._visible = false; ++this._sequence; this.setData({ items: [] }) },
  onUnload() { this._alive = false; ++this._sequence },
  onPullDownRefresh() { this.load(true).finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading) this.load(false) },
  async load(reset = true) {
    if (!this._alive || !this._visible) return
    if (!session.get()) { this.setData({ items: [], loading: false }); return }
    const current = ++this._sequence, page = reset ? 1 : this.data.page + 1; this.setData({ loading: true, error: '', requestId: '' })
    try { const data = await api.request(`/me/orders?page=${page}&size=10&type=${this.data.type}&status=${this.data.status}`); if (this._alive && current === this._sequence) { const items = (reset ? [] : this.data.items).concat(data.items.map(booking.order)); this.setData({ items, page, hasMore: items.length < data.total }) } }
    catch (error) { if (this._alive && current === this._sequence) this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { if (this._alive && current === this._sequence) this.setData({ loading: false }) }
  },
  filter(event) { const index = Number(event.detail.value); this.setData({ statusIndex: index, status: index ? Object.keys(booking.labels)[index - 1] : '' }); this.load(true) },
  typeChanged(event) { this.setData({ type: event.currentTarget.dataset.type }); this.load(true) },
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
        await this.load(true)
        if (active()) {
          const latest = this.data.items.find(item => item.orderNo === number)
          const applied = action === 'demo-pay' ? ['CONFIRMED', 'COMPLETED'].includes(latest?.status) : latest?.status === 'CANCELLED'
          this.setData({ error: applied ? '' : error.message, requestId: applied ? '' : error.requestId || '' })
        }
      }
    } finally { this._confirming = false; if (this._alive) this.setData({ actingOrderNo: '' }) }
  },
  retry() { this.load(true) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

const api = require('../../utils/api')
const loginFlow = require('../../utils/login-flow')
const session = require('../../utils/session')
const booking = require('../../utils/booking')
const actionPermissions = { 'demo-pay': 'demoPay', cancel: 'cancel', 'check-in': 'checkIn' }
const typeSpecificStatuses = { TICKET: ['CHECKED_IN', 'NO_SHOW'], HOTEL: ['UNUSED'] }
const queues = {
  pendingPayment: { status: 'PENDING_PAYMENT' },
  pendingTicket: { type: 'TICKET', status: 'CONFIRMED' },
  pendingHotel: { type: 'HOTEL', status: 'CONFIRMED' },
  pendingRefund: { refundStatus: 'PENDING' }
}
const emptySearch = { keyword: '', searchDraft: '', searchError: '' }
function currentOwner() {
  const viewer = session.get()
  return viewer?.profile?.id ? viewer.profile.id + ':' + (viewer.token || '') : null
}
function statusCodes(type) {
  const excluded = typeSpecificStatuses[type] || []
  return ['', ...Object.keys(booking.labels).filter(status => !excluded.includes(status))]
}
function filterState({ type = '', status = '', refundStatus = '' } = {}) {
  const codes = statusCodes(type)
  const statusIndex = Math.max(0, codes.indexOf(status))
  return {
    type, status: codes[statusIndex], statusIndex, refundStatus,
    refundIndex: ['', ...Object.keys(booking.refundLabels)].indexOf(refundStatus),
    statusOptions: codes.map(code => booking.statusLabel(type, code) || '全部状态')
  }
}
Page({
  data: { loggedIn: false, loading: false, items: [], page: 1, hasMore: false, ...emptySearch, ...filterState(), refundOptions: ['全部售后', ...Object.values(booking.refundLabels)], error: '', requestId: '', actingOrderNo: '', actingAction: '' },
  onLoad(options = {}) {
    this._alive = true
    this._sequence = 0
    this._owner = currentOwner()
    if (this._owner && Object.prototype.hasOwnProperty.call(queues, options.queue)) {
      this.setData(filterState(queues[options.queue]))
    }
  },
  onShow() {
    this._visible = true
    const refreshThrough = this._openedOrder && this._owner === currentOwner() ? this.data.page : 1
    this._openedOrder = null
    return this.load(true, refreshThrough)
  },
  onHide() {
    this._visible = false
    ++this._sequence
    if (this._openedOrder && this._owner === currentOwner()) this.setData({ loading: false })
    else this.setData({ items: [], page: 1, hasMore: false, loading: false })
  },
  onUnload() { this._alive = false; ++this._sequence },
  onPullDownRefresh() { this.load(true).finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading && !this.data.error && !this.data.actingOrderNo) return this.load(false) },
  showSignedOut() {
    this._owner = null
    this.setData({ ...emptySearch, loggedIn: false, loading: false, items: [], page: 1, hasMore: false, error: '', requestId: '' })
  },
  login() { if (loginFlow.open('/pages/orders/index')) return this.load(true) },
  async load(reset = true, refreshThrough = 1) {
    if (!this._alive || !this._visible) return
    const current = ++this._sequence, owner = currentOwner()
    if (!owner) { this.showSignedOut(); return }
    if (owner !== this._owner) {
      this._owner = owner
      reset = true
      refreshThrough = 1
      this.setData({ ...emptySearch, items: [], page: 1, hasMore: false })
    }
    let page = reset ? 1 : this.data.page + 1
    const lastPage = reset ? refreshThrough : page
    const { type, status, refundStatus, keyword } = this.data
    const isVisibleRequest = () => this._alive && this._visible && current === this._sequence
    const isCurrent = () => isVisibleRequest() && owner === currentOwner()
    this.setData({ loggedIn: true, loading: true, error: '', requestId: '' })
    try {
      const items = reset ? [] : [...this.data.items]
      let total
      for (;;) {
        const data = await api.request(`/me/orders?page=${page}&size=10&type=${type}&status=${status}`
          + (refundStatus ? '&refundStatus=' + refundStatus : '')
          + (keyword ? '&keyword=' + encodeURIComponent(keyword) : ''))
        if (!isCurrent()) return
        items.push(...data.items.map(booking.order))
        total = data.total
        if (page === lastPage || items.length >= total || !data.items.length) break
        ++page
      }
      this.setData({ items, page, hasMore: items.length < total })
      return items
    } catch (error) {
      if (isCurrent()) this.setData({ error: error.message, requestId: error.requestId || '' })
    } finally {
      if (isVisibleRequest()) {
        const viewer = currentOwner()
        if (!viewer) this.showSignedOut()
        else if (owner !== viewer) this.setData({ ...emptySearch, items: [], page: 1, hasMore: false, loading: false })
        else this.setData({ loading: false })
      }
    }
  },
  keywordInput(event) { this.setData({ searchDraft: event.detail.value, searchError: '' }) },
  search(event) {
    const keyword = (event?.detail?.value ?? this.data.searchDraft).trim()
    if (Array.from(keyword).length > 64 || /[\u0000-\u001f\u007f-\u009f]/.test(keyword)) {
      this.setData({ searchError: '搜索内容最多 64 个字符，不能包含控制字符' })
      return
    }
    return this.applyFilters({ keyword })
  },
  clearKeyword() { return this.applyFilters({ keyword: '' }) },
  filter(event) {
    const index = Number(event.detail.value), options = statusCodes(this.data.type)
    if (!Number.isInteger(index) || index < 0 || index >= options.length || index === this.data.statusIndex) return
    return this.applyFilters({ status: options[index], refundStatus: '' })
  },
  refundChanged(event) {
    const index = Number(event.detail.value), values = ['', ...Object.keys(booking.refundLabels)]
    if (!Number.isInteger(index) || index < 0 || index >= values.length) return
    return this.applyFilters({ status: '', refundStatus: values[index] })
  },
  typeChanged(event) {
    const type = event.currentTarget.dataset.type
    if (!['', 'TICKET', 'HOTEL'].includes(type) || type === this.data.type) return
    return this.applyFilters({ type })
  },
  clearFilters() {
    return this.applyFilters({ type: '', status: '', refundStatus: '', keyword: '' })
  },
  applyFilters({ type = this.data.type, status = this.data.status, refundStatus = this.data.refundStatus, keyword }) {
    if (!this._visible || this._confirming || this.data.actingOrderNo) return
    this.setData({
      ...filterState({ type, status, refundStatus }),
      ...(keyword === undefined ? {} : { keyword, searchDraft: keyword, searchError: '' }),
      items: [], page: 1, hasMore: false
    })
    return this.load(true)
  },
  browseSpots() { wx.switchTab({ url: '/pages/index/index' }) },
  browseHotels() { wx.navigateTo({ url: '/pages/hotel/list' }) },
  open(event) {
    const { number } = event.currentTarget.dataset
    if (this._openedOrder || !this._visible || !this._owner || this._owner !== currentOwner() || !this.data.items.some(row => row.orderNo === number)) return
    this._openedOrder = number
    wx.navigateTo({
      url: '/pages/orders/detail?orderNo=' + number,
      fail: () => { if (this._openedOrder === number) this._openedOrder = null }
    })
  },
  async act(event) {
    if (this.data.actingOrderNo || this._confirming || !this._visible) return
    const { number, action } = event.currentTarget.dataset
    if (!Object.prototype.hasOwnProperty.call(actionPermissions, action)) return
    const row = this.data.items.find(item => item.orderNo === number), owner = currentOwner()
    if (!owner || owner !== this._owner || !row?.allowedActions?.[actionPermissions[action]]) return
    if (action === 'check-in' && row.orderType !== 'HOTEL') return
    const active = () => this._alive && this._visible && owner === currentOwner()
    this._confirming = true
    try {
      if (!await booking.confirm(booking.actionPrompt(row, action)) || !active()) return
      this.setData({ actingOrderNo: number, actingAction: action, error: '', requestId: '' })
      let failure, response
      try {
        response = await api.request(`/me/orders/${number}/${action}`, { method: 'POST', data: action === 'cancel' ? { reason: '用户取消' } : undefined })
      } catch (error) { failure = error }
      if (!active()) return
      const refresh = this.load(true), current = this._sequence
      const isCurrent = () => active() && current === this._sequence
      const items = await refresh
      if (!isCurrent()) return
      // A status change or pagination can move this order off the refreshed page.
      const fromList = items?.find(item => item.orderNo === number)
      const latest = fromList || (failure ? await api.request(`/me/orders/${number}`).catch(() => null) : response)
      if (!isCurrent()) return
      const matchesOrder = latest?.orderNo === number
      if (!items && matchesOrder) {
        const { status, allowedActions, orderType, confirmedAt, checkedInAt, refundedAt, noShowAt, unusedAt, refundStatus } = latest
        const progress = { orderType, status, confirmedAt, checkedInAt, refundedAt, noShowAt, unusedAt, refundStatus }
        const matchesFilter = (!this.data.status || this.data.status === status) && (!this.data.type || this.data.type === orderType)
        const recoveredItems = matchesFilter
          ? this.data.items.map(item => item.orderNo === number
            ? { ...item, ...progress, ...booking.orderProgress(progress), statusText: booking.labels[status] || status, allowedActions }
            : item)
          : this.data.items.filter(item => item.orderNo !== number)
        this.setData({ items: recoveredItems })
      }
      let applied = false
      if (matchesOrder) {
        switch (action) {
          case 'demo-pay': applied = booking.paymentApplied(latest); break
          case 'cancel': applied = latest.status === 'CANCELLED'; break
          case 'check-in': applied = booking.checkInApplied(latest); break
        }
      }
      if (failure && !applied) this.setData({ error: failure.message, requestId: failure.requestId || '' })
    } finally {
      this._confirming = false
      if (this._alive) this.setData({ actingOrderNo: '', actingAction: '' })
      if (this._alive && this._visible && !session.get()) this.showSignedOut()
    }
  },
  retry() { return this.load(true, this.data.page) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

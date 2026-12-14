const api = require('../../utils/api')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const booking = require('../../utils/booking')
const { validDate, validId, nights } = require('../../utils/hotel')
const monitors = {
  expiry: { limit: 16, message: '支付时间已到，请下拉刷新核对最新状态。' },
  refund: { limit: 12, message: '申请仍在审核，可下拉刷新进度。' },
  ticket: { limit: 24, message: '自动核对已暂停，请刷新后重新出示电子票。' }
}
const emptyOrder = { order: null, ticketVisible: false, ticketHint: '', timeline: [], canRebook: false, remaining: '', syncNotice: '', payEnabled: false, refundReason: '', refundReasonError: '' }

function timeline(order) {
  // 本人详情只包含最近一轮退款的时间，不根据批次补造早前的审核记录。
  const events = [
    ['createdAt', '提交预订'], ['confirmedAt', '模拟支付成功'], ['checkedInAt', '确认入住'],
    ['completedAt', order.orderType === 'TICKET' ? '门票已核销' : '住宿已完成'],
    ['noShowAt', '未入住结束'], ['expiredAt', '支付超时'], ['unusedAt', '已过期未使用'],
    ['cancelledAt', '取消订单'], ['refundRequestedAt', order.refundAttempt > 1 ? '重新申请退款' : '申请退款'],
    ['refundRejectedAt', '退款申请被拒绝'], ['refundedAt', '模拟退款成功']
  ]
  return events.filter(([key]) => order[key] && Number.isFinite(Date.parse(order[key])))
    .map(([key, label]) => ({ key, label, time: booking.dateTime(order[key]) }))
    .sort((a, b) => Date.parse(order[a.key]) - Date.parse(order[b.key]))
    .reverse()
}

function rebookTarget(order) {
  if (!order || !['COMPLETED', 'CANCELLED', 'EXPIRED', 'UNUSED', 'NO_SHOW'].includes(order.status)) return ''
  const snapshot = order.productSnapshot || {}
  if (order.orderType === 'TICKET' && validId(snapshot.scenicId)) {
    return validId(order.ticketProductId)
      ? `/pages/booking/index?scenicId=${snapshot.scenicId}&ticketProductId=${order.ticketProductId}`
      : '/pages/spot/detail?id=' + snapshot.scenicId
  }
  if (order.orderType === 'HOTEL' && validId(snapshot.hotelId)) {
    const room = validId(order.roomTypeId) ? order.roomTypeId : snapshot.roomTypeId
    return `/pages/hotel/detail?id=${snapshot.hotelId}&edit=1` + (validId(room) ? '&roomTypeId=' + room : '')
  }
  return ''
}

function ticketReminder(useDate, today) {
  const days = nights(today, useDate)
  if (days === 0) return '今天可用 · 出示此码核销'
  if (days === 1) return '明天可用 · 今天仅供预览'
  return days > 1 ? `距使用日还有 ${days} 天 · 仅供预览` : ''
}

function sameSession(expected, current = session.get()) {
  return Boolean(expected && current && expected.profile.id === current.profile.id && expected.token === current.token)
}

Page({
  data: { ...emptyOrder, loggedIn: false, loading: true, busy: false, busyAction: '', error: '', requestId: '', returnToList: false },
  onLoad(options) {
    this._number = options.orderNo
    this._alive = true
    this._visible = false
    this._sequence = 0
    this._visit = 0
    this.setData({ returnToList: this.hasOriginalList() })
  },
  hasOriginalList() {
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    return !!this._number && previous?.route === 'pages/orders/index' && previous._openedOrder === this._number
  },
  onShow() { this._visible = true; return this.load() },
  onHide() {
    this._visible = false
    this._orderSession = null
    clearInterval(this._timer)
    ++this._visit
    ++this._sequence
    this.setData(emptyOrder)
  },
  onUnload() { this._alive = false; ++this._sequence; clearInterval(this._timer) },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  showSignedOut() {
    clearInterval(this._timer)
    this._orderSession = null
    this.setData({ ...emptyOrder, loggedIn: false, loading: false, error: '', requestId: '' })
  },
  showOrder(order, identity) {
    const refundAvailable = order.allowedActions.requestRefund
    const canKeepDraft = refundAvailable && this.data.order?.allowedActions.requestRefund &&
      sameSession(this._orderSession, identity) && this.data.order.refundAttempt === order.refundAttempt
    this._orderSession = identity
    const draft = refundAvailable && order.refundStatus === 'REJECTED' ? order.refundRequestReason || '' : ''
    this.setData({ order, timeline: timeline(order), canRebook: !!rebookTarget(order),
      ...(canKeepDraft ? {} : { refundReason: draft, refundReasonError: '' }) })
  },
  login() { if (loginFlow.open('/pages/orders/detail?orderNo=' + this._number)) return this.load() },
  async load() {
    if (!this._alive || !this._visible) return
    clearInterval(this._timer)
    const current = ++this._sequence, identity = session.get(), number = this._number
    if (!/^[TH][a-f0-9]{32}$/.test(number || '')) { this.setData({ loggedIn: !!identity, loading: false, error: '订单编号不正确' }); return }
    if (!identity) { this.showSignedOut(); return }
    const isCurrent = () => this._alive && this._visible && current === this._sequence && number === this._number
    const staleSession = this._orderSession && !sameSession(this._orderSession, identity)
    if (staleSession) this._orderSession = null
    this.setData({ ...(staleSession ? emptyOrder : {}), loggedIn: true, loading: true, error: '', requestId: '' })
    try {
      const data = await api.request('/me/orders/' + number)
      if (!isCurrent() || !sameSession(identity)) return
      if (data?.orderNo !== number) throw new Error('订单详情与请求不一致')
      const order = booking.order(data)
      this.showOrder(order, identity)
      this.startMonitoring(order)
      return order
    } catch (error) {
      if (isCurrent() && sameSession(identity)) this.setData({ order: null, error: error.message, requestId: error.requestId || '' })
    } finally {
      if (isCurrent()) {
        const viewer = session.get()
        if (!viewer) this.showSignedOut()
        else if (!sameSession(identity, viewer)) {
          this._orderSession = null
          this.setData({ ...emptyOrder, loading: false })
        } else this.setData({ loading: false })
      }
    }
  },
  startMonitoring(order) {
    clearInterval(this._timer)
    this._nextCheck = 0
    this._checking = false
    this._checks = 0
    this._consecutiveFailures = 0
    const ticket = order.orderType === 'TICKET' && order.status === 'CONFIRMED' && validDate(order.useDate)
    const today = booking.day()
    const past = ticket && order.useDate < today
    this.setData({ remaining: '', syncNotice: past ? '已过使用日，请刷新核对最终状态。' : '',
      payEnabled: false, ticketVisible: Boolean(ticket && !past), ticketHint: ticket ? ticketReminder(order.useDate, today) : '' })
    if (order.status === 'PENDING_PAYMENT') {
      this._timer = setInterval(() => this.tick(), 1000)
      this.tick()
    } else if (order.refundStatus === 'PENDING') {
      this._timer = setInterval(() => this.refreshStatus('refund'), 10000)
    } else if (ticket && !past) {
      // 使用日前允许预览，跨到使用日才发出核对请求。
      const current = this._sequence
      this._timer = setInterval(() => current === this._sequence && this.checkTicket(), 5000)
    }
  },
  checkTicket() {
    const order = this.data.order
    if (!this._visible || !this._alive || !this.data.ticketVisible || this.data.loading || !order) return
    if (!sameSession(this._orderSession)) { this.showSignedOut(); return }
    const today = booking.day()
    const ticketHint = ticketReminder(order.useDate, today)
    if (ticketHint !== this.data.ticketHint) this.setData({ ticketHint })
    if (today < order.useDate) return
    if (today > order.useDate) {
      clearInterval(this._timer)
      this.setData({ ticketVisible: false, syncNotice: '已过使用日，请刷新核对最终状态。' })
    }
    return this.refreshStatus('ticket')
  },
  tick() {
    const order = this.data.order; if (!order) return
    const seconds = Math.max(0, Math.ceil((Date.parse(order.expiresAt) - api.serverNow()) / 1000))
    if (order.status !== 'PENDING_PAYMENT') return
    if (seconds > 0) {
      this.setData({ remaining: `${Math.floor(seconds / 60)}分${seconds % 60}秒`, payEnabled: !!order.allowedActions.demoPay })
      return
    }
    if (!this.data.syncNotice) this.setData({ remaining: '', payEnabled: false, syncNotice: '支付时间已到，正在核对订单状态…' })
    if (api.serverNow() >= this._nextCheck) return this.refreshStatus('expiry')
  },
  async refreshStatus(kind) {
    if (this._checking || this.data.busy || this.data.loading || !this._visible || !this._alive) return
    const current = this._sequence, identity = session.get(), number = this._number
    if (!identity) { this.showSignedOut(); return }
    if (!sameSession(this._orderSession, identity)) { this.showSignedOut(); return }
    this._checking = true
    this._checks++
    this._nextCheck = api.serverNow() + 5000
    const isCurrent = () => this._alive && this._visible && current === this._sequence && number === this._number
    try {
      const data = await api.request('/me/orders/' + number)
      if (!isCurrent()) return
      if (!sameSession(identity)) { this.showSignedOut(); return }
      if (data?.orderNo !== number) throw new Error('订单详情与请求不一致')
      const order = booking.order(data)
      if (this._consecutiveFailures >= 3) this.setData({ error: '', requestId: '' })
      this._consecutiveFailures = 0
      this.showOrder(order, identity)
      const changed = kind === 'ticket' ? order.orderType !== 'TICKET' || order.status !== 'CONFIRMED' || !validDate(order.useDate) || order.useDate < booking.day()
        : kind === 'expiry' ? order.status !== 'PENDING_PAYMENT' : order.refundStatus !== 'PENDING'
      if (changed) this.startMonitoring(order)
    } catch (error) {
      if (!isCurrent()) return
      const viewer = session.get()
      if (!sameSession(identity, viewer)) this.showSignedOut()
      else if (++this._consecutiveFailures >= 3) this.setData({ error: error.message, requestId: error.requestId || '' })
    } finally {
      if (isCurrent()) {
        this._checking = false
        if (this._checks >= monitors[kind].limit && this.data.order) {
          clearInterval(this._timer)
          this.setData({ syncNotice: monitors[kind].message, ticketVisible: false, ticketHint: '' })
        }
      }
    }
  },
  async pay() {
    if (this.data.loading || this.data.busy || this._confirming || !this.data.payEnabled) return
    await this.confirmAndAct('demo-pay', booking.actionPrompt(this.data.order, 'demo-pay'), null)
  },
  async cancel() {
    if (this.data.loading || this.data.busy || this._confirming || this.data.syncNotice || !this.data.order?.allowedActions.cancel) return
    await this.confirmAndAct('cancel', booking.actionPrompt(this.data.order, 'cancel'), { reason: '用户取消' })
  },
  async checkIn() {
    if (!this._alive || !this._visible || this.data.loading || this.data.busy || this._confirming) return
    const order = this.data.order
    if (!sameSession(this._orderSession) || order?.orderType !== 'HOTEL' || !order.allowedActions?.checkIn) return
    await this.confirmAndAct('check-in', booking.actionPrompt(order, 'check-in'))
  },
  refundReasonChanged(event) {
    if (this.data.loading || this.data.busy || !this.data.order?.allowedActions.requestRefund || !sameSession(this._orderSession)) return
    this.setData({ refundReason: event.detail.value, refundReasonError: '' })
  },
  requestRefund() {
    if (!this._alive || !this._visible || this.data.loading || this.data.busy || this._confirming) return
    const order = this.data.order
    if (!sameSession(this._orderSession) || !order?.allowedActions?.requestRefund) return
    const attempt = order.refundAttempt ?? (order.refundStatus === 'NOT_REQUESTED' ? 0 : -1)
    if (!Number.isSafeInteger(attempt) || attempt < 0) {
      this.setData({ refundReasonError: '请刷新订单后重新提交退款申请' })
      return
    }
    const reason = this.data.refundReason.replace(/[\r\n\t]+/g, ' ').trim()
    if (!reason || reason.length > 255 || /[\x00-\x1f\x7f-\x9f]/.test(reason)) {
      this.setData({ refundReasonError: '请填写1至255个有效字符的退款原因' })
      return
    }
    this.setData({ refundReasonError: '' })
    return this.act('request-refund', { reason, attempt })
  },
  async confirmAndAct(action, prompt, data) {
    const identity = this._orderSession, visit = this._visit
    if (!sameSession(identity)) return
    this._confirming = true
    try {
      if (await booking.confirm(prompt) && this._alive && this._visible && visit === this._visit && sameSession(identity)) await this.act(action, data)
    } finally { this._confirming = false }
  },
  async act(action, data) {
    const identity = this._orderSession, number = this._number, visit = this._visit
    if (!sameSession(identity)) return
    const visible = () => this._alive && this._visible && number === this._number && visit === this._visit
    const isCurrent = () => visible() && sameSession(identity)
    this.setData({ busy: true, busyAction: action, error: '', requestId: '' })
    try {
      let failure, response
      try {
        response = await api.request(`/me/orders/${number}/${action}`, { method: 'POST', data: data || undefined })
      } catch (error) {
        failure = error
      }
      if (!visible()) return
      if (!session.get()) { this.showSignedOut(); return }
      if (!isCurrent()) return
      const refresh = this.load(), current = this._sequence
      const latest = await refresh
      if (!isCurrent() || current !== this._sequence) return
      let shown = latest
      if (!latest && response?.orderNo === number) {
        shown = booking.order(response)
        this.showOrder(shown, identity)
        this.startMonitoring(shown)
      }
      let applied
      switch (action) {
        case 'demo-pay': applied = booking.paymentApplied(shown); break
        case 'cancel': applied = shown?.status === 'CANCELLED'; break
        case 'check-in': applied = booking.checkInApplied(shown); break
        case 'request-refund':
          applied = shown?.refundAttempt === data.attempt + 1 && shown.refundRequestReason === data.reason &&
            ['PENDING', 'REJECTED', 'REFUNDED'].includes(shown.refundStatus)
          break
      }
      if (failure) {
        if (!applied) {
          this.setData({ error: failure.message, requestId: failure.requestId || '' })
          if (action === 'request-refund' && wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 200 })
          return
        }
      }
      if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 200 })
    } finally { if (this._alive) this.setData({ busy: false, busyAction: '' }) }
  },
  rebook() {
    if (!this._alive || !this._visible || this._navigating || this.data.busy || this.data.loading || !sameSession(this._orderSession)) return
    const url = rebookTarget(this.data.order)
    if (!url) return
    this._navigating = true
    wx.navigateTo({
      url,
      fail: () => { if (this._alive && this._visible) wx.showToast({ title: '暂时无法打开预订页，请稍后重试', icon: 'none' }) },
      complete: () => { this._navigating = false }
    })
  },
  allOrders() {
    if (this.hasOriginalList()) wx.navigateBack({ delta: 1 })
    else wx.navigateTo({ url: '/pages/orders/index' })
  },
  copyOrderNo() {
    if (this.data.order?.orderNo) wx.setClipboardData({ data: this.data.order.orderNo })
  },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

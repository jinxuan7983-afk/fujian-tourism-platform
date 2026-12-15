const api = require('../../utils/api')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const profilePage = require('../../utils/profile-page')

const inbox = require('../../utils/inbox')
const drafts = require('../../utils/note-draft')

const orderQueues = [
  { key: 'pendingPayment', label: '待支付' },
  { key: 'pendingTicket', label: '待使用' },
  { key: 'pendingHotel', label: '待入住' },
  { key: 'pendingRefund', label: '退款中' }
]
const emptyCounts = { orderCounts: null, countsLoading: false, countsError: false }

Page({
  ...profilePage,
  data: { ...profilePage.data, orderQueues, ...emptyCounts, hasUnread: false },
  onShow() {
    this._visible = true
    const current = session.get()
    if (current && current.token === this._ownerToken && current.profile) this.applyProfile(current.profile)
    return this.refreshOverview()
  },
  onHide() {
    profilePage.onHide.call(this)
    this.clearOrderCounts()
  },
  onPullDownRefresh() {
    return this.refreshOverview().finally(() => wx.stopPullDownRefresh())
  },
  reset(fields) {
    this.clearOrderCounts()
    profilePage.reset.call(this, fields)
  },
  clearOrderCounts() {
    this._countsSerial = (this._countsSerial || 0) + 1
    this.setData({ ...emptyCounts, hasUnread: false })
  },
  refreshOverview() {
    return Promise.all([this.loadOrderCounts(), this.refresh()])
  },
  async loadOrderCounts() {
    if (!this._alive || !this._visible) return
    const token = this.syncIdentity()
    if (!token || this.data.busy) return
    const serial = this._countsSerial = (this._countsSerial || 0) + 1
    const current = () => this._alive && this._visible && this._countsSerial === serial && this._ownerToken === token
    this.setData({ orderCounts: null, countsLoading: true, countsError: false, hasUnread: false })
    this.checkMessages(token, current)
    try {
      const { counts } = await api.request('/me/orders?page=1&size=1&includeCounts=true')
      if (!current() || session.get()?.token !== token) return
      const orderCounts = {}
      for (const { key } of orderQueues) {
        if (!Number.isSafeInteger(counts?.[key]) || counts[key] < 0) throw new Error('订单统计暂不可用')
        orderCounts[key] = counts[key]
      }
      this.setData({ orderCounts })
    } catch (_) {
      if (current() && session.get()?.token === token) this.setData({ countsError: true })
    } finally {
      if (current()) {
        this.setData({ countsLoading: false })
        if (!this.data.busy && session.get()?.token !== token) this.syncIdentity()
      }
    }
  },
  async checkMessages(token, current) {
    const owner = session.get()?.profile?.id
    if (!owner) return
    try {
      const data = await api.request('/me/messages?page=1&size=10')
      if (!current() || session.get()?.token !== token) return
      const read = inbox.readIds(wx, getApp().globalData, owner)
      this.setData({ hasUnread: data.items.some(item => !read.has(item.id)) })
    } catch (_) { /* 提醒不可用时不阻塞资料及订单统计 */ }
  },
  messages() { if (!this.data.busy) this.openPrivatePage('/pages/me/messages') },
  openOrderQueue(event) {
    const key = event.currentTarget.dataset.queue
    if (this.data.busy || !this._visible || !orderQueues.some(queue => queue.key === key)) return
    const token = this._ownerToken
    if (!token || token !== this.syncIdentity()) return this.refreshOverview()
    wx.navigateTo({ url: '/pages/orders/index?queue=' + key })
  },
  login() {
    if (!this.data.busy) loginFlow.open('/pages/me/index')
  },
  browseSpots() { wx.switchTab({ url: '/pages/index/index' }) },
  editProfile() {
    if (!this.data.busy) this.openPrivatePage('/pages/me/edit')
  },
  async logout() {
    if (this.data.busy) return
    const action = this.beginAction()
    if (!action) return
    const owner = session.get()?.profile?.id
    try {
      await api.request('/auth/logout', { method: 'POST' })
      const now = session.get()
      const owned = !now || now.token === action.token
      session.clear(action.token)
      if (owned && owner) drafts.clearOwner(wx, getApp().globalData, String(owner))
      if (owned) getApp().globalData.logoutVersion = (getApp().globalData.logoutVersion || 0) + 1
      if (this.currentAction(action) && !session.get()) {
        this._ownerToken = null
        this.reset()
        if (this._visible) wx.showToast({ title: '已退出', icon: 'success' })
      }
    } catch (error) {
      this.actionFailure(action, error)
    } finally {
      this.finishAction(action)
    }
  },
  openPrivatePage(target) {
    if (loginFlow.open(target)) wx.navigateTo({ url: target })
  },
  orders() { this.openPrivatePage('/pages/orders/index') },
  notes() { this.openPrivatePage('/pages/community/mine') },
  comments() { this.openPrivatePage('/pages/community/comments') },
  favorites() { this.openPrivatePage('/pages/community/favorites') },
  writeNote() { this.openPrivatePage('/pages/community/edit') }
})

const api = require('../../utils/api')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const inbox = require('../../utils/inbox')

const blank = { items: [], loading: false, more: false, error: '', next: 1, loggedIn: false, unread: false }
Page({
  data: { ...blank },
  onShow() {
    this._active = true
    return this.reload()
  },
  onHide() {
    this._active = false
    this._owner = null
    this._request = null
    this.setData(blank)
  },
  onUnload() { this._active = false; this._owner = null; this._request = null },
  onPullDownRefresh() { return this.reload().finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.more && !this.data.error) this.load() },
  login() { if (loginFlow.open('/pages/me/messages')) this.reload() },
  reload() {
    this._request = null
    this._owner = session.get()
    this.setData({ ...blank, loggedIn: !!this._owner })
    return this.load()
  },
  current() {
    return this._active && this._owner && session.get()?.token === this._owner.token
  },
  async load() {
    if (this._request || !this._active || !this._owner) return
    if (!this.current()) return this.reload()
    const page = this.data.next
    const request = this._request = {}
    this.setData({ loading: true, error: '' })
    try {
      const data = await api.request('/me/messages?page=' + page + '&size=15')
      if (request !== this._request || !this.current()) return
      if (!Array.isArray(data?.items) || data.page !== page || !Number.isSafeInteger(data.total)) throw Error()
      const read = inbox.readIds(wx, getApp().globalData, this._owner.profile.id)
      const items = this.data.items.slice()
      const seen = new Set(items.map(item => item.id))
      for (const row of data.items) {
        const item = inbox.message(row, read)
        if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item) }
      }
      this.setData({ items, unread: items.some(item => item.unread), next: page + 1,
        more: data.items.length > 0 && page * 15 < data.total })
    } catch (_) {
      if (request === this._request && this.current()) this.setData({ error: '消息加载失败，请稍后重试。' })
    } finally {
      if (this._request === request) {
        this._request = null
        if (this.current()) this.setData({ loading: false })
        else if (this._active) this.reload()
      }
    }
  },
  mark(ids) {
    if (!inbox.mark(wx, getApp().globalData, this._owner.profile.id, ids)) {
      wx.showToast({ title: '无法保存已读状态', icon: 'none' })
      return
    }
    const selected = new Set(ids)
    const items = this.data.items.map(item => selected.has(item.id) ? { ...item, unread: false } : item)
    this.setData({ items, unread: items.some(item => item.unread) })
  },
  markLoaded() {
    if (!this.current()) return this.reload()
    this.mark(this.data.items.filter(item => item.unread).map(item => item.id))
  },
  open(event) {
    if (!this.current()) return this.reload()
    const item = this.data.items.find(row => row.id === event.currentTarget.dataset.id)
    if (!item) return
    if (item.unread) this.mark([item.id])
    wx.navigateTo({ url: item.url, fail: () => wx.showToast({ title: '暂时无法打开，请重试', icon: 'none' }) })
  }
})

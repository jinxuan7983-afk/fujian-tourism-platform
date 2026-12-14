const api = require('../../utils/api')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const profilePage = require('../../utils/profile-page')

Page({
  ...profilePage,
  onShow() {
    const current = session.get()
    if (current && current.token === this._ownerToken && current.profile) this.applyProfile(current.profile)
    profilePage.onShow.call(this)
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
    try {
      await api.request('/auth/logout', { method: 'POST' })
      const now = session.get()
      const owned = !now || now.token === action.token
      session.clear(action.token)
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

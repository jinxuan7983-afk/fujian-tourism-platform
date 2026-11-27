const api = require('../../utils/api')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
Page({
  data: { loggedIn: false, profile: null, nickname: '', avatarLocal: '', busy: false, loading: false, error: '', requestId: '' },
  onLoad() { this._alive = true; this._visible = false; this._refreshSerial = 0; this._actionSerial = 0; this._ownerToken = session.get()?.token || null },
  onShow() { this._visible = true; this.refresh() },
  onHide() { this._visible = false; ++this._refreshSerial; this.setData({ loading: false }) },
  onUnload() { this._alive = false; this._visible = false; ++this._refreshSerial; ++this._actionSerial },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()) },
  syncIdentity() {
    const token = session.get()?.token || null
    if (token !== this._ownerToken) {
      this._ownerToken = token; ++this._refreshSerial; ++this._actionSerial
      this._refreshAfterAction = false; this.reset(); this.setData({ busy: false })
    }
    return token
  },
  async refresh() {
    if (!this._alive || !this._visible) return
    const token = this.syncIdentity()
    if (this.data.busy) { this._refreshAfterAction = true; return }
    const serial = ++this._refreshSerial
    this._refreshAfterAction = false
    if (!token) { this.reset(); return }
    const current = () => this._alive && this._visible && serial === this._refreshSerial && this._ownerToken === token
    this.setData({ loading: true, loggedIn: true, error: '', requestId: '' })
    try {
      const profile = await api.request('/me')
      if (!current() || session.get()?.token !== token) return
      session.updateProfile(profile, token)
      const data = { profile: Object.assign({}, profile, { avatarUrl: api.media(profile.avatarUrl) }) }
      if (!this._dirty) data.nickname = profile.nickname
      this.setData(data)
    } catch (error) { const now = session.get(); if (current() && (!now || now.token === token)) this.failure(error) }
    finally { if (current()) this.setData({ loading: false }) }
  },
  reset() { this._dirty = false; this._avatarId = null; this.setData({ loggedIn: false, profile: null, nickname: '', avatarLocal: '', loading: false, error: '', requestId: '' }) },
  failure(error) {
    if (!session.get()) { this._ownerToken = null; this.reset() }
    this.setData({ error: error.message, requestId: error.requestId || '' })
  },
  beginAction() {
    const token = this.syncIdentity()
    if (!this._alive || !token || this.data.busy) return null
    const action = { token, serial: ++this._actionSerial }
    ++this._refreshSerial; this.setData({ busy: true, loading: false, error: '', requestId: '' })
    return action
  },
  currentAction(action) { return this._alive && action.serial === this._actionSerial && this._ownerToken === action.token },
  ownsAction(action) { return this.currentAction(action) && session.get()?.token === action.token },
  actionFailure(action, error) { const now = session.get(); if (this.currentAction(action) && (!now || now.token === action.token)) this.failure(error) },
  finishAction(action) {
    if (!this._alive || action.serial !== this._actionSerial) return
    this.setData({ busy: false })
    if (this._visible && this._refreshAfterAction) { this._refreshAfterAction = false; this.refresh() }
  },
  async login() {
    if (this.data.busy) return
    loginFlow.open('/pages/me/index')
  },
  browseSpots() { wx.switchTab({ url: '/pages/index/index' }) },
  editProfile() { wx.pageScrollTo({ selector: '#me-profile-editor', duration: 220 }) },
  nicknameInput(event) { this._dirty = true; this.setData({ nickname: event.detail.value }) },
  chooseAvatar(event) {
    if (this.data.busy || !event.detail.avatarUrl) return
    this._dirty = true; this._avatarId = null; this.setData({ avatarLocal: event.detail.avatarUrl })
  },
  async save(event) {
    if (this.data.busy) return
    const nickname = String(event.detail.value.nickname || '').trim()
    if (!nickname || nickname.length > 32) { this.setData({ error: '请填写1至32个字符的昵称', requestId: '' }); return }
    const action = this.beginAction(); if (!action) return
    const avatarLocal = this.data.avatarLocal
    try {
      const body = { nickname }
      if (avatarLocal) {
        if (!this._avatarId) { const uploaded = await api.upload(avatarLocal, 'AVATAR'); if (!this.ownsAction(action)) return; this._avatarId = uploaded.id }
        body.avatarAssetId = this._avatarId
      }
      if (!this.ownsAction(action)) return
      const profile = await api.request('/me', { method: 'PATCH', data: body })
      if (!this.ownsAction(action)) return
      session.updateProfile(profile, action.token); this._dirty = false; this._avatarId = null
      this.setData({ avatarLocal: '' })
      if (this._visible) { this.setData({ profile: Object.assign({}, profile, { avatarUrl: api.media(profile.avatarUrl) }), nickname: profile.nickname, avatarLocal: '' }); wx.showToast({ title: '资料已保存', icon: 'success' }) }
    } catch (error) { this.actionFailure(action, error) }
    finally { this.finishAction(action) }
  },
  async logout() {
    if (this.data.busy) return
    const action = this.beginAction(); if (!action) return
    try {
      await api.request('/auth/logout', { method: 'POST' })
      const now = session.get(), owned = !now || now.token === action.token
      session.clear(action.token)
      if (owned) getApp().globalData.logoutVersion = (getApp().globalData.logoutVersion || 0) + 1
      if (this.currentAction(action) && !session.get()) { this._ownerToken = null; this.reset(); if (this._visible) wx.showToast({ title: '已退出', icon: 'success' }) }
    } catch (error) { this.actionFailure(action, error) }
    finally { this.finishAction(action) }
  },
  avatarError() { if (this.data.profile) this.setData({ 'profile.avatarUrl': '' }) },
  openPrivatePage(target) {
    if (loginFlow.open(target)) wx.navigateTo({ url: target })
  },
  orders() { this.openPrivatePage('/pages/orders/index') },
  notes() { this.openPrivatePage('/pages/community/mine') },
  comments() { this.openPrivatePage('/pages/community/comments') },
  favorites() { this.openPrivatePage('/pages/community/favorites') },
  writeNote() { this.openPrivatePage('/pages/community/edit') },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

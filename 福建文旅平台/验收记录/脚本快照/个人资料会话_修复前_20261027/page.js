const api = require('../../utils/api')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
Page({
  data: { loggedIn: false, profile: null, nickname: '', avatarLocal: '', busy: false, loading: false, error: '', requestId: '' },
  onShow() { this.refresh() },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()) },
  async refresh() {
    if (this.data.busy) return
    if (!session.get()) { this.reset(); return }
    this.setData({ loading: true, loggedIn: true, error: '', requestId: '' })
    try {
      const profile = await api.request('/me')
      session.updateProfile(profile)
      const data = { profile: Object.assign({}, profile, { avatarUrl: api.media(profile.avatarUrl) }) }
      if (!this._dirty) data.nickname = profile.nickname
      this.setData(data)
    } catch (error) { this.failure(error) }
    finally { this.setData({ loading: false }) }
  },
  reset() { this._dirty = false; this._avatarId = null; this.setData({ loggedIn: false, profile: null, nickname: '', avatarLocal: '', error: '', requestId: '' }) },
  failure(error) {
    if (!session.get()) this.reset()
    this.setData({ error: error.message, requestId: error.requestId || '' })
  },
  async login() {
    if (this.data.busy) return
    loginFlow.open('/pages/me/index')
  },
  nicknameInput(event) { this._dirty = true; this.setData({ nickname: event.detail.value }) },
  chooseAvatar(event) {
    if (this.data.busy || !event.detail.avatarUrl) return
    this._dirty = true; this._avatarId = null; this.setData({ avatarLocal: event.detail.avatarUrl })
  },
  async save(event) {
    if (this.data.busy) return
    const nickname = String(event.detail.value.nickname || '').trim()
    if (!nickname || nickname.length > 32) { this.setData({ error: '请填写1至32个字符的昵称', requestId: '' }); return }
    this.setData({ busy: true, error: '', requestId: '' })
    try {
      const body = { nickname }
      if (this.data.avatarLocal) {
        if (!this._avatarId) this._avatarId = (await api.upload(this.data.avatarLocal, 'AVATAR')).id
        body.avatarAssetId = this._avatarId
      }
      const profile = await api.request('/me', { method: 'PATCH', data: body })
      session.updateProfile(profile); this._dirty = false; this._avatarId = null
      this.setData({ profile: Object.assign({}, profile, { avatarUrl: api.media(profile.avatarUrl) }), nickname: profile.nickname, avatarLocal: '' })
      wx.showToast({ title: '资料已保存', icon: 'success' })
    } catch (error) { this.failure(error) }
    finally { this.setData({ busy: false }) }
  },
  async logout() {
    if (this.data.busy) return
    this.setData({ busy: true, error: '', requestId: '' })
    try { await api.request('/auth/logout', { method: 'POST' }); session.clear(); getApp().globalData.logoutVersion = (getApp().globalData.logoutVersion || 0) + 1; this.reset(); wx.showToast({ title: '已退出', icon: 'success' }) }
    catch (error) { this.failure(error) }
    finally { this.setData({ busy: false }) }
  },
  avatarError() { if (this.data.profile) this.setData({ 'profile.avatarUrl': '' }) },
  orders() { wx.navigateTo({ url: '/pages/orders/index' }) },
  notes() { wx.navigateTo({ url: '/pages/community/mine' }) },
  comments() { wx.navigateTo({ url: '/pages/community/comments' }) },
  favorites() { wx.navigateTo({ url: '/pages/community/favorites' }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

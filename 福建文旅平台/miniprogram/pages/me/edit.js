const api = require('../../utils/api')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const profilePage = require('../../utils/profile-page')

const draft = { nickname: '', avatarLocal: '', avatarPreviewFailed: false }
const overview = '/pages/me/index'

Page({
  ...profilePage,
  data: { ...profilePage.data, ...draft },
  applyProfile(profile) {
    profilePage.applyProfile.call(this, profile, this._dirty ? {} : { nickname: profile.nickname })
  },
  reset() {
    this._dirty = false
    this._avatarId = null
    profilePage.reset.call(this, draft)
  },
  login() {
    if (!this.data.busy && loginFlow.open('/pages/me/edit')) this.refresh()
  },
  back() {
    if (this.data.busy) return
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    const showOverview = () => wx.switchTab({ url: overview })
    if (previous?.route === overview.slice(1)) wx.navigateBack({ delta: 1, fail: showOverview })
    else showOverview()
  },
  nicknameInput(event) {
    if (this.data.busy) return
    this._dirty = true
    this.setData({ nickname: event.detail.value })
  },
  chooseAvatar(event) {
    if (this.data.busy || !event.detail.avatarUrl) return
    this._dirty = true
    this._avatarId = null
    this.setData({ avatarLocal: event.detail.avatarUrl, avatarPreviewFailed: false })
  },
  avatarPreviewError() {
    if (this.data.avatarLocal) this.setData({ avatarPreviewFailed: true })
    else this.avatarError()
  },
  async save(event) {
    if (!this._visible || this.data.busy) return
    const owner = this._ownerToken
    if (!owner || this.syncIdentity() !== owner) { this.refresh(); return }
    const nickname = String(event.detail.value.nickname || '').trim()
    if (!nickname || nickname.length > 32) {
      this.setData({ error: '请填写1至32个字符的昵称', requestId: '' })
      return
    }
    if (!this.data.avatarLocal && nickname === this.data.profile?.nickname) {
      this.setData({ error: '', requestId: '' })
      wx.showToast({ title: '资料没有修改', icon: 'none' })
      return
    }
    const action = this.beginAction()
    if (!action) return
    const avatarLocal = this.data.avatarLocal
    try {
      const body = { nickname }
      if (avatarLocal) {
        if (!this._avatarId) {
          const uploaded = await api.upload(avatarLocal, 'AVATAR')
          if (!this.ownsAction(action)) return
          this._avatarId = uploaded.id
        }
        body.avatarAssetId = this._avatarId
      }
      if (!this.ownsAction(action)) return
      const profile = await api.request('/me', { method: 'PATCH', data: body })
      if (!this.ownsAction(action)) return
      session.updateProfile(profile, action.token)
      this._dirty = false
      this._avatarId = null
      this.setData({ avatarLocal: '', avatarPreviewFailed: false })
      if (this._visible) this.applyProfile(profile)
    } catch (error) {
      this.actionFailure(action, error)
      return
    } finally {
      this.finishAction(action)
    }
    if (this._visible && this.ownsAction(action)) {
      wx.showToast({ title: '资料已保存', icon: 'success' })
      this.back()
    }
  }
})

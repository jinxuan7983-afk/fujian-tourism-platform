const api = require('./api')
const session = require('./session')

module.exports = {
  data: { loggedIn: false, profile: null, busy: false, loading: false, error: '', requestId: '' },
  onLoad() {
    this._alive = true
    this._visible = false
    this._refreshSerial = 0
    this._actionSerial = 0
    this._ownerToken = session.get()?.token || null
  },
  onShow() { this._visible = true; this.refresh() },
  onHide() { this._visible = false; ++this._refreshSerial; this.setData({ loading: false }) },
  onUnload() { this._alive = false; this._visible = false; ++this._refreshSerial; ++this._actionSerial },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()) },
  syncIdentity() {
    const token = session.get()?.token || null
    if (token !== this._ownerToken) {
      this._ownerToken = token
      ++this._refreshSerial
      ++this._actionSerial
      this._refreshAfterAction = false
      this.reset()
      this.setData({ busy: false })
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
      this.applyProfile(profile)
    } catch (error) {
      const now = session.get()
      if (current() && (!now || now.token === token)) this.failure(error)
    } finally {
      if (current()) this.setData({ loading: false })
    }
  },
  applyProfile(profile, fields) {
    this.setData({ profile: { ...profile, avatarUrl: api.media(profile.avatarUrl) }, ...fields })
  },
  reset(fields) {
    this.setData({ loggedIn: false, profile: null, loading: false, error: '', requestId: '', ...fields })
  },
  failure(error) {
    if (!session.get()) { this._ownerToken = null; this.reset() }
    this.setData({ error: error.message, requestId: error.requestId || '' })
  },
  beginAction() {
    const token = this.syncIdentity()
    if (!this._alive || !token || this.data.busy) return null
    const action = { token, serial: ++this._actionSerial }
    ++this._refreshSerial
    this.setData({ busy: true, loading: false, error: '', requestId: '' })
    return action
  },
  currentAction(action) {
    return this._alive && action.serial === this._actionSerial && this._ownerToken === action.token
  },
  ownsAction(action) { return this.currentAction(action) && session.get()?.token === action.token },
  actionFailure(action, error) {
    const now = session.get()
    if (this.currentAction(action) && (!now || now.token === action.token)) this.failure(error)
  },
  finishAction(action) {
    if (!this._alive || action.serial !== this._actionSerial) return
    this.setData({ busy: false })
    if (this._visible && this._refreshAfterAction) this.refresh()
  },
  avatarError() { if (this.data.profile) this.setData({ 'profile.avatarUrl': '' }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
}

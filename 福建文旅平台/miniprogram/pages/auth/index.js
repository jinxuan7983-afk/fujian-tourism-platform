const api = require('../../utils/api')
const flow = require('../../utils/login-flow')
const purpose = require('../../utils/login-purpose')
Page({
  data: { busy: false, error: '', requestId: '', loginPurpose: purpose.forTarget() },
  onLoad(options = {}) {
    this._target = flow.safeReturn(options.returnTo); this._gone = false
    this.setData({ loginPurpose: purpose.forTarget(this._target) })
  },
  onUnload() { this._gone = true },
  async login() {
    if (this.data.busy) return
    this.setData({ busy: true, error: '', requestId: '' })
    try {
      await api.login(() => !this._gone)
      if (!this._gone) flow.finish(this._target)
    } catch (error) {
      if (!this._gone) this.setData({ error: error.message || '暂时无法登录，请检查网络后重试', requestId: error.requestId || '' })
    }
    finally { if (!this._gone) this.setData({ busy: false }) }
  },
  cancel() { if (!this.data.busy) flow.cancel() },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

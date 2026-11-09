const api = require('../../utils/api')
const flow = require('../../utils/login-flow')
Page({
  data: { busy: false, error: '', requestId: '' },
  onLoad(options) { this._target = flow.safeReturn(options.returnTo); this._gone = false },
  onUnload() { this._gone = true },
  async login() {
    if (this.data.busy) return
    this.setData({ busy: true, error: '', requestId: '' })
    try {
      await api.login(() => !this._gone)
      if (!this._gone) flow.finish(this._target)
    } catch (error) { if (!this._gone) this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { if (!this._gone) this.setData({ busy: false }) }
  },
  cancel() { if (!this.data.busy) flow.cancel() },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

const api = require('../../utils/api')
const session = require('../../utils/session')
const community = require('../../utils/community')
const loginFlow = require('../../utils/login-flow')
const idle = { selecting: false, uploading: false, saving: false, submitting: false, confirming: false, deleting: false }
Page({
  data: {
    id: '', version: 0, status: 'DRAFT', title: '', content: '', scenicId: '', scenicIndex: 0,
    spotNames: ['不关联景点'], spots: [], images: [], loading: true, loadFailed: false, reloadAvailable: false,
    ...idle, error: '', requestId: '', dirty: false, unavailable: false, needsLogin: false,
    published: false, notice: ''
  },
  onLoad(options) {
    this._unloaded = false
    this._epoch = 0
    this._revision = 0
    this._ready = false
    this._id = options.id || ''
    // Keep the original route so re-login can return to this editor even after a new draft acquires an ID.
    this._returnTo = '/pages/community/edit' + (this._id ? '?id=' + this._id : '')
    const value = session.get()
    this._owner = community.identityKey(value)
    this._ownerId = value && value.profile ? String(value.profile.id) : ''
    this._logoutVersion = this.logoutVersion()
    this.setData({ id: this._id })
    if (!value) {
      this.setData({ loading: false, needsLogin: true })
      wx.redirectTo({ url: '/pages/auth/index?returnTo=' + encodeURIComponent(this._returnTo) })
      return
    }
    if (this._id && (!/^[1-9]\d{0,18}$/.test(this._id) || (this._id.length === 19 && this._id > '9223372036854775807'))) {
      this.setData({ loading: false, unavailable: true, error: '游记编号不正确' }); return
    }
    this.bootstrap()
  },
  logoutVersion() { return getApp().globalData.logoutVersion || 0 },
  cancelRedirect() { clearTimeout(this._redirectTimer); this._redirectTimer = null },
  context() { return { epoch: this._epoch, owner: this._owner } },
  sameContext(context) { return !this._unloaded && !this._invalidated && context.epoch === this._epoch && context.owner === this._owner },
  isOwner() { return !this._unloaded && !this._invalidated && !this.data.needsLogin && this._logoutVersion === this.logoutVersion() && !!this._owner && this._owner === community.identityKey(session.get()) },
  syncSession(error) {
    if (this._unloaded || this._invalidated || !this._ownerId) return false
    const current = session.get(), id = current && current.profile ? String(current.profile.id) : ''
    if (this._logoutVersion !== this.logoutVersion() || (current && id !== this._ownerId)) {
      this._invalidated = true; this._epoch++; this._operation = null; this.cancelRedirect()
      this.setData({ ...idle, title: '', content: '', images: [], scenicId: '', scenicIndex: 0, spots: [], spotNames: ['不关联景点'], dirty: false, loading: false, needsLogin: false, unavailable: true, notice: '', requestId: '', error: '登录身份已变化，请从我的游记重新打开' })
      return false
    }
    if (!current) {
      if (!this.data.needsLogin) {
        this._epoch++; this._operation = null; this.cancelRedirect()
        this.setData({ ...idle, loading: false, needsLogin: true, error: error ? error.message : '登录已过期，未提交内容已保留，请重新登录后继续', requestId: error && error.requestId || '' })
      }
      return false
    }
    const owner = community.identityKey(current)
    if (owner !== this._owner || this.data.needsLogin) {
      this._epoch++; this._owner = owner; this._operation = null; this.cancelRedirect()
      this.setData({ ...idle, needsLogin: false, error: '', requestId: '', notice: '登录已恢复，当前内容尚未自动保存或提交' })
      if (!this._ready) this.bootstrap()
    }
    return true
  },
  current(context) { return this.sameContext(context) && this.syncSession() && this.sameContext(context) },
  onShow() { this.syncSession() },
  onUnload() { this._unloaded = true; this._epoch++; this._operation = null; this.cancelRedirect() },
  login() { loginFlow.open(this._returnTo) },
  async bootstrap() {
    const context = this.context()
    this.setData({ loading: true, loadFailed: false, error: '', requestId: '' })
    await this.loadSpots(context)
    if (!this.current(context)) return
    if (this._id) await this.loadNote(context)
    else { this._ready = true; this.setData({ loading: false }) }
  },
  retryLoad() { if (!this._operation && this.syncSession() && !this.data.unavailable) this.bootstrap() },
  async loadSpots(context) {
    try {
      const data = await api.request('/spots?page=1&size=50&sort=NAME')
      if (!this.current(context)) return
      const spots = data.items.map(item => ({ id: String(item.id), name: `${item.name} · ${item.city}` }))
      this.setData({ spots, spotNames: ['不关联景点'].concat(spots.map(item => item.name)) })
    } catch (_) { if (this.current(context)) this.setData({ notice: '景点列表加载失败，可先保存草稿，稍后再关联景点' }) }
  },
  async loadNote(context) {
    try {
      const note = await api.request(`/me/notes/${this._id}`)
      if (!this.current(context)) return
      if (note.status === 'DELETED') {
        this.setData({ loading: false, unavailable: true, error: '这篇游记已删除，不能继续编辑' }); return
      }
      const spotIndex = note.scenicId ? this.data.spots.findIndex(item => item.id === String(note.scenicId)) : -1
      const reason = note.status === 'HIDDEN' ? '游记已下架：' + (note.reviewReason || '请修改内容') + '。保存为草稿后可重新提交审核。' : ''
      const scenicNotice = note.scenicId && spotIndex < 0 ? '原关联景点暂不可展示，已清空，请重新选择' : ''
      this._ready = true
      this.setData({
        id: String(note.id), loading: false, loadFailed: false, reloadAvailable: false, version: note.version, status: note.status, title: note.title, content: note.content,
        scenicId: spotIndex >= 0 ? String(note.scenicId) : '', scenicIndex: spotIndex >= 0 ? spotIndex + 1 : 0,
        images: this.noteImages(note), published: note.status === 'PUBLISHED', dirty: false,
        notice: [reason, scenicNotice, this.data.notice].filter(Boolean).join(' ')
      })
      wx.setNavigationBarTitle({ title: note.status === 'PUBLISHED' ? '编辑已发布游记' : '编辑游记' })
    } catch (error) {
      if (!this.sameContext(context) || !this.syncSession(error) || !this.sameContext(context)) return
      this.setData({ loading: false, loadFailed: true, error: error.message, requestId: error.requestId || '', unavailable: error.code === 'NOT_FOUND' })
    }
  },
  noteImages(note) { return (note.imageAssetIds || []).map((id, index) => ({ id: String(id), url: api.media((note.imageUrls || [])[index]) })) },
  change(patch) {
    if (!this.syncSession() || !this._ready || this.data.unavailable || this.data.deleting || this.data.confirming) return
    if (this._redirectTimer) patch.notice = '内容已更新，新修改尚未保存；已提交的版本仍需审核'
    this.cancelRedirect(); this._revision++
    this.setData({ ...patch, dirty: true })
  },
  titleInput(event) { this.change({ title: event.detail.value }) },
  contentInput(event) { this.change({ content: event.detail.value }) },
  scenicChange(event) {
    const index = Number(event.detail.value)
    if (!Number.isInteger(index) || index < 0 || index > this.data.spots.length) return
    const spot = index > 0 ? this.data.spots[index - 1] : null
    this.change({ scenicIndex: index, scenicId: spot ? spot.id : '' })
  },
  begin(kind) {
    if (!this.syncSession() || !this._ready || this.data.unavailable || this._operation || this.data.loading || this.data.loadFailed) return null
    this.cancelRedirect()
    const operation = { ...this.context(), kind }
    this._operation = operation
    this.setData({ [kind]: true, error: '', requestId: '' })
    return operation
  },
  active(operation) { return this._operation === operation && this.current(operation) },
  finish(operation) { if (this.active(operation)) { this._operation = null; this.setData({ ...idle }) } },
  failed(operation, error) {
    if (this._operation !== operation || !this.sameContext(operation) || !this.syncSession(error) || !this.sameContext(operation)) return
    this.setData({ error: error.message, requestId: error.requestId || '', reloadAvailable: error.code === 'VERSION_CONFLICT' || error.code === 'STATE_CONFLICT' })
  },
  async reloadNote() {
    if (!this._id) return
    const operation = this.begin('confirming'); if (!operation) return
    try {
      const confirmed = await new Promise(resolve => wx.showModal({ title: '重新读取游记', content: '将放弃此页尚未保存的修改，读取服务器的最新版本。', confirmText: '重新读取', success: res => resolve(res.confirm), fail: () => resolve(false) }))
      if (!confirmed || !this.active(operation)) return
      this._ready = false; this._operation = null; this._revision++
      this.setData({ ...idle })
      await this.bootstrap()
    } finally { this.finish(operation) }
  },
  async chooseImages() {
    const remain = 9 - this.data.images.length
    if (remain <= 0) { if (this.isOwner()) wx.showToast({ title: '最多上传9张图片', icon: 'none' }); return }
    const operation = this.begin('selecting'); if (!operation) return
    try {
      const picked = await new Promise(resolve => wx.chooseMedia({ count: remain, mediaType: ['image'], sizeType: ['compressed'], success: resolve, fail: () => resolve(null) }))
      if (!this.active(operation) || !picked || !picked.tempFiles || !picked.tempFiles.length) return
      this.setData({ selecting: false, uploading: true })
      for (const file of picked.tempFiles.slice(0, remain)) {
        if (file.size > 5 * 1024 * 1024) { wx.showToast({ title: '单张图片不能超过5MB', icon: 'none' }); continue }
        const asset = await api.upload(file.tempFilePath, 'NOTE_IMAGE')
        if (!this.active(operation)) return
        this.change({ images: this.data.images.concat({ id: String(asset.id), url: api.media(asset.previewUrl) }) })
      }
    } catch (error) { this.failed(operation, error) }
    finally { this.finish(operation) }
  },
  removeImage(event) {
    if (this.data.selecting || this.data.uploading) return
    const index = Number(event.currentTarget.dataset.index)
    if (!Number.isInteger(index) || index < 0 || index >= this.data.images.length) return
    const images = this.data.images.slice(); images.splice(index, 1)
    this.change({ images })
  },
  previewImage(event) { if (this.isOwner()) wx.previewImage({ current: event.currentTarget.dataset.url, urls: this.data.images.map(item => item.url) }) },
  async saveDraft(operation, silent) {
    const revision = this._revision, title = this.data.title.trim(), content = this.data.content.trim()
    if (title.length > 60) throw new Error('标题最多60个字符')
    if (content.length > 10000) throw new Error('正文最多10000个字符，请精简后再保存')
    const body = { title, content, scenicId: this.data.scenicId || '', imageAssetIds: this.data.images.map(item => item.id) }
    if (this._id) body.version = this.data.version
    const note = await api.request(`/me/notes${this._id ? '/' + this._id : ''}`, { method: this._id ? 'PUT' : 'POST', data: body })
    if (!this.active(operation)) return null
    this._id = String(note.id)
    const dirty = this._revision !== revision
    this.setData({ id: this._id, version: note.version, status: note.status, dirty, published: false, reloadAvailable: false,
      ...(dirty ? {} : { title: note.title, content: note.content, images: this.noteImages(note) }),
      notice: dirty ? '发送时的草稿已保存，后续修改尚未保存，请核对后再次保存' : '' })
    if (!silent) wx.showToast({ title: dirty ? '已保存发送时的草稿' : '草稿已保存', icon: dirty ? 'none' : 'success' })
    return note
  },
  async save() {
    const operation = this.begin('saving'); if (!operation) return
    try { await this.saveDraft(operation, false) }
    catch (error) { this.failed(operation, error) }
    finally { this.finish(operation) }
  },
  async submit() {
    const operation = this.begin('submitting'); if (!operation) return
    try {
      let note = { version: this.data.version }
      if (!this._id || this.data.dirty || !['DRAFT', 'REJECTED'].includes(this.data.status)) note = await this.saveDraft(operation, true)
      if (!this.active(operation) || !note) return
      if (this.data.dirty) { this.setData({ notice: '保存期间内容有新修改，请核对并保存后再提交审核' }); return }
      const revision = this._revision
      const submitted = await api.request(`/me/notes/${this._id}/submit`, { method: 'POST', data: { version: note.version } })
      if (!this.active(operation)) return
      const dirty = revision !== this._revision
      this.setData({ version: submitted.version, status: submitted.status, dirty, published: false,
        notice: dirty ? '发送时的版本已提交审核，后来修改仍在此页，请保存后重新提交' : '已提交，等待审核' })
      wx.showToast({ title: dirty ? '已提交旧稿，新修改已保留' : '已提交，等待审核', icon: 'none', duration: 2200 })
      if (!dirty) this.redirectAfter(operation, revision, 600)
    } catch (error) { this.failed(operation, error) }
    finally { this.finish(operation) }
  },
  redirectAfter(context, revision, delay) {
    this.cancelRedirect()
    this._redirectTimer = setTimeout(() => {
      this._redirectTimer = null
      if (this.current(context) && this._revision === revision && !this.data.dirty) wx.redirectTo({ url: '/pages/community/mine' })
    }, delay)
  },
  async remove() {
    if (!this._id) return
    const operation = this.begin('confirming'); if (!operation) return
    try {
      const confirmed = await new Promise(resolve => wx.showModal({ title: '删除游记', content: '删除后不能恢复，也不能重新提交。', confirmText: '确认删除', confirmColor: '#a33a3a', success: res => resolve(res.confirm), fail: () => resolve(false) }))
      if (!confirmed || !this.active(operation)) return
      this.setData({ confirming: false, deleting: true })
      await api.request(`/me/notes/${this._id}?version=${this.data.version}`, { method: 'DELETE' })
      if (!this.active(operation)) return
      this.setData({ unavailable: true, dirty: false, title: '', content: '', images: [], notice: '', error: '游记已删除' })
      wx.showToast({ title: '已删除', icon: 'success' })
      this.redirectAfter(operation, this._revision, 500)
    } catch (error) { this.failed(operation, error) }
    finally { this.finish(operation) }
  },
  back() { if (getCurrentPages().length > 1) wx.navigateBack({ delta: 1 }); else wx.switchTab({ url: '/pages/community/list' }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() { return { title: '山海闽行 · 旅途分享', path: '/pages/community/list' } }
})

const api = require('../../utils/api')
const session = require('../../utils/session')
const community = require('../../utils/community')
Page({
  data: {
    id: '', version: 0, status: 'DRAFT', title: '', content: '', scenicId: '', scenicIndex: 0,
    spotNames: ['不关联景点'], spots: [], images: [], loading: true, uploading: false, saving: false,
    submitting: false, deleting: false, error: '', requestId: '', dirty: false, unavailable: false,
    published: false, notice: ''
  },
  onLoad(options) {
    this._unloaded = false
    this._owner = community.identityKey(session.get())
    this._id = options.id || ''
    if (!session.get()) {
      const target = '/pages/community/edit' + (this._id ? '?id=' + this._id : '')
      wx.redirectTo({ url: '/pages/auth/index?returnTo=' + encodeURIComponent(target) })
      return
    }
    if (this._id && !/^[1-9]\d{0,18}$/.test(this._id)) { this.setData({ loading: false, unavailable: true, error: '游记编号不正确' }); return }
    this.bootstrap()
  },
  isOwner() { return !this._unloaded && !!this._owner && this._owner === community.identityKey(session.get()) },
  onShow() {
    if (this._owner && !this.isOwner()) {
      this._unloaded = true
      this.setData({ title: '', content: '', images: [], scenicId: '', spots: [], spotNames: ['不关联景点'], loading: false, unavailable: true, error: '登录身份已变化，请从我的游记重新打开' })
    }
  },
  onUnload() { this._unloaded = true; clearTimeout(this._redirectTimer) },
  async bootstrap() {
    await this.loadSpots()
    if (!this.isOwner()) return
    if (this._id) await this.loadNote()
    else this.setData({ loading: false })
  },
  async loadSpots() {
    try {
      const data = await api.request('/spots?page=1&size=50&sort=NAME')
      if (!this.isOwner()) return
      const spots = data.items.map(item => ({ id: item.id, name: `${item.name} · ${item.city}` }))
      this.setData({ spots, spotNames: ['不关联景点'].concat(spots.map(item => item.name)) })
    } catch (error) { this.setData({ notice: '景点列表加载失败，可先保存草稿，稍后再关联景点' }) }
  },
  async loadNote() {
    this.setData({ loading: true, error: '', requestId: '' })
    try {
      const note = await api.request(`/me/notes/${this._id}`)
      if (!this.isOwner()) return
      if (note.status === 'HIDDEN' || note.status === 'DELETED') {
        this.setData({ loading: false, unavailable: true, error: '这篇游记已被下架或删除，不能继续编辑' }); return
      }
      const images = (note.imageAssetIds || []).map((id, index) => ({ id, url: api.media((note.imageUrls || [])[index]) }))
      const spotIndex = note.scenicId ? this.data.spots.findIndex(item => item.id === String(note.scenicId)) : -1
      this.setData({
        loading: false, version: note.version, status: note.status, title: note.title, content: note.content,
        scenicId: spotIndex >= 0 ? String(note.scenicId) : '', scenicIndex: spotIndex >= 0 ? spotIndex + 1 : 0,
        images, published: note.status === 'PUBLISHED', dirty: false,
        notice: note.scenicId && spotIndex < 0 ? '原关联景点暂不可展示，已清空，请重新选择' : ''
      })
      wx.setNavigationBarTitle({ title: note.status === 'PUBLISHED' ? '编辑已发布游记' : '编辑游记' })
    } catch (error) {
      this.setData({ loading: false, error: error.message, requestId: error.requestId || '', unavailable: error.code === 'NOT_FOUND' })
    }
  },
  titleInput(event) { this.setData({ title: event.detail.value, dirty: true }) },
  contentInput(event) { this.setData({ content: event.detail.value, dirty: true }) },
  scenicChange(event) {
    const index = Number(event.detail.value)
    const spot = index > 0 ? this.data.spots[index - 1] : null
    this.setData({ scenicIndex: index, scenicId: spot ? spot.id : '', dirty: true })
  },
  async chooseImages() {
    if (!this.isOwner() || this.data.uploading || this.data.saving || this.data.submitting) return
    const remain = 9 - this.data.images.length
    if (remain <= 0) { wx.showToast({ title: '最多上传9张图片', icon: 'none' }); return }
    const picked = await new Promise(resolve => wx.chooseMedia({
      count: remain, mediaType: ['image'], sizeType: ['compressed'],
      success: resolve, fail: () => resolve(null)
    }))
    if (!this.isOwner() || !picked || !picked.tempFiles || !picked.tempFiles.length) return
    this.setData({ uploading: true, error: '' })
    try {
      for (const file of picked.tempFiles.slice(0, remain)) {
        if (file.size > 5 * 1024 * 1024) { wx.showToast({ title: '单张图片不能超过5MB', icon: 'none' }); continue }
        const asset = await api.upload(file.tempFilePath, 'NOTE_IMAGE')
        if (!this.isOwner()) return
        const images = this.data.images.concat({ id: asset.id, url: api.media(asset.previewUrl) })
        this.setData({ images, dirty: true })
      }
    } catch (error) { this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { this.setData({ uploading: false }) }
  },
  removeImage(event) {
    const images = this.data.images.slice()
    images.splice(Number(event.currentTarget.dataset.index), 1)
    this.setData({ images, dirty: true })
  },
  previewImage(event) { wx.previewImage({ current: event.currentTarget.dataset.url, urls: this.data.images.map(item => item.url) }) },
  async saveDraft(silent) {
    if (!this.isOwner()) throw new Error('登录身份已变化，请重新打开游记')
    const title = this.data.title.trim(), content = this.data.content.trim()
    if (title.length > 60) throw new Error('标题最多60个字符')
    if (content.length > 10000) throw new Error('正文最多10000个字符，请精简后再保存')
    const body = { title, content, scenicId: this.data.scenicId || '', imageAssetIds: this.data.images.map(item => item.id) }
    if (this._id) body.version = this.data.version
    const note = await api.request(`/me/notes${this._id ? '/' + this._id : ''}`, { method: this._id ? 'PUT' : 'POST', data: body })
    if (!this.isOwner()) throw new Error('登录身份已变化，请重新打开游记')
    this._id = String(note.id)
    const images = (note.imageAssetIds || []).map((id, index) => ({ id, url: api.media((note.imageUrls || [])[index]) }))
    this.setData({ id: this._id, version: note.version, status: note.status, images, dirty: false, published: false })
    if (!silent) wx.showToast({ title: '草稿已保存', icon: 'success' })
    return note
  },
  async save() {
    if (this.data.saving || this.data.uploading || this.data.submitting) return
    this.setData({ saving: true, error: '', requestId: '' })
    try { await this.saveDraft() }
    catch (error) { this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { this.setData({ saving: false }) }
  },
  async submit() {
    if (this.data.saving || this.data.uploading || this.data.submitting) return
    this.setData({ submitting: true, error: '', requestId: '' })
    try {
      let note = { version: this.data.version }
      if (!this._id || this.data.dirty) note = await this.saveDraft(true)
      if (!this.isOwner()) return
      await api.request(`/me/notes/${this._id}/submit`, { method: 'POST', data: { version: note.version } })
      if (!this.isOwner()) return
      wx.showToast({ title: '已提交，等待审核', icon: 'none', duration: 2200 })
      this._redirectTimer = setTimeout(() => { if (this.isOwner()) wx.redirectTo({ url: '/pages/community/mine' }) }, 600)
    } catch (error) { this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { this.setData({ submitting: false }) }
  },
  async remove() {
    if (!this.isOwner() || !this._id || this.data.deleting || this.data.saving || this.data.submitting) return
    const confirmed = await new Promise(resolve => wx.showModal({
      title: '删除游记', content: '删除后不能恢复，也不能重新提交。', confirmText: '确认删除', confirmColor: '#a33a3a', success: res => resolve(res.confirm), fail: () => resolve(false)
    }))
    if (!confirmed || !this.isOwner() || this.data.deleting) return
    this.setData({ deleting: true, error: '' })
    try {
      await api.request(`/me/notes/${this._id}?version=${this.data.version}`, { method: 'DELETE' })
      if (!this.isOwner()) return
      wx.showToast({ title: '已删除', icon: 'success' })
      this._redirectTimer = setTimeout(() => { if (this.isOwner()) wx.redirectTo({ url: '/pages/community/mine' }) }, 500)
    } catch (error) { this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { this.setData({ deleting: false }) }
  },
  back() { if (getCurrentPages().length > 1) wx.navigateBack({ delta: 1 }); else wx.switchTab({ url: '/pages/community/list' }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() { return { title: '山海闽行 · 旅途分享', path: '/pages/community/list' } }
})

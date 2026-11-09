const api = require('../../utils/api')
const community = require('../../utils/community')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const behavior = require('../../utils/behavior')
Page({
  data: {
    note: null, loading: true, error: '', unavailable: false, requestId: '',
    comments: [], commentTotal: 0, commentPage: 1, hasMore: false, commentsLoading: false,
    commentText: '', commentError: '', liking: false, sending: false
  },
  onLoad(options) {
    this._id = options.id
    if (!/^[1-9]\d{0,18}$/.test(this._id || '')) { this.setData({ loading: false, unavailable: true, error: '游记编号不正确' }); return }
    this.load()
  },
  onShow() {
    const viewer = community.identityKey(session.get())
    if (this._viewer !== viewer) this.setData({ commentText: '', commentError: '' })
    this._viewer = viewer
    if (this._loaded) this.refresh()
  },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    this.setData({ loading: true, error: '', requestId: '', unavailable: false })
    try {
      const note = community.note(await api.request(`/notes/${this._id}`))
      this.setData({ note: Object.assign(note, { publishedText: community.dateText(note.publishedAt) }), loading: false })
      this._loaded = true
      behavior.recordPage(this, 'NOTE', this._id)
      wx.setNavigationBarTitle({ title: note.title.slice(0, 16) || '游记详情' })
      await this.loadComments(true)
    } catch (error) {
      this.setData({ note: null, loading: false, error: error.message, requestId: error.requestId || '', unavailable: error.code === 'NOT_FOUND' })
    }
  },
  async refresh() {
    if (!/^[1-9]\d{0,18}$/.test(this._id || '')) return
    try {
      const note = community.note(await api.request(`/notes/${this._id}`))
      this.setData({ note: Object.assign(note, { publishedText: community.dateText(note.publishedAt) }), error: '', unavailable: false, commentError: '' })
      behavior.recordPage(this, 'NOTE', this._id)
      await this.loadComments(true)
    } catch (error) {
      if (error.code === 'NOT_FOUND') { this._commentsSerial = (this._commentsSerial || 0) + 1; this.setData({ note: null, comments: [], hasMore: false, commentsLoading: false, unavailable: true }) }
      this.setData({ error: error.message, requestId: error.requestId || '' })
    }
  },
  async loadComments(reset) {
    if ((this.data.commentsLoading && !reset) || !this.data.note) return
    const serial = (this._commentsSerial || 0) + 1; this._commentsSerial = serial
    const page = reset ? 1 : this.data.commentPage + 1
    this.setData({ commentsLoading: true })
    try {
      const data = await api.request(`/notes/${this._id}/comments?page=${page}&size=10`)
      if (serial !== this._commentsSerial || !this.data.note) return
      const items = (reset ? [] : this.data.comments).concat(data.items.map(item => Object.assign({}, item, { avatarUrl: api.media(item.avatarUrl), createdText: community.dateText(item.createdAt) })))
      this.setData({ comments: items, commentTotal: data.total, commentPage: page, hasMore: page * 10 < data.total })
    } catch (error) { if (serial === this._commentsSerial) this.setData({ commentError: error.message }) }
    finally { if (serial === this._commentsSerial) this.setData({ commentsLoading: false }) }
  },
  moreComments() { if (this.data.hasMore && !this.data.commentsLoading) this.loadComments(false) },
  async toggleLike() {
    if (this.data.liking || !this.data.note) return
    if (!session.get()) { loginFlow.open('/pages/community/detail?id=' + this._id); return }
    const viewer = community.identityKey(session.get())
    this.setData({ liking: true, commentError: '' })
    try {
      const state = await api.request(`/notes/${this._id}/like`, { method: 'PUT', data: { liked: !this.data.note.liked } })
      if (viewer !== community.identityKey(session.get()) || !this.data.note) return
      this.setData({ 'note.liked': state.liked, 'note.likeCount': state.likeCount })
    } catch (error) { this.setData({ commentError: error.message }) }
    finally { this.setData({ liking: false }) }
  },
  commentInput(event) { this.setData({ commentText: event.detail.value }) },
  async submitComment() {
    if (this.data.sending) return
    if (!session.get()) { loginFlow.open('/pages/community/detail?id=' + this._id); return }
    const viewer = community.identityKey(session.get())
    const content = this.data.commentText.trim()
    if (!content) { this.setData({ commentError: '请先写下评论内容' }); return }
    if (content.length > 500) { this.setData({ commentError: '评论最多500个字符' }); return }
    this.setData({ sending: true, commentError: '' })
    try {
      await api.request(`/notes/${this._id}/comments`, { method: 'POST', data: { content } })
      if (viewer !== community.identityKey(session.get())) return
      this.setData({ commentText: '' })
      wx.showToast({ title: '已提交，审核通过后公开', icon: 'none', duration: 2600 })
    } catch (error) { this.setData({ commentError: error.message }) }
    finally { this.setData({ sending: false }) }
  },
  preview(event) { wx.previewImage({ current: event.currentTarget.dataset.url, urls: this.data.note.imageUrls }) },
  openScenic() { if (this.data.note.scenicId) wx.navigateTo({ url: '/pages/spot/detail?id=' + this.data.note.scenicId }) },
  retry() { this.load() },
  backList() { wx.switchTab({ url: '/pages/community/list' }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() { return { title: this.data.note ? `${this.data.note.title} · 山海闽行` : '山海闽行', path: `/pages/community/detail?id=${this._id}` } }
})

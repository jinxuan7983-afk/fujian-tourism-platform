const api = require('../../utils/api')
const community = require('../../utils/community')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const behavior = require('../../utils/behavior')
const receipts = require('../../utils/community-receipt')
Page({
  data: {
    note: null, scenicName: '', scenicUnavailable: false, loading: true, error: '', unavailable: false, requestId: '',
    comments: [], commentTotal: 0, commentPage: 1, hasMore: false, commentsLoading: false, commentsRetryPage: 0, commentsError: '',
    commentLoggedIn: false, commentFocused: false, commentText: '', commentError: '', liking: false, sending: false,
    commentChecking: false, commentReceiptError: '', commentNotice: ''
  },
  onLoad(options) {
    this._unloaded = false; this._visible = true
    this._viewer = community.identityKey(session.get())
    this.setData({ commentLoggedIn: !!this._viewer })
    this._id = options.id
    if (!/^[1-9]\d{0,18}$/.test(this._id || '')) { this.setData({ loading: false, unavailable: true, error: '游记编号不正确' }); return }
    this.load()
    this.recoverComment()
  },
  onShow() {
    this._visible = true
    const changed = this.syncViewer()
    if (this._confirmedComment) {
      this.acknowledgeComment(this._confirmedComment.intent, this._confirmedComment.status)
      this._confirmedComment = null
    } else if (changed || this._reloadOnShow) this.recoverComment()
    const resumeComment = this._commentLoginPending && this.data.commentLoggedIn
    this._commentLoginPending = false
    if (this._loaded || this._reloadOnShow || changed) { this._reloadOnShow = false; this.refresh() }
    if (resumeComment && this.data.note) {
      const viewer = this._viewer
      this.setData({ commentFocused: true }, () => {
        if (this.active() && this.sameViewer(viewer) && this.data.note) {
          wx.pageScrollTo({ selector: '#note-comment-editor', duration: 240 })
        }
      })
    }
  },
  onHide() { this._visible = false; this._reloadOnShow = true; this._pullSerial = (this._pullSerial || 0) + 1; this.invalidateReads(); this.setData({ loading: false, commentsLoading: false, commentFocused: false }) },
  onUnload() { this._unloaded = true; this._visible = false; this._pullSerial = (this._pullSerial || 0) + 1; this.invalidateReads(); this._likeSerial = (this._likeSerial || 0) + 1; this._sendSerial = (this._sendSerial || 0) + 1 },
  active() { return !this._unloaded && this._visible !== false },
  invalidateReads() { this._noteSerial = (this._noteSerial || 0) + 1; this._commentsSerial = (this._commentsSerial || 0) + 1 },
  syncViewer() {
    const viewer = community.identityKey(session.get())
    if (this._viewer === undefined) { this._viewer = viewer; this.setData({ commentLoggedIn: !!viewer }); return false }
    if (viewer === this._viewer) return false
    this._viewer = viewer; this.invalidateReads()
    this._likeSerial = (this._likeSerial || 0) + 1; this._sendSerial = (this._sendSerial || 0) + 1
    this._commentRecoverySerial = (this._commentRecoverySerial || 0) + 1
    this._commentReceipt = null
    this._confirmedComment = null
    this.setData({ commentLoggedIn: !!viewer, commentFocused: false, commentText: '', commentError: '', liking: false, sending: false, loading: false, commentsLoading: false, commentsRetryPage: 0, commentsError: '',
      commentChecking: false, commentReceiptError: '', commentNotice: '' })
    if (this.data.note) this.setData({ 'note.liked': false })
    return true
  },
  sameViewer(viewer, allowCleared) { const now = community.identityKey(session.get()); return now === viewer || (!!allowCleared && !now && this._viewer === viewer) },
  currentRead(serial, viewer, allowCleared) { return this.active() && serial === this._noteSerial && this.sameViewer(viewer, allowCleared) },
  currentAction(kind, serial, viewer, allowCleared) { return !this._unloaded && this[kind] === serial && this.sameViewer(viewer, allowCleared) },
  actionError(kind, serial, viewer, error) {
    if (!this.active() || !this.currentAction(kind, serial, viewer, true)) return
    this.syncViewer(); this.setData({ commentError: error.message })
  },
  onPullDownRefresh() { const serial = (this._pullSerial || 0) + 1; this._pullSerial = serial; return this.refresh().finally(() => { if (this.active() && serial === this._pullSerial) wx.stopPullDownRefresh() }) },
  load() { return this.readNote(true) },
  refresh() { return this.readNote(false) },
  async readNote(showLoading) {
    if (!this.active() || !/^[1-9]\d{0,18}$/.test(this._id || '')) return
    this.syncViewer(); const viewer = community.identityKey(session.get())
    this.invalidateReads(); const serial = this._noteSerial, likeRevision = this._likeRevision || 0
    this.setData({ loading: !!showLoading || !this.data.note, commentsLoading: false, error: '', requestId: '' })
    try {
      const note = community.note(await api.request(`/notes/${this._id}`))
      if (!this.currentRead(serial, viewer)) {
        if (this.active() && serial === this._noteSerial && !this.sameViewer(viewer)) { this.syncViewer(); return this.refresh() }
        return
      }
      if (likeRevision !== (this._likeRevision || 0) && this.data.note) { note.liked = this.data.note.liked; note.likeCount = this.data.note.likeCount }
      const sameScenic = note.scenicId && note.scenicId === this.data.note?.scenicId
      this.setData({
        note: Object.assign(note, { publishedText: community.dateText(note.publishedAt) }),
        scenicName: sameScenic ? this.data.scenicName : '',
        scenicUnavailable: !!sameScenic && this.data.scenicUnavailable,
        loading: false, unavailable: false, commentError: ''
      })
      this._loaded = true
      behavior.recordPage(this, 'NOTE', this._id)
      wx.setNavigationBarTitle({ title: note.title.slice(0, 16) || '游记详情' })
      if (note.scenicId) this.loadScenicName(note.scenicId, serial, viewer)
      await this.loadComments(true)
    } catch (error) {
      if (!this.currentRead(serial, viewer, true)) return
      this.syncViewer()
      if (showLoading || error.code === 'NOT_FOUND') {
        this._commentsSerial = (this._commentsSerial || 0) + 1
        this._likeSerial = (this._likeSerial || 0) + 1; this._sendSerial = (this._sendSerial || 0) + 1
        this.setData({ note: null, scenicName: '', scenicUnavailable: false, comments: [], commentTotal: 0, commentPage: 1, hasMore: false, commentsLoading: false, commentsRetryPage: 0, commentsError: '', liking: false, sending: false, unavailable: error.code === 'NOT_FOUND' })
      }
      this.setData({ loading: false, error: error.message, requestId: error.requestId || '' })
    }
  },
  async loadScenicName(id, serial, viewer) {
    const current = () => this.currentRead(serial, viewer) && this.data.note?.scenicId === id
    try {
      const scenic = await api.request('/spots/' + id, { auth: false })
      if (current()) this.setData({ scenicName: scenic?.name || '', scenicUnavailable: false })
    } catch (error) {
      if (current() && error.code === 'NOT_FOUND') this.setData({ scenicName: '', scenicUnavailable: true })
    }
  },
  async loadComments(reset) {
    if (!this.active() || (this.data.commentsLoading && !reset) || !this.data.note) return
    const serial = (this._commentsSerial || 0) + 1; this._commentsSerial = serial
    const viewer = community.identityKey(session.get()), noteSerial = this._noteSerial
    const current = allowCleared => this.active() && serial === this._commentsSerial && noteSerial === this._noteSerial && this.sameViewer(viewer, allowCleared) && !!this.data.note
    const page = reset ? 1 : this.data.commentPage + 1
    this.setData({ commentsLoading: true, commentsRetryPage: 0, commentsError: '' })
    try {
      const data = await api.request(`/notes/${this._id}/comments?page=${page}&size=10`)
      if (!current()) {
        if (this.active() && serial === this._commentsSerial && noteSerial === this._noteSerial && !this.sameViewer(viewer)) { this.syncViewer(); return this.refresh() }
        return
      }
      const items = reset ? [] : this.data.comments.slice()
      const loadedIds = new Set(items.map(item => item.id))
      for (const item of data.items) {
        if (loadedIds.has(item.id)) continue
        loadedIds.add(item.id)
        items.push({ ...item, avatarUrl: api.media(item.avatarUrl), createdText: community.dateText(item.createdAt) })
      }
      this.setData({ comments: items, commentTotal: data.total, commentPage: page, hasMore: page * 10 < data.total })
    } catch (error) { if (current(true)) { this.syncViewer(); this.setData({ commentsError: error.message, commentsRetryPage: page, commentsLoading: false }) } }
    finally { if (current()) this.setData({ commentsLoading: false }) }
  },
  moreComments() { if (this.data.hasMore && !this.data.commentsLoading && !this.data.commentsRetryPage) return this.loadComments(false) },
  retryComments() { if (!this.data.commentsLoading) return this.loadComments(this.data.commentsRetryPage <= 1) },
  jumpToComments() { if (this.active() && this.data.note) wx.pageScrollTo({ selector: '#public-note-comments', duration: 240 }) },
  async toggleLike() {
    if (!this.active()) return
    this.syncViewer()
    if (this.data.liking || !this.data.note) return
    if (!session.get()) { loginFlow.open('/pages/community/detail?id=' + this._id); return }
    const viewer = community.identityKey(session.get())
    const serial = (this._likeSerial || 0) + 1; this._likeSerial = serial
    this.setData({ liking: true, commentError: '' })
    try {
      const state = await api.request(`/notes/${this._id}/like`, { method: 'PUT', data: { liked: !this.data.note.liked } })
      if (!this.active() || !this.currentAction('_likeSerial', serial, viewer) || !this.data.note) return
      this._likeRevision = (this._likeRevision || 0) + 1
      this.setData({ 'note.liked': state.liked, 'note.likeCount': state.likeCount })
    } catch (error) { this.actionError('_likeSerial', serial, viewer, error) }
    finally { if (this.currentAction('_likeSerial', serial, viewer, true)) this.setData({ liking: false }) }
  },
  loginToComment() {
    if (!this.active() || !this.data.note || this._commentLoginPending) return
    this.syncViewer()
    if (!this.data.commentLoggedIn) {
      this._commentLoginPending = true
      loginFlow.open('/pages/community/detail?id=' + this._id, () => {
        this._commentLoginPending = false
        if (this.active()) wx.showToast({ title: '暂时无法打开登录页，请重试', icon: 'none' })
      })
    }
  },
  commentInput(event) {
    const wasLoggedIn = this.data.commentLoggedIn
    if (this.syncViewer()) {
      if (wasLoggedIn && !this.data.commentLoggedIn) wx.showToast({ title: '登录已过期，请重新登录后写评论', icon: 'none' })
      return
    }
    if (this.data.commentLoggedIn) this.setData({ commentText: event.detail.value })
  },
  commentBlur() { if (this.data.commentFocused) this.setData({ commentFocused: false }) },
  commentReceiptAddress(current) { return receipts.slot(getApp().globalData, String(current.profile.id), 'comment:' + this._id) },
  async recoverComment() {
    const account = session.get()
    if (!this.active() || this.data.sending || !account || !/^[1-9]\d{0,18}$/.test(this._id || '')) return
    const viewer = community.identityKey(account), serial = (this._commentRecoverySerial || 0) + 1
    this._commentRecoverySerial = serial
    const current = () => this.active() && serial === this._commentRecoverySerial && this.sameViewer(viewer)
    try {
      const address = this.commentReceiptAddress(account)
      const pending = this._commentReceipt?.address === address ? this._commentReceipt : null
      const key = pending?.key || receipts.read(wx, address)
      if (!key) { this.setData({ commentChecking: false, commentReceiptError: '' }); return }
      this._commentReceipt = { address, key }
      this.setData({ commentChecking: true, commentReceiptError: '' })
      const result = await receipts.lookup(api, '/me/comments', key)
      if (current() && result) this.acknowledgeComment(this._commentReceipt, result.status)
    } catch (error) {
      if (current()) this.setData({ commentReceiptError: '未能核对上次评论，请重试' })
    } finally {
      if (this.active() && serial === this._commentRecoverySerial) {
        this.syncViewer()
        this.setData({ commentChecking: false })
      }
    }
  },
  acknowledgeComment(intent, status) {
    receipts.clear(wx, intent)
    if (this._commentReceipt?.key === intent.key) this._commentReceipt = null
    this.setData({ commentNotice: status === 'DELETED' ? '上次评论已删除。' : '已找到上次发送的评论，可到“我的评论”查看审核状态。' })
  },
  writeAnotherComment() { if (this.active() && this.data.commentLoggedIn) this.setData({ commentNotice: '' }) },
  async submitComment() {
    if (!this.active()) return
    this.syncViewer()
    if (this.data.sending || this.data.commentChecking || this.data.commentReceiptError || this.data.commentNotice) return
    const account = session.get()
    if (!account) { this.loginToComment(); return }
    const viewer = community.identityKey(account)
    const submitted = this.data.commentText, content = submitted.trim()
    if (!content) { this.setData({ commentError: '请先写下评论内容' }); return }
    if (content.length > 500) { this.setData({ commentError: '评论最多500个字符' }); return }
    const serial = (this._sendSerial || 0) + 1; this._sendSerial = serial
    this.setData({ sending: true, commentError: '', commentNotice: '' })
    let intent
    try {
      const address = this.commentReceiptAddress(account), observed = this._commentReceipt?.address === address ? this._commentReceipt.key : ''
      intent = receipts.claim(wx, address, behavior.uuid, observed)
      this._commentReceipt = intent
      const result = await api.request(`/notes/${this._id}/comments`, { method: 'POST', data: { content }, creationKey: intent.key })
      if (!this.currentAction('_sendSerial', serial, viewer) || !this.data.note) return
      if (this.data.commentText === submitted) this.setData({ commentText: '' })
      if (!this.active()) {
        this._confirmedComment = { intent, status: result?.status }
        return
      }
      if (intent.reused && result?.status && result.status !== 'PENDING') {
        this.acknowledgeComment(intent, result.status)
        return
      }
      receipts.clear(wx, intent)
      if (this._commentReceipt === intent) this._commentReceipt = null
      wx.showToast({ title: '已提交，审核通过后公开', icon: 'none', duration: 2600 })
    } catch (error) {
      if (intent && this.active() && this.currentAction('_sendSerial', serial, viewer, true)) {
        if (error.code === 'IDEMPOTENCY_CONFLICT') {
          try {
            const result = await receipts.lookup(api, '/me/comments', intent.key)
            if (!this.active() || !this.currentAction('_sendSerial', serial, viewer, true)) return
            if (result) { this.acknowledgeComment(intent, result.status); return }
          } catch (lookupError) {
            this.actionError('_sendSerial', serial, viewer, lookupError)
            return
          }
        } else if (!intent.reused && receipts.rejected(error)) {
          receipts.clear(wx, intent)
          if (this._commentReceipt === intent) this._commentReceipt = null
        }
      }
      this.actionError('_sendSerial', serial, viewer, error)
    }
    finally { if (this.currentAction('_sendSerial', serial, viewer, true)) this.setData({ sending: false }) }
  },
  preview(event) { wx.previewImage({ current: event.currentTarget.dataset.url, urls: this.data.note.imageUrls }) },
  openScenic() { if (this.data.note?.scenicId && !this.data.scenicUnavailable) wx.navigateTo({ url: '/pages/spot/detail?id=' + this.data.note.scenicId }) },
  retry() { this.load() },
  backList() { wx.switchTab({ url: '/pages/community/list' }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() { return { title: this.data.note ? `${this.data.note.title} · 山海闽行` : '山海闽行', path: `/pages/community/detail?id=${this._id}` } }
})

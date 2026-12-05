const api = require('../../utils/api')
const session = require('../../utils/session')
const { uuid } = require('../../utils/behavior')
const community = require('../../utils/community')
const receipts = require('../../utils/community-receipt')
const loginFlow = require('../../utils/login-flow')
const idle = { selecting: false, uploading: false, saving: false, submitting: false, confirming: false, deleting: false, settling: false }
Page({
  data: {
    id: '', version: 0, status: 'DRAFT', title: '', content: '', scenicId: '', scenicIndex: 0,
    spotNames: ['不关联景点'], spots: [], spotKeyword: '', spotLoading: false, spotError: '', spotPage: 0, spotTotal: 0, spotLoadedCount: 0, spotHasMore: false, scenicNotice: '', scenicChecking: false,
    images: [], loading: true, loadFailed: false, reloadAvailable: false,
    ...idle, error: '', requestId: '', dirty: false, unavailable: false, needsLogin: false,
    published: false, notice: ''
  },
  onLoad(options) {
    this._unloaded = false
    this._visible = true
    this._epoch = 0
    this._revision = 0
    this._loadSerial = 0
    this._spotSequence = 0
    this._spotMatches = []
    this._spotQuery = ''
    this._selectedSpot = null
    this._scenicSequence = 0
    this._ready = false
    this._id = options.id || ''
    // Keep the original route so re-login can return to this editor even after a new draft acquires an ID.
    this._returnTo = '/pages/community/edit' + (this._id ? '?id=' + this._id : '')
    const value = session.get()
    this._owner = community.identityKey(value)
    this._ownerId = value && value.profile ? String(value.profile.id) : ''
    this._logoutVersion = this.logoutVersion()
    this.paint({ id: this._id })
    if (!value) {
      this.paint({ loading: false, needsLogin: true })
      wx.redirectTo({ url: '/pages/auth/index?returnTo=' + encodeURIComponent(this._returnTo) })
      return
    }
    if (this._id && (!/^[1-9]\d{0,18}$/.test(this._id) || (this._id.length === 19 && this._id > '9223372036854775807'))) {
      this.paint({ loading: false, unavailable: true, error: '游记编号不正确' }); return
    }
    this.bootstrap()
  },
  logoutVersion() { return getApp().globalData.logoutVersion || 0 },
  paint(patch) { this.setData(patch); this.syncLeaveGuard() },
  syncLeaveGuard() {
    const enabled = this._visible !== false && !this._unloaded && !this._invalidated && (this.data.dirty || this.data.settling || this.data.saving || this.data.submitting || this.data.uploading)
    if (enabled && !this._leaveGuardEnabled && typeof wx.enableAlertBeforeUnload === 'function') {
      const attempt = {}; this._leaveGuardAttempt = attempt
      wx.enableAlertBeforeUnload({ message: '内容尚未保存或操作未完成。可继续编辑并保存草稿，或确认放弃本页修改。',
        success: () => { if (this._leaveGuardAttempt === attempt && !this._unloaded) this._leaveGuardReady = true },
        fail: () => { if (this._leaveGuardAttempt === attempt) { this._leaveGuardReady = false; this._leaveGuardEnabled = false } } })
      this._leaveGuardEnabled = true
    } else if (!enabled) this.disableLeaveGuard()
  },
  disableLeaveGuard() {
    if (this._leaveGuardEnabled && typeof wx.disableAlertBeforeUnload === 'function') wx.disableAlertBeforeUnload({})
    this._leaveGuardEnabled = false; this._leaveGuardReady = false; this._leaveGuardAttempt = null
  },
  cancelRedirect() { clearTimeout(this._redirectTimer); this._redirectTimer = null },
  context() { return { epoch: this._epoch, owner: this._owner } },
  sameContext(context) { return !this._unloaded && !this._invalidated && context.epoch === this._epoch && context.owner === this._owner && (context.loadSerial === undefined || context.loadSerial === this._loadSerial) },
  isOwner() { return !this._unloaded && !this._invalidated && !this.data.needsLogin && this._logoutVersion === this.logoutVersion() && !!this._owner && this._owner === community.identityKey(session.get()) },
  syncSession(error) {
    if (this._unloaded || this._invalidated || !this._ownerId) return false
    const current = session.get(), id = current && current.profile ? String(current.profile.id) : ''
    if (this._logoutVersion !== this.logoutVersion() || (current && id !== this._ownerId)) {
      this._invalidated = true; this._draftRequest = null; this._draftReceipt = null; this._epoch++; this._operation = null; this._receipt = null; this.cancelRedirect()
      this._spotSequence++; this._scenicSequence++; this._spotMatches = []; this._spotQuery = ''; this._selectedSpot = null
      this.paint({ ...idle, title: '', content: '', images: [], scenicId: '', scenicIndex: 0, scenicNotice: '', scenicChecking: false, spots: [], spotNames: ['不关联景点'], spotKeyword: '', spotLoading: false, spotError: '', spotPage: 0, spotTotal: 0, spotLoadedCount: 0, spotHasMore: false, dirty: false, loading: false, needsLogin: false, unavailable: true, notice: '', requestId: '', error: '登录身份已变化，请从我的游记重新打开' })
      return false
    }
    if (!current) {
      if (!this.data.needsLogin) {
        this._epoch++; this._operation = null; this.cancelRedirect()
        this.paint({ ...idle, settling: !!this._pendingWrite, loading: false, spotLoading: false, scenicChecking: false, needsLogin: true, error: error ? error.message : '登录已过期，未提交内容已保留，请重新登录后继续', requestId: error && error.requestId || '' })
      }
      return false
    }
    const owner = community.identityKey(current)
    if (owner !== this._owner || this.data.needsLogin) {
      this._epoch++; this._owner = owner; this._operation = null; this.cancelRedirect()
      this.paint({ ...idle, settling: !!this._pendingWrite, needsLogin: false, error: '', requestId: '', notice: this._pendingWrite ? '登录已恢复，正在确认上次操作结果，请稍候' : '登录已恢复，当前内容尚未自动保存或提交' })
      if (!this._ready) this.bootstrap()
    }
    this.applyReceipt()
    return true
  },
  current(context) { return this.sameContext(context) && this.syncSession() && this.sameContext(context) },
  onShow() {
    this._visible = true
    if (this.syncSession() && this._confirmedCreation) {
      receipts.clear(wx, this._confirmedCreation)
      this._confirmedCreation = null
    }
    this.syncLeaveGuard()
  },
  onHide() { this._visible = false; this.disableLeaveGuard() },
  onUnload() { this._unloaded = true; this._epoch++; this._spotSequence++; this._operation = null; this.cancelRedirect(); this.disableLeaveGuard() },
  login() { loginFlow.open(this._returnTo) },
  draftReceiptAddress() { return receipts.slot(getApp().globalData, this._ownerId, 'draft') },
  async bootstrap() {
    const context = { ...this.context(), loadSerial: ++this._loadSerial, revision: this._revision }
    this.paint({ loading: true, loadFailed: false, error: '', requestId: '' })
    await this.loadSpots(context)
    if (!this.current(context)) return
    try {
      if (!this._id) {
        const address = this.draftReceiptAddress(), key = this._draftReceipt?.key || receipts.read(wx, address)
        if (key) {
          this._draftReceipt = { address, key }
          const result = await receipts.lookup(api, '/me/notes', key)
          if (!this.current(context)) return
          if (result?.status === 'DELETED') {
            receipts.clear(wx, { address, key })
            this._draftReceipt = null
            this.paint({ notice: '上次保存的游记已删除，可以新建草稿。' })
          } else if (result) {
            this._id = result.id
            this._recoveringDraft = { address, key }
          }
        }
      }
      if (this._id) {
        const loaded = await this.loadNote(context)
        if (loaded && this._recoveringDraft) {
          receipts.clear(wx, this._recoveringDraft)
          this._recoveringDraft = null
          this._draftReceipt = null
          this.paint({ notice: '已找回上次保存的游记，可以继续编辑。' })
        }
      } else { this._ready = true; this.paint({ loading: false }) }
    } catch (error) {
      if (this.sameContext(context) && this.syncSession(error) && this.sameContext(context)) {
        this.paint({ loading: false, loadFailed: true, error: error.message, requestId: error.requestId || '' })
      }
    }
  },
  retryLoad() { if (this.data.loadFailed && !this.data.loading && !this._operation && this.syncSession() && !this.data.unavailable) this.bootstrap() },
  spotOption(item) { return { id: String(item.id), name: item.name + (item.city ? ` · ${item.city}` : ''), state: 'READY' } },
  scenicMessage(spot) {
    if (spot?.state === 'UNAVAILABLE') return '原关联景点暂不可展示，已保留原关联；提交前请更换景点或选择“不关联景点”。'
    if (spot?.state === 'UNKNOWN') return '暂时无法读取原关联景点，已保留原关联。可重试读取，或更换景点。'
    return ''
  },
  spotOptions(id = this.data.scenicId) {
    const spots = this._spotMatches.slice()
    if (id && !spots.some(spot => spot.id === id) && this._selectedSpot?.id === id) spots.unshift(this._selectedSpot)
    const index = spots.findIndex(spot => spot.id === id)
    return { spots, spotNames: ['不关联景点'].concat(spots.map(spot => spot.name)), scenicIndex: index >= 0 ? index + 1 : 0, scenicNotice: this.scenicMessage(this._selectedSpot) }
  },
  async fetchScenic(id) {
    try { return this.spotOption(await api.request('/spots/' + id)) }
    catch (error) { return { id, name: error.code === 'NOT_FOUND' ? '保留原关联（暂不可展示）' : '保留原关联（名称暂未读取）', state: error.code === 'NOT_FOUND' ? 'UNAVAILABLE' : 'UNKNOWN' } }
  },
  async retryScenic() {
    if (!this.syncSession() || !this._ready || this.data.scenicChecking || !this.data.scenicId) return
    const context = this.context(), id = this.data.scenicId, serial = ++this._scenicSequence
    this.paint({ scenicChecking: true })
    try {
      const spot = await this.fetchScenic(id)
      if (!this.current(context) || serial !== this._scenicSequence || this.data.scenicId !== id) return
      this._selectedSpot = spot; this.paint(this.spotOptions())
    } finally { if (this.sameContext(context) && serial === this._scenicSequence) this.paint({ scenicChecking: false }) }
  },
  spotKeywordInput(event) { if (this.syncSession() && this._ready && !this.data.unavailable && !this.data.confirming && !this.data.deleting) this.paint({ spotKeyword: event.detail.value.slice(0, 50) }) },
  searchSpots() { if (this.syncSession() && this._ready && !this.data.unavailable && !this.data.confirming && !this.data.deleting) return this.loadSpots(this.context()) },
  loadMoreSpots() { if (this.syncSession() && this._ready && !this.data.unavailable && !this.data.confirming && !this.data.deleting && this.data.spotHasMore && !this.data.spotLoading) return this.loadSpots(this.context(), false) },
  async loadSpots(context, reset = true) {
    if (!this.current(context)) return
    const serial = ++this._spotSequence, page = reset ? 1 : this.data.spotPage + 1
    if (reset) { this._spotQuery = this.data.spotKeyword.trim().slice(0, 50); this._spotMatches = []; this.paint({ ...this.spotOptions(), spotPage: 0, spotTotal: 0, spotLoadedCount: 0, spotHasMore: false }) }
    this.paint({ spotLoading: true, spotError: '' })
    try {
      const data = await api.request(`/spots?page=${page}&size=50&sort=NAME&keyword=${encodeURIComponent(this._spotQuery)}`)
      if (!this.current(context) || serial !== this._spotSequence) return
      this._spotMatches = [...new Map(this._spotMatches.concat(data.items.map(item => this.spotOption(item))).map(spot => [spot.id, spot])).values()]
      const selected = this._spotMatches.find(spot => spot.id === this.data.scenicId)
      if (selected) { this._selectedSpot = selected; this._scenicSequence++ }
      this.paint({ ...this.spotOptions(), ...(selected ? { scenicChecking: false } : {}), spotPage: page, spotTotal: data.total, spotLoadedCount: this._spotMatches.length, spotHasMore: data.items.length > 0 && page * 50 < data.total })
    } catch (error) { if (this.current(context) && serial === this._spotSequence) this.paint({ spotError: error.message || '景点列表加载失败，可先保存草稿，稍后重试' }) }
    finally { if (this.sameContext(context) && serial === this._spotSequence) this.paint({ spotLoading: false }) }
  },
  async loadNote(context) {
    try {
      const note = await api.request(`/me/notes/${this._id}`)
      if (!this.current(context)) return
      if (context.revision !== this._revision) { this.paint({ loading: false }); return }
      if (note.status === 'DELETED') {
        this.paint({ loading: false, unavailable: true, error: '这篇游记已删除，不能继续编辑' }); return
      }
      const scenicId = note.scenicId ? String(note.scenicId) : ''
      const selected = scenicId ? this._spotMatches.find(spot => spot.id === scenicId) || await this.fetchScenic(scenicId) : null
      if (!this.current(context) || context.revision !== this._revision) { if (this.sameContext(context)) this.paint({ loading: false }); return }
      this._selectedSpot = selected; this._scenicSequence++
      const reason = note.status === 'HIDDEN' ? '游记已下架：' + (note.reviewReason || '请修改内容') + '。保存为草稿后可重新提交审核。' : ''
      this._ready = true
      this.paint({
        id: String(note.id), loading: false, loadFailed: false, reloadAvailable: false, version: note.version, status: note.status, title: note.title, content: note.content,
        scenicId, ...this.spotOptions(scenicId), scenicChecking: false,
        images: this.noteImages(note), published: note.status === 'PUBLISHED', dirty: false,
        notice: [reason, this.data.notice].filter(Boolean).join(' ')
      })
      wx.setNavigationBarTitle({ title: note.status === 'PUBLISHED' ? '编辑已发布游记' : '编辑游记' })
      return true
    } catch (error) {
      if (!this.sameContext(context) || !this.syncSession(error) || !this.sameContext(context)) return
      this.paint({ loading: false, loadFailed: true, error: error.message, requestId: error.requestId || '', unavailable: error.code === 'NOT_FOUND' })
    }
  },
  noteImages(note) { return (note.imageAssetIds || []).map((id, index) => ({ id: String(id), url: api.media((note.imageUrls || [])[index]) })) },
  change(patch) {
    if (!this.syncSession() || !this._ready || this.data.unavailable || this.data.deleting || this.data.confirming) return
    if (this._redirectTimer) patch.notice = '内容已更新，新修改尚未保存；已提交的版本仍需审核'
    this.cancelRedirect(); this._revision++
    this.paint({ ...patch, dirty: true })
  },
  titleInput(event) { this.change({ title: event.detail.value }) },
  contentInput(event) { this.change({ content: event.detail.value }) },
  scenicChange(event) {
    if (!this.syncSession() || !this._ready || this.data.unavailable || this.data.deleting || this.data.confirming) return
    const index = Number(event.detail.value)
    if (!Number.isInteger(index) || index < 0 || index > this.data.spots.length) return
    const spot = index > 0 ? this.data.spots[index - 1] : null
    if ((spot?.id || '') === this.data.scenicId) return
    this._scenicSequence++
    this._selectedSpot = spot
    this.change({ scenicIndex: index, scenicId: spot ? spot.id : '', scenicNotice: this.scenicMessage(spot), scenicChecking: false })
  },
  begin(kind) {
    if (!this.syncSession() || !this._ready || this.data.unavailable || this._operation || this._pendingWrite || this.data.loading || this.data.loadFailed) return null
    this.cancelRedirect()
    const operation = { ...this.context(), kind }
    this._operation = operation
    this.paint({ [kind]: true, error: '', requestId: '' })
    return operation
  },
  active(operation) { return this._operation === operation && this.current(operation) },
  finish(operation) { if (this.active(operation)) { this._operation = null; this.paint({ ...idle }) } },
  failed(operation, error) {
    if (this._operation !== operation || !this.sameContext(operation) || !this.syncSession(error) || !this.sameContext(operation)) return
    this.paint({ error: error.message, requestId: error.requestId || '', reloadAvailable: error.code === 'VERSION_CONFLICT' || error.code === 'STATE_CONFLICT' })
  },
  recoverable(pending) {
    if (this._unloaded || this._invalidated || pending.ownerId !== this._ownerId || pending.logoutVersion !== this.logoutVersion()) return false
    const current = session.get()
    return !current || current.profile && String(current.profile.id) === pending.ownerId
  },
  applyReceipt() {
    if (!this._receipt || this._pendingWrite || this._operation || this.data.needsLogin || !this.isOwner()) return
    const receipt = this._receipt; this._receipt = null
    this._id = receipt.id
    if (receipt.deleted) {
      this.paint({ id: receipt.id, unavailable: true, dirty: false, title: '', content: '', images: [], notice: '', error: '上次操作已删除这篇游记' })
    } else {
      // Only acknowledge server identity/version; the current local draft always wins.
      this.paint({ id: receipt.id, version: receipt.version, status: receipt.status, published: receipt.status === 'PUBLISHED', dirty: true, reloadAvailable: false,
        notice: '上次操作已完成，当前修改已保留，请核对后再保存或提交' })
    }
  },
  async write(operation, path, options) {
    const pending = { ownerId: this._ownerId, logoutVersion: this._logoutVersion }
    this._pendingWrite = pending
    this.paint({ settling: true })
    try {
      const note = await api.request(path, options)
      if (this.recoverable(pending)) this._receipt = { id: String(note.id), version: note.version, status: note.status, deleted: options.method === 'DELETE' }
      if (this.active(operation)) return note
      if (this.recoverable(pending)) {
        this.syncSession()
      }
      return null
    } finally {
      if (this._pendingWrite === pending) {
        this._pendingWrite = null
        if (this.recoverable(pending)) { this.paint({ settling: false }); if (this._receipt) this.syncSession() }
      }
    }
  },
  async reloadNote() {
    if (!this._id) return
    const operation = this.begin('confirming'); if (!operation) return
    try {
      const confirmed = await new Promise(resolve => wx.showModal({ title: '重新读取游记', content: '将放弃此页尚未保存的修改，读取服务器的最新版本。', confirmText: '重新读取', success: res => resolve(res.confirm), fail: () => resolve(false) }))
      if (!confirmed || !this.active(operation)) return
      this._ready = false; this._operation = null; this._revision++
      this.paint({ ...idle })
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
      this.paint({ selecting: false, uploading: true })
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
    // If the response was lost, settle the original create before saving later edits.
    let pending
    if (!this._id) {
      pending = this._draftRequest ? { ...this._draftRequest, reused: true }
        : { ...receipts.claim(wx, this.draftReceiptAddress(), uuid, this._draftReceipt?.key), body, revision }
      this._draftRequest = pending
      this._draftReceipt = pending
    }
    let note
    try {
      note = await this.write(operation, `/me/notes${this._id ? '/' + this._id : ''}`,
        { method: pending ? 'POST' : 'PUT', data: pending ? pending.body : body, creationKey: pending?.key })
      if (this._draftRequest === pending) this._draftRequest = null
    } catch (error) {
      if (pending && (error.code === 'IDEMPOTENCY_CONFLICT' || pending.reused && error.code === 'NOT_FOUND')) {
        const result = await receipts.lookup(api, '/me/notes', pending.key)
        if (!this.active(operation)) return null
        if (result?.status === 'DELETED') {
          receipts.clear(wx, pending)
          this._draftRequest = null
          this._draftReceipt = null
          this.paint({ notice: '上次草稿已删除，当前内容仍在，点击保存可新建。' })
          return null
        }
        if (result) {
          const previous = await api.request('/me/notes/' + result.id)
          if (!this.active(operation)) return null
          this._id = result.id
          this._draftRequest = null
          this._draftReceipt = null
          receipts.clear(wx, pending)
          this.paint({ id: result.id, version: previous.version, status: previous.status, published: previous.status === 'PUBLISHED', dirty: true,
            notice: '已找到上次保存的游记。当前输入仍保留，请核对后再次保存。' })
          return null
        }
      }
      if (pending && !pending.reused && receipts.rejected(error) && this._draftRequest === pending) {
        receipts.clear(wx, pending)
        this._draftRequest = null
        this._draftReceipt = null
      }
      throw error
    }
    if (!this.active(operation)) return null
    this._id = String(note.id)
    const dirty = this._revision !== (pending ? pending.revision : revision)
    this.paint({ id: this._id, version: note.version, status: note.status, dirty, published: false, reloadAvailable: false,
      ...(dirty ? {} : { title: note.title, content: note.content, images: this.noteImages(note) }),
      notice: dirty ? '发送时的草稿已保存，后续修改尚未保存，请核对后再次保存' : '' })
    this._receipt = null
    if (pending) {
      this._draftReceipt = null
      if (this._visible) receipts.clear(wx, pending)
      else this._confirmedCreation = pending
    }
    if (!silent && this._visible) wx.showToast({ title: dirty ? '已保存发送时的草稿' : '草稿已保存', icon: dirty ? 'none' : 'success' })
    return note
  },
  async save() {
    const operation = this.begin('saving'); if (!operation) return
    try { if (!this.data.published || await this.confirmPublished(operation, 'saving')) await this.saveDraft(operation, false) }
    catch (error) { this.failed(operation, error) }
    finally { this.finish(operation) }
  },
  async submit() {
    const operation = this.begin('submitting'); if (!operation) return
    try {
      if (this.data.published && !await this.confirmPublished(operation, 'submitting')) return
      let note = { version: this.data.version }
      if (!this._id || this.data.dirty || !['DRAFT', 'REJECTED'].includes(this.data.status)) note = await this.saveDraft(operation, true)
      if (!this.active(operation) || !note) return
      if (this.data.dirty) { this.paint({ notice: '保存期间内容有新修改，请核对并保存后再提交审核' }); return }
      const revision = this._revision
      const submitted = await this.write(operation, `/me/notes/${this._id}/submit`, { method: 'POST', data: { version: note.version } })
      if (!this.active(operation)) return
      const dirty = revision !== this._revision
      this.paint({ version: submitted.version, status: submitted.status, dirty, published: false,
        notice: dirty ? '发送时的版本已提交审核，后来修改仍在此页，请保存后重新提交' : '已提交，等待审核' })
      this._receipt = null
      wx.showToast({ title: dirty ? '已提交旧稿，新修改已保留' : '已提交，等待审核', icon: 'none', duration: 2200 })
      if (!dirty) this.redirectAfter(operation, revision, 600)
    } catch (error) { this.failed(operation, error) }
    finally { this.finish(operation) }
  },
  async confirmPublished(operation, kind) {
    if (!this.data.published) return true
    this.paint({ [kind]: false, confirming: true })
    const confirmed = await new Promise(resolve => wx.showModal({ title: '保存后将重新审核', content: '保存会将这篇已发布游记转为草稿，审核期间暂不公开。确认后继续。', confirmText: '确认保存', success: res => resolve(res.confirm), fail: () => resolve(false) }))
    if (!this.active(operation)) return false
    this.paint({ confirming: false, [kind]: true })
    return confirmed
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
      this.paint({ confirming: false, deleting: true })
      await this.write(operation, `/me/notes/${this._id}?version=${this.data.version}`, { method: 'DELETE' })
      if (!this.active(operation)) return
      this.paint({ unavailable: true, dirty: false, title: '', content: '', images: [], notice: '', error: '游记已删除' })
      this._receipt = null
      wx.showToast({ title: '已删除', icon: 'success' })
      this.redirectAfter(operation, this._revision, 500)
    } catch (error) { this.failed(operation, error) }
    finally { this.finish(operation) }
  },
  leave() {
    this.disableLeaveGuard()
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    if (previous?.route === 'pages/community/mine') wx.navigateBack({ delta: 1 })
    else wx.redirectTo({ url: '/pages/community/mine' })
  },
  async back() {
    if (this._operation || this._pendingWrite) { wx.showToast({ title: '操作尚未完成，请稍候', icon: 'none' }); return }
    if (!this.data.dirty || this.data.unavailable) { this.leave(); return }
    const operation = this.begin('confirming'); if (!operation) return
    let choice
    try {
      choice = await new Promise(resolve => wx.showActionSheet({ itemList: ['保存草稿并离开', '放弃修改并离开', '继续编辑'], success: res => resolve(res.tapIndex), fail: () => resolve(2) }))
      if (!this.active(operation)) return
    } finally { this.finish(operation) }
    if (choice === 1) this.leave()
    else if (choice === 0) {
      await this.save()
      if (this.isOwner() && !this.data.dirty && !this.data.error && !this.data.saving) this.leave()
    }
  },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  onShareAppMessage() { return { title: '山海闽行 · 旅途分享', path: '/pages/community/list' } }
})

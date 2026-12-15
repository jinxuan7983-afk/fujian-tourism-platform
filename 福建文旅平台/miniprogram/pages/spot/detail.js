const api = require('../../utils/api')
const behavior = require('../../utils/behavior')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const searchReturn = require('../../utils/spot-search-return')
const { splitPhotoCredit } = require('../../utils/spot-photo-credit')
const links = require('../../utils/spot-links')

const linkGroups = () => [
  { kind: 'hotels', label: '附近酒店', empty: '还没有与该景点关联的酒店' },
  { kind: 'guides', label: '关联攻略', empty: '还没有提及该景点的攻略' },
  { kind: 'notes', label: '推荐游记', empty: '还没有与该景点相关的公开游记' }
].map(group => ({ ...group, status: 'idle', items: [] }))

Page({
  openHotels() { wx.navigateTo({ url: '/pages/hotel/list?scenicId=' + this._id }) },
  showAudio() { if (this.data.spot) wx.pageScrollTo({ selector: '#spot-audio', duration: 250 }) },
  togglePhotoCredit() { this.setData({ photoCreditOpen: !this.data.photoCreditOpen }) },
  copyPhotoCredit(event) {
    const credit = this.data.photoCredit
    const link = event.currentTarget.dataset.link === 'license' ? credit?.licenseUrl : credit?.sourceUrl
    if (link) wx.setClipboardData({
      data: link,
      fail: () => wx.showToast({ title: '复制失败，请再试一次', icon: 'none' })
    })
  },
  showTickets() {
    if (!this.data.spot) return
    wx.pageScrollTo({ selector: '#spot-tickets', duration: 250 })
    if (this.data.ticketStatus === 'error') this.loadTickets()
  },
  data: { lanDebug: false, spot: null, description: '', photoCredit: null, photoCreditOpen: false, loading: true, error: '', unavailable: false, requestId: '', coverFailed: false, tickets: [], ticketStatus: 'loading', ticketError: '', favoriteBusy: false, favoriteStatus: 'ready', favoriteNotice: '', returnLabel: '浏览首页', searchReturnLabel: '' },
  onLoad(options) {
    if (getApp()?.globalData?.deploymentMode === 'lan') {
      this.setData({ lanDebug: true })
      wx.hideShareMenu?.()
    }
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    if (previous?.route === 'pages/index/index') {
      if (options.from === 'results') this._spotSearchReturn = previous.spotSearchFor?.(options.id)
      const returnLabel = options.from === 'results'
        ? (this._spotSearchReturn?.label || (previous.data.searched ? '返回搜索结果' : '返回景点列表'))
        : '返回首页'
      this.setData({ returnLabel })
    } else if (previous?.route === 'pages/map/index') {
      this._spotSearchReturn = previous.spotSearchFor?.(options.id)
      this.setData({ returnLabel: '返回导览', searchReturnLabel: this._spotSearchReturn?.label || '' })
    } else if (previous) {
      this.setData({ returnLabel: '返回上一页' })
    }
    this._id = options.id
    if (!this.data.lanDebug) this._eventId = behavior.uuid()
    this._detailSequence = 0
    this._ticketSequence = 0
    this._favoriteSequence = 0
    this._visible = true
    return this.load()
  },
  onShow() {
    const returning = !this._visible
    this._visible = true
    if (this.data.lanDebug) return
    const token = this.syncFavoriteViewer()
    if (this._favoriteLoginPending && token) this._resumeFavorite = true
    this._favoriteLoginPending = false
    if (returning) return this.refreshFavorite()
  },
  onHide() { this._visible = false; ++this._favoriteSequence },
  onUnload() {
    this.onHide()
    this._linksObserver?.disconnect()
    ++this._detailSequence
    ++this._ticketSequence
    this._favoriteWrite = null
  },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    if (!this._id || !/^\d+$/.test(this._id)) { this.setData({ loading: false, error: '景点编号不正确', unavailable: true }); return }
    const current = ++this._detailSequence
    this._linksObserver?.disconnect()
    ++this._ticketSequence
    ++this._favoriteSequence
    const token = this.data.lanDebug ? null : this.syncFavoriteViewer(), writing = this._favoriteWrite
    this.setData({ loading: true, error: '', requestId: '', unavailable: false, tickets: [], ticketStatus: 'loading', ticketError: '' })
    try {
      const item = api.spot(await api.request(`/spots/${this._id}`))
      if (current !== this._detailSequence) return
      const viewer = this.data.lanDebug ? null : this.syncFavoriteViewer()
      const favoriteFresh = !this.data.lanDebug && viewer === token && !writing && typeof item.favorite === 'boolean'
      item.favorite = favoriteFresh ? Boolean(viewer && item.favorite) : Boolean(this.data.spot?.favorite)
      this.setData({
        spot: item, ...splitPhotoCredit(item.description), loading: false, coverFailed: false,
        linkGroups: this.data.lanDebug ? [] : linkGroups()
      }, () => this.observeLinks(current))
      if (favoriteFresh) this.applyFavorite(item.favorite)
      else if (viewer) this.refreshFavorite()
      wx.setNavigationBarTitle({ title: item.name })
      if (this.data.lanDebug) return
      behavior.recordPage(this, 'SPOT', this._id)
      await this.loadTickets()
    } catch (error) {
      if (current !== this._detailSequence) return
      this.setData({ spot: null, loading: false, error: error.message, unavailable: error.code === 'NOT_FOUND', requestId: error.requestId || '' })
    }
  },
  observeLinks(current) {
    if (this.data.lanDebug || current !== this._detailSequence || !wx.createIntersectionObserver) return
    // 关联内容靠近屏幕时再加载，不阻塞门票、收藏与首屏。
    const observer = wx.createIntersectionObserver(this)
    this._linksObserver = observer
    observer.relativeToViewport({ bottom: 150 }).observe('#spot-links', entry => {
      if (current !== this._detailSequence || !entry.intersectionRatio) return
      observer.disconnect()
      this.onReachBottom()
    })
  },
  onReachBottom() {
    for (const group of this.data.linkGroups || []) {
      if (group.status === 'idle') this.loadLinkGroup(group.kind)
    }
  },
  retryLinks(event) { return this.loadLinkGroup(event.currentTarget.dataset.kind) },
  linkImageError(event) {
    const { kind, id, url } = event.currentTarget.dataset
    const index = this.data.linkGroups.findIndex(group => group.kind === kind)
    if (index < 0) return
    const row = this.data.linkGroups[index].items.findIndex(item => item.id === String(id) && item.coverUrl === url)
    if (row >= 0) this.setData({ [`linkGroups[${index}].items[${row}].coverUrl`]: '' })
  },
  async loadLinkGroup(kind) {
    if (this.data.lanDebug || this.data.loading || !this.data.spot || !this._visible) return
    const index = this.data.linkGroups.findIndex(group => group.kind === kind)
    const group = this.data.linkGroups[index]
    if (!group || !['idle', 'error'].includes(group.status)) return
    const path = links.listPath(kind, this._id)
    if (!path) return
    const current = this._detailSequence
    const key = `linkGroups[${index}]`
    this.setData({ [key + '.status']: 'loading' })
    try {
      const result = await api.request(path, { auth: false })
      if (current !== this._detailSequence) return
      const items = links.cards(kind, result, this.data.spot, api.media)
      this.setData({ [key]: { ...group, status: 'ready', items } })
    } catch {
      if (current === this._detailSequence) this.setData({ [key + '.status']: 'error' })
    }
  },
  openLink(event) {
    if (this.data.lanDebug || this.data.loading || !this.data.spot || !this._visible) return
    const { kind, id } = event.currentTarget.dataset
    const group = this.data.linkGroups.find(item => item.kind === kind)
    const url = links.detailPath(group, String(id))
    if (url) wx.navigateTo({ url, fail: () => wx.showToast({ title: '暂时无法打开，请稍后重试', icon: 'none' }) })
  },
  async loadTickets() {
    if (this.data.loading || !this.data.spot) return
    const current = ++this._ticketSequence
    this.setData({ tickets: [], ticketStatus: 'loading', ticketError: '' })
    try {
      const tickets = await api.request(`/spots/${this._id}/tickets`)
      if (!Array.isArray(tickets)) throw new Error('暂时无法取得门票信息')
      if (current === this._ticketSequence) this.setData({ tickets, ticketStatus: 'ready' })
    } catch (error) {
      if (current === this._ticketSequence) this.setData({ ticketStatus: 'error', ticketError: error.message })
    }
  },
  book(event) { wx.navigateTo({ url: `/pages/booking/index?scenicId=${this._id}&ticketProductId=${event.currentTarget.dataset.id}` }) },
  preview(event) {
    const { spot, coverFailed } = this.data
    if (!spot) return
    const current = event.currentTarget.dataset.url
    const urls = [...new Set([coverFailed ? '' : spot.coverUrl, ...(spot.galleryUrls || [])].filter(Boolean))]
    if (urls.includes(current)) wx.previewImage({ current, urls })
  },
  copyAddress() {
    const data = this.data.spot?.address?.trim()
    if (data) wx.setClipboardData({ data, fail: () => wx.showToast({ title: '复制失败，请重试', icon: 'none' }) })
  },
  openRoute() {
    const globalData = getApp()?.globalData
    if (globalData) {
      globalData.mapTargetId = this._id
      globalData.mapTargetSearchReturn = searchReturn.forSpot(this._spotSearchReturn, this._id)
    }
    wx.switchTab({
      url: '/pages/map/index',
      fail: () => {
        if (globalData?.mapTargetId === this._id) {
          globalData.mapTargetId = ''
          delete globalData.mapTargetSearchReturn
        }
      }
    })
  },
  backToSearch() { searchReturn.open(searchReturn.forSpot(this._spotSearchReturn, this._id)) },
  /** 交互借鉴：给“到这儿去”留一条不依赖路线服务的通道。 */
  openLocation() {
    const spot = this.data.spot
    if (!spot || !wx.openLocation) { wx.showToast({ title: '当前微信版本不支持地图导航', icon: 'none' }); return }
    wx.openLocation({ latitude: Number(spot.latitude), longitude: Number(spot.longitude), name: spot.name, address: spot.address || spot.city, scale: 16 })
  },
  syncFavoriteViewer() {
    const token = session.get()?.token || null
    if (token === this._favoriteToken) return token
    this._favoriteToken = token
    ++this._favoriteSequence
    this._favoriteWrite = null
    this._resumeFavorite = false
    const patch = { favoriteBusy: false, favoriteStatus: token ? 'checking' : 'ready', favoriteNotice: '' }
    if (this.data.spot) patch['spot.favorite'] = false
    this.setData(patch)
    return token
  },
  applyFavorite(favorite) {
    if (favorite) this._resumeFavorite = false
    this.setData({
      'spot.favorite': favorite,
      favoriteStatus: 'ready',
      favoriteNotice: this._resumeFavorite ? '登录成功，点「收藏景点」完成收藏。' : ''
    })
  },
  async refreshFavorite() {
    if (!this._visible || !this.data.spot || this.data.loading) return
    const token = this.syncFavoriteViewer()
    if (!token || this._favoriteWrite) return
    const current = ++this._favoriteSequence
    this.setData({ favoriteStatus: 'checking', favoriteNotice: '' })
    let item
    try { item = await api.request(`/spots/${this._id}`) } catch (_) {}
    if (!this._visible || current !== this._favoriteSequence) return
    if (this.syncFavoriteViewer() !== token) return this.refreshFavorite()
    if (typeof item?.favorite === 'boolean') this.applyFavorite(item.favorite)
    else this.setData({ favoriteStatus: 'error', favoriteNotice: '暂时无法确认收藏状态，请重试。' })
  },
  async toggleFavorite() {
    if (!this._visible || !this.data.spot || this.data.loading) return
    const previous = this._favoriteToken, token = this.syncFavoriteViewer()
    if (!token) {
      if (this._favoriteLoginPending) return
      this._favoriteLoginPending = true
      loginFlow.open('/pages/spot/detail?id=' + this._id, () => {
        this._favoriteLoginPending = false
        if (this._visible) wx.showToast({ title: '暂时无法打开登录页，请重试', icon: 'none' })
      })
      return
    }
    if (previous !== token || this.data.favoriteStatus === 'error') return this.refreshFavorite()
    if (this._favoriteWrite || this.data.favoriteStatus !== 'ready') return
    const favorite = !this.data.spot.favorite
    const write = {}
    this._favoriteWrite = write
    this.setData({ favoriteBusy: true })
    let state, failure
    try {
      state = await api.request(`/me/favorites/${this._id}`, { method: 'PUT', data: { favorite } })
    } catch (error) { failure = error }
    if (this._favoriteWrite !== write) return
    this._favoriteWrite = null
    if (this.syncFavoriteViewer() !== token) return this.refreshFavorite()
    this.setData({ favoriteBusy: false })
    if (this.data.spot && typeof state?.favorite === 'boolean') {
      this._resumeFavorite = false
      this.applyFavorite(state.favorite)
      if (this._visible) wx.showToast({ title: state.favorite ? '已收藏' : '已取消收藏', icon: 'none' })
    } else {
      this.setData({ favoriteStatus: 'error', favoriteNotice: failure?.message || '暂时无法确认收藏状态，请重试。' })
    }
  },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  coverError() { this.setData({ coverFailed: true }) },
  goBack() {
    if (getCurrentPages().length > 1) wx.navigateBack({ delta: 1 })
    else if (this.data.lanDebug) wx.reLaunch({ url: '/pages/index/index' })
    else wx.switchTab({ url: '/pages/index/index' })
  },
  onShareAppMessage() { return { title: this.data.spot ? `${this.data.spot.name} · 山海闽行` : '山海闽行', path: `/pages/spot/detail?id=${this._id}` } }
})

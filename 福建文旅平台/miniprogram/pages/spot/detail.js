const api = require('../../utils/api')
const behavior = require('../../utils/behavior')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
const searchReturn = require('../../utils/spot-search-return')
Page({
  openHotels() { wx.navigateTo({ url: '/pages/hotel/list?scenicId=' + this._id }) },
  showAudio() { if (this.data.spot) wx.pageScrollTo({ selector: '#spot-audio', duration: 250 }) },
  showTickets() {
    if (!this.data.spot) return
    wx.pageScrollTo({ selector: '#spot-tickets', duration: 250 })
    if (this.data.ticketStatus === 'error') this.loadTickets()
  },
  data: { spot: null, loading: true, error: '', unavailable: false, requestId: '', coverFailed: false, tickets: [], ticketStatus: 'loading', ticketError: '', favoriteBusy: false, returnLabel: '浏览首页', searchReturnLabel: '' },
  onLoad(options) {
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
    this._eventId = behavior.uuid()
    this._detailSequence = 0
    this._ticketSequence = 0
    this.load()
  },
  onUnload() { ++this._detailSequence; ++this._ticketSequence },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    if (!this._id || !/^\d+$/.test(this._id)) { this.setData({ loading: false, error: '景点编号不正确', unavailable: true }); return }
    const current = ++this._detailSequence
    ++this._ticketSequence
    this.setData({ loading: true, error: '', requestId: '', unavailable: false, tickets: [], ticketStatus: 'loading', ticketError: '' })
    try {
      const item = api.spot(await api.request(`/spots/${this._id}`))
      if (current !== this._detailSequence) return
      this.setData({ spot: item, loading: false, coverFailed: false })
      wx.setNavigationBarTitle({ title: item.name })
      behavior.recordPage(this, 'SPOT', this._id)
      await this.loadTickets()
    } catch (error) {
      if (current !== this._detailSequence) return
      this.setData({ spot: null, loading: false, error: error.message, unavailable: error.code === 'NOT_FOUND', requestId: error.requestId || '' })
    }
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
  preview(event) { const urls = [this.data.spot.coverUrl].concat(this.data.spot.galleryUrls); wx.previewImage({ current: event.currentTarget.dataset.url, urls }) },
  copyAddress() { wx.setClipboardData({ data: this.data.spot.address }) },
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
  async toggleFavorite() {
    if (!this.data.spot || this.data.favoriteBusy) return
    if (!session.get()) { loginFlow.open('/pages/spot/detail?id=' + this._id); return }
    const favorite = !this.data.spot.favorite
    this.setData({ favoriteBusy: true })
    try {
      const state = await api.request(`/me/favorites/${this._id}`, { method: 'PUT', data: { favorite } })
      this.setData({ 'spot.favorite': state.favorite })
      wx.showToast({ title: state.favorite ? '已收藏' : '已取消收藏', icon: 'none' })
    } catch (error) { wx.showToast({ title: error.message, icon: 'none' }) }
    finally { this.setData({ favoriteBusy: false }) }
  },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  coverError() { this.setData({ coverFailed: true }) },
  goBack() {
    if (getCurrentPages().length > 1) wx.navigateBack({ delta: 1 })
    else wx.switchTab({ url: '/pages/index/index' })
  },
  onShareAppMessage() { return { title: this.data.spot ? `${this.data.spot.name} · 山海闽行` : '山海闽行', path: `/pages/spot/detail?id=${this._id}` } }
})

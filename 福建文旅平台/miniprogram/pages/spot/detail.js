const api = require('../../utils/api')
const behavior = require('../../utils/behavior')
const session = require('../../utils/session')
const loginFlow = require('../../utils/login-flow')
Page({
  openHotels() { wx.navigateTo({ url: '/pages/hotel/list?scenicId=' + this._id }) },
  showAudio() { if (this.data.spot) wx.pageScrollTo({ selector: '#spot-audio', duration: 250 }) },
  showTickets() { if (this.data.spot) wx.pageScrollTo({ selector: '#spot-tickets', duration: 250 }) },
  data: { spot: null, loading: true, error: '', unavailable: false, requestId: '', coverFailed: false, tickets: [], ticketError: '', favoriteBusy: false },
  onLoad(options) { this._id = options.id; this._eventId = behavior.uuid(); this.load() },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()) },
  async load() {
    if (!this._id || !/^\d+$/.test(this._id)) { this.setData({ loading: false, error: '景点编号不正确', unavailable: true }); return }
    this.setData({ loading: true, error: '', requestId: '', unavailable: false })
    try { const item = api.spot(await api.request(`/spots/${this._id}`)); this.setData({ spot: item, coverFailed: false }); wx.setNavigationBarTitle({ title: item.name }); behavior.recordPage(this, 'SPOT', this._id); await this.loadTickets() }
    catch (error) { this.setData({ spot: null, error: error.message, unavailable: error.code === 'NOT_FOUND', requestId: error.requestId || '' }) }
    finally { this.setData({ loading: false }) }
  },
  async loadTickets() { this.setData({ ticketError: '' }); try { const tickets = await api.request(`/spots/${this._id}/tickets`); this.setData({ tickets }) } catch (error) { this.setData({ tickets: [], ticketError: error.message }) } },
  book(event) { wx.navigateTo({ url: `/pages/booking/index?scenicId=${this._id}&ticketProductId=${event.currentTarget.dataset.id}` }) },
  preview(event) { const urls = [this.data.spot.coverUrl].concat(this.data.spot.galleryUrls); wx.previewImage({ current: event.currentTarget.dataset.url, urls }) },
  copyAddress() { wx.setClipboardData({ data: this.data.spot.address }) },
  openRoute() { const app = getApp(); if (app && app.globalData) app.globalData.mapTargetId = this._id; wx.switchTab({ url: '/pages/map/index' }) },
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
  backHome() { wx.reLaunch({ url: '/pages/index/index' }) },
  onShareAppMessage() { return { title: this.data.spot ? `${this.data.spot.name} · 山海闽行` : '山海闽行', path: `/pages/spot/detail?id=${this._id}` } }
})

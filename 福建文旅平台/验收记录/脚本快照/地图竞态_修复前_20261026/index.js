const api = require('../../utils/api')
const maps = require('../../utils/map')
const ICON = '/assets/brand/marker.png'
Page({
  data: {
    latitude: 26.07, longitude: 119.30, scale: 8,
    markers: [], polyline: [], spots: [], total: 0, truncated: false,
    cityIndex: 0, cities: maps.CITIES, modes: maps.MODES, mode: 'WALKING',
    origin: null, originText: '请选择起点', originCoords: '', locating: false,
    target: null, route: null, routeText: null, routeNotice: '', routeError: '', requestId: '',
    loading: false, planning: false, error: ''
  },
  onLoad() { this._alive = true; this.load(false) },
  onUnload() { this._alive = false; this.stopLocationWatch() },
  onShow() {
    const app = getApp()
    const pending = app && app.globalData ? app.globalData.mapTargetId : ''
    if (pending) {
      app.globalData.mapTargetId = ''
      // 首次进入时onShow早于异步列表返回，等资源就绪后再消费目标。
      this._pendingTargetId = pending
      if (this.data.cityIndex) { this.setData({ cityIndex: 0 }); this.load(true); return }
      if (this.data.loading) return
      if (this.data.spots.some(item => String(item.id) === String(pending))) this.applyPendingTarget()
      else { this.setData({ cityIndex: 0 }); this.load(true) }
    }
  },
  applyPendingTarget() {
    if (!this._pendingTargetId) return
    const id = this._pendingTargetId
    this._pendingTargetId = ''
    if (this.data.spots.some(item => String(item.id) === String(id))) this.focusSpot(id)
    else this.setData({ target: null, route: null, routeText: null, polyline: [], routeError: '目标景点暂未开放地图浏览，请重新选择' })
  },
  async load(keepTarget) {
    const sequence = this._loadSequence = (this._loadSequence || 0) + 1
    this.setData({ loading: true, error: '', requestId: '' })
    const city = this.data.cityIndex ? this.data.cities[this.data.cityIndex] : ''
    try {
      const data = await api.request('/map/spots' + (city ? '?city=' + encodeURIComponent(city) : ''))
      if (!this._alive || sequence !== this._loadSequence) return
      const spots = data.items || []
      const markers = spots.map(item => ({
        id: Number(item.id), latitude: Number(item.latitude), longitude: Number(item.longitude),
        width: 28, height: 35, iconPath: ICON,
        callout: { content: item.name, display: 'BYCLICK', padding: 8, borderRadius: 6, fontSize: 12, color: '#2d4f39', bgColor: '#fffef8' }
      }))
      const patch = { spots, markers, total: spots.length, truncated: !!data.truncated }
      if (!keepTarget && this.data.target) { patch.target = null; patch.route = null; patch.routeText = null; patch.routeNotice = ''; patch.polyline = [] }
      if (spots.length) { patch.latitude = Number(spots[0].latitude); patch.longitude = Number(spots[0].longitude) }
      this.setData(patch)
      if (!spots.length) this.setData({ scale: 8 })
      this.applyPendingTarget()
    } catch (error) {
      if (this._alive && sequence === this._loadSequence) this.setData({ error: error.message, requestId: error.requestId || '' })
    } finally { if (this._alive && sequence === this._loadSequence) this.setData({ loading: false }) }
  },
  retry() { this.load(true) },
  changeCity(event) { const cityIndex = Number(event.detail.value); this.setData({ cityIndex, route: null, polyline: [], routeError: '' }); this.load(false) },
  changeMode(event) { const mode = event.currentTarget.dataset.mode; if (mode === this.data.mode) return; this.setData({ mode, route: null, polyline: [], routeText: null, routeError: '' }) },
  pickOrigin(event) {
    const detail = event.detail || {}
    if (!maps.validCoordinate(detail.latitude, detail.longitude)) return
    this.setData({ origin: { latitude: detail.latitude, longitude: detail.longitude }, originText: '地图选点', originCoords: maps.coordinateText({ latitude: detail.latitude, longitude: detail.longitude }), route: null, polyline: [], routeText: null, routeNotice: '', routeError: '' })
  },
  useCurrent() {
    if (this.data.locating) return
    this.setData({ locating: true })
    wx.getLocation({
      type: 'gcj02',
      success: location => {
        if (!this._alive) return
        // 模拟器或跨省时定位可能不在福建，直接拒绝该点，避免把地图带离目标景点。
        if (!maps.inFujian(location.latitude, location.longitude)) {
          wx.showToast({ title: '当前定位不在福建境内，请点地图选择起点', icon: 'none', duration: 3000 })
          return
        }
        this.setData({ origin: { latitude: location.latitude, longitude: location.longitude }, originText: '当前位置', originCoords: maps.coordinateText(location), latitude: location.latitude, longitude: location.longitude, scale: 12, route: null, polyline: [], routeText: null, routeNotice: '', routeError: '' })
      },
      fail: () => {
        if (this._alive) wx.showToast({ title: '已拒绝定位，请点地图选择起点', icon: 'none', duration: 2500 })
      },
      complete: () => { if (this._alive) this.setData({ locating: false }) }
    })
  },
  clearOrigin() { this.setData({ origin: null, originText: '请选择起点', originCoords: '', route: null, polyline: [], routeText: null, routeNotice: '', routeError: '' }) },
  backToSpot() { this.setData({ origin: null, originText: '请选择起点', originCoords: '', route: null, polyline: [], routeText: null, routeNotice: '', routeError: '', latitude: this.data.target ? Number(this.data.target.latitude) : this.data.latitude, longitude: this.data.target ? Number(this.data.target.longitude) : this.data.longitude, scale: this.data.target ? 14 : 8 }) },
  pickMarker(event) {
    const spot = this.data.spots.find(item => Number(item.id) === Number(event.detail.markerId))
    if (spot) this.focusSpot(spot.id)
  },
  pickSpot(event) { this.focusSpot(event.currentTarget.dataset.id) },
  focusSpot(id) {
    const spot = this.data.spots.find(item => String(item.id) === String(id))
    if (!spot) return
    this.setData({ target: spot, latitude: Number(spot.latitude), longitude: Number(spot.longitude), scale: 14, route: null, polyline: [], routeText: null, routeError: '' })
  },
  clearTarget() { this.setData({ target: null, route: null, polyline: [], routeText: null, routeError: '' }) },
  async plan() {
    if (this.data.planning) return
    if (!this.data.origin) { wx.showToast({ title: '请先选择起点', icon: 'none' }); return }
    if (!this.data.target) { wx.showToast({ title: '请选择目标景点', icon: 'none' }); return }
    const query = maps.routeQuery(this.data.origin, this.data.target, this.data.mode)
    if (!query) { wx.showToast({ title: '起点或目标不正确', icon: 'none' }); return }
    const straight = maps.distanceKm(this.data.origin, this.data.target)
    if (straight > 500) {
      this.setData({ routeError: '起点与目标相距约 ' + Math.round(straight) + ' 公里，请确认定位是否准确，或在地图上重新选择起点', routeText: null, routeNotice: '', polyline: [] })
      return
    }
    this.setData({ planning: true, routeError: '', routeText: null, routeNotice: '', requestId: '' })
    try {
      const route = await api.request(query)
      if (!this._alive) return
      const points = (route.points || []).map(point => ({ latitude: Number(point.latitude), longitude: Number(point.longitude) }))
      this.setData({
        route, routeText: maps.summary(route), points,
        routeNotice: route.provider === 'OSRM' ? '备用路线服务（OpenStreetMap），路线与耗时仅供参考' : '',
        polyline: points.length ? [{ points, color: '#2d6044', width: 6, arrowLine: true, borderColor: '#f7f8f2', borderWidth: 1 }] : [],
        latitude: points.length ? points[Math.floor(points.length / 2)].latitude : this.data.latitude,
        longitude: points.length ? points[Math.floor(points.length / 2)].longitude : this.data.longitude
      })
    } catch (error) {
      if (!this._alive) return
      this.setData({ route: null, polyline: [], routeText: null, routeNotice: '', routeError: error.message, requestId: error.requestId || '' })
    } finally { if (this._alive) this.setData({ planning: false }) }
  },
  openSpot() { if (this.data.target) wx.navigateTo({ url: '/pages/spot/detail?id=' + this.data.target.id }) },
  /** 交互借鉴：无论路线服务是否可用，都允许把目标点交给微信内置地图导航；不替代两点折线规划。 */
  openInMap() {
    const spot = this.data.target
    if (!spot) { wx.showToast({ title: '请先选择景点', icon: 'none' }); return }
    if (!wx.openLocation) { wx.showToast({ title: '当前微信版本不支持地图导航', icon: 'none' }); return }
    wx.openLocation({
      latitude: Number(spot.latitude), longitude: Number(spot.longitude),
      name: spot.name, address: (spot.categoryName || '福建景点') + ' · 山海闽行演示位置', scale: 16
    })
  },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  stopLocationWatch() { /* 页面不持续定位，离开时不保留任何定位订阅 */ }
})

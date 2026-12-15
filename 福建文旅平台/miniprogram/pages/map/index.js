const api = require('../../utils/api')
const maps = require('../../utils/map')
const places = require('../../utils/map-places')
const session = require('../../utils/session')
const searchReturn = require('../../utils/spot-search-return')
const ICON = '/assets/brand/marker.png'
const PLACE_MARKER_ID = -1
const PLACE_RESULT_LIMIT = 8
const samePoint = (a, b) => !!a && !!b && Number(a.latitude) === Number(b.latitude) && Number(a.longitude) === Number(b.longitude)
Page({
  data: {
    latitude: 26.07, longitude: 119.30, scale: 8,
    markers: [], polyline: [], fitPoints: [], spots: [], total: 0, truncated: false,
    placeField: '', placeKeyword: '', placeResults: [], placeStatus: '', placeError: '',
    placeShelf: { history: [], favorites: [] }, shelfTab: 'history', shelfLocal: false, shelfUnavailable: false, targetSaved: false,
    spotKeyword: '', filteredSpots: [], visibleSpots: [], showAllSpots: false,
    cityIndex: 0, cities: maps.CITIES, modes: maps.MODES, mode: 'WALKING',
    origin: null, originText: '请选择起点', originCoords: '', locating: false, pickingOrigin: false, locationError: '',
    target: null, targetFromDetail: false, targetOutsideList: false, sameEndpoints: false, searchReturnLabel: '',
    route: null, routeText: null, routeNotice: '', routeError: '', requestId: '',
    stepsExpanded: false, visibleSteps: [], plannerExpanded: true, helpExpanded: false,
    loading: false, planning: false, error: '', listRequestId: ''
  },
  onLoad() { this._alive = true; this._visible = true; this.syncPlaceOwner(); this.load() },
  onReady() { this._mapReady = true; this.applyPendingFit() },
  onHide() {
    this._visible = false
    this.stopLocationWatch()
    this._viewportSequence = (this._viewportSequence || 0) + 1
    // 已完成路线可保留；离开页面后的待处理请求不再接管视野。
    if (this.data.planning) {
      this._routeSequence = (this._routeSequence || 0) + 1
      this.setData({ planning: false })
    }
    this.setData({ ...this.resetPlaceSearch(), pickingOrigin: false })
  },
  onUnload() { this.onHide(); this._alive = false; this._mapReady = false },
  setEndpoints(patch) {
    const { origin = this.data.origin, target = this.data.target, targetFromDetail = this.data.targetFromDetail } = patch
    const returnTo = this.spotSearchFor(target?.id)
    if (!returnTo) this._spotSearchReturn = null
    this.setData({ ...patch, targetSaved: places.isSaved(this.data.placeShelf.favorites, target), targetFromDetail: !!target && targetFromDetail, sameEndpoints: samePoint(origin, target),
      searchReturnLabel: returnTo?.label || '' })
  },
  resetRoute() {
    this._routeSequence = (this._routeSequence || 0) + 1
    this._viewportSequence = (this._viewportSequence || 0) + 1
    return { route: null, routeText: null, polyline: [], fitPoints: [], routeNotice: '', routeError: '', requestId: '', planning: false,
      stepsExpanded: false, visibleSteps: [], plannerExpanded: true }
  },
  onShow() {
    this._visible = true
    this.syncPlaceOwner()
    const app = getApp()
    const pending = app && app.globalData ? app.globalData.mapTargetId : ''
    if (!pending) {
      if (this.data.searchReturnLabel && !this.spotSearchFor(this.data.target?.id)) this.setData({ searchReturnLabel: '' })
      return
    }
    app.globalData.mapTargetId = ''
    this.closePlaceSearch()
    this._pendingSearchReturn = searchReturn.forSpot(app.globalData.mapTargetSearchReturn, pending)
    delete app.globalData.mapTargetSearchReturn
    this._spotSearchReturn = null
    this.setData({ searchReturnLabel: '' })
    this._pendingTargetId = pending
    if (this.data.cityIndex) {
      this.stopLocationWatch()
      this.setEndpoints({ ...this.resetRoute(), cityIndex: 0, target: null, spots: [], markers: [], total: 0,
        spotKeyword: '', filteredSpots: [], visibleSpots: [], showAllSpots: false, pickingOrigin: false })
      this.drawMarkers(); this.load(); return
    }
    if (this.data.loading && !this._targetLookup) return
    if (this.data.spots.some(item => String(item.id) === String(pending))) this.applyPendingTarget()
    else this.load()
  },
  async applyPendingTarget(sequence, bounds) {
    if (!this._pendingTargetId) return
    const id = this._pendingTargetId
    if (this.data.spots.some(item => String(item.id) === String(id))) return this.focusSpot(id, true)
    if (this.data.truncated && /^[1-9]\d*$/.test(String(id))) {
      this._targetLookup = sequence
      let detail
      try { detail = await api.request('/spots/' + id) }
      catch (error) {
        if (id !== this._pendingTargetId || sequence !== this._loadSequence || !this._alive) return
        if (error.statusCode !== 404) throw error
      } finally { if (this._targetLookup === sequence) this._targetLookup = null }
      if (id !== this._pendingTargetId || sequence !== this._loadSequence || !this._alive) return
      if (detail && String(detail.id) === String(id) && maps.validCoordinate(detail.latitude, detail.longitude)
        && (!bounds || (detail.latitude >= bounds.south && detail.latitude <= bounds.north
          && detail.longitude >= bounds.west && detail.longitude <= bounds.east))) {
        const { name, latitude, longitude, categoryName } = detail
        return this.focusSpot(id, true, { id, name, latitude, longitude, categoryName: categoryName || '' })
      }
    }
    this._pendingTargetId = ''
    this._pendingSearchReturn = null
    this.setEndpoints({ ...this.resetRoute(), target: null, routeError: '目标景点暂未开放地图浏览，请重新选择' })
    this.drawMarkers()
  },
  async load() {
    const sequence = this._loadSequence = (this._loadSequence || 0) + 1
    const viewportSequence = this._viewportSequence
    this.setData({ loading: true, error: '', listRequestId: '' })
    const city = this.data.cityIndex ? this.data.cities[this.data.cityIndex] : ''
    try {
      const data = await api.request('/map/spots' + (city ? '?city=' + encodeURIComponent(city) : ''))
      if (!this._alive || sequence !== this._loadSequence) return
      const spots = (Array.isArray(data.items) ? data.items : []).filter(item => item && Number(item.id) > 0 && maps.validCoordinate(item.latitude, item.longitude))
      const patch = { spots, total: spots.length, truncated: !!data.truncated }
      const target = this.data.target
      if (target && !target.isPlace) {
        const updated = spots.find(item => String(item.id) === String(target.id))
        if (updated) {
          if (!samePoint(updated, target)) Object.assign(patch, this.resetRoute())
          patch.target = updated
        } else if (!city && !data.truncated) {
          // Only a complete, unfiltered list can confirm an absent destination.
          Object.assign(patch, this.resetRoute(), { target: null, routeError: '原终点暂不可用，请重新选择' })
        }
      }
      this.setEndpoints(patch)
      this.refreshSpots(); this.refreshPlaceResults(); this.drawMarkers()
      if (this._pendingTargetId) await this.applyPendingTarget(sequence, data.bounds)
      else if (!this.data.target && !this.data.route && viewportSequence === this._viewportSequence) this.fitSpots(false)
    } catch (error) {
      if (this._alive && sequence === this._loadSequence && this.syncPlaceOwner()) this.setData({ error: error.message, listRequestId: error.requestId || '' })
    } finally { if (this._alive && sequence === this._loadSequence) this.setData({ loading: false }) }
  },
  retry() { return this.load() },
  changeCity(event) {
    const cityIndex = Number(event.detail.value)
    if (!Number.isInteger(cityIndex) || cityIndex < 0 || cityIndex >= this.data.cities.length || cityIndex === this.data.cityIndex) return
    this._pendingTargetId = ''
    this._pendingSearchReturn = null
    this.stopLocationWatch()
    this.closePlaceSearch()
    this._viewportSequence = (this._viewportSequence || 0) + 1
    if (this.data.planning) this._routeSequence = (this._routeSequence || 0) + 1
    this.setData({ cityIndex, spots: [], total: 0, truncated: false, planning: false, spotKeyword: '', filteredSpots: [], visibleSpots: [],
      showAllSpots: false, pickingOrigin: false, locationError: '' })
    this.drawMarkers()
    return this.load()
  },
  changeMode(event) {
    const mode = event.currentTarget.dataset.mode
    if (this.data.placeField || mode === this.data.mode || !this.data.modes.some(item => item.value === mode)) return
    this.setData({ ...this.resetRoute(), mode })
  },
  refreshSpots() {
    const keyword = this.data.spotKeyword.trim().toLowerCase()
    const filteredSpots = this.data.spots.filter(item => !keyword || ((item.name || '') + ' ' + (item.categoryName || '')).toLowerCase().includes(keyword))
    this.setData({ filteredSpots, visibleSpots: this.data.showAllSpots ? filteredSpots : filteredSpots.slice(0, 6) })
  },
  changeKeyword(event) { this.setData({ spotKeyword: String(event.detail.value || ''), showAllSpots: false }); this.refreshSpots() },
  clearKeyword() { this.setData({ spotKeyword: '', showAllSpots: false }); this.refreshSpots() },
  toggleSpots() { this.setData({ showAllSpots: !this.data.showAllSpots }); this.refreshSpots() },
  syncPlaceOwner() {
    let key = '', unavailable = false
    try { key = places.storageKey(getApp().globalData, session.get()) }
    catch (_) { unavailable = true }
    if (key === this._placeOwner && !unavailable && !this.data.shelfUnavailable) return true
    const changed = this._placeOwner !== undefined && this._placeOwner !== key
    this._placeOwner = key
    if (changed) {
      this.stopLocationWatch()
      this._pendingTargetId = ''
      this._pendingSearchReturn = null
      this._spotSearchReturn = null
      this.setEndpoints({ ...this.resetPlaceSearch(), ...this.resetRoute(), origin: null, originCoords: '', originText: '请选择起点',
        locationError: '', target: null, pickingOrigin: false, spotKeyword: '', showAllSpots: false })
      this.refreshSpots()
      this.drawMarkers()
      this.focusView({ latitude: 26.07, longitude: 119.30 }, 8)
    }
    let placeShelf = { history: [], favorites: [] }
    try { placeShelf = places.read(wx, key) }
    catch (_) { unavailable = true }
    this.setData({ placeShelf, shelfLocal: !!key, shelfUnavailable: unavailable, shelfTab: !placeShelf.history.length && placeShelf.favorites.length ? 'favorites' : 'history',
      targetSaved: places.isSaved(placeShelf.favorites, this.data.target) })
    return !changed
  },
  updatePlaceShelf(patch) {
    const placeShelf = { ...this.data.placeShelf, ...patch }
    try { places.write(wx, this._placeOwner, placeShelf) }
    catch (_) {
      wx.showToast({ title: '本机保存失败，请清理空间后重试', icon: 'none' })
      return false
    }
    this.setData({ placeShelf, targetSaved: places.isSaved(placeShelf.favorites, this.data.target) })
    return true
  },
  rememberPlace(point) {
    if (!this.data.shelfUnavailable && places.entry(point)) {
      this.updatePlaceShelf({ history: places.recent(this.data.placeShelf.history, point) })
    }
  },
  toggleSavedTarget() {
    if (!this.syncPlaceOwner() || this.data.shelfUnavailable) return
    const entry = places.entry(this.data.target)
    if (!entry) return
    const { favorites } = this.data.placeShelf
    const saved = this.data.targetSaved
    if (!saved && favorites.length >= places.FAVORITE_LIMIT) {
      wx.showToast({ title: '最多收藏 ' + places.FAVORITE_LIMIT + ' 个地点，请先移除旧收藏', icon: 'none' })
      return
    }
    if (this.updatePlaceShelf({ favorites: saved ? favorites.filter(item => item.key !== entry.key) : [entry, ...favorites] })) {
      wx.showToast({ title: saved ? '已取消地点收藏' : this.data.shelfLocal ? '已收藏到本机' : '已收藏，本次使用有效', icon: 'none' })
    }
  },
  showPlaceTab(event) {
    const tab = event.currentTarget.dataset.tab
    if (this.syncPlaceOwner() && (tab === 'history' || tab === 'favorites')) {
      this._placeSequence++
      this.setData({ shelfTab: tab })
    }
  },
  removePlace(event) {
    if (!this.syncPlaceOwner()) return
    const { placeShelf, shelfTab } = this.data
    const key = event.currentTarget.dataset.key
    this._placeSequence++
    this.updatePlaceShelf({ [shelfTab]: placeShelf[shelfTab].filter(item => item.key !== key) })
  },
  clearPlaceHistory() {
    if (!this.syncPlaceOwner()) return
    this._placeSequence++
    this.updatePlaceShelf({ history: [] })
  },
  async reusePlace(event) {
    if (!this.syncPlaceOwner() || !this.data.placeField || !this._visible) return
    const { key, navigate } = event.currentTarget.dataset
    const { placeShelf, shelfTab } = this.data
    const entry = placeShelf[shelfTab].find(item => item.key === key)
    if (!entry) return
    const sequence = ++this._placeSequence
    const current = () => this._visible && sequence === this._placeSequence && this.syncPlaceOwner()
    let point = entry
    if (!entry.isPlace) {
      point = this.data.spots.find(item => String(item.id) === entry.id)
      if (!point) {
        try {
          const detail = await api.request('/spots/' + entry.id)
          if (!current()) return
          if (String(detail?.id) !== entry.id || !detail.name || !maps.inFujian(detail.latitude, detail.longitude)) {
            throw new Error('该景点暂不可定位')
          }
          const { id, name, latitude, longitude, categoryName } = detail
          point = { id, name, latitude, longitude, categoryName: categoryName || '' }
        } catch (error) {
          if (current()) wx.showToast({ title: error.statusCode === 404 ? '该景点暂不可用' : '未能获取景点位置，请稍后重试', icon: 'none' })
          return
        }
      }
    }
    if (navigate) this.openMapPoint(point)
    else this.choosePlace(point)
  },
  resetPlaceSearch() {
    this._placeSequence = (this._placeSequence || 0) + 1
    this._mapPlaceResults = []
    return { placeField: '', placeKeyword: '', placeResults: [], placeStatus: '', placeError: '' }
  },
  openSavedPlaces() {
    this.startPlaceSearch('target')
    this.scrollMap()
  },
  openPlaceSearch(event) { this.startPlaceSearch(event.currentTarget.dataset.field) },
  startPlaceSearch(field) {
    if (!this._visible || (field !== 'origin' && field !== 'target') || field === this.data.placeField) return
    this.syncPlaceOwner()
    this.stopLocationWatch()
    this._routeSequence = (this._routeSequence || 0) + 1
    this._viewportSequence = (this._viewportSequence || 0) + 1
    const { history, favorites } = this.data.placeShelf
    const shelfTab = history.length && !favorites.length ? 'history' : !history.length && favorites.length ? 'favorites' : this.data.shelfTab
    this.setData({ ...this.resetPlaceSearch(), placeField: field, shelfTab, pickingOrigin: false, planning: false, plannerExpanded: true, locationError: '' })
  },
  closePlaceSearch() {
    if (!this.data.placeField) return
    this.setData(this.resetPlaceSearch())
    if (wx.hideKeyboard) wx.hideKeyboard()
  },
  changePlaceKeyword(event) {
    const field = this.data.placeField
    const source = event.currentTarget?.dataset?.field
    if (!field || (source && source !== field)) return
    this.setData({ ...this.resetPlaceSearch(), placeField: field, placeKeyword: String(event.detail.value || '') })
    this.refreshPlaceResults()
  },
  refreshPlaceResults() {
    const keyword = this.data.placeKeyword.trim().toLowerCase()
    if (!this.data.placeField || !keyword) return
    const matches = this.data.spots.filter(item => String(item.name || '').toLowerCase().includes(keyword))
    const local = matches.slice(0, PLACE_RESULT_LIMIT).map(item => ({ ...item, key: 'spot-' + item.id,
      spotId: item.id, address: item.address || item.categoryName || '景点' }))
    const remote = (this._mapPlaceResults || []).filter(place => !local.some(spot =>
      place.name === spot.name && maps.distanceKm(place, spot) < 0.15))
    this.setData({ placeResults: local.concat(remote) })
  },
  async searchPlaces(event) {
    if (!this._alive || !this._visible || !this.data.placeField) return
    const source = event?.currentTarget?.dataset?.field
    if (source && source !== this.data.placeField) return
    const confirmed = event?.detail?.value
    if (typeof confirmed === 'string' && confirmed !== this.data.placeKeyword) this.changePlaceKeyword(event)
    const keyword = this.data.placeKeyword.trim()
    if (!keyword || this.data.placeStatus === 'loading') return
    const sequence = this._placeSequence = (this._placeSequence || 0) + 1
    const current = () => this._alive && this._visible && sequence === this._placeSequence
    const city = this.data.cityIndex ? this.data.cities[this.data.cityIndex] : ''
    this._mapPlaceResults = []
    this.setData({ placeStatus: 'loading', placeError: '' })
    this.refreshPlaceResults()
    try {
      const result = await api.request('/map/places?keyword=' + encodeURIComponent(keyword) + (city ? '&city=' + encodeURIComponent(city) : ''))
      if (!current()) return
      const unique = new Map()
      for (const item of Array.isArray(result?.items) ? result.items : []) {
        const name = typeof item?.name === 'string' ? item.name.trim() : ''
        if (!name || !maps.inFujian(item.latitude, item.longitude)) continue
        const point = places.entry({ ...item, name, isPlace: true })
        unique.set(point.key, point)
        if (unique.size === PLACE_RESULT_LIMIT) break
      }
      this._mapPlaceResults = [...unique.values()]
      this.setData({ placeStatus: 'done' })
      this.refreshPlaceResults()
    } catch (error) {
      if (current() && this.syncPlaceOwner()) this.setData({ placeStatus: 'error', placeError: error.message || '地图地点搜索暂不可用，请稍后重试' })
    }
  },
  pickPlaceResult(event) {
    const field = this.data.placeField
    if (!field) return
    const result = this.data.placeResults.find(item => item.key === event.currentTarget.dataset.key)
    if (!result) return
    const point = result.isPlace ? result : this.data.spots.find(spot => String(spot.id) === String(result.spotId))
    this.choosePlace(point)
  },
  choosePlace(point) {
    const field = this.data.placeField
    if (!field || !point || !maps.validCoordinate(point.latitude, point.longitude) || !this.syncPlaceOwner()) return
    this.rememberPlace(point)
    if (field === 'origin') {
      this.commitOrigin(point, point.name)
      this.scrollMap()
    } else if (point.isPlace) this.focusPlace(point)
    else this.focusSpot(point.id, false, point)
  },
  toggleHelp() { this.setData({ helpExpanded: !this.data.helpExpanded }) },
  editJourney() { this.setData({ plannerExpanded: !this.data.plannerExpanded }) },
  toggleSteps() {
    const stepsExpanded = !this.data.stepsExpanded, steps = this.data.route && this.data.route.steps || []
    this.setData({ stepsExpanded, visibleSteps: stepsExpanded ? steps : steps.slice(0, 3) })
  },
  drawMarkers() {
    const { spots, target } = this.data
    const targetOutsideList = !!target && !target.isPlace && !spots.some(item => String(item.id) === String(target.id))
    const markerSpots = targetOutsideList || target?.isPlace ? [...spots, target] : spots
    const markers = markerSpots.map(item => {
      const selected = item.isPlace || (target && String(target.id) === String(item.id))
      return { id: item.isPlace ? PLACE_MARKER_ID : Number(item.id), latitude: Number(item.latitude), longitude: Number(item.longitude),
        width: selected ? 38 : 28, height: selected ? 47 : 35, iconPath: ICON, zIndex: selected ? 3 : 1,
        callout: { content: (selected ? '终点 · ' : '') + (item.name || '景点'), display: selected ? 'ALWAYS' : 'BYCLICK',
          padding: 8, borderRadius: 6, fontSize: 12, color: selected ? '#ffffff' : '#2d4f39', bgColor: selected ? '#2d6044' : '#fffef8' } }
    })
    if (this.data.origin) markers.push({ id: 0, latitude: Number(this.data.origin.latitude), longitude: Number(this.data.origin.longitude),
      width: 30, height: 38, iconPath: ICON, zIndex: 4,
      callout: { content: '起点', display: 'ALWAYS', padding: 7, borderRadius: 6, fontSize: 12, color: '#ffffff', bgColor: '#3d6f91' } })
    this.setData({ markers, targetOutsideList })
  },
  startPickOrigin() {
    this.stopLocationWatch()
    this.closePlaceSearch()
    this._routeSequence = (this._routeSequence || 0) + 1
    this._viewportSequence = (this._viewportSequence || 0) + 1
    this.setData({ pickingOrigin: true, planning: false, plannerExpanded: true, locationError: '' })
    this.scrollMap()
  },
  cancelPickOrigin() { this.setData({ pickingOrigin: false }) },
  pickOrigin(event) {
    if (!this.data.pickingOrigin) return
    const detail = event.detail || {}
    if (!maps.validCoordinate(detail.latitude, detail.longitude)) return
    this.commitOrigin(detail, '地图选点')
  },
  commitOrigin(point, label) {
    if (!point || !maps.validCoordinate(point.latitude, point.longitude)) return
    this.stopLocationWatch()
    this.closePlaceSearch()
    const origin = { latitude: Number(point.latitude), longitude: Number(point.longitude) }
    this.setEndpoints({ ...this.resetRoute(), origin, originText: label || '地图选点', originCoords: maps.coordinateText(origin), pickingOrigin: false, locationError: '' })
    this.drawMarkers()
    this.focusView(origin, 14)
  },
  useCurrent() {
    if (this.data.locating || !this._alive || !this._visible) return
    this.closePlaceSearch()
    const sequence = this._locationSequence = (this._locationSequence || 0) + 1
    this._routeSequence = (this._routeSequence || 0) + 1
    this._viewportSequence = (this._viewportSequence || 0) + 1
    this.setData({ locating: true, pickingOrigin: false, planning: false, locationError: '' })
    const current = () => this._alive && this._visible && sequence === this._locationSequence
    wx.getLocation({
      type: 'gcj02',
      success: location => {
        if (!current()) return
        if (!maps.inFujian(location.latitude, location.longitude)) {
          const message = '当前定位不在福建境内，请点“手动选起点”'
          this.setData({ locationError: message, locating: false })
          wx.showToast({ title: message, icon: 'none', duration: 3000 }); return
        }
        this.commitOrigin(location, '当前位置')
      },
      fail: error => {
        if (!current()) return
        const denied = /auth|deny|permission/i.test(error && error.errMsg || '')
        const message = denied ? '已拒绝定位，请点“手动选起点”' : '暂时无法获取定位，请点“手动选起点”'
        this.setData({ locationError: message, locating: false })
        wx.showToast({ title: message, icon: 'none', duration: 2500 })
      },
      complete: () => { if (current()) this.setData({ locating: false }) }
    })
  },
  stopLocationWatch() {
    this._locationSequence = (this._locationSequence || 0) + 1
    if (this.data.locating) this.setData({ locating: false })
  },
  clearOrigin() {
    this.stopLocationWatch()
    if (this.data.placeField === 'origin') this.closePlaceSearch()
    this.setEndpoints({ ...this.resetRoute(), origin: null, originText: '请选择起点', originCoords: '', pickingOrigin: false, locationError: '' })
    this.drawMarkers()
  },
  backToSpot() {
    this.stopLocationWatch()
    if (this.data.target) this.focusView(this.data.target, 14)
    else this.focusView({ latitude: this.data.latitude, longitude: this.data.longitude }, 8)
    this.scrollMap()
  },
  pickMarker(event) {
    const markerId = Number(event.detail.markerId)
    if (markerId === 0) {
      if (this.data.pickingOrigin && this.data.origin) this.commitOrigin(this.data.origin, this.data.originText)
      return
    }
    if (markerId === PLACE_MARKER_ID && this.data.target?.isPlace) {
      if (this.data.pickingOrigin) this.commitOrigin(this.data.target, this.data.target.name)
      else this.backToSpot()
      return
    }
    if (this.data.loading) return
    const spot = this.data.spots.find(item => Number(item.id) === markerId)
    if (!spot) return
    if (this.data.pickingOrigin) this.commitOrigin(spot, spot.name || '地图选点')
    else this.focusSpot(spot.id)
  },
  pickSpot(event) {
    const id = event.currentTarget.dataset.id
    if (this.data.loading || !this.syncPlaceOwner()) return
    if (this.data.spotKeyword.trim()) this.rememberPlace(this.data.filteredSpots.find(spot => String(spot.id) === String(id)))
    this.focusSpot(id)
  },
  focusSpot(id, fromPending, resolvedSpot) {
    if (this.data.loading && !fromPending && !resolvedSpot) return
    const spot = resolvedSpot || this.data.spots.find(item => String(item.id) === String(id))
    if (!spot) return
    this.closePlaceSearch()
    this._pendingTargetId = ''
    const sameTarget = this.data.target && String(this.data.target.id) === String(spot.id)
    if (fromPending) this._spotSearchReturn = this._pendingSearchReturn
    else if (!sameTarget) this._spotSearchReturn = null
    this._pendingSearchReturn = null
    const unchanged = sameTarget && samePoint(this.data.target, spot)
    const targetFromDetail = Boolean(fromPending || (sameTarget && this.data.targetFromDetail))
    this.setEndpoints({ ...(unchanged ? {} : this.resetRoute()), target: spot, targetFromDetail, pickingOrigin: false })
    this.drawMarkers()
    this.focusView(spot, 14)
    this.scrollMap()
  },
  focusPlace(place) {
    this.closePlaceSearch()
    this._pendingTargetId = ''
    this._pendingSearchReturn = null
    this._spotSearchReturn = null
    const { name, address, latitude, longitude } = place
    const target = { isPlace: true, name, address, latitude, longitude }
    this.setEndpoints({ ...this.resetRoute(), target, targetFromDetail: false, pickingOrigin: false })
    this.drawMarkers()
    this.focusView(target, 14)
    this.scrollMap()
  },
  clearTarget() {
    if (this.data.placeField === 'target') this.closePlaceSearch()
    this._pendingTargetId = ''
    this._pendingSearchReturn = null
    this.setEndpoints({ ...this.resetRoute(), target: null })
    this.drawMarkers()
  },
  focusView(point, scale) {
    if (!point || !maps.validCoordinate(point.latitude, point.longitude)) return
    this._viewportSequence = (this._viewportSequence || 0) + 1
    this.setData({ fitPoints: [], latitude: Number(point.latitude), longitude: Number(point.longitude), scale: scale || 14 })
  },
  fitBounds(points) {
    const fitPoints = (points || []).filter(point => point && maps.validCoordinate(point.latitude, point.longitude))
      .map(point => ({ latitude: Number(point.latitude), longitude: Number(point.longitude) }))
    if (!fitPoints.length) return
    if (fitPoints.length === 1) { this.focusView(fitPoints[0], 14); return }
    const viewportSequence = this._viewportSequence = (this._viewportSequence || 0) + 1
    const routeSequence = this._routeSequence
    // Keep the original command until the map is ready; never revive an old viewport.
    this._pendingFit = { points: fitPoints, viewportSequence, routeSequence }
    this.setData({ fitPoints })
    this.applyPendingFit()
  },
  applyPendingFit() {
    const pending = this._pendingFit
    if (!pending || !this._mapReady || !this._visible || !wx.createMapContext) return
    const apply = () => {
      if (this._pendingFit !== pending || !this._alive || !this._visible || !this._mapReady ||
        pending.viewportSequence !== this._viewportSequence || pending.routeSequence !== this._routeSequence) return
      this._pendingFit = null
      const context = wx.createMapContext('tour-map', this)
      // Top space includes the selected pin and its always-visible destination callout.
      if (context && context.includePoints) context.includePoints({ points: pending.points, padding: [96, 36, 56, 36] })
    }
    if (wx.nextTick) wx.nextTick(apply)
    else apply()
  },
  fitRoute() {
    if (!this.data.route) return
    this.fitBounds(maps.viewportPoints(this.data.route.points, this.data.origin, this.data.target))
    this.scrollMap()
  },
  fitSpots(scroll) {
    const points = maps.viewportPoints(this.data.spots)
    if (points.length) this.fitBounds(points)
    else this.focusView({ latitude: 26.07, longitude: 119.30 }, 8)
    if (scroll !== false) this.scrollMap()
  },
  fitCurrentView() {
    if (this.data.route) this.fitRoute()
    else if (this.data.origin && this.data.target) { this.fitBounds(maps.viewportPoints([], this.data.origin, this.data.target)); this.scrollMap() }
    else if (this.data.target) this.backToSpot()
    else this.fitSpots()
  },
  scrollMap() { if (this._visible && wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 250 }) },
  scrollDestinations() {
    if (this._visible && wx.pageScrollTo) wx.pageScrollTo({ selector: '#map-destinations', duration: 250 })
  },
  async plan() {
    if (this.data.planning || this.data.loading || this.data.locating) return
    if (!this.data.origin) { wx.showToast({ title: '请先选择起点', icon: 'none' }); return }
    if (this.data.pickingOrigin) { wx.showToast({ title: '请完成或取消起点选择', icon: 'none' }); return }
    if (this.data.placeField) { wx.showToast({ title: '请先选择地点或收起搜索', icon: 'none' }); return }
    if (!this.data.target) { wx.showToast({ title: '请先选择目的地', icon: 'none' }); return }
    if (samePoint(this.data.origin, this.data.target)) { wx.showToast({ title: '请选择不同的出发点', icon: 'none' }); return }
    const query = maps.routeQuery(this.data.origin, this.data.target, this.data.mode)
    if (!query) { wx.showToast({ title: '起点或目标不正确', icon: 'none' }); return }
    const straight = maps.distanceKm(this.data.origin, this.data.target)
    if (straight > 500) {
      this.setData({ ...this.resetRoute(), routeError: '起点与目标相距约 ' + Math.round(straight) + ' 公里，请确认定位是否准确，或在地图上重新选择起点' }); return
    }
    this.setData({ ...this.resetRoute(), planning: true })
    const sequence = this._routeSequence
    const viewportSequence = this._viewportSequence
    try {
      const result = await api.request(query)
      if (!this._alive || sequence !== this._routeSequence) return
      const points = (Array.isArray(result.points) ? result.points : []).filter(point => point && maps.validCoordinate(point.latitude, point.longitude))
        .map(point => ({ latitude: Number(point.latitude), longitude: Number(point.longitude) }))
      const steps = Array.isArray(result.steps) ? result.steps : []
      const route = { ...result, points, steps }
      this.setData({ route, routeText: maps.summary(route), plannerExpanded: false, stepsExpanded: false, visibleSteps: steps.slice(0, 3),
        routeNotice: route.provider === 'OSRM' ? '备用路线服务（OpenStreetMap），路线与耗时仅供参考' : '',
        polyline: points.length > 1 ? [{ points, color: '#2d6044', width: 6, arrowLine: true, borderColor: '#f7f8f2', borderWidth: 1 }] : [] })
      if (viewportSequence === this._viewportSequence) this.fitRoute()
    } catch (error) {
      if (!this._alive || sequence !== this._routeSequence || !this.syncPlaceOwner()) return
      this.setData({ route: null, polyline: [], routeText: null, routeNotice: '', routeError: error.message, requestId: error.requestId || '' })
    } finally { if (this._alive && sequence === this._routeSequence) this.setData({ planning: false }) }
  },
  openSpot() { if (this.data.target && !this.data.target.isPlace) wx.navigateTo({ url: '/pages/spot/detail?id=' + this.data.target.id }) },
  spotSearchFor(id) { return searchReturn.forSpot(this._spotSearchReturn, id) },
  backToSearch() { searchReturn.open(this.spotSearchFor(this.data.target?.id)) },
  openInMap() { if (this.syncPlaceOwner()) this.openMapPoint(this.data.target) },
  openMapPoint(spot) {
    if (!spot) { wx.showToast({ title: '请先选择目的地', icon: 'none' }); return }
    if (!maps.validCoordinate(spot.latitude, spot.longitude)) { wx.showToast({ title: '地点坐标不可用', icon: 'none' }); return }
    if (!wx.openLocation) { wx.showToast({ title: '当前微信版本不支持地图导航', icon: 'none' }); return }
    const fail = () => {
      if (this._visible) wx.showToast({ title: '微信地图暂时无法打开，请稍后重试', icon: 'none' })
    }
    try {
      wx.openLocation({ latitude: Number(spot.latitude), longitude: Number(spot.longitude), name: spot.name,
        address: spot.isPlace ? spot.address : (spot.categoryName || '福建景点') + ' · 山海闽行演示位置', scale: 16, fail })
    } catch (_) { fail() }
  },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
  copyListRequestId() { if (this.data.listRequestId) wx.setClipboardData({ data: this.data.listRequestId }) }
})

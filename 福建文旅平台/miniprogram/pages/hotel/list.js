const api = require('../../utils/api')
const ranges = require('../../utils/hotel')
Page({
  data: { items: [], page: 1, total: 0, loading: false, hasMore: false, error: '', requestId: '', keyword: '', city: '', cityIndex: 0, cities: ['全部城市','福州','厦门','泉州','漳州','莆田','三明','南平','龙岩','宁德'], scenicId: '' },
  onLoad(options) { this._alive = true; this._sequence = 0; const city = ranges.decodeQuery(options.city), keyword = ranges.decodeQuery(options.keyword); this.setData({ scenicId: ranges.validId(options.scenicId) ? options.scenicId : '', keyword: keyword.slice(0,100), cityIndex: Math.max(0,this.data.cities.indexOf(city)), city: this.data.cities.includes(city) && city !== '全部城市' ? city : '' }); this.load(true) },
  onUnload() { this._alive = false; ++this._sequence },
  onPullDownRefresh() { this.load(true).finally(() => wx.stopPullDownRefresh()) },
  onReachBottom() { if (this.data.hasMore && !this.data.loading) this.load(false) },
  async load(reset) {
    const current = ++this._sequence, page = reset ? 1 : this.data.page + 1; this.setData({ loading: true, error: '', requestId: '' })
    try { const data = await api.request(`/hotels?page=${page}&size=10&keyword=${encodeURIComponent(this.data.keyword)}&city=${encodeURIComponent(this.data.city)}&scenicId=${this.data.scenicId}`); if (this._alive && current === this._sequence) { const items = (reset ? [] : this.data.items).concat(data.items.map(api.hotel)); this.setData({ items, page, total: data.total, hasMore: items.length < data.total }) } }
    catch (error) { if (this._alive && current === this._sequence) this.setData({ error: error.message, requestId: error.requestId || '' }) }
    finally { if (this._alive && current === this._sequence) this.setData({ loading: false }) }
  },
  keywordInput(event) { this.setData({ keyword: event.detail.value }) },
  search() { this.load(true) },
  selectCity(event) { const cityIndex = Number(event.detail.value); this.setData({ cityIndex, city: cityIndex ? this.data.cities[cityIndex] : '' }); this.load(true) },
  allHotels() { this.setData({ scenicId: '' }); this.load(true) },
  open(event) { wx.navigateTo({ url: '/pages/hotel/detail?id=' + event.currentTarget.dataset.id }) },
  imageError(event) { this.setData({ [`items[${event.currentTarget.dataset.index}].imageFailed`]: true }) },
  copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) }
})

const QRCode = require('../../vendor/qr/index')
const levels = require('../../vendor/qr/QRErrorCorrectLevel')

// 版本 3，29 × 29 格。只编码订单编号，管理员仍须登录核对并手动确认。
function stripes(cells, step) {
  const stops = []
  let from = 0
  for (let end = 1; end <= cells.length; end++) {
    if (end < cells.length && cells[end] === cells[from]) continue
    const color = cells[from] ? '#101c18' : '#fff'
    stops.push(color + ' ' + from * step + 'px', color + ' ' + end * step + 'px')
    from = end
  }
  return 'linear-gradient(90deg,' + stops.join(',') + ')'
}

function qrRows(number, step) {
  const qr = new QRCode(3, levels.M)
  qr.addData(number)
  qr.make()
  return qr.modules.map(row => stripes(row, step))
}

Component({
  properties: {
    number: { type: String, observer(value) {
      if (value === this._number) return
      this._number = value
      if (!/^T[a-f0-9]{32}$/.test(value)) {
        this.setData({ rows: [], code: '', largeRows: [] })
        return
      }
      const suffix = value.slice(-10).toUpperCase()
      this.setData({ rows: qrRows(value, 5), code: suffix.slice(0, 5) + ' ' + suffix.slice(5), largeRows: [] })
    } },
    title: String,
    date: String,
    reminder: String,
    count: Number
  },
  data: { rows: [], code: '', largeRows: [], step: 0 },
  methods: {
    enlarge() {
      if (!this.data.code || !this._number || this.data.largeRows.length) return
      // 保留四格静区，所有模块按整数像素绘制，避免放大图片造成边缘模糊。
      const width = wx.getWindowInfo?.().windowWidth || 320
      const step = Math.max(1, Math.min(14, Math.floor((width - 24) / 37)))
      this.setData({ largeRows: qrRows(this._number, step), step })
    },
    closePreview() { this.setData({ largeRows: [] }) },
    copyCode() {
      if (this.data.code) wx.setClipboardData({ data: this.data.code.replace(' ', '') })
    }
  }
})

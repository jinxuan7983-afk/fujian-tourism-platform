const QRCode = require('../../vendor/qr/index')
const levels = require('../../vendor/qr/QRErrorCorrectLevel')

// 版本 3，29 × 29 格。只编码订单编号，管理员仍须登录核对并手动确认。
function stripes(cells) {
  const stops = []
  let from = 0
  for (let end = 1; end <= cells.length; end++) {
    if (end < cells.length && cells[end] === cells[from]) continue
    const color = cells[from] ? '#101c18' : '#fff'
    stops.push(color + ' ' + from * 5 + 'px', color + ' ' + end * 5 + 'px')
    from = end
  }
  return 'linear-gradient(90deg,' + stops.join(',') + ')'
}

Component({
  properties: {
    number: { type: String, observer(value) {
      if (!/^T[a-f0-9]{32}$/.test(value)) {
        this.setData({ rows: [], code: '' })
        return
      }
      const qr = new QRCode(3, levels.M)
      qr.addData(value)
      qr.make()
      const suffix = value.slice(-10).toUpperCase()
      this.setData({ rows: qr.modules.map(stripes), code: suffix.slice(0, 5) + ' ' + suffix.slice(5) })
    } },
    title: String,
    date: String,
    count: Number
  },
  data: { rows: [], code: '' },
  methods: {
    copyCode() {
      if (this.data.code) wx.setClipboardData({ data: this.data.code.replace(' ', '') })
    }
  }
})

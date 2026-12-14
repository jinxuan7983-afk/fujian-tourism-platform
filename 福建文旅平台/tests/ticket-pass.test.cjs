const { test } = require('node:test')
const assert = require('node:assert/strict')
const decode = require('jsqr')
const { randomBytes } = require('node:crypto')

test('电子票按实际色带绘制后可解码，只包含完整订单号，失效时清除', () => {
  let component
  global.Component = value => { component = value }
  try { require('../miniprogram/components/ticket-pass/index') }
  finally { delete global.Component }
  const pass = { setData(next) { this.data = next } }
  const render = value => component.properties.number.observer.call(pass, value)
  const width = 185
  for (let n = 0; n < 5; ++n) {
    const no = 'T' + randomBytes(16).toString('hex')
    render(no)
    assert.equal(pass.data.code.replace(' ', ''), no.slice(-10).toUpperCase())
    assert.equal(pass.data.rows.length, 29)
    const data = Buffer.alloc(width * width * 4, 255)
    pass.data.rows.forEach((row, line) => {
      for (const [, from, to] of row.matchAll(/#101c18 (\d+)px,#101c18 (\d+)px/g)) {
        for (let y = 20 + line * 5; y < 25 + line * 5; ++y) {
          for (let x = +from; x < +to; ++x) data.writeUInt32BE(0x101c18ff, (y * width + 20 + x) * 4)
        }
      }
    })
    const decoded = decode(new Uint8ClampedArray(data), width, width)
    assert.equal(decoded?.data, no)
  }
  render('H' + '1'.repeat(32))
  assert.deepEqual(pass.data, { rows: [], code: '' })
})

const { test } = require('node:test')
const assert = require('node:assert/strict')
const decode = require('jsqr')
const { randomBytes } = require('node:crypto')

function decodeRows(rows, step) {
  assert.equal(rows.length, 29)
  const width = 37 * step
  const data = Buffer.alloc(width * width * 4, 255)
  rows.forEach((row, line) => {
    for (const [, from, to] of row.matchAll(/#101c18 (\d+)px,#101c18 (\d+)px/g)) {
      for (let y = (line + 4) * step; y < (line + 5) * step; ++y) {
        for (let x = +from; x < +to; ++x) data.writeUInt32BE(0x101c18ff, (y * width + 4 * step + x) * 4)
      }
    }
  })
  return decode(new Uint8ClampedArray(data), width, width)?.data
}

test('电子票和放大票码均可解码，核对原票保持放大，换票、失效或主动关闭时收起', t => {
  let component
  let windowWidth = 320
  const previousWx = global.wx
  global.wx = { getWindowInfo: () => ({ windowWidth }) }
  t.after(() => { if (previousWx === undefined) delete global.wx; else global.wx = previousWx })
  global.Component = value => { component = value }
  try { require('../miniprogram/components/ticket-pass/index') }
  finally { delete global.Component }
  const pass = { ...component.methods, data: structuredClone(component.data), setData(next) { Object.assign(this.data, next) } }
  const render = value => component.properties.number.observer.call(pass, value)
  for (const width of [280, 320, 375, 414, 768]) {
    windowWidth = width
    const no = 'T' + randomBytes(16).toString('hex')
    render(no)
    assert.equal(pass.data.code.replace(' ', ''), no.slice(-10).toUpperCase())
    assert.equal(decodeRows(pass.data.rows, 5), no)
    assert.equal(pass.data.largeRows.length, 0)
    pass.enlarge()
    render(no)
    assert.ok(pass.data.step > 5 && pass.data.step * 37 < width)
    assert.equal(decodeRows(pass.data.largeRows, pass.data.step), no)
    pass.closePreview()
    assert.equal(pass.data.largeRows.length, 0)
    pass.enlarge()
  }
  render('H' + '1'.repeat(32))
  pass.enlarge()
  assert.deepEqual(pass.data.rows, [])
  assert.equal(pass.data.code, '')
  assert.deepEqual(pass.data.largeRows, [])
})

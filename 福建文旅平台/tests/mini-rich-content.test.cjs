const { test } = require('node:test')
const assert = require('node:assert/strict')
const { render } = require('../miniprogram/utils/rich-content')
const media = path => 'http://127.0.0.1:8081' + path
test('富文本图片地址解码HTML实体后可作为微信网络地址使用', () => {
  const result = render('<img data-asset-id="3" src="/api/v1/media/3?scope=PUBLIC_ARTICLE&amp;subject=0&amp;ref=7">', media)
  assert.match(result, /src="http:\/\/127.0.0.1:8081\/api\/v1\/media\/3\?scope=PUBLIC_ARTICLE&subject=0&ref=7"/)
  assert.ok(!result.includes('&amp;subject'))
})
test('只适配图片地址，不解码正文中的HTML文本', () => {
  const html = '<p>&lt;script&gt;文字示例&amp;介绍&lt;/script&gt;</p>'
  assert.equal(render(html, media), html)
})
test('正文图片使用响应式宽度且保留永久编号', () => {
  const result = render('<p>正文</p><img data-asset-id="5" src="/api/v1/media/5?scope=PUBLIC_ACTIVITY&amp;ref=2">', media)
  assert.ok(result.includes('max-width:100%;height:auto'))
  assert.ok(result.includes('data-asset-id="5"'))
})

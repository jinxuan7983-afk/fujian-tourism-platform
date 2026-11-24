const { test } = require('node:test')
const assert = require('node:assert/strict')
const { render } = require('../miniprogram/utils/rich-content')
const { splitPhotoCredit } = require('../miniprogram/utils/spot-photo-credit')
const catalog = require('../data/demo_catalog/photos.json')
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

test('全部既有演示景点摄影署名可移出正文并完整保留', () => {
  const description = '景点介绍\n景点开放说明'
  for (const { title, author, license, sourceUrl, licenseUrl, changes } of Object.values(catalog.photos)) {
    const source = `${description}\n\n封面摄影《${title}》｜作者 ${author}｜${license}\n原图 ${sourceUrl}\n许可条款 ${licenseUrl}\n本地处理 ${changes}`
    assert.deepEqual(splitPhotoCredit(source), { description, photoCredit: { title, author, license, sourceUrl, licenseUrl, changes } })
    assert.deepEqual(splitPhotoCredit(source.replaceAll('\n', '\r\n')).photoCredit, { title, author, license, sourceUrl, licenseUrl, changes })
  }
})

test('普通描述或不完整署名仍完整保留在正文', () => {
  const description = '封面摄影《风景》｜作者 游客｜预约作品\n原图 https://example.test/photo\n另有图册详见游客分享。'
  assert.deepEqual(splitPhotoCredit(description), { description, photoCredit: null })
  assert.deepEqual(splitPhotoCredit(), { description: '', photoCredit: null })
})

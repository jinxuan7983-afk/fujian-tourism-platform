const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { prepare } = require('../miniprogram/utils/local-images')
const base = 'http://127.0.0.1:18087/api/v1'
const signed = '/api/v1/media/1?scope=PUBLIC&exp=123&signature=fixture'
let calls
beforeEach(() => {
  calls = []
  global.wx = { getDeviceInfo: () => ({ platform: 'android' }), getImageInfo: options => {
    calls.push(options); queueMicrotask(() => options.success({ path: 'wxfile://tmp_picture.png' }))
  } }
})
test('真机本机签名封面、相册及头像转换，同一请求内相同图片只读取一次', async () => {
  const source = { coverUrl: signed, items: [{ avatarUrl: signed }], galleryUrls: [signed], imageUrls: [signed] }
  const result = await prepare(source, base)
  assert.equal(result.coverUrl, 'wxfile://tmp_picture.png')
  assert.equal(result.items[0].avatarUrl, result.coverUrl)
  assert.deepEqual(result.galleryUrls, [result.coverUrl])
  assert.deepEqual(result.imageUrls, [result.coverUrl])
  assert.equal(calls.length, 1); assert.equal(calls[0].src, 'http://127.0.0.1:18087' + signed)
  assert.equal(source.coverUrl, signed)
})
test('HTTPS、其他主机端口和非媒体地址不下载，音频url与会话凭据不改写', async () => {
  const source = { coverUrl: 'https://example.org/image.png', avatarUrl: 'http://127.0.0.1:8081' + signed,
    authorAvatarUrl: 'http://example.org' + signed, previewUrl: '/other/1.png', url: signed, token: signed }
  assert.deepEqual(await prepare(source, base), source); assert.equal(calls.length, 0)
})
test('HTTPS部署、桌面模拟器以及其他API源保持原对象且不读图片', async () => {
  const source = { coverUrl: signed }
  assert.equal(await prepare(source, 'https://example.org/api/v1'), source)
  assert.equal(await prepare(source, 'http://192.168.1.2:18087/api/v1'), source)
  wx.getDeviceInfo = () => ({ platform: 'devtools' })
  assert.equal(await prepare(source, base), source); assert.equal(calls.length, 0)
})
test('读取失败不阻断业务响应，保留原链接交给原页面占位处理', async () => {
  wx.getImageInfo = options => options.fail({ errMsg: 'download failed' })
  assert.deepEqual(await prepare({ coverUrl: signed, id: '1' }, base), { coverUrl: signed, id: '1' })
})
test('同步异常和缺少本地文件路径不误记图片成功', async () => {
  wx.getImageInfo = () => { throw Error('unsupported') }
  assert.equal((await prepare({ coverUrl: signed }, base)).coverUrl, signed)
  wx.getImageInfo = options => options.success({ path: 'https://example.org' })
  assert.equal((await prepare({ coverUrl: signed }, base)).coverUrl, signed)
})
test('正文只改img的本机src，保留正文转义文本及永久媒体编号', async () => {
  const content = '<p>&lt;script&gt;&amp;示例</p><img data-asset-id="1" src="' + signed.replaceAll('&', '&amp;') + '">'
  const result = await prepare({ content }, base, true)
  assert.equal(result.content, '<p>&lt;script&gt;&amp;示例</p><img data-asset-id="1" src="wxfile://tmp_picture.png">')
  assert.equal(calls[0].src, 'http://127.0.0.1:18087' + signed)
})
test('失败正文保留原始HTML实体，不改变外链图片', async () => {
  wx.getImageInfo = options => options.fail({})
  const source = { content: '<img src="' + signed.replaceAll('&', '&amp;') + '"><img src="https://example.org/x.png">' }
  assert.deepEqual(await prepare(source, base, true), source)
})
test('iOS旧系统信息API和合法微信临时路径均支持', async () => {
  delete wx.getDeviceInfo; wx.getSystemInfoSync = () => ({ platform: 'ios' })
  wx.getImageInfo = options => options.success({ path: 'http://tmp/picture.png' })
  assert.equal((await prepare({ coverUrl: signed }, base)).coverUrl, 'http://tmp/picture.png')
})
test('没有图片读取API或没有系统信息时保持原对象', async () => {
  const source = { coverUrl: signed }; delete wx.getImageInfo
  assert.equal(await prepare(source, base), source)
  wx.getImageInfo = () => {}; delete wx.getDeviceInfo
  assert.equal(await prepare(source, base), source)
})
test('不跨请求缓存临时图片，新的签名仍向服务器请求', async () => {
  await prepare({ coverUrl: signed }, base); await prepare({ coverUrl: signed }, base)
  assert.equal(calls.length, 2)
})
test('游记评论等纯文本即使写了img标签，也不得按富文本改写', async () => {
  const source = { content: '<img src="' + signed + '">' }
  assert.deepEqual(await prepare(source, base), source); assert.equal(calls.length, 0)
})
test('图片读取不回调时仍能结束业务响应，迟到成功不会覆盖超时结果', async () => {
  const fs = require('node:fs'), vm = require('node:vm')
  let expire, download, delay
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/utils/local-images'), 'utf8'), {
    module, wx: { getDeviceInfo: () => ({ platform: 'android' }), getImageInfo: options => { download = options } },
    setTimeout: (callback, ms) => { expire = callback; delay = ms; return 1 }, clearTimeout() {}
  })
  const response = module.exports.prepare({ coverUrl: signed, id: '1' }, base)
  assert.ok(delay > 0 && delay <= 10000); expire()
  const value = await response
  assert.equal(value.coverUrl, signed); assert.equal(value.id, '1')
  download.success({ path: 'wxfile://late.png' })
  assert.equal(value.coverUrl, signed)
})

test('仅公开列表封面请求缩略图，详情、私有、第三方和局域网链接保留', async () => {
  wx.getDeviceInfo = () => ({ platform: 'devtools' })
  for (const path of ['/spots?page=2', '/hotels', '/articles', '/activities', '/notes', '/me/favorites', '/recommendations?limit=4']) {
    const row = { coverUrl: signed, galleryUrls: [signed] }
    const original = path.startsWith('/recommendations') ? [row] : { items: [row], total: 1 }
    const data = await prepare(original, base, false, 'local', path)
    const cover = (data.items || data)[0]
    assert.equal(cover.coverUrl, signed + '&thumbnail=true')
    assert.deepEqual(cover.galleryUrls, [signed])
    assert.equal(row.coverUrl, signed)
  }
  const list = { items: [{ coverUrl: signed }] }
  assert.deepEqual(await prepare(list, base, false, 'lan', '/spots'), list)
  assert.deepEqual(await prepare(list, base, false, 'local', '/spots/2'), list)
  for (const url of [signed.replace('PUBLIC', 'PRIVATE_USER'), 'https://example.org'+signed, signed + '&thumbnail=true']) {
    const data = { items: [{ coverUrl: url }] }
    assert.deepEqual(await prepare(data, base, false, 'local', '/notes'), data)
  }
})
test('真机在临时文件转换之前请求缩略图，同一响应中重复封面只取一次', async () => {
  const data = await prepare({ items: [{ coverUrl: signed }, { coverUrl: signed }] }, base, false, 'local', '/spots')
  assert.equal(calls.length, 1)
  assert.ok(calls[0].src.endsWith('&thumbnail=true'))
  assert.equal(data.items[0].coverUrl, data.items[1].coverUrl)
})

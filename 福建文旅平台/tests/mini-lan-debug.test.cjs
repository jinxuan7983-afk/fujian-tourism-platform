const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRuntime } = require('../miniprogram/utils/runtime-config')

const apiBase = 'http://192.168.4.21:18090/api/v1'
const runtime = createRuntime({ mode: 'lan', apiBase })
const app = { globalData: runtime }
const publicCover = '/api/v1/media/9?scope=PUBLIC&subject=0&ref=7&exp=123&signature=fixture'
const scenic = { id: '7', name: '测试景点', coverUrl: publicCover, description: '景点介绍' }

function run(file, globals) {
  const module = { exports: {} }
  const source = fs.readFileSync(path.join(__dirname, '../miniprogram', file), 'utf8')
  vm.runInNewContext(source, { module, getApp: () => app, setTimeout, clearTimeout, ...globals })
  return module.exports
}

test('局域网模式只接受显式私有 IPv4 HTTP API，其他环境不接纳同一地址', () => {
  for (const ip of ['10.1.1.2', '172.16.0.2', '172.31.255.254', '192.168.1.2']) {
    assert.equal(createRuntime({ mode: 'lan', apiBase: `http://${ip}:18090/api/v1` }).deploymentMode, 'lan')
  }
  for (const value of [null, 'http://127.0.0.1:18090/api/v1', 'http://172.32.0.1:18090/api/v1',
    'http://192.168.256.1:18090/api/v1', 'http://192.168.00.1:18090/api/v1', 'http://172.15.1.1:18090/api/v1',
    'http://100.64.0.1:18090/api/v1', 'http://8.8.8.8:18090/api/v1', 'http://192.168.1.2:65536/api/v1',
    'http://192.168.1.2:18090/api/v1?a=1', 'http://192.168.1.2:18090/api/v1#suffix',
    'http://user@192.168.1.2:18090/api/v1', 'https://192.168.1.2:18090/api/v1', apiBase + '\n']) {
    assert.throws(() => createRuntime({ mode: 'lan', apiBase: value }), { code: 'INVALID_DEPLOYMENT_CONFIG' })
  }
  for (const mode of ['local', 'cloud']) {
    assert.throws(() => createRuntime({ mode, apiBase, sessionNamespace: 'cloud' }), { code: 'INVALID_DEPLOYMENT_CONFIG' })
  }
})

test('局域网只读浏览会话跳过原登录缓存', () => {
  const inaccessible = () => assert.fail('局域网浏览不应触碰登录缓存')
  const session = run('utils/session.js', { wx: { getStorageSync: inaccessible, setStorageSync: inaccessible, removeStorageSync: inaccessible } })
  assert.equal(session.get(), null)
  session.save({ token: 'fixture-only' })
  session.clear()
})

test('只发送匿名读取，不生成登录凭据、写入记录或上传', async () => {
  const requests = []
  const inaccessible = () => assert.fail('局域网浏览不应触碰凭据或上传')
  const api = run('utils/api.js', {
    console: { warn() {} },
    require: name => ({
      './session': { get: inaccessible },
      './wechat-login': { getWechatCode: inaccessible },
      './local-images': { prepare: value => value }
    })[name],
    wx: {
      request(options) {
        requests.push(options)
        if (options.url.endsWith('?fail=true')) options.fail({ errMsg: 'request:fail domain not in list', errno: 600001 })
        else options.success({ statusCode: 200, data: { code: 'OK', data: scenic } })
      },
      uploadFile: inaccessible
    }
  })
  const options = { data: { unwanted: 'discard' }, creationKey: 'ignored' }
  for (const target of ['/categories', '/recommendations?limit=4', '/spots?page=1&size=10', '/spots/7']) {
    assert.equal((await api.request(target, options)).id, scenic.id)
    const request = requests.at(-1)
    assert.equal(request.url, apiBase + target)
    assert.equal(request.method, 'GET')
    assert.deepEqual(Object.keys(request.header), [])
    assert.equal(request.data, undefined)
  }
  for (const target of ['/spots/7/tickets', '/me', '/admin/spots', '/spots/7#fragment', 'https://example.org/api/v1/spots']) {
    await assert.rejects(api.request(target), { code: 'LAN_READ_ONLY' })
  }
  await assert.rejects(api.request('/spots', { method: 'POST' }), { code: 'LAN_READ_ONLY' })
  await assert.rejects(api.login(), { code: 'LAN_READ_ONLY' })
  await assert.rejects(api.upload('wxfile://picture', 'AVATAR'), { code: 'LAN_READ_ONLY' })
  assert.equal(requests.length, 4)
  await assert.rejects(api.request('/spots?fail=true'), { message: /192\.168\.4\.21:18090.*热点调试服务.*request:fail domain not in list \[600001\]/ })
})

test('真机用下载接口转换同一局域网来源的公开签名景点照片', async () => {
  const downloads = []
  const { prepare } = run('utils/local-images.js', { wx: {
    getDeviceInfo: () => ({ platform: 'android' }),
    downloadFile: options => { downloads.push(options.url); options.success({ statusCode: 200, tempFilePath: 'wxfile://picture.png' }) }
  } })
  const foreign = 'http://192.168.4.29:18090' + publicCover
  const privateCover = publicCover.replace('scope=PUBLIC', 'scope=USER')
  const original = { coverUrl: publicCover, galleryUrls: [publicCover, foreign, privateCover] }
  const result = await prepare(original, apiBase, false, 'lan')
  assert.equal(result.coverUrl, 'wxfile://picture.png')
  assert.equal(result.galleryUrls.join('|'), ['wxfile://picture.png', foreign, privateCover].join('|'))
  assert.deepEqual(downloads, ['http://192.168.4.21:18090' + publicCover])
})

test('真机封面下载失败或超时，仍返回原景点数据', async () => {
  let timeout, download, aborted = 0
  const { prepare } = run('utils/local-images.js', {
    setTimeout: (handler, delay) => { timeout = handler; assert.equal(delay, 5000) },
    clearTimeout() {},
    wx: {
      getDeviceInfo: () => ({ platform: 'android' }),
      downloadFile: options => { download = options; return { abort() { aborted++ } } }
    }
  })
  const failed = prepare(scenic, apiBase, false, 'lan')
  download.success({ statusCode: 404, tempFilePath: 'wxfile://error.png' })
  assert.equal((await failed).coverUrl, publicCover)
  const slow = prepare(scenic, apiBase, false, 'lan')
  timeout()
  download.success({ statusCode: 200, tempFilePath: 'wxfile://late.png' })
  assert.equal((await slow).id, scenic.id)
  assert.equal((await slow).coverUrl, publicCover)
  assert.equal(aborted, 1)
})

test('局域网真机直达景点详情只查询详情，返回首页可用', async () => {
  const requests = [], nav = []
  let page
  const inaccessible = () => assert.fail('局域网预览不应触碰登录或记录浏览')
  const deps = {
    '../../utils/api': { request: async url => { requests.push(url); return scenic }, spot: value => ({ ...value }) },
    '../../utils/session': { get: inaccessible },
    '../../utils/behavior': { uuid: inaccessible, recordPage: inaccessible },
    '../../utils/spot-photo-credit': require('../miniprogram/utils/spot-photo-credit')
  }
  run('pages/spot/detail.js', {
    require: name => deps[name], Page: definition => { page = definition },
    getCurrentPages: () => [page],
    wx: { hideShareMenu() {}, setNavigationBarTitle() {}, reLaunch: value => nav.push(value.url) }
  })
  page.setData = values => Object.assign(page.data, values)
  const loading = page.onLoad({ id: scenic.id })
  page.onShow()
  await loading
  assert.equal(page.data.lanDebug, true)
  assert.equal(page.data.spot.name, scenic.name)
  assert.deepEqual(requests, ['/spots/7'])
  page.goBack()
  assert.deepEqual(nav, ['/pages/index/index'])
})

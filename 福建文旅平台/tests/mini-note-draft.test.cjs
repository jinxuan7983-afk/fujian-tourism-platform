const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const drafts = require('../miniprogram/utils/note-draft')
const editor = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/community/edit.js'), 'utf8')
const tick = () => new Promise(resolve => setImmediate(resolve))
const note = { id: '9', version: 3, status: 'DRAFT', title: '服务器标题', content: '服务器正文', imageAssetIds: [] }
const identity = id => ({ profile: { id }, token: 'private-token-' + id })
const choose = action => ({ currentTarget: { dataset: { action } } })

async function open({ storage = new Map(), id = '', owner = '101', runtime = {}, server = note } = {}) {
  const app = { globalData: { deploymentMode: 'local', apiBase: 'https://test.invalid/api/v1', logoutVersion: 0, ...runtime } }
  const calls = [], timers = new Map(), modals = [], navigation = []
  let definition, serial = 0
  const state = { user: owner && identity(owner), confirm: true, handler: null }
  const wx = {
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    getStorageSync: key => structuredClone(storage.get(key)),
    setStorageSync: (key, data) => storage.set(key, structuredClone(data)),
    removeStorageSync: key => storage.delete(key),
    showModal(options) { modals.push(options.title); options.success({ confirm: state.confirm }) },
    showActionSheet(options) { options.success({ tapIndex: 1 }) },
    showToast() {}, setNavigationBarTitle() {}, redirectTo(options) { navigation.push(options.url) }
  }
  const modules = {
    api: { media: url => url, async request(url, options = {}) {
      calls.push({ url, ...options })
      if (state.handler) return state.handler(url, options)
      if (url.startsWith('/spots?')) return { items: [{ id: '4', name: '鼓浪屿' }], total: 1 }
      if (url === '/me/notes/' + id) return server
      throw new Error('意外请求 ' + url)
    } },
    behavior: { uuid: () => 'request-key' },
    session: { get: () => state.user },
    community: require('../miniprogram/utils/community'),
    'community-receipt': require('../miniprogram/utils/community-receipt'),
    'note-draft': drafts
  }
  vm.runInNewContext(editor, {
    require: name => modules[name.split('/').at(-1)], wx, Page: item => { definition = item },
    getApp: () => app, getCurrentPages: () => [], setTimeout(cb) { timers.set(++serial, cb); return serial },
    clearTimeout(handle) { timers.delete(handle) }
  })
  const page = { ...definition, data: structuredClone(definition.data), setData(data) { Object.assign(this.data, data) } }
  page.onLoad({ id })
  page.onShow()
  await tick()
  const runTimer = () => { for (const cb of [...timers.values()]) cb() }
  return { page, state, storage, app, wx, calls, timers, runTimer, modals, navigation }
}

test('连续输入只暂存一次，预览不提交；恢复照片重新取链接，存储不含票据和 URL', async () => {
  const first = await open()
  first.page.change({ title: '海边' })
  first.page.change({ title: '鼓浪屿', content: '我的旅行', scenicId: '4', images: [{ id: '31', url: '/file?signature=secret' }] })
  assert.equal(first.timers.size, 1)
  assert.equal(first.storage.size, 0)
  first.page.togglePreview()
  assert.equal(first.page.data.previewing, true)
  assert.equal(first.page.data.dirty, true)
  assert.equal(first.page.data.localSaved, true)
  assert.equal(first.storage.size, 1)
  assert.doesNotMatch(JSON.stringify([...first.storage]), /token|signature|secret|url/i)
  assert.equal(first.calls.length, 1)
  first.page.onUnload()
  const next = await open(first)
  assert.equal(next.page.data.localPending.title, '鼓浪屿')
  await next.page.submit()
  assert.equal(next.calls.length, 1)
  next.state.handler = async () => ({ assetId: '31', url: '/fresh' })
  await next.page.resolveLocal(choose('restore'))
  assert.equal(next.calls.at(-1).url, '/assets/31/access')
  assert.equal(next.page.data.images[0].url, '/fresh')
  assert.equal(next.page.data.scenicIndex, 1)
  assert.equal(next.page.data.content, '我的旅行')
  assert.equal(next.page.data.dirty, true)
  assert.equal(next.calls.some(item => item.method), false)
})

test('本机稿按账号、环境、命名空间、游记编号隔离，未登录不可查看', async () => {
  const first = await open()
  first.page.change({ content: '私人记录' })
  first.page.onHide()
  for (const options of [{ owner: '102' }, { owner: null }, { runtime: { deploymentMode: 'cloud' } },
    { runtime: { sessionNamespace: 'new' } }, { runtime: { apiBase: 'http://other.invalid/api/v1' } }, { id: '9' }]) {
    const next = await open({ storage: first.storage, ...options })
    assert.equal(next.page.data.localPending, null)
    assert.doesNotMatch(JSON.stringify(next.page.data), /私人记录/)
  }
  const next = await open(first)
  next.app.globalData.apiBase = 'http://other.invalid/api/v1'
  next.page.onShow()
  assert.equal(next.page.data.unavailable, true)
  assert.doesNotMatch(JSON.stringify(next.page.data), /私人记录/)
})

test('版本不一致先核对，取消不覆盖，确认仍须主动保存，冲突保留本机内容', async () => {
  const first = await open({ id: '9' })
  first.page.change({ title: '我的标题' })
  first.page.onUnload()
  const next = await open({ id: '9', storage: first.storage, server: { ...note, version: 4 } })
  assert.equal(next.page.data.localPending.conflict, true)
  assert.equal(next.page.data.title, note.title)
  next.state.confirm = false
  await next.page.resolveLocal(choose('restore'))
  assert.equal(next.page.data.title, note.title)
  assert.equal(next.storage.size, 1)
  next.state.confirm = true
  await next.page.resolveLocal(choose('restore'))
  assert.equal(next.page.data.title, '我的标题')
  assert.equal(next.page.data.version, 4)
  assert.equal(next.calls.length, 2)
  next.state.handler = async () => { throw Object.assign(new Error('版本冲突'), { code: 'VERSION_CONFLICT' }) }
  await next.page.save()
  assert.equal(next.calls.at(-1).data.version, 4)
  assert.equal(next.page.data.reloadAvailable, true)
  assert.equal(next.storage.size, 1)
})

test('创建回包期间继续输入，草稿迁到新编号，第二次手动保存清理本机副本', async () => {
  const h = await open()
  h.page.change({ title: '发送时' })
  h.runTimer()
  let release
  h.state.handler = () => new Promise(resolve => { release = resolve })
  const saving = h.page.save()
  h.page.change({ title: '发送后' })
  h.page.onHide()
  release({ ...note, title: '发送时' })
  await saving
  h.page.onShow()
  assert.equal(h.storage.size, 1)
  const [[key, value]] = h.storage
  assert.match(key, /:9$/)
  assert.equal(value.title, '发送后')
  assert.equal(value.version, 3)
  h.state.handler = async () => ({ ...note, title: '发送后', version: 4 })
  await h.page.save()
  assert.equal(h.calls.at(-1).method, 'PUT')
  assert.equal(h.storage.size, 0)
  assert.equal(h.page.data.dirty, false)
})

test('其他编辑页先写入时，旧页面无法覆盖或清除该草稿', async () => {
  const first = await open()
  const second = await open(first)
  second.page.change({ title: '第二页新稿' })
  second.page.onHide()
  first.page.change({ title: '第一页旧稿' })
  first.runTimer()
  assert.match(first.page.data.localError, /其他页面/)
  first.page.onUnload()
  assert.equal([...first.storage.values()][0].title, '第二页新稿')
})

test('照片暂不可用时保留编号供重试，恢复期间更换账号不回填内容', async () => {
  const first = await open()
  first.page.change({ title: '私有记录', images: [{ id: '18', url: 'private' }] })
  first.page.onUnload()
  const next = await open(first)
  next.state.handler = async () => { throw new Error('网络错误') }
  await next.page.resolveLocal(choose('restore'))
  assert.equal(next.page.data.images[0].id, '18')
  assert.equal(next.page.data.images[0].url, '')
  next.state.handler = async () => ({ assetId: '18', url: '/restored' })
  await next.page.retryImage({ currentTarget: { dataset: { index: 0 } } })
  assert.equal(next.page.data.images[0].url, '/restored')
  const last = await open(first)
  let release
  last.state.handler = () => new Promise(resolve => { release = resolve })
  const pending = last.page.resolveLocal(choose('restore'))
  last.state.user = identity('102')
  release({ assetId: '18', url: '/restored' })
  await pending
  assert.equal(last.page.data.unavailable, true)
  assert.doesNotMatch(JSON.stringify(last.page.data), /私有记录|restored/)
})

test('本机保存失败给出提示，不阻塞手动保存；主动放弃后卸载不再写回', async () => {
  const h = await open({ id: '9' })
  h.wx.setStorageSync = () => { throw new Error('quota') }
  h.page.change({ content: '临时正文' })
  h.runTimer()
  assert.match(h.page.data.localError, /存储空间/)
  assert.equal(h.page.data.localSaved, false)
  h.state.handler = async () => ({ ...note, version: 4 })
  await h.page.save()
  assert.equal(h.page.data.dirty, false)
  const discard = await open()
  discard.page.change({ title: '不保留' })
  discard.runTimer()
  await discard.page.back()
  discard.page.onUnload()
  assert.equal(discard.storage.size, 0)
})

test('主动退出只清理同一账号、同一环境的游记草稿，保留其他账号与幂等回执', async () => {
  const h = await open()
  h.page.change({ title: '原账号' })
  h.page.onHide()
  const other = await open({ storage: h.storage, owner: '1011' })
  other.page.change({ title: '其他账号' })
  other.page.onHide()
  h.storage.set('creation-receipt', 'request-id')
  drafts.clearOwner(h.wx, h.app.globalData, '101')
  h.app.globalData.logoutVersion++
  h.state.user = null
  h.page.onShow()
  assert.equal(h.page.data.title, '')
  assert.equal(h.storage.size, 2)
  assert.doesNotMatch(JSON.stringify([...h.storage]), /原账号/)
  assert.match(JSON.stringify([...h.storage]), /其他账号/)
})

test('点击保存早于暂存计时器，登录过期后重新打开仍可恢复已输入内容', async () => {
  const h = await open({ id: '9' })
  h.page.change({ content: '尚未保存的正文' })
  h.state.handler = async () => {
    h.state.user = null
    throw Object.assign(new Error('请登录'), { code: 'UNAUTHENTICATED' })
  }
  await h.page.save()
  assert.equal(h.page.data.needsLogin, true)
  h.page.onUnload()
  const next = await open({ storage: h.storage, id: '9' })
  assert.equal(next.page.data.localPending.content, '尚未保存的正文')
  assert.equal(next.calls.some(item => item.method), false)
})

test('恢复确认期间其他页面更新时重新展示最新本机稿，避免误删或误恢复', async () => {
  for (const action of ['restore', 'discard']) {
    const h = await open()
    h.page.change({ title: '旧内容' })
    h.runTimer()
    const other = await open(h)
    assert.equal(other.page.data.localPending.title, '旧内容')
    h.page.change({ title: '最新本机稿' })
    h.runTimer()
    await other.page.resolveLocal(choose(action))
    assert.equal(other.page.data.localPending.title, '最新本机稿')
    assert.match(other.page.data.localError, /重新核对/)
    assert.equal(other.page.data.dirty, false)
    assert.equal(h.storage.size, 1)
    await other.page.resolveLocal(choose('restore'))
    assert.equal(other.page.data.title, '最新本机稿')
    assert.equal(other.page.data.localError, '')
  }
})

test('预览中的失效图片可回到编辑页重试，迟到的旧错误不覆盖新链接', async () => {
  const h = await open({ id: '9', server: { ...note, imageAssetIds: ['11'], imageUrls: ['/expired'] } })
  const error = { currentTarget: { dataset: { id: '11', url: '/expired' } } }
  h.page.togglePreview()
  h.page.imageFailed(error)
  assert.equal(h.page.data.images[0].url, '')
  assert.equal(h.page.data.images[0].id, '11')
  assert.equal(h.page.data.dirty, false)
  h.page.togglePreview()
  h.state.handler = async () => ({ assetId: '11', url: '/fresh' })
  await h.page.retryImage({ currentTarget: { dataset: { index: 0 } } })
  h.page.imageFailed(error)
  assert.equal(h.page.data.images[0].url, '/fresh')
  assert.equal(h.storage.size, 0)
  assert.equal(h.calls.some(item => item.method), false)
})

test('从审核提醒进入已驳回游记时保留原因，恢复本机稿后不自动提交', async () => {
  const h = await open({ id: '9' })
  h.page.change({ content: '修订后的游记' })
  h.page.onUnload()
  const next = await open({ id: '9', storage: h.storage, server: {
    ...note, version: 4, status: 'REJECTED', reviewReason: '请核实交通信息'
  } })
  await next.page.resolveLocal(choose('restore'))
  assert.match(next.page.data.notice, /请核实交通信息/)
  assert.equal(next.page.data.content, '修订后的游记')
  assert.equal(next.calls.some(item => item.method), false)
})

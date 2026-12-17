const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { API_BASE, GATEWAY, loadRuntime, prepareProject, verifyRuntime } = require('./t37-project.cjs')

const identity = { runId: 'a'.repeat(32), attemptId: 'b'.repeat(32) }
const sessionNamespace = 't37-' + identity.runId
const defaultBase = 'http://127.0.0.1:8081/api/v1'
const localApp = `App({ globalData: { apiBase: '${defaultBase}', mapTargetId: '' } })\n`

function fixture(t, app = localApp) {
  const fixtureRoot = fs.realpathSync(os.tmpdir())
  const root = fs.mkdtempSync(path.join(fixtureRoot, 'fujian-t37-project-test-'))
  t.after(() => {
    const resolved = fs.realpathSync(root)
    if (path.dirname(resolved) === fixtureRoot && path.basename(resolved).startsWith('fujian-t37-project-test-')) {
      fs.rmSync(resolved, { recursive: true })
    }
  })
  const source = path.join(root, 'miniprogram')
  const local = path.join(root, '.local')
  const project = path.join(local, 't37-test-copy')
  fs.mkdirSync(path.join(source, 'pages/index'), { recursive: true })
  fs.mkdirSync(path.join(source, 'utils'))
  fs.mkdirSync(local)
  fs.writeFileSync(path.join(source, 'app.js'), app)
  fs.writeFileSync(path.join(source, 'app.json'), JSON.stringify({ pages: ['pages/index/index'] }))
  fs.writeFileSync(path.join(source, 'project.config.json'), JSON.stringify({ projectname: 'untouched-main' }))
  fs.writeFileSync(path.join(source, 'project.private.config.json'), '{}')
  fs.writeFileSync(path.join(source, 'pages/index/index.wxml'), '<view>公开景点</view>\n')
  fs.writeFileSync(path.join(source, 'pages/index/Project.Private.Config.json'), '{}')
  const prepare = (options = {}) => prepareProject({ root, project, identity, projectName: 'T37 isolated fixture', ...options })
  return { root, source, local, project, prepare }
}

function runtimeData(project) {
  let actual
  const app = path.join(project, 'app.js')
  vm.runInNewContext(fs.readFileSync(app, 'utf8'), {
    App(value) { actual = value.globalData },
    require: createRequire(app)
  })
  return JSON.parse(JSON.stringify(actual))
}

test('新 T37 副本固定指向 18087 并标识轮次，最先进入无请求连接页', t => {
  const f = fixture(t)
  assert.equal(f.prepare(), f.project)
  assert.deepEqual(runtimeData(f.project), { apiBase: API_BASE, t37Verification: identity, sessionNamespace, mapTargetId: '' })
  const manifest = JSON.parse(fs.readFileSync(path.join(f.project, 'app.json'), 'utf8'))
  assert.deepEqual(manifest.pages, [GATEWAY, 'pages/index/index'])
  assert.equal(fs.readFileSync(path.join(f.project, GATEWAY + '.js'), 'utf8'), 'Page({})\n')
  assert.equal(fs.readFileSync(path.join(f.project, 'pages/index/index.wxml'), 'utf8'), '<view>公开景点</view>\n')
  assert.ok(!fs.existsSync(path.join(f.project, 'project.private.config.json')))
  assert.ok(!fs.existsSync(path.join(f.project, 'pages/index/Project.Private.Config.json')))
  assert.equal(fs.readFileSync(path.join(f.source, 'app.js'), 'utf8'), localApp)
  assert.throws(() => f.prepare({ identity: { ...identity, attemptId: 'c'.repeat(32) } }), /EEXIST/)
  assert.deepEqual(runtimeData(f.project).t37Verification, identity)
})

test('显式部署模式只在生成副本切换回环后端，源云端设置保持', t => {
  const f = fixture(t, `
const { createRuntime } = require('./utils/runtime-config')
const deployment = require('./utils/deployment')
App({ globalData: { ...createRuntime(deployment, '${defaultBase}'), mapTargetId: '' } })\n`)
  const config = path.join(f.source, 'utils/deployment.js')
  const original = 'module.exports = { mode: "cloud", apiBase: "https://example.invalid/api/v1" }\n'
  fs.writeFileSync(config, original)
  fs.copyFileSync(path.join(__dirname, '../miniprogram/utils/runtime-config.js'), path.join(f.source, 'utils/runtime-config.js'))
  f.prepare()
  assert.deepEqual(runtimeData(f.project), { apiBase: API_BASE, deploymentMode: 'local', t37Verification: identity, sessionNamespace, mapTargetId: '' })
  assert.equal(fs.readFileSync(config, 'utf8'), original)
})

test('同端口同游客编号的新轮次不读取旧草稿、常用地点或已读状态，同轮重连仍能恢复', t => {
  const drafts = require('../miniprogram/utils/note-draft')
  const places = require('../miniprogram/utils/map-places')
  const inbox = require('../miniprogram/utils/inbox')
  const f = fixture(t)
  const first = runtimeData(f.prepare())
  const retry = runtimeData(f.prepare({ project: path.join(f.local, 'retry'),
    identity: { ...identity, attemptId: 'e'.repeat(32) } }))
  const next = runtimeData(f.prepare({ project: path.join(f.local, 'next'),
    identity: { ...identity, runId: 'd'.repeat(32) } }))
  const data = new Map()
  const storage = { getStorageSync: key => data.get(key), setStorageSync: (key, value) => data.set(key, value) }
  const draft = runtime => drafts.open(storage, drafts.scope(runtime, '1'), '')
  const key = runtime => places.storageKey(runtime, { profile: { id: '1' } })
  draft(first).write({ version: 0, title: '上一轮', content: '', scenicId: '', imageAssetIds: [] })
  places.write(storage, key(first), { favorites: [{ id: '1', name: '上一轮' }], history: [] })
  assert.equal(inbox.mark(storage, first, '1', ['NOTE-1-1']), true)
  for (const runtime of [next, { apiBase: API_BASE }]) {
    assert.equal(draft(runtime).current, null)
    assert.deepEqual(places.read(storage, key(runtime)).favorites, [])
    assert.equal(inbox.readIds(storage, runtime, '1').size, 0)
  }
  assert.equal(draft(retry).current.title, '上一轮')
  assert.equal(places.read(storage, key(retry)).favorites[0].name, '上一轮')
  assert.equal(inbox.readIds(storage, retry, '1').has('NOTE-1-1'), true)
})

test('拒绝把验收副本放到 .local 之外或经目录链接复制，并拒绝不明确 API', t => {
  const f = fixture(t)
  const outside = path.join(f.root, 'outside')
  assert.throws(() => f.prepare({ project: outside }), /副本必须/)
  assert.ok(!fs.existsSync(outside))

  const original = path.join(f.source, 'app.js')
  fs.writeFileSync(original, localApp + `// '${defaultBase}'\n`)
  assert.throws(() => f.prepare(), /无法唯一确认/)
  fs.writeFileSync(original, localApp.replace("mapTargetId: ''", "sessionNamespace: ''"))
  assert.throws(() => f.prepare(), /无法唯一确认/)
  assert.ok(!fs.existsSync(f.project))
  fs.writeFileSync(original, localApp)

  fs.mkdirSync(outside)
  fs.symlinkSync(outside, path.join(f.source, 'utils', 'junction'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => f.prepare(), /链接|重解析/)
  assert.ok(!fs.existsSync(path.join(f.project, 'utils', 'junction')))
})

test('隔离配置必须绑定合法轮次与端口，解析错误不会暴露配置内容', t => {
  const f = fixture(t)
  const file = path.join(f.local, 't37-runtime.json')
  const runtime = { runId: identity.runId, stamp: '20261120T181908Z', schema: 't37_e2e', backendPort: 18087, dbPort: 13212 }
  for (const change of [{ runId: [runtime.runId] }, { stamp: '../../escape' }, { schema: 'main' }, { backendPort: 8081 },
    { dbPort: 3307 }, { dbPort: 65536 }, { dbPort: '13212' }]) {
    fs.writeFileSync(file, JSON.stringify({ ...runtime, ...change }))
    assert.throws(() => loadRuntime(f.root), /本轮隔离配置无效/)
  }
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify(runtime))
  assert.deepEqual(loadRuntime(f.root), runtime)
  fs.writeFileSync(file, 'private-value:broken-json')
  assert.throws(() => loadRuntime(f.root), { message: '无法读取 T37 本轮隔离配置' })
})

test('SDK 核对实际 API、缓存范围与副本标识，拒绝主项目、旧轮次或同轮其他尝试', async () => {
  let actual = { apiBase: API_BASE, t37Verification: identity, sessionNamespace }
  const mini = {
    async evaluate(fn) {
      return JSON.parse(JSON.stringify(vm.runInNewContext(`(${fn})()`, {
        getApp: () => ({ globalData: actual })
      })))
    }
  }
  assert.deepEqual(await verifyRuntime(mini, identity), actual)
  actual = { apiBase: defaultBase, t37Verification: identity }
  await assert.rejects(verifyRuntime(mini, identity), /API 地址不是本轮/)
  actual = { apiBase: API_BASE, t37Verification: { ...identity, runId: '0'.repeat(32) } }
  await assert.rejects(verifyRuntime(mini, identity), /不是本轮准备/)
  actual = { apiBase: API_BASE, t37Verification: { ...identity, attemptId: '0'.repeat(32) } }
  await assert.rejects(verifyRuntime(mini, identity), /不是本轮准备/)
})

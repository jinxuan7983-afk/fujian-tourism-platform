const fs = require('node:fs')
const path = require('node:path')

const API_BASE = 'http://127.0.0.1:18087/api/v1'
const GATEWAY = 'pages/t37-gateway/index'
const nonce = /^[0-9a-f]{32}$/
const stamp = /^\d{8}T\d{6}Z$/
const nonDatabasePorts = new Set([3306, 3307, 5173, 8081, 15175, 18087, 19427])

function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function plainDirectory(directory) {
  const info = fs.lstatSync(directory)
  if (!info.isDirectory() || !samePath(directory, fs.realpathSync(directory))) {
    throw Error('T37 要求普通目录，且不能经过目录链接')
  }
}

function regularFile(file) {
  if (!fs.lstatSync(file).isFile()) throw Error('T37 要求普通配置文件')
  return fs.readFileSync(file, 'utf8')
}

function validNonce(value) {
  return typeof value === 'string' && nonce.test(value)
}

function loadRuntime(root) {
  let config
  try {
    const local = path.join(fs.realpathSync(root), '.local')
    plainDirectory(local)
    config = JSON.parse(regularFile(path.join(local, 't37-runtime.json')).replace(/^\uFEFF/, ''))
  } catch (_) {
    throw Error('无法读取 T37 本轮隔离配置')
  }
  if (!config || !validNonce(config.runId) || typeof config.stamp !== 'string' || !stamp.test(config.stamp) ||
      config.schema !== 't37_e2e' || config.backendPort !== 18087 ||
      !Number.isInteger(config.dbPort) || config.dbPort < 1024 || config.dbPort > 65535 ||
      nonDatabasePorts.has(config.dbPort)) {
    throw Error('T37 本轮隔离配置无效')
  }
  return config
}

function validIdentity(identity) {
  return identity && validNonce(identity.runId) && validNonce(identity.attemptId)
}

const namespace = identity => 't37-' + identity.runId

function prepareProject({ root, project, identity, projectName }) {
  if (!validIdentity(identity)) throw Error('T37 轮次或尝试编号无效')
  if (typeof projectName !== 'string' || !projectName.trim()) throw Error('T37 副本项目名称无效')
  const canonicalRoot = fs.realpathSync(root)
  const source = path.join(canonicalRoot, 'miniprogram')
  const local = path.join(canonicalRoot, '.local')
  plainDirectory(source)
  plainDirectory(local)
  const destination = path.resolve(project)
  if (!samePath(path.dirname(destination), local)) throw Error('T37 副本必须是 .local 内的新目录')

  const app = regularFile(path.join(source, 'app.js'))
  const localApi = /(['"])http:\/\/127\.0\.0\.1:8081\/api\/v1\1/g
  const directApi = /\bapiBase\s*:\s*(['"])http:\/\/127\.0\.0\.1:8081\/api\/v1\1/
  const deploymentApi = /\.\.\.\s*createRuntime\s*\(\s*deployment\s*,\s*(['"])http:\/\/127\.0\.0\.1:8081\/api\/v1\1\s*\)/
  const deploymentImport = /\brequire\s*\(\s*(['"])\.\/utils\/deployment(?:\.js)?\1\s*\)/
  const appData = /\bglobalData\s*:\s*\{/g
  const usesDeployment = deploymentApi.test(app) && deploymentImport.test(app)
  if ((!directApi.test(app) && !usesDeployment) || Array.from(app.matchAll(localApi)).length !== 1 ||
      Array.from(app.matchAll(appData)).length !== 1 || /\b(t37Verification|sessionNamespace)\b/.test(app)) {
    throw Error('无法唯一确认小程序源码里的本机 API 配置')
  }
  if (usesDeployment) regularFile(path.join(source, 'utils', 'deployment.js'))

  const gatewayDirectory = path.dirname(GATEWAY)
  const manifest = JSON.parse(regularFile(path.join(source, 'app.json')))
  const projectConfig = JSON.parse(regularFile(path.join(source, 'project.config.json')))
  if (!Array.isArray(manifest.pages) || !manifest.pages.length || manifest.entryPagePath ||
      manifest.pages.includes(GATEWAY) || fs.existsSync(path.join(source, gatewayDirectory))) {
    throw Error('小程序源码无法安全插入 T37 连接页')
  }

  fs.mkdirSync(destination)
  const copyOptions = {
    recursive: true,
    force: false,
    errorOnExist: true,
    filter(file) {
      if (path.basename(file).toLowerCase() === 'project.private.config.json') return false
      const info = fs.lstatSync(file)
      if (!info.isFile() && !info.isDirectory()) throw Error('T37 小程序源码不能包含链接或特殊文件')
      if (!samePath(file, fs.realpathSync(file))) throw Error('T37 小程序源码不能包含重解析路径')
      return true
    }
  }
  for (const entry of fs.readdirSync(source)) {
    fs.cpSync(path.join(source, entry), path.join(destination, entry), copyOptions)
  }

  const marker = { runId: identity.runId, attemptId: identity.attemptId }
  // local 的 createRuntime 会返回空命名空间。必须在展开之后设置本轮缓存范围。
  const isolatedApp = app.replace(usesDeployment ? deploymentApi : directApi, config =>
    config.replace(localApi, (_, quote) => quote + API_BASE + quote) +
      ',\n    sessionNamespace: ' + JSON.stringify(namespace(identity)))
    .replace(appData, match => match + '\n    t37Verification: ' + JSON.stringify(marker) + ',')
  fs.writeFileSync(path.join(destination, 'app.js'), isolatedApp)
  if (usesDeployment) {
    const deployment = { mode: 'local', apiBase: API_BASE, sessionNamespace: '' }
    fs.writeFileSync(path.join(destination, 'utils', 'deployment.js'), 'module.exports = ' + JSON.stringify(deployment) + '\n')
  }

  const gateway = path.join(destination, gatewayDirectory)
  fs.mkdirSync(gateway, { recursive: true })
  fs.writeFileSync(path.join(gateway, 'index.js'), 'Page({})\n', { flag: 'wx' })
  fs.writeFileSync(path.join(gateway, 'index.json'), JSON.stringify({ navigationBarTitle: 'T37 隔离连接' }), { flag: 'wx' })
  fs.writeFileSync(path.join(gateway, 'index.wxml'), '<view class="gateway"><view>T37 隔离验收</view><text>等待测试工具确认当前连接，再进入业务页面。</text></view>', { flag: 'wx' })
  fs.writeFileSync(path.join(gateway, 'index.wxss'), '.gateway{padding:80rpx 40rpx;font-size:36rpx;color:#27543d}.gateway text{display:block;margin-top:40rpx;font-size:28rpx;line-height:1.8}', { flag: 'wx' })
  manifest.pages.unshift(GATEWAY)
  projectConfig.projectname = projectName
  fs.writeFileSync(path.join(destination, 'app.json'), JSON.stringify(manifest, null, 2))
  fs.writeFileSync(path.join(destination, 'project.config.json'), JSON.stringify(projectConfig, null, 2))
  return destination
}

async function verifyRuntime(mini, identity) {
  if (!validIdentity(identity)) throw Error('T37 轮次或尝试编号无效')
  const actual = await mini.evaluate(() => {
    const data = getApp().globalData
    return { apiBase: data.apiBase, t37Verification: data.t37Verification, sessionNamespace: data.sessionNamespace }
  })
  if (actual?.apiBase !== API_BASE) throw Error('实际 API 地址不是本轮隔离后端')
  const marker = actual.t37Verification
  if (marker?.runId !== identity.runId || marker.attemptId !== identity.attemptId) {
    throw Error('实际小程序不是本轮准备的 T37 副本')
  }
  if (actual.sessionNamespace !== namespace(identity)) throw Error('T37 本轮缓存命名空间不匹配')
  return actual
}

module.exports = { API_BASE, GATEWAY, loadRuntime, prepareProject, verifyRuntime }

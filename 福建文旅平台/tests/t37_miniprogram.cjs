// 交互式驱动：官方SDK操作渲染页面，原生弹窗由Windows桌面工具点击。
// 仅连接t37_isolated.py创建的实例；合成游客会话明确记录，不替代真实微信登录。
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const { loadRuntime, prepareProject, verifyRuntime, API_BASE, GATEWAY } = require('./t37-project.cjs')
const root = path.resolve(__dirname, '..'), key = 'fujian-tourism-user-session'
const cfg = loadRuntime(root)
const identity = { runId: cfg.runId, attemptId: crypto.randomUUID().replaceAll('-', '') }
const suffix = cfg.stamp + '-' + identity.attemptId
const project = path.join(root, '.local', 't37-mini-' + suffix)
const backup = path.join(root, '.local', 't37-original-session-' + suffix + '.json')
const reportFile = path.join(root, '验收记录', 'T37_小程序桌面回归_' + suffix + '.json')
const report = {
  at: new Date().toISOString(),
  ...identity, stamp: cfg.stamp,
  method: 'official SDK rendered pages and Windows native modal clicks, actual isolated HTTP/MySQL',
  identityMode: 'synthetic USER sessions in isolated database except explicitly recorded real wx.login attempt',
  checks: [], observations: [], screenshots: []
}
const storedTokens = new Set()
let mini, originalSnapshot
let prepared = false, wroteReport = false, operationPending = false
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const absent = value => value === undefined || value === ''
const snapshot = value => JSON.stringify(absent(value) ? { present: false } : { present: true, value })

function save() {
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), { flag: wroteReport ? 'w' : 'wx' })
  wroteReport = true
}

function check(name, pass, evidence) { report.checks.push({ name, passed: !!pass, ...(evidence === undefined ? {} : { evidence }) }); save(); if (!pass) throw Error(name); return { name, passed: true } }

function verifyCurrentRun() {
  if (loadRuntime(root).runId !== identity.runId) throw Error('当前 T37 隔离轮次已改变')
}

async function requireGateway(connection) {
  if ((await connection.currentPage())?.path !== GATEWAY) throw Error('会话备份和恢复必须在 T37 无请求连接页执行')
}

async function disconnect(connection) {
  if (mini === connection) mini = undefined
  try {
    await connection.disconnect()
    report.sdkDisconnected = true
  } catch (_) {
    report.sdkDisconnected = false
  }
}

async function verifyProject(connection) {
  try {
    verifyCurrentRun()
    await verifyRuntime(connection, identity)
    verifyCurrentRun()
  } catch (error) {
    report.contextVerified = false
    throw error
  }
}

async function verifiedConnection() {
  const connection = mini
  if (!connection) throw Error('请先连接并核对 T37 隔离副本')
  try {
    await verifyProject(connection)
  } catch (error) {
    if (originalSnapshot !== undefined) report.cleanupStatus = 'PENDING_RESTORE'
    await disconnect(connection)
    save()
    throw error
  }
  return connection
}

async function withDriverOperation(operation) {
  if (operationPending) throw Error('已有 T37 会话操作正在执行')
  operationPending = true
  try {
    return await operation()
  } finally {
    operationPending = false
  }
}

function sessionOwned(value) {
  if (absent(value) || snapshot(value) === originalSnapshot) return true
  const originalToken = JSON.parse(originalSnapshot).value?.token
  return typeof value?.token === 'string' && !!value.token &&
    (value.token === originalToken || storedTokens.has(value.token))
}

async function writeSession(value) {
  const connection = await verifiedConnection()
  const current = await connection.callWxMethod('getStorageSync', key)
  if (!sessionOwned(current)) {
    report.cleanupStatus = 'PENDING_NEW_SESSION'
    save()
    throw Error('当前会话已变化，拒绝覆盖未知身份')
  }
  delete report.sessionRestored
  delete report.cleanupStatus
  await verifiedConnection()
  if (absent(value)) {
    await connection.callWxMethod('removeStorageSync', key)
  } else {
    storedTokens.add(value.token)
    await connection.callWxMethod('setStorageSync', key, value)
  }
  await verifiedConnection()
  if (snapshot(await connection.callWxMethod('getStorageSync', key)) !== snapshot(value)) {
    report.cleanupStatus = 'PENDING_RESTORE'
    save()
    throw Error('更新 T37 调试会话后的读回不一致')
  }
}

async function settled(page, predicate = () => true, allowError = false) {
  for (let i = 0; i < 100; i++) {
    const d = await page.data()
    if (i && !d.loading && !d.busy && !d.saving && !d.submitting && !d.quoteLoading && predicate(d)) {
      if (d.error && !allowError) throw Error(d.error)
      return d
    }
    await sleep(150)
  }
  throw Error('页面未完成加载: ' + page.path)
}
async function current(route) { for (let i = 0; i < 100; i++) { const p = await mini.currentPage(); if (p?.path === route) return p; await sleep(150) } throw Error('页面未跳转: ' + route) }
async function shot(label) {
  const connection = await verifiedConnection()
  const file = 'T37_' + label + '_' + suffix + '.png'
  await connection.screenshot({ path: path.join(root, '验收记录', file) })
  report.screenshots.push(file); save(); return file
}
module.exports = {
  cfg, report, project, settled, current, check, shot, sleep,
  async tapText(page, text) {
    await verifiedConnection()
    for (const element of await page.$$('button')) if ((await element.text()).trim() === text) return element.tap()
    throw Error('未找到已渲染按钮: ' + text)
  },
  prepare() {
    verifyCurrentRun()
    if (prepared) return project
    prepareProject({ root, project, identity, projectName: 'T37-isolated-verification' })
    report.sourceHashes = Object.fromEntries(['app.json', 'app.js', 'utils/api.js', 'pages/map/index.js']
      .map(file => [file, sha(path.join(root, 'miniprogram', file))]))
    report.preparedAppSha256 = sha(path.join(project, 'app.js'))
    report.preparedManifestSha256 = sha(path.join(project, 'app.json'))
    report.driverSha256 = sha(__filename)
    prepared = true
    save()
    return project
  },
  async connect() {
    return withDriverOperation(async () => {
      if (mini) throw Error('T37 调试连接已存在')
      delete report.sdkDisconnected
      delete report.sessionRestored
      delete report.cleanupStatus
      report.contextVerified = false
      const connection = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19427' })
      try {
        await verifyProject(connection)
        await requireGateway(connection)
        const info = await connection.systemInfo()
        await verifyProject(connection)
        if (originalSnapshot === undefined) {
          const original = snapshot(await connection.callWxMethod('getStorageSync', key))
          fs.writeFileSync(backup, original, { flag: 'wx' })
          originalSnapshot = original
          report.originalSessionBackedUp = true
        }
        report.SDKVersion = info.SDKVersion
        report.apiBase = API_BASE
        report.gatewayVerified = true
        report.contextVerified = true
        save()
        mini = connection
        return connection
      } catch (error) {
        await disconnect(connection)
        if (originalSnapshot !== undefined) report.cleanupStatus = 'PENDING_RESTORE'
        save()
        throw error
      }
    })
  },
  async guest() { return withDriverOperation(() => writeSession(undefined)) },
  async user(index = 0) {
    const value = Number.isInteger(index) && index >= 0 ? cfg.sessions?.[index] : null
    if (typeof value?.token !== 'string' || !value.token) throw Error('未知的 T37 隔离测试会话')
    return withDriverOperation(() => writeSession(value))
  },
  observe(name, detail) { report.observations.push({ name, detail }); save() },
  async cleanup() {
    return withDriverOperation(async () => {
      if (!mini) return
      delete report.sessionRestored
      delete report.cleanupStatus
      try {
        const connection = await verifiedConnection()
        await connection.reLaunch('/' + GATEWAY)
        await requireGateway(connection)
        await verifiedConnection()
        const current = await connection.callWxMethod('getStorageSync', key)
        if (!sessionOwned(current)) {
          report.cleanupStatus = 'PENDING_NEW_SESSION'
          return
        }
        if (snapshot(current) !== originalSnapshot) {
          await verifiedConnection()
          const original = JSON.parse(originalSnapshot)
          if (original.present) await connection.callWxMethod('setStorageSync', key, original.value)
          else await connection.callWxMethod('removeStorageSync', key)
        }
        await verifiedConnection()
        if (snapshot(await connection.callWxMethod('getStorageSync', key)) !== originalSnapshot) {
          throw Error('恢复 T37 调试会话后的读回不一致')
        }
        report.sessionRestored = true
        report.cleanupStatus = 'RESTORED'
      } catch (error) {
        report.cleanupStatus = 'PENDING_RESTORE'
        throw error
      } finally {
        if (mini) await disconnect(mini)
        save()
      }
    })
  }
}

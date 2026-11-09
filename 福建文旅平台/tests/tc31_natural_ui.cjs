// Same mounted production component, native engine, natural 600s signature TTL.
// Only network bandwidth is shaped; no callback, descriptor or clock replacement.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const root = path.resolve(__dirname, '..')
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/resilience-active.json'), 'utf8'))
const cfg = JSON.parse(fs.readFileSync(path.join(active.directory, 'runtime-private.json'), 'utf8'))
const output = path.join(root, '验收记录', 'M6_TC31_限速自然到期_' + cfg.runId + '.json')
const report = { runId: cfg.runId, at: new Date().toISOString(), scope: 'desktop native stream; synthetic identity; shaped6200Bps; original descriptors and TTL; not phone QA', sourceSha256: hash(fs.readFileSync(__filename)), checks: [], samples: [], complete: false }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let mini, component, originalHash, sessionHash
function hash(v) { return crypto.createHash('sha256').update(Buffer.isBuffer(v) ? v : JSON.stringify(v)).digest('hex') }
function save() { fs.writeFileSync(output, JSON.stringify(report, null, 2)) }
function check(name, passed, evidence) { report.checks.push({ name, passed: !!passed, evidence }); save(); if (!passed) throw Error(name) }
function network() { return JSON.parse(fs.readFileSync(path.join(cfg.privateDirectory, 'network.json'), 'utf8')).events }
async function sample() {
  const value = await mini.evaluate(() => {
    const memo = getApp().globalData.__tc31Natural
    if (!memo) return null
    const c = memo.component, context = memo.context, native = {}
    for (const key of ['currentTime', 'duration', 'paused', 'buffered']) {
      try { native[key] = context[key] === undefined ? null : context[key] } catch (_) { native[key] = null }
    }
    return { native, sameContext: c._context === context, alive: c._alive, contextNull: c._context === null,
      recovered: c._recovered, position: c._position, notice: c.data.notice, events: memo.events.slice(), now: Date.now() }
  })
  report.samples.push({ at: new Date().toISOString(), value }); save(); return value
}
async function until(read, predicate, seconds = 30) {
  const deadline = Date.now() + seconds * 1000
  while (Date.now() < deadline) { const v = await read(); if (predicate(v)) return v; await sleep(250) }
  throw Error('实际状态等待超时')
}
async function api(route, method = 'GET', body, token) {
  const response = await fetch('http://127.0.0.1:18095/api/v1' + route, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) })
  const value = await response.json(); if (!response.ok) throw Error('隔离HTTP失败')
  return value.data
}

async function main() {
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' })
  const control = path.join(cfg.privateDirectory, 'control.json')
  const mode = JSON.parse(fs.readFileSync(control, 'utf8'))
  Object.assign(mode, { audioBytesPerSecond: 6200, cutAudioGeneration: 0, audioListMode: 'live', delayExpiredResponseSeconds: 0 })
  fs.writeFileSync(control + '.tmp', JSON.stringify(mode)); fs.renameSync(control + '.tmp', control)
  mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19433' })
  check('连接本轮18098隔离副本', await mini.evaluate(() => getApp().globalData.apiBase) === 'http://127.0.0.1:18098/api/v1')
  report.SDKVersion = (await mini.systemInfo()).SDKVersion
  originalHash = hash(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session'))
  const gate = await mini.reLaunch('/pages/demo/index'); await (await gate.$('button[data-index="0"]')).tap()
  await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
  sessionHash = hash(await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey))
  const page = await mini.reLaunch('/pages/verification-audio/index')
  component = await page.$('#tc31-audio')
  await until(() => component.data(), d => !d.loading && d.audios.length === 1)
  check('单条真实解析长音轨超过600秒', (await component.data()).audios[0].durationSeconds > 600)
  await (await component.$('.audio-head')).tap()
  await until(() => mini.evaluate(() => !!getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')._context), Boolean)
  check('被动观察真实原生事件且不替换回调', await mini.evaluate(() => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio'), context = c._context
    const memo = { component: c, context, events: [], lastTime: 0 }
    getApp().globalData.__tc31Natural = memo
    const record = (type, extra = {}) => memo.events.push({ type, at: Date.now(), ...extra })
    context.onError(e => record('error', { errCode: e.errCode }))
    context.onPlay(() => record('play'))
    context.onStop(() => record('stop'))
    context.onTimeUpdate(() => { if (Date.now() - memo.lastTime >= 5000) { memo.lastTime = Date.now(); record('time', { currentTime: context.currentTime }) } })
    return true
  }))
  const deadline = Date.now() + 1500 * 1000
  let before, old
  while (Date.now() < deadline) {
    before = await sample()
    const event = network().find(e => e.kind === 'audioRequest' && [200, 206].includes(e.upstreamStatus))
    if (event) old = event
    if (old && Date.now() > old.expiresAtEpoch * 1000 + 1500 && before.native.currentTime > 601 && !before.native.paused) break
    if (before.events.some(e => e.type === 'error')) throw Error('自然到期前已有原生错误，不能作为同一正常播放证明')
    console.log(JSON.stringify({ phase: 'natural-wait', currentTime: before.native.currentTime, expiresInSeconds: old ? Math.ceil(old.expiresAtEpoch - Date.now() / 1000) : null }))
    await sleep(10000)
  }
  check('同一挂载真实播放超过600秒且原签名已自然过期', old && before.sameContext && before.native.currentTime > 601 && Date.now() > old.expiresAtEpoch * 1000 && !before.recovered)
  report.seek = { at: new Date().toISOString(), percent: 95, expectedSeconds: Math.round(cfg.longAudio.durationSeconds * .95), oldSignedPathSha256: old.signedPathSha256 }
  save()
  await (await component.$('slider')).trigger('change', { value: 95 })
  await until(async () => sample(), v => v.recovered && v.notice === '已恢复播放' && !v.native.paused && v.native.currentTime >= report.seek.expectedSeconds - 2, 60)
  const first = await sample(); await sleep(6500); const second = await sample()
  const events = network(), expired = events.filter(e => e.kind === 'audioRequest' && e.upstreamStatus === 401 && e.code === 'MEDIA_LINK_EXPIRED')
  const newer = events.filter(e => e.kind === 'audioRequest' && [200, 206].includes(e.upstreamStatus) && e.signedPathSha256 !== old.signedPathSha256 && e.expiresAtEpoch > old.expiresAtEpoch)
  check('生产滑块触发旧签名真实过期Range401', expired.some(e => e.signedPathSha256 === old.signedPathSha256 && e.range && e.requestAtEpoch > e.expiresAtEpoch), expired)
  check('相同原生context错误后新签名自动恢复并继续推进', first.sameContext && second.sameContext && second.native.currentTime > first.native.currentTime + 3 && newer.length > 0,
    { first: first.native, second: second.native, successfulNewRequests: newer.length })
  check('全程列表只有初次和自动恢复，无旧描述符回放或强断流', events.filter(e => e.kind === 'audioListResponse').length === 2
    && events.every(e => e.kind !== 'explicitAudioTransportCut' && !(e.kind === 'audioListResponse' && e.mode !== 'live')))
  check('媒体过期未清理隔离业务会话', sessionHash === hash(await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)))
  const credentials = JSON.parse(fs.readFileSync(path.join(cfg.demoDirectory, 'credentials-private.json'), 'utf8'))
  const admin = (await api('/admin/auth/login', 'POST', { username: credentials.adminUser, password: credentials.adminPassword })).token
  try {
    const rows = (await api('/admin/spots/' + cfg.longAudio.spotId + '/audios', 'GET', undefined, admin)).items
    const a = rows.find(x => x.id === cfg.longAudio.audioId)
    await api('/admin/audios/' + a.id, 'PUT', { assetId: a.assetId, title: a.title, transcript: a.transcript, sortOrder: a.sortOrder, version: a.version, status: 'DISABLED' }, admin)
  } finally { await api('/admin/auth/logout', 'POST', undefined, admin) }
  await mini.reLaunch('/pages/index/index')
  const left = await sample()
  check('离开后实际组件detach且context释放', !left.alive && left.contextNull)
  const emptyPage = await mini.reLaunch('/pages/verification-audio/index'), empty = await emptyPage.$('#tc31-audio')
  await until(() => empty.data(), d => !d.loading)
  check('停用后原组件重新加载为空态', (await empty.data()).empty)
  report.complete = true
}
main().catch(error => { report.failure = { type: error.name, message: error.message }; fs.writeFileSync(path.join(cfg.privateDirectory, 'natural-ui-error-private.txt'), error.stack || error.name) })
  .finally(async () => {
    if (mini) {
      try {
        if (originalHash) check('正式小程序会话键保持', originalHash === hash(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session')))
        await mini.disconnect()
      } catch (error) { report.finalizationFailure = error.name; report.complete = false }
    }
    report.finishedAt = new Date().toISOString(); save()
    console.log(JSON.stringify({ complete: report.complete, report: path.basename(output), failure: report.failure?.message }))
    process.exitCode = report.complete ? 0 : 1
  })

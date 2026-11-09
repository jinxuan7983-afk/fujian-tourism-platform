// Official SDK + genuine native events. Observers do not replace app callbacks.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const root = path.resolve(__dirname, '..')
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/resilience-active.json'), 'utf8'))
const cfg = JSON.parse(fs.readFileSync(path.join(active.directory, 'runtime-private.json'), 'utf8'))
const report = { runId: cfg.runId, at: new Date().toISOString(), scope: 'desktop SDK; synthetic identity; genuine native events after real transport reset; no phone/TTL claim', driverSha256: hash(fs.readFileSync(__filename)), checks: [], observations: [], screenshots: [] }
const output = path.join(root, '验收记录', 'M6_TC31_原生二次错误与释放_' + cfg.runId + '_02.json')
let mini, page, component, original, session, initialListCount, initialEventCount
function hash(value) { return crypto.createHash('sha256').update(Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex') }
function save() { fs.writeFileSync(output, JSON.stringify(report, null, 2)) }
function check(name, passed, evidence) { report.checks.push({ name, passed: !!passed, evidence }); save(); if (!passed) throw Error(name); return { name, passed: true } }
function note(name, detail) { report.observations.push({ name, at: new Date().toISOString(), detail }); save(); return detail }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(read, predicate, timeout = 20000) { const start = Date.now(); while (Date.now() - start < timeout) { const value = await read(); if (predicate(value)) return value; await sleep(200) } throw Error('等待实际状态超时') }
function control(mode, phase) { const file = path.join(cfg.privateDirectory, 'lifecycle-control.json'); fs.writeFileSync(file + '.tmp', JSON.stringify({ mode, phase, delaySeconds: 5 })); fs.renameSync(file + '.tmp', file) }
function network() { return JSON.parse(fs.readFileSync(path.join(cfg.privateDirectory, 'network.json'), 'utf8')).events }
async function shot(label) { const file = 'M6_TC31_' + label + '_' + cfg.runId + '.png'; await mini.screenshot({ path: path.join(root, '验收记录', file) }); report.screenshots.push(file); save(); return file }
async function sample() {
  return note('nativeSnapshot', await mini.evaluate(() => {
    const memo = getApp().globalData.__tc31Lifecycle
    if (!memo) return null
    const c = memo.component, context = memo.context
    let native = {}
    for (const key of ['currentTime', 'duration', 'paused', 'buffered']) { try { const value = context[key]; native[key] = value === undefined ? null : value } catch (_) { native[key] = 'unreadable' } }
    return { native, componentAlive: c._alive, componentContextNull: c._context === null, sameContext: c._context === context, recovered: c._recovered, events: memo.events.slice(), leftAt: memo.leftAt || null }
  }))
}
async function api(route, method = 'GET', body, token) {
  const response = await fetch('http://127.0.0.1:18095/api/v1' + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const value = await response.json(); if (!response.ok) throw Error('隔离HTTP ' + response.status + ' ' + value.code)
  return value.data
}
module.exports = { cfg, report, check, note, sample, shot, sleep,
  async begin(port = 19431) {
    fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' })
    mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:' + port })
    check('连接的是本轮18099隔离副本', await mini.evaluate(() => getApp().globalData.apiBase) === 'http://127.0.0.1:18099/api/v1')
    report.SDKVersion = (await mini.systemInfo()).SDKVersion
    original = hash(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session'))
    const gate = await mini.reLaunch('/pages/demo/index')
    await (await gate.$('button[data-index="0"]')).tap()
    await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
    session = hash(await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey))
    control('reset', 'two-native-errors')
    initialEventCount = network().length
    initialListCount = network().filter(e => e.kind === 'audioListResponse').length
    report.initialEventCount = initialEventCount
    report.initialListCount = initialListCount
    page = await mini.reLaunch('/pages/verification-audio/index')
    component = await page.$('#tc31-audio')
    const d = await until(() => component.data(), d => !d.loading && d.audios.length === 1)
    check('实际组件成功取得合成长音轨', d.duration === 0 && !d.error && d.audios[0].durationSeconds > 600)
    return { runId: cfg.runId, SDKVersion: report.SDKVersion, audioCount: d.audios.length }
  },
  async tapAndObserve() {
    await (await component.$('.audio-head')).tap()
    await until(() => mini.evaluate(() => !!getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')._context), Boolean)
    const observed = await mini.evaluate(() => {
      const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio'), context = c._context
      if (!context) return false
      const memo = { component: c, context, events: [] }
      getApp().globalData.__tc31Lifecycle = memo
      const record = (type, detail = {}) => memo.events.push({ type, at: Date.now(), sameContext: c._context === context, ...detail })
      context.onError(e => record('error', { errCode: e.errCode }))
      context.onPlay(() => record('play'))
      context.onPause(() => record('pause'))
      context.onStop(() => record('stop'))
      context.onTimeUpdate(() => { if (memo.events.length < 128) record('time', { currentTime: context.currentTime }) })
      return true
    })
    check('仅增加被动原生事件观察器', observed)
    return { observing: true }
  },
  async verifyErrors() {
    await until(() => component.data(), d => d.notice === '音频加载失败，请稍后手动重试' && !d.recovering, 30000)
    const before = await sample(), n1 = network().filter(e => e.kind === 'audioListResponse').length - initialListCount
    await sleep(12000)
    const after = await sample(), events = network().slice(initialEventCount), n2 = events.filter(e => e.kind === 'audioListResponse').length
    check('同一原生context确有两次真实错误', before.sameContext && after.sameContext && after.events.filter(e => e.type === 'error').length === 2, after)
    check('首次错误只额外取链一次且二次错误后12秒无第三次', n1 === 2 && n2 === n1, { firstCount: n1, after12Seconds: n2 })
    const faults = events.filter(e => e.kind === 'realAudioResponseReset')
    check('两次错误来自读完真实200后零HTTP字节断开', faults.length >= 2 && faults.every(e => e.upstreamStatus === 200 && e.upstreamBytes > 0 && e.downstreamResponseBytes === 0), faults)
    const d = await component.data()
    check('二次错误后停止自动恢复并显示手动重试提示', !d.playing && !d.recovering && d.notice === '音频加载失败，请稍后手动重试')
    return shot('第二次原生错误停止重试')
  },
  async manualRetry() {
    control('live', 'manual-retry')
    await (await component.$('.audio-head')).tap()
    await until(async () => (await sample()).native, d => d.paused === false && d.currentTime > 1, 30000)
    const first = await sample(); await sleep(2500); const second = await sample()
    check('真实点击手动重试后相同原生context进度继续', second.sameContext && !second.native.paused && second.native.currentTime > first.native.currentTime + 1, { first, second })
    return shot('手动重试真实进度')
  },
  async leave() {
    await mini.evaluate(() => { getApp().globalData.__tc31Lifecycle.leftAt = Date.now() })
    await (await page.$('button')).tap()
    await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
    const first = await sample(); await sleep(2500); const second = await sample()
    check('真实离页后原组件已detach且context置空', !second.componentAlive && second.componentContextNull, second)
    check('离页原生播放器停止且进度不再推进', second.native.paused === true && first.native.currentTime === second.native.currentTime, { first: first.native, second: second.native })
    return shot('离页后首页')
  },
  async disableAndEmpty() {
    const credentials = JSON.parse(fs.readFileSync(path.join(cfg.demoDirectory, 'credentials-private.json'), 'utf8'))
    const admin = (await api('/admin/auth/login', 'POST', { username: credentials.adminUser, password: credentials.adminPassword })).token
    try {
      const items = (await api('/admin/spots/' + cfg.longAudio.spotId + '/audios', 'GET', undefined, admin)).items
      const a = items.find(x => x.id === cfg.longAudio.audioId)
      const body = { assetId: a.assetId, title: a.title, transcript: a.transcript, sortOrder: a.sortOrder, version: a.version, status: 'DISABLED' }
      await api('/admin/audios/' + a.id, 'PUT', body, admin)
    } finally { await api('/admin/auth/logout', 'POST', undefined, admin) }
    page = await mini.reLaunch('/pages/verification-audio/index'); component = await page.$('#tc31-audio')
    const d = await until(() => component.data(), d => !d.loading)
    const hint = await (await component.$('.audio-hint')).text()
    check('停用后实际组件空态且无可播放条目', d.empty && d.audios.length === 0 && !(await component.$('.audio-head')) && hint.includes('暂无语音讲解'), { empty: d.empty, audioCount: d.audios.length, hint })
    return shot('停用后真实空态')
  },
  async finish() {
    check('正式会话键摘要保持', original === hash(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session')))
    check('同一隔离业务会话未因媒体故障清除', session === hash(await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)))
    const user = cfg.fixture.sessions[0]
    const profile = await api('/me', 'GET', undefined, user.token)
    check('原合成业务会话HTTP仍有效', profile.id === user.profile.id)
    await mini.reLaunch('/pages/index/index')
    await mini.evaluate(() => { delete getApp().globalData.__tc31Lifecycle })
    await mini.disconnect(); report.finishedAt = new Date().toISOString(); save()
    return { passed: report.checks.filter(c => c.passed).length, total: report.checks.length, report: path.basename(output) }
  }
}

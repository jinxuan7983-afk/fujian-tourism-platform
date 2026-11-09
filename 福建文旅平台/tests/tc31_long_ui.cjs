// Genuine wall time and native audio. This complements, not replaces, the
// same-stream uncached Range-expiry case that needs a streaming-capable device.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const { atomicJson } = require('./evidence-file.cjs')
const root = path.resolve(__dirname, '..')
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/resilience-active.json'), 'utf8'))
const cfg = JSON.parse(fs.readFileSync(path.join(active.directory, 'runtime-private.json'), 'utf8'))
const sha = value => crypto.createHash('sha256').update(value).digest('hex')
const fingerprint = value => sha(JSON.stringify(value) ?? 'undefined')
const networkFile = path.join(cfg.privateDirectory, 'network.json')
const trace = () => JSON.parse(fs.readFileSync(networkFile, 'utf8'))
const cases = trace().longCases
const attempt = process.argv[2] || ''
if (attempt && !/^[A-Za-z0-9_-]{1,24}$/.test(attempt)) throw Error('验收轮次标签无效')
const output = path.join(root, '验收记录', 'M6_TC31_长音频自然等待与重试_' + cfg.runId + (attempt ? '_' + attempt : '') + '.json')
const report = {
  runId: cfg.runId, attempt, at: new Date().toISOString(), driverSha256: sha(fs.readFileSync(__filename)),
  scope: 'Windows native: >600s cached playback/seek; cold naturally-expired descriptor recovery; explicit one-list-503 manual retry; not uncached same-stream Range expiry or phone QA',
  complete: false, strictRangeScenarioPassed: false, checks: [], samples: [], screenshots: []
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let mini, component, verified = false, originalSession, fixtureSession, reportOwned = false
function save() { if (reportOwned) atomicJson(output, report) }
function check(name, passed, evidence) {
  report.checks.push({ name, passed: !!passed, ...(evidence === undefined ? {} : { evidence }) })
  save()
  if (!passed) throw Error(name)
}
async function until(read, accept, timeout = 45000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { const value = await read(); if (accept(value)) return value; await sleep(250) }
  throw Error('等待真实原生状态超时')
}
async function control(patch) {
  const file = path.join(cfg.privateDirectory, 'control.json')
  const value = { ...JSON.parse(fs.readFileSync(file, 'utf8')), ...patch }
  const temp = file + '.' + crypto.randomUUID() + '.tmp'
  fs.writeFileSync(temp, JSON.stringify(value))
  for (let i = 0; ; i++) {
    try { fs.renameSync(temp, file); return }
    catch (error) { if (i === 40 || !['EPERM', 'EACCES'].includes(error.code)) throw error; await sleep(30) }
  }
}
async function sample() {
  const value = await mini.evaluate(() => {
    const m = getApp().globalData.__tc31Long
    if (!m) return null
    const c = m.component, x = m.context, native = {}
    for (const key of ['currentTime', 'duration', 'paused', 'buffered']) {
      try { native[key] = x[key] === undefined ? null : x[key] } catch (_) { native[key] = null }
    }
    return { at: Date.now(), case: m.case, native, sameContext: c._context === x,
      alive: c._alive, contextNull: c._context === null, currentId: c.data.currentId,
      position: c._position, playing: c.data.playing, recovered: c._recovered,
      recovering: c.data.recovering, notice: c.data.notice, events: m.events.slice(), eventCounts: m.eventCounts || {} }
  })
  if (value) { report.samples.push(value); save() }
  return value
}
async function observe(purpose) {
  const expectedId = String(cases[purpose].audioId)
  await until(() => mini.evaluate(id => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')
    const old = getApp().globalData.__tc31Long
    return !!c?._context && String(c.data.currentId) === id && (!old || c._context !== old.context)
  }, expectedId), Boolean)
  const registered = await until(() => mini.evaluate(({ purpose, expectedId }) => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio'), x = c._context
    const previous = getApp().globalData.__tc31Long
    if (!x || String(c.data.currentId) !== expectedId || previous && previous.context === x) return false
    const m = { component: c, context: x, case: purpose, events: [], eventCounts: {}, lastTime: 0 }
    getApp().globalData.__tc31Long = m
    const event = (type, detail = {}) => {
      m.eventCounts[type] = (m.eventCounts[type] || 0) + 1
      if (m.events.length < 256) m.events.push({ type, at: Date.now(), ...detail })
    }
    x.onError(e => event('error', { errCode: e.errCode, notice: c.data.notice }))
    x.onPlay(() => event('play', { notice: c.data.notice }))
    x.onPause(() => event('pause'))
    x.onStop(() => event('stop'))
    x.onSeeking(() => event('seeking'))
    x.onSeeked(() => event('seeked'))
    x.onTimeUpdate(() => {
      if (Date.now() - m.lastTime > 10000) { m.lastTime = Date.now(); event('time', { currentTime: x.currentTime }) }
    })
    return true
  }, { purpose, expectedId }), Boolean)
  check('被动观察真实context ' + purpose, registered)
}
const requests = purpose => trace().events.filter(e => e.kind === 'longAudioRequest' && e.case === purpose)
const lists = () => trace().events.filter(e => e.kind === 'longListResponse')
async function tap(purpose) {
  const heads = await component.$$('.audio-head')
  await heads[['A', 'B', 'C'].indexOf(purpose)].tap()
}
async function shot(label) {
  const filename = 'M6_TC31_' + label + '_' + cfg.runId + (attempt ? '_' + attempt : '') + '.png'
  const file = path.join(root, '验收记录', filename)
  const temporary = path.join(cfg.privateDirectory, 'screenshot-' + crypto.randomUUID() + '.png')
  await mini.screenshot({ path: temporary })
  fs.copyFileSync(temporary, file, fs.constants.COPYFILE_EXCL)
  fs.unlinkSync(temporary)
  report.screenshots.push({ file: filename, sha256: sha(fs.readFileSync(file)) }); save()
}
function errorSummary(error) { return { type: error.name, message: String(error.message).replace(/https?:\/\/\S+/g, '[private URL]') } }

async function main() {
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' })
  reportOwned = true
  check('隔离长音频三条配置完整', cases && ['A', 'B', 'C'].every(k => cases[k]?.durationSeconds === 1200)
    && new Set(Object.values(cases).map(x => x.assetId)).size === 3)
  await control({ failNextAudioList: false, delayExpiredResponseSeconds: 3 })
  mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19449' })
  const appReady = await until(() => mini.evaluate(() => {
    const app = typeof getApp === 'function' ? getApp() : null
    return app?.globalData ? { apiBase: app.globalData.apiBase, runId: app.globalData.verificationRunId } : null
  }), x => x?.apiBase === 'http://127.0.0.1:18098/api/v1' && x.runId === cfg.runId, 60000)
  check('API与唯一编译运行号严格匹配', appReady.apiBase === 'http://127.0.0.1:18098/api/v1' && appReady.runId === cfg.runId)
  verified = true
  report.SDKVersion = (await mini.systemInfo()).SDKVersion
  originalSession = fingerprint(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session'))
  const gate = await mini.reLaunch('/pages/demo/index')
  await (await gate.$('button[data-index="0"]')).tap()
  await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
  const session = await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)
  check('本轮合成会话隔离且未冒充真实微信身份', session?.token === cfg.fixture.sessions[0].token)
  fixtureSession = fingerprint(session)
  const page = await mini.reLaunch('/pages/verification-audio/index')
  component = await until(() => page.$('#tc31-audio'), Boolean)
  const data = await until(() => component.data(), d => !d.loading && d.audios.length === 3)
  check('同一挂载组件加载A/B/C真实1200秒音轨', data.audios.every(x => x.durationSeconds === 1200)
    && data.audios.map(x => String(x.id)).join(',') === ['A', 'B', 'C'].map(k => cases[k].audioId).join(','))
  const initialList = lists()[0]
  check('初始描述符由当轮实时HTTP生成', initialList?.upstreamStatus === 200 && lists().length === 1)
  check('初始签名有效期与三份描述符可追踪', initialList.descriptors?.length === 3
    && initialList.descriptors.every(x => x.expiresAtEpoch - initialList.requestAtEpoch > 590
      && x.expiresAtEpoch - initialList.requestAtEpoch <= 600))
  await tap('A'); await observe('A')
  const started = await until(sample, s => {
    if (s?.events.some(e => e.type === 'error')) throw Error('A起播前发生原生错误')
    return s?.sameContext && s.native.currentTime > 2 && s.native.paused === false
  })
  report.startedNative = started.native
  const originalRequest = await until(() => requests('A')[0], x => x?.upstreamStatus === 200)
  report.originalRequest = originalRequest
  const wallStart = Date.now(), monotonicStart = process.hrtime.bigint()
  let current = started
  while (true) {
    current = await sample()
    if (!current.sameContext || current.recovered || current.events.some(e => e.type === 'error')) throw Error('自然等待期间A播放实例或正常播放条件变化')
    const elapsed = Number(process.hrtime.bigint() - monotonicStart) / 1e9
    if (current.native.currentTime > 603 && Date.now() / 1000 > originalRequest.expiresAtEpoch + 2 && elapsed > 600) break
    if (elapsed > 780) throw Error('A超过10分钟自然播放未达条件')
    console.log(JSON.stringify({ phase: 'natural-wait', currentSeconds: current.native.currentTime,
      observedElapsedSeconds: Math.round(elapsed), oldExpiryInSeconds: Math.ceil(originalRequest.expiresAtEpoch - Date.now() / 1000) }))
    await sleep(10000)
  }
  report.naturalWait = { wallStart, wallEnd: Date.now(), monotonicElapsedSeconds: Number(process.hrtime.bigint() - monotonicStart) / 1e9,
    originalExpiryEpoch: originalRequest.expiresAtEpoch, native: current.native }
  check('同一原生context自然播放超过10分钟且未改TTL时钟', current.native.currentTime > 603 && !current.native.paused
    && report.naturalWait.monotonicElapsedSeconds > 600 && Date.now() / 1000 > originalRequest.expiresAtEpoch)
  const endedA = trace().events.filter(e => e.kind === 'longResponseEnded' && e.case === 'A')
  check('A全速完整传输与自然缓存范围明确', endedA.some(e => e.completeBodyHandedToSocket && e.bytesSent === cases.A.fileBytes))
  await shot('长音频自然超过十分钟')
  await (await component.$('slider')).trigger('change', { value: 95 })
  const sought = await until(sample, s => s.sameContext && s.native.currentTime >= 1138 && !s.native.paused)
  await sleep(4500); const seekLater = await sample()
  check('自然过期后滑块拖到19分钟仍真实续播', seekLater.sameContext && !seekLater.recovered && seekLater.native.currentTime > sought.native.currentTime + 2,
    { first: sought.native, second: seekLater.native, note: 'full-transfer cached path; no uncached Range claim' })
  await tap('A')
  const paused = await until(sample, s => s.native.paused === true && !s.playing)
  await sleep(1800); const pausedLater = await sample()
  check('长音频暂停时原生时间不继续推进', Math.abs(pausedLater.native.currentTime - paused.native.currentTime) < .5)
  await tap('A'); await until(sample, s => !s.native.paused && s.native.currentTime > pausedLater.native.currentTime + 1)
  check('单次拖动没有形成重复跳转事件风暴', (seekLater.eventCounts.seeked || 0) <= 32)
  await shot('长音频拖动后真实进度')

  check('B和C此前没有任何媒体请求', requests('B').length === 0 && requests('C').length === 0)
  const beforeBLists = lists().length
  await tap('B'); await observe('B')
  const b = await until(sample, s => s.sameContext && s.recovered && !s.native.paused && s.native.currentTime > 1 && s.notice === '已恢复播放', 60000)
  await sleep(3500); const bLater = await sample()
  const bRequests = requests('B'), oldB = bRequests.find(e => e.upstreamStatus === 401 && e.code === 'MEDIA_LINK_EXPIRED')
  const freshB = bRequests.find(e => [200, 206].includes(e.upstreamStatus) && oldB && e.expiresAtEpoch > oldB.expiresAtEpoch)
  const descriptorB = initialList.descriptors.find(x => x.audioId === cases.B.audioId)
  check('从未播放B的初始签名自然到期真实返回401', oldB && oldB.requestAtEpoch > oldB.expiresAtEpoch
    && oldB.signedPathSha256 === descriptorB.signedPathSha256 && oldB.expiresAtEpoch === descriptorB.expiresAtEpoch, oldB)
  check('B同一原生context自动取新链并真实持续播放', bLater.sameContext && bLater.native.currentTime > b.native.currentTime + 2
    && !!freshB && lists().length === beforeBLists + 1 && bLater.events.some(e => e.type === 'error'), { requests: bRequests, native: bLater.native })
  await shot('自然过期自动恢复')

  await control({ failNextAudioList: true })
  const beforeCLists = lists().length
  await tap('C'); await observe('C')
  const failed = await until(sample, s => s.sameContext && !s.recovering && s.recovered && s.notice === '音频暂时无法播放，请稍后重试', 60000)
  const cOld = requests('C').find(e => e.upstreamStatus === 401 && e.code === 'MEDIA_LINK_EXPIRED')
  const descriptorC = initialList.descriptors.find(x => x.audioId === cases.C.audioId)
  check('C原地址自然到期且只注入一次列表503', cOld && cOld.requestAtEpoch > cOld.expiresAtEpoch
    && cOld.signedPathSha256 === descriptorC.signedPathSha256 && cOld.expiresAtEpoch === descriptorC.expiresAtEpoch
    && lists().length === beforeCLists + 1 && lists().at(-1).upstreamStatus === null
    && lists().at(-1).downstreamStatus === 503 && lists().at(-1).injected === true,
    { oldRequest: cOld, notice: failed.notice })
  await shot('过期后取链失败提示')
  const beforeManual = lists().length
  await tap('C')
  const retry = await until(sample, s => s.sameContext && !s.native.paused && s.native.currentTime > 1 && s.notice === '已恢复播放', 60000)
  await sleep(3500); const retryLater = await sample()
  check('手动点击C重新取实时链接而非重播失效地址', lists().length === beforeManual + 1 && lists().at(-1).upstreamStatus === 200
    && requests('C').filter(e => e.upstreamStatus === 401).length === 1
    && requests('C').some(e => [200, 206].includes(e.upstreamStatus) && e.expiresAtEpoch > cOld.expiresAtEpoch))
  check('手动重试后同context真实进度继续', retryLater.sameContext && retryLater.native.currentTime > retry.native.currentTime + 2,
    { first: retry.native, second: retryLater.native })
  await shot('手动重试重新取链成功')
  check('播放与媒体401未清理业务会话', fixtureSession === fingerprint(await mini.callWxMethod('getStorageSync', cfg.projects.TC31.storageKey)))
  await (await page.$('#leave-audio')).tap()
  await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
  const left = await until(sample, s => !s.alive && s.contextNull && s.events.some(e => e.type === 'stop'))
  await sleep(1800); const leftLater = await sample()
  check('离页组件detach停止原生播放并释放引用', !left.alive && left.contextNull && left.native.paused
    && leftLater.native.paused && leftLater.native.currentTime === 0)
  await shot('长音频离页首页')
  report.complete = true
}
main().catch(error => {
  report.failure = errorSummary(error)
  if (reportOwned) fs.writeFileSync(path.join(cfg.privateDirectory, 'long-ui-error-private.txt'), error.stack || error.name)
}).finally(async () => {
  if (mini) {
    try {
      if (verified) {
        if (originalSession) check('正式小程序会话键保持', originalSession === fingerprint(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session')))
        if ((await mini.currentPage()).path !== 'pages/index/index') await mini.reLaunch('/pages/index/index')
      }
    } catch (error) { report.finalizationFailure = errorSummary(error); report.complete = false }
    finally { try { await mini.disconnect() } catch (error) { report.finalizationFailure = errorSummary(error); report.complete = false } }
  }
  report.finishedAt = new Date().toISOString(); save()
  console.log(JSON.stringify({ complete: report.complete, report: path.basename(output), strictRangeScenarioPassed: false, failure: report.failure?.message }))
  process.exitCode = report.complete ? 0 : 1
})

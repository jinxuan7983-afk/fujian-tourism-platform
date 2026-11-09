// Supplementary genuine native near-end seeking and ending, without fake events.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const { atomicJson } = require('./evidence-file.cjs')
const root = path.resolve(__dirname, '..')
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/resilience-active.json'), 'utf8'))
const cfg = JSON.parse(fs.readFileSync(path.join(active.directory, 'runtime-private.json'), 'utf8'))
const hash = b => crypto.createHash('sha256').update(b).digest('hex')
const output = path.join(root, '验收记录', 'M6_TC31_末尾拖动原生_' + cfg.runId + '.json')
const report = { runId: cfg.runId, at: new Date().toISOString(), complete: false,
  scope: 'supplementary Windows native near-end seek and actual ended; not natural-expiry or phone acceptance',
  driverSha256: hash(fs.readFileSync(__filename)), checks: [], samples: [], screenshots: [] }
let mini, component, owned = false, verified = false, originalSession
const sleep = ms => new Promise(r => setTimeout(r, ms))
const fingerprint = value => hash(JSON.stringify(value) ?? 'undefined')
function save() { if (owned) atomicJson(output, report) }
function check(name, passed, evidence) { report.checks.push({ name, passed: !!passed, evidence }); save(); if (!passed) throw Error(name) }
async function until(read, accept, seconds = 40) {
  const end = Date.now() + seconds * 1000
  while (Date.now() < end) { const v = await read(); if (accept(v)) return v; await sleep(200) }
  throw Error('等待末尾原生状态超时')
}
async function sample() {
  const value = await mini.evaluate(() => {
    const m = getApp().globalData.__tc31Ending
    if (!m) return null
    const c = m.component, x = m.context
    return { at: Date.now(), sameContext: c._context === x, alive: c._alive, contextNull: c._context === null,
      native: { currentTime: x.currentTime || 0, paused: x.paused },
      displayed: c.data.currentTime, position: c._position, playing: c.data.playing, events: m.events.slice(), eventCounts: m.eventCounts }
  })
  if (value) { report.samples.push(value); save() }
  return value
}
async function shot(label) {
  if (report.captureFailure) { report.screenshotOmissions.push(label); save(); return }
  const filename = 'M6_TC31_' + label + '_' + cfg.runId + '_end.png'
  const target = path.join(root, '验收记录', filename)
  const temp = path.join(cfg.privateDirectory, crypto.randomUUID() + '.png')
  try { await mini.screenshot({ path: temp }) }
  catch (error) {
    report.captureFailure = { type: error.name, message: String(error.message).replace(/https?:\/\/\S+/g, '[private URL]') }
    report.visualEvidenceComplete = false; report.screenshotOmissions = [label]; save(); return
  }
  fs.copyFileSync(temp, target, fs.constants.COPYFILE_EXCL); fs.unlinkSync(temp)
  report.screenshots.push({ file: filename, sha256: hash(fs.readFileSync(target)) }); save()
}
async function main() {
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' }); owned = true
  mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19449' })
  check('编译编号为当前最终隔离轮', await mini.evaluate(() => getApp().globalData.verificationRunId) === cfg.runId)
  verified = true
  originalSession = fingerprint(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session'))
  const page = await mini.reLaunch('/pages/verification-audio/index')
  component = await until(() => page.$('#tc31-audio'), Boolean)
  const data = await until(() => component.data(), d => !d.loading && d.audios.length === 3)
  const firstId = String(data.audios[0].id)
  await (await component.$$('.audio-head'))[0].tap()
  await until(() => mini.evaluate(id => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio')
    return String(c.data.currentId) === id && !!c._context
  }, firstId), Boolean)
  check('只登记真实事件观察器', await mini.evaluate(() => {
    const c = getCurrentPages().slice(-1)[0].selectComponent('#tc31-audio'), x = c._context
    const m = { component: c, context: x, events: [], eventCounts: {} }; getApp().globalData.__tc31Ending = m
    for (const [method, type] of [['onEnded', 'ended'], ['onError', 'error'], ['onSeeked', 'seeked']]) x[method](() => {
      m.eventCounts[type] = (m.eventCounts[type] || 0) + 1
      if (m.events.length < 256) m.events.push({ type, at: Date.now() })
    })
    return true
  }))
  await until(sample, s => !s.native.paused && s.native.currentTime > 1)
  await (await component.$('slider')).trigger('change', { value: 99 })
  const near = await until(sample, s => !s.native.paused && s.native.currentTime >= 1195 && s.native.currentTime < 1199)
  check('同实例实际播放到20分钟音轨末尾附近', near.sameContext && !near.events.some(e => e.type === 'error'), near.native)
  await (await component.$('slider')).trigger('change', { value: 50 })
  const back = await until(sample, s => !s.native.paused && s.native.currentTime >= 599 && s.native.currentTime < 607)
  await sleep(3500); const later = await sample()
  check('向后拖到10分钟后原生与页面继续推进', later.sameContext && later.native.currentTime > back.native.currentTime + 2
    && Math.abs(later.displayed - later.native.currentTime) < 2 && later.position >= 600, { first: back, second: later })
  await shot('末尾向后拖动继续播放')
  await (await component.$('slider')).trigger('change', { value: 100 })
  const ended = await until(sample, s => s.events.some(e => e.type === 'ended') && !s.playing && s.displayed === 0 && s.position === 0 && s.native.paused)
  check('拖到末尾收到真实ended后页面正常归零', ended.sameContext && !ended.events.some(e => e.type === 'error'), ended)
  check('三次拖动没有形成重复跳转风暴', (ended.eventCounts.seeked || 0) <= 32, ended.eventCounts)
  await shot('实际播放结束归零')
  report.complete = true
}
main().catch(e => { report.failure = { type: e.name, message: String(e.message).replace(/https?:\/\/\S+/g, '[private URL]') } })
  .finally(async () => {
    if (mini) {
      try {
        if (verified) {
          if (originalSession) check('正式业务会话键保持', originalSession === fingerprint(await mini.callWxMethod('getStorageSync', 'fujian-tourism-user-session')))
          const current = await mini.currentPage()
          if (current.path !== 'pages/index/index') {
            const leave = await current.$('#leave-audio')
            if (!leave) throw Error('末尾补测缺少离页按钮')
            await leave.tap()
            await until(() => mini.currentPage(), p => p?.path === 'pages/index/index')
          }
          const released = await sample()
          check('补测离页释放实例且原生保持停止', !released.alive && released.contextNull && released.native.paused)
        }
      } catch (e) { report.complete = false; report.finalizationFailure = e.name }
      finally { try { await mini.disconnect() } catch (e) { report.complete = false; report.finalizationFailure = e.name } }
    }
    report.finishedAt = new Date().toISOString(); save()
    console.log(JSON.stringify({ complete: report.complete, report: path.basename(output), failure: report.failure?.message }))
    process.exitCode = report.complete ? 0 : 1
  })

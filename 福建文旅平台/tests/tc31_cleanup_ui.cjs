// Read-only cleanup receipt. Preserve the original failed command and its bytes.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const automator = require('miniprogram-automator')
const { atomicJson } = require('./evidence-file.cjs')
const root = path.resolve(__dirname, '..')
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const active = JSON.parse(fs.readFileSync(path.join(root, '.local/resilience-active.json'), 'utf8'))
const cfg = JSON.parse(fs.readFileSync(path.join(active.directory, 'runtime-private.json'), 'utf8'))
const originalName = `M6_TC31_长音频自然等待与重试_${cfg.runId}_final.json`
const originalFile = path.join(root, '验收记录', originalName)
const originalBytes = fs.readFileSync(originalFile)
const original = JSON.parse(originalBytes)
const snapshot = 'TC31_长音频驱动_重复收尾报错_20261108.cjs'
const output = path.join(root, '验收记录', `M6_TC31_独立收尾核对_${cfg.runId}.json`)
const report = { runId: cfg.runId, at: new Date().toISOString(), complete: false,
  scope: 'Read-only cleanup probe; original UI command remains exit 1, no playback or navigation performed',
  driverSha256: hash(fs.readFileSync(__filename)),
  original: { file: originalName, sha256: hash(originalBytes), uiExitCode: 1,
    driverSourceSnapshot: snapshot, driverSha256: original.driverSha256,
    finalizationFailure: original.finalizationFailure }, checks: [], disconnected: false }
let mini, owned = false
function save() { if (owned) atomicJson(output, report) }
function check(name, passed) {
  report.checks.push({ name, passed: !!passed }); save()
  if (!passed) throw Error(name)
}
async function main() {
  fs.writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' }); owned = true
  check('原始命令失败与全部业务检查保留', original.runId === cfg.runId && original.complete === false
    && !original.failure && !!original.finalizationFailure && original.checks.length === 23
    && original.checks.every(c => c.passed))
  check('实际执行驱动快照逐字匹配', original.driverSha256 === hash(fs.readFileSync(path.join(root, '验收记录/脚本快照', snapshot))))
  mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:19449' })
  const page = (await mini.currentPage()).path
  report.state = { page, ...await mini.evaluate(() => {
    const m = getApp().globalData.__tc31Long, c = m.component
    return { runId: getApp().globalData.verificationRunId, alive: c._alive,
      released: c._context === null, paused: m.context.paused, currentTime: m.context.currentTime }
  }) }
  const s = report.state
  check('同轮实际首页已释放播放实例', s.runId === cfg.runId && s.page === 'pages/index/index'
    && s.alive === false && s.released === true && s.paused === true && s.currentTime === 0)
  check('原始失败记录未改写', hash(fs.readFileSync(originalFile)) === report.original.sha256)
}
main().catch(e => { report.failure = { type: e.name, message: String(e.message).replace(/https?:\/\/\S+/g, '[private URL]') } })
  .finally(async () => {
    if (mini) {
      try { await mini.disconnect(); report.disconnected = true }
      catch (e) { report.finalizationFailure = { type: e.name, message: 'SDK disconnect failed' } }
    }
    report.complete = !report.failure && !report.finalizationFailure && report.disconnected && report.checks.every(c => c.passed)
    report.finishedAt = new Date().toISOString(); save()
    console.log(JSON.stringify({ complete: report.complete, report: path.basename(output) }))
    process.exitCode = report.complete ? 0 : 1
  })

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const { spawn } = require('node:child_process')
const { atomicJson } = require('./evidence-file.cjs')

test('证据更新保持完整JSON并清理自己的临时文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tourism-evidence-'))
  const file = path.join(dir, 'report.json')
  try {
    fs.writeFileSync(file, '{"before":true}')
    atomicJson(file, { complete: true, text: '实际证据' })
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), { complete: true, text: '实际证据' })
    assert.deepEqual(fs.readdirSync(dir), ['report.json'])
  } finally { fs.unlinkSync(file); fs.rmdirSync(dir) }
})

test('Windows真实FileShare.Read占用释放后原子更新成功，旧内容不被截断', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tourism-evidence-'))
  const file = path.join(dir, 'report.json'), script = path.join(dir, 'hold.ps1')
  fs.writeFileSync(file, '{"before":true}')
  fs.writeFileSync(script, 'param([string]$File)\n$s=[IO.File]::Open($File,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)\ntry{[Console]::WriteLine("READY");Start-Sleep -Milliseconds 800}finally{$s.Dispose()}')
  const bundled = path.join(process.env.USERPROFILE, '.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe')
  const exe = fs.existsSync(bundled) ? bundled : 'powershell.exe'
  const child = spawn(exe, ['-NoProfile', '-File', script, file], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const exited = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.stdout.on('data', data => { if (String(data).includes('READY')) resolve() })
      child.once('exit', code => { if (code) reject(Error('File holder failed')) })
    })
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), { before: true })
    const start = Date.now()
    atomicJson(file, { complete: true, afterLock: true })
    assert.ok(Date.now() - start >= 100, '确实经历了共享锁等待')
    assert.equal(await exited, 0)
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), { complete: true, afterLock: true })
    assert.deepEqual(fs.readdirSync(dir).sort(), ['hold.ps1', 'report.json'])
  } finally {
    if (child.exitCode === null) child.kill()
    await exited
    fs.unlinkSync(file); fs.unlinkSync(script); fs.rmdirSync(dir)
  }
})

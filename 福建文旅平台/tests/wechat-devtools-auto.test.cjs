const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const bootstrap = path.join(__dirname, '../scripts/WechatDevToolsAuto.cjs')
const originalCall = 'await r.auto({port:e["auto-port"], marker: require("./sibling.cjs")})'
const currentCall = originalCall.replace('{port:', '{autoPort:')
const flags = ['auto', '--project', 'C:/验收目录/专项 副本', '--auto-port', '19427', '--port', '27669']

function invoke(t, call, flag) {
  const temp = fs.realpathSync(os.tmpdir())
  const dir = fs.mkdtempSync(path.join(temp, 'devtools-auto-'))
  const fixture = path.join(dir, 'vendor.cjs')
  const sibling = path.join(dir, 'sibling.cjs')
  t.after(() => {
    fs.unlinkSync(fixture)
    fs.unlinkSync(sibling)
    fs.rmdirSync(dir)
  })
  fs.writeFileSync(sibling, 'module.exports = "preserved"')
  const source = `async function main() {
    const e = { 'auto-port': Number(process.argv[process.argv.indexOf('--auto-port') + 1]) }
    const r = { auto(value) {
      process.stdout.write(JSON.stringify({ value, argv: process.argv.slice(1), filename: __filename }))
    } }
    ${call}
  }
  main()`
  fs.writeFileSync(fixture, source)

  const result = spawnSync(process.execPath, [
    '-e', 'require(process.argv[1])', bootstrap, fixture, flag, ...flags
  ], { encoding: 'utf8', timeout: 5000 })
  assert.equal(fs.readFileSync(fixture, 'utf8'), source)
  return { result, fixture }
}

test('compatibility remaps only the automation port and preserves the original CLI context', t => {
  const { result, fixture } = invoke(t, originalCall, '1')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    value: { autoPort: 19427, marker: 'preserved' },
    argv: ['--ms-enable-electron-run-as-node', fixture, '--electron', ...flags],
    filename: fixture
  })
})

test('without compatibility the original source runs unmodified', t => {
  const { result } = invoke(t, originalCall, '0')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).value, { port: 19427, marker: 'preserved' })
})

test('a corrected vendor call works without compatibility and cannot be patched twice', t => {
  const plain = invoke(t, currentCall, '0').result
  assert.equal(plain.status, 0, plain.stderr)
  assert.equal(JSON.parse(plain.stdout).value.autoPort, 19427)
  const compat = invoke(t, currentCall, '1').result
  assert.equal(compat.status, 1)
  assert.match(compat.stderr, /Official CLI source mismatch/)
  assert.equal(compat.stdout, '')
})

test('compatibility refuses to execute a vendor with multiple matching calls', t => {
  const { result } = invoke(t, originalCall + '\n' + originalCall, '1')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Official CLI source mismatch/)
  assert.equal(result.stdout, '')
})

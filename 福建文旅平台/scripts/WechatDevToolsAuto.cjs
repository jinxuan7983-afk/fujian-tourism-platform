// Run the official CLI as an Electron child using its original module path.
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')

const [, , vendor, compatibility, ...args] = process.argv
let source = fs.readFileSync(vendor, 'utf8')
if (compatibility === '1') {
  const original = 'await r.auto({port:e["auto-port"]'
  if (source.split(original).length !== 2) throw Error('Official CLI source mismatch')
  source = source.replace(original, 'await r.auto({autoPort:e["auto-port"]')
}

process.argv = [process.execPath, '--ms-enable-electron-run-as-node', vendor, '--electron', ...args]
const cli = new Module(vendor, module)
cli.filename = vendor
cli.paths = Module._nodeModulePaths(path.dirname(vendor))
cli._compile(source, vendor)

const fs = require('node:fs'), crypto = require('node:crypto')
const delay = new Int32Array(new SharedArrayBuffer(4))
const transient = new Set(['EPERM', 'EACCES', 'EBUSY', 'UNKNOWN'])
function atomicJson(filename, value) {
  const temporary = filename + '.' + crypto.randomUUID() + '.tmp'
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { flag: 'wx' })
  try {
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(temporary, filename); return }
      catch (error) {
        if (!transient.has(error.code) || attempt >= 120) throw error
        Atomics.wait(delay, 0, 0, 25)
      }
    }
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
}
module.exports = { atomicJson }

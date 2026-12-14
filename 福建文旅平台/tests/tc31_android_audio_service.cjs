const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const run = promisify(execFile)

function parseAudioSnapshot(text, uid) {
  const header = /^[ \t]*(?:PlaybackActivityMonitor dump time:|## PlaybackActivityMonitor[ \t]*\r?$)/m.exec(text)
  if (!header) return null
  const section = text.slice(header.index)
  const footer = /^[ \t]*ducked players(?: piids)?:/m.exec(section)
  if (!footer) return null
  const players = []
  for (const line of section.slice(0, footer.index).split(/\r?\n/)) {
    if (!line.includes('AudioPlaybackConfiguration')) continue
    const row = /AudioPlaybackConfiguration piid:(\d+)\b.*?type:(.+?) u\/pid:(\d+)\/(\d+) state:(\S+) attr:(.*)/.exec(line)
    if (!row) return null
    const [, id, type, rowUid, , state, attrs] = row
    if (rowUid === uid && type === 'android.media.AudioTrack' && /\busage=USAGE_MEDIA\b/.test(attrs)) {
      players.push({ id, state })
    }
  }
  const events = []
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(\d{2}-\d{2} \d{2}:\d{2}:\d{2}:\d{3}) (.*)$/.exec(line)
    if (!marker) continue
    const [, timestamp, message] = marker
    const stopped = /^player piid:(\d+) event:stopped\b/.exec(message)
    const released = /^releasing player piid:(\d+), uid:(\d+)\b/.exec(message)
    const created = /^new player piid:(\d+) uid\/pid:(\d+)\//.exec(message)
    if (stopped) events.push({ id: stopped[1], type: 'stopped', timestamp })
    if (released) events.push({ id: released[1], uid: released[2], type: 'released', timestamp })
    if (created) events.push({ id: created[1], uid: created[2], type: 'created', timestamp })
  }
  return { players, events, uid }
}

function bindPlayingTrack(baseline, before) {
  if (!baseline || !before || baseline.uid !== before.uid) return null
  const active = before.players.filter(player => player.state === 'started')
  if (active.length !== 1 || baseline.players.some(player => player.id === active[0].id)) return null
  const id = active[0].id
  return { id, uid: before.uid, beforeEvents: before.events.filter(event => event.id === id) }
}

function confirmAudioRelease(binding, after) {
  if (!binding || !after || binding.uid !== after.uid || after.players.some(player =>
    player.id === binding.id || player.state === 'started')) return null
  const before = new Set(binding.beforeEvents.map(event => JSON.stringify(event)))
  const changes = after.events.filter(event => event.id === binding.id && !before.has(JSON.stringify(event)))
  if (changes.some(event => event.type === 'created')) return null
  const stopped = changes.findIndex(event => event.type === 'stopped')
  const released = changes.findIndex(event => event.type === 'released' && event.uid === binding.uid)
  if (stopped < 0 || released <= stopped) return null
  return { stoppedAt: changes[stopped].timestamp, releasedAt: changes[released].timestamp }
}

function createAudioMonitor(adb, transport) {
  if (!adb || !/^[1-9]\d*$/.test(transport || '')) return null
  const shell = async (...args) => (await run(adb, ['-t', transport, 'shell', ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 5000, maxBuffer: 4 * 1024 * 1024
  })).stdout
  let uid
  return async () => {
    if (!uid) {
      const packages = await shell('cmd', 'package', 'list', 'packages', '--user', 'current', '-U', 'com.tencent.mm')
      const matches = [...packages.matchAll(/^package:com\.tencent\.mm uid:(\d+)\s*$/gm)]
      if (matches.length !== 1) return null
      uid = matches[0][1]
    }
    return parseAudioSnapshot(await shell('dumpsys', 'audio'), uid)
  }
}

module.exports = { parseAudioSnapshot, bindPlayingTrack, confirmAudioRelease, createAudioMonitor }

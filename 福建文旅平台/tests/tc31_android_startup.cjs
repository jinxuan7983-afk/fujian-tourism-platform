function mediaRequests(events, purpose) {
  const requests = new Map()
  for (const event of events) {
    if (!event.case || event.case === 'LIST' || (purpose && event.case !== purpose)
      || !['androidStreamMediaRequestStarted', 'androidStreamMediaRequest', 'androidStreamResponseEnded'].includes(event.kind)) continue
    let request = requests.get(event.requestId)
    if (!request) { request = {}; requests.set(event.requestId, request) }
    if (event.kind === 'androidStreamMediaRequestStarted') request.ingress = event
    else if (event.kind === 'androidStreamMediaRequest') request.response = event
    else request.terminal = event
  }
  return [...requests.values()].map(({ ingress, response, terminal }) => {
    const event = response || ingress || terminal
    const stamped = ingress?.requestStartedMonotonicNs ?? event.requestStartedMonotonicNs
    const recorded = Number.isFinite(ingress?.monotonic) ? Math.floor(ingress.monotonic * 1e9) : null
    return { ...event, startedMonotonicNs: Number.isSafeInteger(stamped) && stamped > 0 ? stamped : recorded }
  })
}
const responseEnds = events => new Map(events.filter(event => event.kind === 'androidStreamResponseEnded').map(event => [event.requestId, event]))

function summarizeStartupRequests(events, purpose, descriptor, window) {
  const ends = responseEnds(events)
  const requests = mediaRequests(events, purpose).sort((a, b) => a.requestAtEpoch - b.requestAtEpoch)
  const describePhase = at => {
    if (at < window.start) return 'before-start'
    if (at >= window.stop) return 'during-release'
    if (!window.delayedPlay) return 'startup'
    // Proxy ingress and the controller use the same host clock. Keep requests
    // near the RPC itself unattributed, even when the call returned quickly.
    if (at < window.delayedPlay.before - 0.05) return 'before-play'
    if (at > window.delayedPlay.after + 0.05) return 'after-play'
    return 'near-play-command'
  }
  return requests.map(request => {
    const end = ends.get(request.requestId)
    return {
      millisecondsFromStart: Math.round((request.requestAtEpoch - window.start) * 1000),
      phase: describePhase(request.requestAtEpoch),
      method: request.method,
      range: request.range ?? null,
      httpStatus: request.upstreamStatus ?? end?.upstreamStatus ?? null,
      originalDescriptor: request.signedPathSha256 === descriptor.signedPathSha256,
      terminalObserved: Boolean(end),
      bytesSent: end?.bytesSent ?? null
    }
  })
}

async function probeAndroidStartup({ mini, cases, runId, trace, until, sdk, sleep, check, mountTrack, record }) {
  const variants = [
    { purpose: 'A', mode: 'src-then-delayed-play' },
    { purpose: 'B', mode: 'autoplay-then-src' },
    { purpose: 'C', mode: 'stock-play-button' }
  ]
  for (const { purpose, mode } of variants) {
    const { component, descriptor } = await mountTrack(purpose)
    check('对照音轨此前无媒体请求 ' + purpose, mediaRequests((await trace()).events, purpose).length === 0)
    const input = { runId, purpose, audioId: String(cases[purpose].audioId), autoplay: purpose === 'B' }
    const now = () => Date.now() / 1000
    const stock = purpose === 'C'
    let beforeExplicitPlay, native, failure, window
    try {
      if (stock) {
        const button = (await sdk(component.$$('.audio-head'), 'find original play button'))[2]
        window = { start: now() }
        await sdk(button.tap(), 'tap original play button')
      } else {
        window = { start: now() }
        const assigned = await sdk(mini.evaluate(args => {
          const g = getApp().globalData, page = getCurrentPages().slice(-1)[0]
          const panel = page?.selectComponent('#tc31-audio')
          const audio = panel?.data.audios.find(row => String(row.id) === args.audioId)
          if (g.verificationRunId !== args.runId || page?.route !== 'pages/verification-audio/index' || panel?._context
            || g.__tc31StartupProbe || typeof audio?.url !== 'string'
            || !audio.url.startsWith('http://127.0.0.1:18098/api/v1/media/')) return false
          const context = wx.createInnerAudioContext()
          const probe = { purpose: args.purpose, context, playEvents: 0, canplayEvents: 0, errorEvents: 0 }
          g.__tc31StartupProbe = probe
          context.autoplay = args.autoplay
          context.obeyMuteSwitch = false
          context.onPlay(() => { probe.playEvents += 1 })
          context.onCanplay(() => { probe.canplayEvents += 1 })
          context.onError(() => { probe.errorEvents += 1 })
          context.src = audio.url
          return true
        }, input), 'assign isolated start-up probe source')
        check('原生对照音源设置成功 ' + purpose, assigned)
      }

      const read = () => sdk(mini.evaluate(args => {
        const g = getApp().globalData, page = getCurrentPages().slice(-1)[0]
        if (g.verificationRunId !== args.runId || page?.route !== 'pages/verification-audio/index') return null
        const panel = page.selectComponent('#tc31-audio'), probe = g.__tc31StartupProbe
        const stock = args.purpose === 'C'
        const context = stock ? panel?._context : probe?.purpose === args.purpose ? probe.context : null
        if (!context) return null
        return { currentTime: context.currentTime, paused: context.paused, buffered: context.buffered,
          playEvents: probe?.playEvents ?? null, canplayEvents: probe?.canplayEvents ?? null, errorEvents: probe?.errorEvents ?? null }
      }, input), 'observe startup playback')
      if (purpose === 'A') {
        await sleep(16000)
        beforeExplicitPlay = await read()
        check('已记录设置音源后的原生状态 ' + purpose, beforeExplicitPlay != null)
        window.delayedPlay = { before: now() }
        const started = await sdk(mini.evaluate(args => {
          const g = getApp().globalData, probe = g.__tc31StartupProbe
          if (g.verificationRunId !== args.runId || probe?.purpose !== args.purpose) return false
          probe.context.play()
          return true
        }, input), 'play after source-only observation')
        window.delayedPlay.after = now()
        check('原生延迟播放指令已完成 ' + purpose, started)
      }
      await sleep(18000)
      native = await read()
      check('读到同轮原生播放状态 ' + purpose, native != null)
    } catch (error) {
      failure = error
      throw error
    } finally {
      if (window && failure?.code !== 'TC31_SDK_DEADLINE') {
        window.stop = now()
        let cleanupError
        try {
          const released = await sdk(mini.evaluate(args => {
            const g = getApp().globalData, probe = g.__tc31StartupProbe
            if (g.verificationRunId !== args.runId) return false
            if (args.purpose === 'C' || !probe) return true
            if (probe.purpose !== args.purpose) return false
            try { probe.context.stop() }
            finally { probe.context.destroy(); delete g.__tc31StartupProbe }
            return true
          }, input), 'release startup probe context')
          check('本轮对照已收尾 ' + purpose, released)
          await sdk(mini.reLaunch('/pages/index/index'), 'leave the isolated startup probe page')
          await until(() => mini.currentPage(), page => page?.path === 'pages/index/index')
          await until(trace, network => {
            const ends = responseEnds(network.events)
            return mediaRequests(network.events, purpose).every(request => ends.has(request.requestId))
          }, 65000)
          await sleep(1000)
        } catch (error) { cleanupError = error }
        const requests = summarizeStartupRequests((await trace()).events, purpose, descriptor, window)
        const playbackObserved = native?.currentTime > 1 && requests.some(request => request.method === 'GET'
          && [200, 206].includes(request.httpStatus) && request.bytesSent > 0)
        record({ purpose, mode, beforeExplicitPlay, native, requests, playbackObserved, cleanupComplete: !cleanupError })
        if (!failure) {
          if (cleanupError) throw cleanupError
          check('对照只观察到本轮媒体且请求均已收尾 ' + purpose, requests.every(request =>
            request.originalDescriptor && request.terminalObserved && request.phase !== 'before-start'))
        }
      }
    }
  }
}

module.exports = { probeAndroidStartup, summarizeStartupRequests, mediaRequests }

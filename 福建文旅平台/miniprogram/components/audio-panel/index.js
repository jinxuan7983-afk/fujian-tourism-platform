const api = require('../../utils/api')
const RESUMING_NOTICE = '正在恢复播放…'

function clock(seconds) {
  const value = Math.max(0, Math.round(Number(seconds) || 0))
  const minute = Math.floor(value / 60), second = value % 60
  return minute + ':' + (second < 10 ? '0' + second : second)
}

function displayAudios(items) {
  return (items || []).map(item => ({ ...item, url: api.media(item.url), timeText: clock(item.durationSeconds) }))
}

function seekTarget(value, duration) {
  if (!Number.isFinite(value) || !Number.isFinite(duration) || duration <= 0) return null
  const percent = Math.max(0, Math.min(100, value))
  return { percent, seconds: Math.round(duration * percent / 100) }
}

Component({
  properties: { spotId: { type: String, value: '' } },
  data: {
    audios: [], loading: true, error: '', requestId: '', empty: false,
    currentId: '', playing: false, currentTime: 0, duration: 0, percent: 0,
    timeText: '0:00', durationText: '0:00', seekPreview: '', transcriptId: '', transcript: '', recovering: false,
    retryAvailable: false, notice: ''
  },
  lifetimes: {
    attached() { this._alive = true; this._position = 0; this._recovered = false; this.load() },
    detached() { this._alive = false; this.release() }
  },
  pageLifetimes: {
    hide() {
      if (!this._context) return
      this.release()
      this._position = 0
      this.setData({
        currentId: '', playing: false, recovering: false, currentTime: 0, duration: 0,
        percent: 0, timeText: '0:00', durationText: '0:00', seekPreview: '', retryAvailable: false, notice: ''
      })
    }
  },
  methods: {
    async load() {
      if (!this.data.spotId) { this.setData({ loading: false, empty: true }); return }
      this.setData({ loading: true, error: '', requestId: '', empty: false })
      try {
        const audios = await api.request('/spots/' + this.data.spotId + '/audios')
        if (!this._alive) return
        const items = displayAudios(audios)
        this.setData({ audios: items, empty: !items.length })
      } catch (error) {
        if (this._alive) this.setData({ error: error.message, requestId: error.requestId || '', empty: false })
      } finally { if (this._alive) this.setData({ loading: false }) }
    },
    retry() { if (!this.data.loading) return this.load() },
    copyRequestId() { if (this.data.requestId) wx.setClipboardData({ data: this.data.requestId }) },
    tap(event) {
      const id = String(event.currentTarget.dataset.id)
      if (id === this.data.currentId) { this.toggle(); return }
      this.play(id)
    },
    toggle() {
      if (!this._context) { this.play(this.data.currentId); return }
      if (this.data.recovering) return
      if (this._retryNeeded) {
        const audio = this.data.audios.find(item => String(item.id) === String(this.data.currentId))
        if (audio) { this._recovered = false; this.recover(audio, this._context) }
        return
      }
      if (this.data.playing) { this._context.pause(); this.setData({ playing: false }) }
      else {
        const resuming = this.data.notice === RESUMING_NOTICE
        this._context.play()
        if (!resuming) this.setData({ playing: true, notice: '' })
      }
    },
    play(id) {
      const audio = this.data.audios.find(item => String(item.id) === String(id))
      if (!audio) return
      this.release()
      this._recovered = false
      this._retryNeeded = false
      this._resumePosition = null
      this._resumeSeekIssued = false
      this._resumeSeekIssuedAt = 0
      this._awaitingFreshCanplay = false
      this._position = 0
      const context = wx.createInnerAudioContext ? wx.createInnerAudioContext() : null
      if (!context) {
        this.setData({ currentId: '', playing: false, recovering: false, retryAvailable: false, seekPreview: '',
          notice: audio.transcript ? '当前环境不支持音频播放，可查看文字稿。' : '当前环境不支持音频播放。' })
        return
      }
      this._context = context
      let nativePlaying = false
      const active = () => this._alive && this._context === context
      const settled = () => {
        if (this._resumePosition === null) return true
        const current = Number(context.currentTime)
        const elapsed = Math.max(0, (Date.now() - this._resumeSeekIssuedAt) / 1000)
        if (this.data.recovering || this._retryNeeded || this._awaitingFreshCanplay || !this._resumeSeekIssued ||
          !Number.isFinite(current) || current < this._resumePosition - 2 || current > this._resumePosition + elapsed + 2) return false
        this._resumePosition = null
        this._resumeSeekIssued = false
        return true
      }
      const confirmRecovery = () => {
        if (nativePlaying && this.data.playing && this._resumePosition === null && this.data.notice === RESUMING_NOTICE) {
          this.setData({ notice: '已恢复播放' })
        }
      }
      const pausePlayback = () => {
        if (!active()) return
        nativePlaying = false
        this.setData({ playing: false })
      }
      context.autoplay = false
      context.obeyMuteSwitch = false
      context.onCanplay(() => {
        if (!active() || this.data.recovering || this._retryNeeded || !this._awaitingFreshCanplay) return
        this._awaitingFreshCanplay = false
        const position = this._resumePosition === null ? this._position : this._resumePosition
        this._position = position
        this._resumeSeekIssued = this._resumePosition !== null
        if (this._resumeSeekIssued) this._resumeSeekIssuedAt = Date.now()
        if (position > 0 || this._resumeSeekIssued) context.seek(position)
      })
      if (context.onSeeked) context.onSeeked(() => { if (active() && settled()) confirmRecovery() })
      context.onPlay(() => {
        if (!active() || this.data.recovering || this._retryNeeded) return
        nativePlaying = true
        this.setData({ playing: true })
        confirmRecovery()
      })
      context.onPause(pausePlayback)
      context.onStop(pausePlayback)
      context.onTimeUpdate(() => {
        if (!active()) return
        // canplay只表示可加载，seek仍异步；真正到达目标前不能被旧0秒事件覆盖。
        if (!settled()) return
        const current = Math.round(context.currentTime || 0)
        this._position = current
        const duration = this.data.duration || Math.round(context.duration || audio.durationSeconds || 0)
        if (!this.data.seekPreview) this.setData({ currentTime: current, duration, timeText: clock(current), durationText: clock(duration), percent: duration ? Math.min(100, Math.round(current / duration * 100)) : 0 })
        confirmRecovery()
      })
      context.onEnded(() => {
        if (!active()) return
        const duration = this.data.duration || audio.durationSeconds || 0
        // 向后拖动或取链时，上一播放段排队的ended不能清空恢复目标。
        if (this.data.recovering || this._retryNeeded || this._awaitingFreshCanplay ||
          (this._resumePosition !== null && this._resumePosition < duration &&
            (Number(context.currentTime) < duration - 0.25 || !settled()))) return
        nativePlaying = false
        this._position = 0; this._resumePosition = null; this._resumeSeekIssued = false
        const notice = this.data.notice === RESUMING_NOTICE ? '' : this.data.notice
        this.setData({ playing: false, currentTime: 0, percent: 0, timeText: '0:00', seekPreview: '', notice })
      })
      context.onError(() => { if (active()) { nativePlaying = false; this.recover(audio, context) } })
      this.setData({ currentId: audio.id, playing: false, recovering: false, retryAvailable: false, duration: audio.durationSeconds || 0,
        durationText: clock(audio.durationSeconds), currentTime: 0, timeText: '0:00', percent: 0, seekPreview: '', notice: '' })
      context.src = audio.url
      context.play()
    },
    /** 媒体签名过期时重新获取同一条讲解的新地址并恢复进度；一次播放最多自动恢复一次，下架则停止。 */
    async recover(audio, context) {
      // 相同讲解也可能已经切走再切回，必须绑定播放实例，不能只比较条目ID。
      const active = () => this._alive && this._context === context
      if (!active()) return
      if (this.data.recovering) return
      if (this._resumePosition === null) this._resumePosition = this._position
      this._resumeSeekIssued = false
      this._awaitingFreshCanplay = true
      if (this._recovered) { this._retryNeeded = true; this.setData({ playing: false, retryAvailable: true, notice: '音频加载失败，请稍后手动重试' }); return }
      this._recovered = true
      this._retryNeeded = false
      this.setData({ playing: false, recovering: true, retryAvailable: false, notice: '正在重新获取音频…' })
      try {
        const audios = await api.request('/spots/' + this.data.spotId + '/audios')
        if (!active()) return
        const fresh = (audios || []).find(item => String(item.id) === String(audio.id))
        if (!fresh) { this.stopUnavailable(audios); return }
        const url = api.media(fresh.url)
        this.setData({ recovering: false, notice: RESUMING_NOTICE, audios: this.data.audios.map(item => String(item.id) === String(audio.id) ? Object.assign({}, item, { url }) : item) })
        context.src = url
        if (!this._retryNeeded) context.play()
      } catch (error) {
        if (!active()) return
        if (error.code === 'NOT_FOUND') { this.stopUnavailable([]); return }
        this._retryNeeded = true
        this.setData({ recovering: false, retryAvailable: true, notice: '音频暂时无法播放，请稍后重试' })
      }
    },
    stopUnavailable(available) {
      this.release()
      const audios = displayAudios(available)
      const transcript = audios.find(item => item.id === this.data.transcriptId)
      this.setData({ audios, empty: !audios.length, currentId: '', playing: false, recovering: false, retryAvailable: false,
        currentTime: 0, duration: 0, percent: 0, timeText: '0:00', durationText: '0:00', seekPreview: '',
        transcriptId: transcript?.id || '', transcript: transcript?.transcript || '', notice: '这条讲解已停止提供' })
    },
    previewSeek(event) {
      if (!this._context) return
      const target = seekTarget(Number(event.detail.value), this.data.duration)
      if (!target) return
      const seekPreview = clock(target.seconds)
      if (seekPreview !== this.data.seekPreview) this.setData({ seekPreview })
    },
    cancelSeekPreview() { if (this.data.seekPreview) this.setData({ seekPreview: '' }) },
    seek(event) {
      if (!this._context) return
      const destination = seekTarget(Number(event.detail.value), this.data.duration)
      if (!destination) { if (this.data.seekPreview) this.setData({ seekPreview: '' }); return }
      const { seconds: target, percent } = destination
      this._position = target
      this._resumePosition = target
      this._resumeSeekIssued = false
      // 尚在取链或等待手动重试时，旧src不能再接收seek命令。
      if (!this.data.recovering && !this._retryNeeded && !this._awaitingFreshCanplay) {
        this._resumeSeekIssued = true
        this._resumeSeekIssuedAt = Date.now()
        this._context.seek(target)
      }
      this.setData({ currentTime: target, percent, timeText: clock(target), seekPreview: '' })
    },
    toggleTranscript(event) {
      const id = String(event.currentTarget.dataset.id)
      const audio = this.data.audios.find(item => String(item.id) === id)
      if (!audio?.transcript) return
      const opening = this.data.transcriptId !== id
      this.setData({ transcriptId: opening ? id : '', transcript: opening ? audio.transcript : '' })
    },
    release() { const context = this._context; this._context = null; if (context) { try { context.stop() } catch (error) {} try { context.destroy() } catch (error) {} } }
  }
})

/* Deterministic VM regression: real player/mediaKeys modules, fake native engine/timers. */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
let passed = 0
let failed = 0
function ok(label, condition) {
  if (condition) passed++
  else { failed++; console.error('FAIL: ' + label) }
}
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
async function flush() { for (let i = 0; i < 50; i++) await Promise.resolve() }
function load(file, exports, globals) {
  const filename = path.join(__dirname, '..', 'ui', 'src', file)
  const js = fs.readFileSync(filename, 'utf8')
    .replace(/^import[^\n]*$/gm, '')
    .replace(/^export default[^\n]*$/gm, '')
    .replace(/\bexport\s+(const|function|async function)\s/g, '$1 ') +
    '\nmodule.exports = {' + exports.join(',') + '};\n'
  const box = Object.assign({ module: { exports: {} }, console: { log() {} } }, globals)
  vm.runInNewContext(js, box, { filename })
  return box.module.exports
}
const { createMediaKeyController } = load('services/mediaKeys.js', ['createMediaKeyController'])
const { createEmitter } = load('utils/emitter.js', ['createEmitter'])
function setup(options = {}) {
  const calls = []
  const waits = {}
  const rawState = { path: '', playing: false, paused: false }
  let callback = null
  let platformCalls = 0
  let active = 0
  let maxActive = 0
  let timerId = 0
  const timers = new Map()
  const settings = { pauseOnBluetoothLost: options.pauseOnLost !== false }
  const stored = []
  async function command(name, operation) {
    calls.push(name)
    active++; maxActive = Math.max(active, maxActive)
    try {
      const gate = waits[name.split(':')[0]]
      if (gate) { delete waits[name.split(':')[0]]; await gate.promise }
      return operation()
    } finally { active-- }
  }
  const raw = {
    on(topic, cb) { calls.push('on:' + topic); callback = cb; return 7 },
    off(topic, token) { calls.push('off:' + topic + ':' + token); callback = null },
    async startMediaKeys() { calls.push('startMediaKeys'); return true },
    async stopMediaKeys() { calls.push('stopMediaKeys'); return true },
    async getMediaKeyState() { return { supported: true, running: true, devices: 0 } },
    async getState() { return Object.assign({}, rawState) }
  }
  let pauseResult = true
  let resumeResult = true
  const audio = {
    raw, engine: 'custom.AudioBridge', rateSupported: true, seekSupported: true,
    async play(file) {
      return command('play:' + file, () => {
        rawState.path = file; rawState.playing = true; rawState.paused = false; return true
      })
    },
    async pause() {
      return command('pause', () => {
        if (!pauseResult) return false
        rawState.playing = false; rawState.paused = true; return true
      })
    },
    async resume() {
      return command('resume', () => {
        if (!resumeResult) return false
        rawState.playing = true; rawState.paused = false; return true
      })
    },
    async stop() { return command('stop', () => { rawState.playing = false; rawState.paused = false; return true }) },
    async seek(pos) { return command('seek:' + pos, () => true) },
    async setRate(rate) { return command('rate:' + rate, () => true) },
    async setOutputDevice(device) { return command('output:' + device, () => device) },
    async position() { return 3 },
    async duration() { return 100 },
    async isEnded() { return false },
    async endReason() { return '' },
    async endWasBluetooth() { return true }
  }
  const mod = load('services/player.js', ['player', 'tick'], {
    createMediaKeyController, createEmitter,
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
    async getPlatform() { platformCalls++; return { audio } },
    async loadSettings() { return settings },
    store: {
      async getJson() { return options.saved || null },
      async setJson(key, value) { stored.push({ key, value }) }
    },
    setInterval(fn) { const id = ++timerId; timers.set(id, fn); return id },
    clearInterval(id) { timers.delete(id) }
  })
  return {
    ...mod, audio, calls, waits, rawState, stored, timers, settings,
    send(command) { if (callback) callback({ command }) },
    platformCalls: () => platformCalls,
    maxActive: () => maxActive,
    failPause: value => { pauseResult = !value },
    failResume: value => { resumeResult = !value }
  }
}
const tracks = [
  { path: '/userdisk/Music/a.mp3', title: 'A', duration: 100 },
  { path: '/userdisk/Music/b.mp3', title: 'B', duration: 100 }
]
function count(h, value) { return h.calls.filter(v => v === value).length }
async function main() {
  {
    const h = setup()
    const t = { path: '/online/1', lyricPath: '', __lyricRevision: 0 }
    await h.player.setPlaylist([t], 0, false)
    let settingsEvent = null
    const unbind = h.player.on('settingsChanged', value => { settingsEvent = value })
    h.settings.karaokeEnabled = true
    await h.player.refreshSettings()
    ok('保存后的设置会广播给已有播放页', settingsEvent && settingsEvent.karaokeEnabled === true)
    unbind(); settingsEvent = null
    h.settings.karaokeEnabled = false
    await h.player.refreshSettings()
    ok('设置页销毁解除订阅', settingsEvent === null)
    let states = 0
    const off = h.player.on('stateChanged', () => { states++ })
    t.lyricPath = '/online/1.lrc'; t.__lyricRevision = 1
    ok('暂停时晚到资源也广播', h.player.updateTrackAssets(t) && states === 1)
    ok('snapshot带歌词path及revision', h.player.getState().lyricPath === t.lyricPath && h.player.getState().lyricRevision === 1)
    ok('不是当前曲目的晚到资源不能触发刷新', h.player.updateTrackAssets({ path: '/online/other' }) === false && states === 1)
    off(); await h.player.dispose()
    ok('dispose后资源回调无效', h.player.updateTrackAssets(t) === false)
  }
  {
    const h = setup({ saved: { paths: tracks.map(t => t.path), index: 1 } })
    ok('restore recovers playlist without claiming playback', await h.player.restore() && !h.player.getState().isPlaying)
    ok('restored native engine has not loaded a path', h.rawState.path === '')
    ok('first PLAY loads restored selected track', await h.player.play() && h.rawState.path === tracks[1].path)
    ok('first PLAY does not resume an empty engine', count(h, 'resume') === 0)
    const before = h.calls.length
    ok('separate PLAY while playing is idempotent', await h.player.play() && h.calls.length === before)
    ok('PAUSE succeeds', await h.player.pause() && !h.player.getState().isPlaying)
    ok('repeated separate PAUSE is idempotent', await h.player.pause() && count(h, 'pause') === 1)
    ok('PLAY resumes loaded path', await h.player.play() && count(h, 'resume') === 1 && h.player.getState().isPlaying)
    ok('only one initialization and one native subscription', h.platformCalls() === 1 && count(h, 'on:mediaKey') === 1)
    await h.player.dispose()
    ok('dispose stops polling and listener', h.timers.size === 0 && count(h, 'stopMediaKeys') === 1)
  }
  {
    const h = setup()
    await h.player.setPlaylist(tracks, 0, true)
    h.failPause(true)
    ok('failed pause does not pretend UI is paused', await h.player.pause() === false && h.player.getState().isPlaying)
    ok('failed pause gives a visible error', !!h.player.getState().error)
    h.failPause(false)
    await h.player.pause()
    h.failResume(true)
    ok('failed resume does not fake UI playback', await h.player.play() === false && !h.player.getState().isPlaying)
    ok('failed resume does not start polling', h.timers.size === 0)
    h.failResume(false)
    ok('failure does not poison next queued PLAY', await h.player.play() && h.player.getState().isPlaying)
    await h.player.dispose()
  }
  {
    const h = setup()
    const gate = deferred()
    h.waits.play = gate
    const start = h.player.setPlaylist(tracks, 0, true)
    await flush()
    const first = h.player.toggle()
    const second = h.player.toggle()
    await flush()
    ok('toggles cannot enter native while play is pending', count(h, 'pause') === 0 && count(h, 'resume') === 0)
    gate.resolve()
    await Promise.all([start, first, second])
    ok('quick double toggle has one pause and one resume', count(h, 'pause') === 1 && count(h, 'resume') === 1)
    ok('double toggle ends playing on same track', h.player.getState().isPlaying && h.player.getState().index === 0)
    ok('all native mutations are serialized', h.maxActive() === 1)
    await h.player.dispose()
  }
  {
    const h = setup()
    await h.player.setPlaylist(tracks, 0, true)
    const gate = deferred(); h.waits.pause = gate
    h.send('pause')
    await flush()
    const next = h.player.next()
    h.send('play')
    await flush()
    ok('next waits pending earphone pause', count(h, 'play:' + tracks[1].path) === 0)
    gate.resolve()
    await next; await flush()
    ok('native and screen commands share one player queue', h.maxActive() === 1)
    ok('late separate PLAY does not toggle next track off', h.player.getState().index === 1 && h.player.getState().isPlaying)
    h.send('pause'); h.send('pause'); await flush()
    ok('native duplicate PAUSE stays paused', !h.player.getState().isPlaying && count(h, 'pause') === 2)
    h.send('play'); await flush()
    ok('native PLAY restores paused track', h.player.getState().isPlaying && count(h, 'resume') === 1)
    await h.player.dispose()
    h.send('toggle'); await flush()
    ok('exit blocks further native commands', count(h, 'pause') === 2)
  }
  for (const phase of ['position', 'duration', 'isEnded', 'endReason', 'endWasBluetooth']) {
    const h = setup()
    await h.player.setPlaylist(tracks, 0, true)
    const gate = deferred()
    let entered = false
    h.audio[phase] = async () => { entered = true; return gate.promise }
    if (phase === 'endWasBluetooth') h.audio.endReason = async () => 'aborted'
    const pendingTick = h.tick()
    await flush()
    ok('stale polling reaches deferred ' + phase, entered)
    await h.player.pause()
    const value = { position: 100, duration: 3, isEnded: true, endReason: 'aborted', endWasBluetooth: true }[phase]
    gate.resolve(value)
    await pendingTick
    ok('stale ' + phase + ' result cannot auto-advance after PAUSE', h.player.getState().index === 0 && !h.player.getState().isPlaying)
    ok('stale ' + phase + ' result cannot resurrect native audio', count(h, 'play:' + tracks[1].path) === 0)
    await h.player.dispose()
  }
  {
    const h = setup()
    await h.player.setPlaylist(tracks, 0, true)
    h.audio.isEnded = async () => true
    await h.tick()
    ok('valid natural EOS still advances', h.player.getState().index === 1 && h.player.getState().isPlaying)
    await h.player.setMode('list_seq')
    await h.tick()
    ok('sequential playlist end stops', !h.player.getState().isPlaying && h.timers.size === 0)
    ok('setMode persistence helper is defined', h.stored.some(x => x.value.mode === 'list_seq'))
    ok('setRate remains queued and persists', await h.player.setRate(1.5) && h.stored.some(x => x.value.rate === 1.5))
    await h.player.dispose()
  }
  {
    const h = setup()
    await h.player.setPlaylist(tracks, 0, true)
    h.audio.endReason = async () => 'aborted'
    await h.tick()
    ok('Bluetooth interruption pauses same track', !h.player.getState().isPlaying && h.player.getState().index === 0)
    ok('Bluetooth interruption clears polling', h.timers.size === 0)
    ok('Bluetooth interruption retains explanation', /蓝牙/.test(h.player.getState().error))
    ok('PLAY after interruption resumes', await h.player.play() && h.player.getState().isPlaying)
    await h.player.dispose()
  }
  {
    const h = setup({ pauseOnLost: false })
    await h.player.setPlaylist(tracks, 0, true)
    h.audio.endReason = async () => 'aborted'
    await h.tick()
    ok('disabled disconnect-pause retains auto-next policy', h.player.getState().index === 1 && h.player.getState().isPlaying)
    await h.player.dispose()
  }
  {
    const h = setup()
    await h.player.setPlaylist(tracks, 0, true)
    await h.player.setPlaylist([tracks[1]], 0, false)
    ok('non-autoplay playlist selection does not label old audio playing', !h.player.getState().isPlaying && h.player.getState().index === 0)
    ok('non-autoplay playlist PLAY loads new file', await h.player.play() && h.rawState.path === tracks[1].path)
    await h.player.setPlaylist([], 0, false)
    ok('clearing playlist stops engine and timer', !h.rawState.playing && !h.player.getState().hasTrack && h.timers.size === 0)
    ok('empty PLAY returns false', await h.player.play() === false)
    await h.player.dispose()
  }
  {
    const h = setup()
    const gate = deferred(); h.waits.play = gate
    const start = h.player.setPlaylist(tracks, 0, true)
    await flush()
    await h.player.dispose()
    let lateNotifications = 0
    h.player.on('stateChanged', () => { lateNotifications++ })
    gate.resolve()
    ok('in-flight play reports false after exit', await start === false)
    ok('in-flight play completion after exit cannot restart polling', h.timers.size === 0)
    ok('in-flight play cannot resurrect UI state after exit', !h.player.getState().isPlaying && !h.player.getState().loading)
    ok('in-flight play cannot notify pages after exit', lateNotifications === 0)
    ok('commands after disposal are inert', await h.player.toggle() === false)
  }
  for (const phase of ['pause', 'resume', 'getState']) {
    const h = setup()
    await h.player.setPlaylist(tracks, 0, true)
    if (phase === 'resume') await h.player.pause()
    const gate = deferred()
    let entered = false
    if (phase === 'getState') h.audio.raw.getState = async () => { entered = true; return gate.promise }
    else h.waits[phase] = gate
    const pending = phase === 'pause' ? h.player.pause() : h.player.play()
    await flush()
    ok('pending ' + phase + ' is reached before exit', phase === 'getState' ? entered : count(h, phase) === 1)
    await h.player.dispose()
    let lateNotifications = 0
    h.player.on('stateChanged', () => { lateNotifications++ })
    gate.resolve(phase === 'getState' ? { path: tracks[0].path, playing: true } : undefined)
    ok('pending ' + phase + ' returns false after exit', await pending === false)
    ok('pending ' + phase + ' cannot restart UI or polling', !h.player.getState().isPlaying && h.timers.size === 0)
    ok('pending ' + phase + ' cannot notify after exit', lateNotifications === 0)
    await flush()
    ok('pending ' + phase + ' cleanup still stops monitor once', count(h, 'stopMediaKeys') === 1)
  }
  console.log('[test-player-media-keys] ' + passed + ' passed, ' + failed + ' failed')
  process.exitCode = failed ? 1 : 0
}
main().catch(err => { console.error(err); process.exitCode = 1 })

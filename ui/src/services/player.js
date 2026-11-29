/**
 * 播放器单例 —— 全应用播放状态的唯一真源。
 *
 * 页面只通过 on('stateChanged') 订阅 + getState() 读取，不直接操作原生播放器，
 * 这样首页迷你条、播放页、曲库页看到的状态永远一致。
 */

import { createEmitter } from '../utils/emitter.js'
import { getPlatform } from './platform.js'
import { loadSettings } from './library.js'
import * as store from './store.js'
import { clamp } from '../utils/format.js'
import { createMediaKeyController } from './mediaKeys.js'

export const PLAY_MODES = [
  { value: 'list_loop', label: '列表循环' },
  { value: 'list_seq', label: '顺序播放' },
  { value: 'single', label: '单曲循环' },
  { value: 'shuffle', label: '随机播放' }
]

export const RATE_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2]

const KEY_STATE = 'mlp_player_v1'
const POLL_MS = 250

const emitter = createEmitter()

const state = {
  playlist: [],
  index: -1,
  isPlaying: false,
  position: 0,
  duration: 0,
  rate: 1,
  mode: 'list_loop',
  loading: false,
  error: '',
  engine: 'none',
  rateSupported: true,
  seekSupported: true,
  /* 输出设备：requested 是设置里写的（空 = 自动），output 是引擎回读的实际值 */
  outputRequested: '',
  outputDevice: '',
  ready: false
}

let audio = null
let platformRef = null
let timer = null
let calibrated = false
let busy = false
let controlTail = Promise.resolve()
let loadedPath = ''
let platformInit = null
let disposed = false
let pollGeneration = 0
let ticking = false
const mediaKeys = createMediaKeyController((command, event) => {
  emitter.emit('mediaKey', event)
  return enqueuePlaybackCommand(command)
})

/** 所有会改动引擎/当前曲目的操作共用一条队列，不能只「等 busy 变 false」。 */
function enqueueOperation(operation, guard) {
  const result = controlTail.then(async () => {
    if (disposed || (guard && !guard())) return false
    busy = true
    // 丢弃操作开始前仍在等待原生 Promise 的轮询，避免暂停后误切下一首。
    pollGeneration++
    try { return await operation() } finally { busy = false }
  })
  controlTail = result.catch(() => false)
  return result
}
let restoring = false
/** 倍速调用链追踪：界面读回与原生不一致时，用它定位断在哪一步。 */
let rateTrace = '（尚未调用过倍速）'
/**
 * 「蓝牙断开自动暂停」开关（来自设置，默认开）。
 * 开着：走蓝牙播放途中被打断（蓝牙断开 → aplay 进程被杀）就停在本首当前位置；
 * 关掉：沿用旧行为，当作播完切下一首。
 */
let pauseOnLost = true
/** 本次播放的「意外中断」是否已处理过，避免 250ms 轮询里重复触发 */
let abortHandled = false

/* ------------------------------------------------------------------ */
/* 内部工具                                                            */
/* ------------------------------------------------------------------ */

function currentTrack() {
  if (state.index < 0 || state.index >= state.playlist.length) return null
  return state.playlist[state.index] || null
}

function snapshot() {
  const track = currentTrack()
  return {
    playlist: state.playlist,
    index: state.index,
    track: track,
    title: track ? (track.title || track.name) : '',
    artist: track ? (track.artist || '') : '',
    cover: track ? (track.cover || '') : '',
    lyricPath: track ? (track.lyricPath || '') : '',
    lyricRevision: track ? (track.__lyricRevision || 0) : 0,
    isPlaying: state.isPlaying,
    position: state.position,
    duration: state.duration,
    progress: state.duration > 0 ? clamp((state.position / state.duration) * 100, 0, 100) : 0,
    rate: state.rate,
    mode: state.mode,
    loading: state.loading,
    error: state.error,
    engine: state.engine,
    rateSupported: state.rateSupported,
    seekSupported: state.seekSupported,
    outputRequested: state.outputRequested,
    outputDevice: state.outputDevice,
    ready: state.ready,
    hasTrack: !!track,
    rateTrace: rateTrace
  }
}

function notify(eventName) {
  if (disposed) return
  emitter.emit(eventName || 'stateChanged', snapshot())
}

function persistPayload() {
  return {
    paths: state.playlist.map((t) => t.path),
    index: state.index,
    rate: state.rate,
    mode: state.mode
  }
}

function ensureAudio() {
  if (!platformRef) return null
  return platformRef.audio
}

async function ensurePlatform() {
  if (platformInit) return platformInit
  if (disposed) return null
  platformInit = (async () => {
    const platform = await getPlatform()
    if (disposed) return null
    platformRef = platform
    audio = ensureAudio()
    state.engine = audio ? audio.engine : 'none'
    state.rateSupported = !!(audio && audio.rateSupported)
    state.seekSupported = !!(audio && audio.seekSupported)
    state.ready = true
    if (!audio) state.error = '未找到可用的音频播放能力'
    await applyOutputDevice()
    if (disposed) return null
    await refreshSettings()
    // 单例级订阅：切页和暂停不会丢掉耳机 PLAY；旧版 .so 自动降级。
    if (!disposed) await mediaKeys.bind(audio && audio.raw)
    return platformRef
  })()
  try { return await platformInit } catch (err) {
    platformInit = null
    throw err
  }
}

/**
 * 把设置页里那些「播放时要用到」的开关读进内存。
 * 蓝牙断开规则留在服务内；同时广播歌词显示开关给已有播放页，无须重启。
 */
async function refreshSettings() {
  try {
    const settings = await loadSettings()
    if (disposed) return
    pauseOnLost = settings.pauseOnBluetoothLost !== false
    emitter.emit('settingsChanged', settings)
  } catch (err) {
    console.log('[player] refreshSettings failed:', err && err.message)
  }
}

/**
 * 把「输出设备」设置下发给引擎。
 *
 * 默认是空串 = 自动：引擎自己判断有没有蓝牙连着，连着就走蓝牙 PCM。
 * 只有在自动挑错（诊断页试听后确认某个设备才对）时才需要手动钉住一个设备名。
 */
async function applyOutputDevice() {
  if (!audio || typeof audio.setOutputDevice !== 'function') return
  try {
    const settings = await loadSettings()
    if (disposed) return
    const device = settings.outputDevice || ''
    const applied = await audio.setOutputDevice(device)
    if (disposed) return
    state.outputDevice = applied == null ? '' : applied
    state.outputRequested = device
  } catch (err) {
    console.log('[player] applyOutputDevice failed:', err && err.message)
  }
}

/** 供诊断页调用：换输出设备并回读实际生效值。 */
async function setOutputDevice(device) {
  if (disposed || !audio || typeof audio.setOutputDevice !== 'function') return null
  /*
   * 换设备的**代价**：原生 `setOutputDevice()` 的做法是「记下当前位置 → 杀掉
   * 播放进程 → 用新设备重开」。新设备起不来时（蓝牙刚断、PCM 被占用）会一路
   * 回退，全失败就留下「进程号 -1、paused 为 false」的状态 —— 而 `isEnded()`
   * 判的正是「不在播也不在暂停」= 播完，于是 250ms 轮询会把这一首当播完、
   * 直接跳下一首。所以换之前先把「在播 / 位置」记下来，换完确认还活着。
   */
  const wasPlaying = state.isPlaying === true && state.index >= 0
  const resumeAt = state.position
  const applied = await audio.setOutputDevice(device || '')
  if (disposed) return null
  state.outputDevice = applied == null ? '' : applied
  state.outputRequested = device || ''
  // 注意是 notify() —— 这台文件里没有叫 emit 的函数（emitter.emit 才是方法），
  // 之前写成 emit() 会让「蓝牙输出」按钮一点就 ReferenceError。
  await recoverIfKilled(wasPlaying, resumeAt)
  notify()
  return applied
}

/**
 * 换完输出设备后确认播放还活着；被原生杀掉就从原位置重开。
 *
 * @param {boolean} wasPlaying 换设备前是不是在播
 * @param {number} resumeAt    换设备前的位置（秒）
 * @returns {Promise<boolean>} 是否做了恢复
 */
async function recoverIfKilled(wasPlaying, resumeAt) {
  if (!wasPlaying || disposed || !audio) return false
  if (typeof audio.isEnded !== 'function') return false

  let dead = false
  try { dead = await audio.isEnded() } catch (err) { return false }
  if (disposed || !dead) return false
  /* 本来就在结尾附近：那是真的播完了，不该重开 */
  if (state.duration > 0 && resumeAt >= state.duration - 0.5) return false

  const track = currentTrack()
  if (!track) return false

  let ok = false
  try { ok = await audio.play(track.path, state.rate) } catch (err) { ok = false }
  if (disposed) return false
  if (!ok) {
    state.isPlaying = false
    state.loading = false
    state.error = '切换输出设备后没能恢复播放'
    stopPoll()
    return false
  }

  loadedPath = track.path
  state.loading = false
  state.isPlaying = true
  state.error = ''
  if (resumeAt > 0.3 && audio.seekSupported && typeof audio.seek === 'function') {
    try { await audio.seek(resumeAt) } catch (err) { /* 忽略 */ }
    if (disposed) return true
    state.position = resumeAt
  } else {
    state.position = 0
  }
  startPoll()
  return true
}

/* ------------------------------------------------------------------ */
/* 轮询                                                                */
/* ------------------------------------------------------------------ */

function startPoll() {
  if (disposed || timer !== null) return
  pollGeneration++
  timer = setInterval(tick, POLL_MS)
}

function stopPoll() {
  // clearInterval 不会取消已经进入的 async tick；令旧 Promise 回来后直接退出。
  pollGeneration++
  if (timer === null) return
  clearInterval(timer)
  timer = null
}

function currentPoll(at) {
  return !disposed && !busy && state.isPlaying && timer !== null && at === pollGeneration
}

async function tick() {
  const at = pollGeneration
  if (!audio || ticking || !currentPoll(at)) return
  ticking = true
  try {
    const pos = await audio.position()
    if (!currentPoll(at)) return
    const dur = await audio.duration()
    if (!currentPoll(at)) return
    let changed = false
    if (dur > 0 && Math.abs(dur - state.duration) > 0.3) {
      state.duration = dur
      changed = true
    }
    if (Math.abs(pos - state.position) > 0.2) {
      state.position = pos
      changed = true
    }
    if (state.duration > 0 && state.position >= state.duration - 0.4) {
      await enqueueOperation(handleEnded, () => currentPoll(at))
      return
    }
    const ended = await audio.isEnded()
    if (!currentPoll(at)) return
    if (ended) {
      await enqueueOperation(handleEnded, () => currentPoll(at))
      return
    }
    if (await checkInterrupted(at)) return
    if (changed && currentPoll(at)) notify()
  } catch (err) {
    console.log('[player] tick failed:', err)
  } finally {
    ticking = false
  }
}

/**
 * 处理「播放中途意外停住」。
 *
 * 引擎侧会把「子进程半路退出」标成 aborted 并置为暂停态（不再假装播完），
 * 这里决定接下来怎么办：
 *   - 中断前走的是蓝牙 + 设置里「蓝牙断开自动暂停」开着 → 就停在本首（默认行为）
 *   - 其它情况 → 沿用旧行为，当作播完切下一首
 *
 * **判断「是不是蓝牙」必须读中断快照，不能读当前设备。**
 * 引擎判定中断时就会把设备缓存清掉（那条通路已经不可信），所以事后再读
 * outputDevice() 永远是空串 = 系统默认 = 不是蓝牙 —— 于是蓝牙断开照样
 * 静静地跳下一首，表现为「既没暂停、还跳歌」。引擎为此专门在中断瞬间
 * 抄了一份快照（endWasBluetooth / endOutput），一直留到下一次播放。
 *
 * @returns {boolean} 是否已经处理掉了这次中断（true 表示本轮不要再刷新状态）
 */
async function checkInterrupted(at) {
  if (abortHandled) return false
  if (typeof audio.endReason !== 'function') return false

  const reason = await audio.endReason()
  if (!currentPoll(at) || reason !== 'aborted') return false

  // 1) 首选引擎的确切布尔值（中断瞬间的快照）
  let wasBluetooth = null
  if (typeof audio.endWasBluetooth === 'function') {
    wasBluetooth = await audio.endWasBluetooth()
    if (!currentPoll(at)) return false
  }
  // 2) 旧引擎没有这个字段：退到「中断瞬间的设备名」，再做字符串匹配
  if (wasBluetooth === null) {
    const fromEnd = (typeof audio.endOutput === 'function') ? await audio.endOutput() : ''
    if (!currentPoll(at)) return false
    const live = (typeof audio.outputDevice === 'function') ? await audio.outputDevice() : ''
    if (!currentPoll(at)) return false
    wasBluetooth = /bluealsa|a2dp|bluez/i.test(String(fromEnd || live || ''))
  }

  return enqueueOperation(async () => {
    abortHandled = true
    state.isPlaying = false
    if (wasBluetooth && pauseOnLost) {
      stopPoll()
      state.error = '蓝牙已断开，已在本首暂停（点播放可从原处继续）'
      emitter.emit('interrupted', snapshot())
      notify()
      return true
    }
    // 不是蓝牙（或用户关掉了这个开关）：按老规矩切下一首。
    await handleEnded()
    return true
  }, () => currentPoll(at))
}

/* ------------------------------------------------------------------ */
/* 播放控制                                                            */
/* ------------------------------------------------------------------ */

/** 计算下一个下标；direction 为 1 / -1；返回 -1 表示应当停止。 */
function stepIndex(direction, auto) {
  const total = state.playlist.length
  if (total === 0) return -1
  if (total === 1) return auto && state.mode === 'list_seq' ? -1 : state.index

  if (state.mode === 'shuffle') {
    let next = state.index
    for (let i = 0; i < 12 && next === state.index; i++) {
      next = Math.floor(Math.random() * total)
    }
    if (next === state.index) next = (state.index + direction + total) % total
    return next
  }

  if (state.mode === 'single' && auto) return state.index

  let next = state.index + direction
  if (next < 0) {
    if (state.mode === 'list_seq' && auto) return -1
    next = total - 1
  }
  if (next >= total) {
    if (state.mode === 'list_seq' && auto) return -1
    next = 0
  }
  return next
}

async function playIndex(index, auto) {
  await ensurePlatform()
  if (disposed) return false

  const track = state.playlist[index]
  if (!track) return false
  if (!audio) {
    state.error = '未找到可用的音频播放能力'
    notify()
    return false
  }

  state.index = index
  state.position = 0
  state.duration = Number(track.duration) || 0
  state.loading = true
  state.error = ''
  // 新的一首：上一次的「意外中断」标记作废
  abortHandled = false
  notify('trackChanged')

  let ok = false
  try {
    ok = await audio.play(track.path, state.rate)
  } catch (err) {
    console.log('[player] play failed:', err)
    ok = false
  }
  // 应用退出可能发生在原生播放 Promise 等待期间，不能重新标记播放或通知页面。
  if (disposed) return false

  if (!ok) {
    loadedPath = ''
    state.loading = false
    state.isPlaying = false
    state.error = '无法播放：' + (track.title || track.name)
    stopPoll()
    notify()
    return false
  }

  loadedPath = track.path
  state.loading = false
  state.isPlaying = true
  /*
   * 回读引擎**实际挑中的**输出设备。
   * 自动模式下设备是引擎在 play() 里现探测的（可能刚连上蓝牙），
   * JS 侧 `state.outputDevice` 如果不回读，就永远停在 applyOutputDevice()
   * 那一次的旧值（通常是空串）—— 诊断页会一直显示「自动（有蓝牙走蓝牙）」，
   * 看不出到底走了哪条路，排查蓝牙问题时就少了最关键的证据。
   */
  if (typeof audio.outputDevice === 'function') {
    try {
      const live = await audio.outputDevice()
      if (!disposed) state.outputDevice = live == null ? '' : String(live)
    } catch (err) { /* 老引擎没有这个能力，忽略 */ }
  }
  if (disposed) return false
  notify()
  startPoll()

  // 首次播放时标定原生时间单位（秒 / 毫秒）
  if (!calibrated && audio.calibrate) {
    calibrated = true
    audio.calibrate().then(() => {
      if (disposed) return
      state.rateSupported = audio.rateSupported
      state.seekSupported = audio.seekSupported
    }).catch(() => {})
  }
  return true
}

async function handleEnded() {
  const next = stepIndex(1, true)
  if (next < 0) {
    try { if (audio) await audio.stop() } catch (err) { /* 忽略 */ }
    if (disposed) return
    state.isPlaying = false
    state.position = state.duration
    stopPoll()
    notify()
    return
  }
  await playIndex(next, true)
}

/** 耳机独立 PLAY / PAUSE 幂等；屏幕 toggle 和耳机指令共用串行队列。 */
function enqueuePlaybackCommand(command) {
  return enqueueOperation(() => applyPlaybackCommand(command))
}

async function applyPlaybackCommand(command) {
  await ensurePlatform()

  if (disposed || !audio) return false
  const shouldPlay = command === 'toggle' ? !state.isPlaying : command === 'play'
  const track = currentTrack()
  if (!track) {
    if (!shouldPlay || !state.playlist.length) return false
    return playIndex(0, false)
  }
  if (!shouldPlay && !state.isPlaying) return true

  let mustLoad = false
  try {
    if (shouldPlay) {
      // restore() 只还原 JS 列表。原生还没有这首时必须 play(path)，不能空 resume。
      let samePath = loadedPath === track.path
      if (audio.engine === 'custom.AudioBridge' && audio.raw && typeof audio.raw.getState === 'function') {
        const engineState = await audio.raw.getState()
        if (disposed) return false
        samePath = !!engineState && !!track.path && engineState.path === track.path
        if (samePath && engineState.playing === true) {
          state.isPlaying = true
          state.error = ''
          startPoll()
          notify()
          return true
        }
      } else if (samePath && state.isPlaying) return true
      mustLoad = !samePath
      if (!mustLoad) {
        abortHandled = false
        const resumed = await audio.resume()
        if (disposed) return false
        if (resumed === false) throw new Error('音频引擎未恢复播放')
        state.isPlaying = true
        state.error = ''
        startPoll()
      }
    } else {
      const paused = await audio.pause()
      if (disposed) return false
      if (paused === false) throw new Error('音频引擎未暂停')
      state.isPlaying = false
      stopPoll()
    }
    if (!mustLoad) notify()
  } catch (err) {
    console.log('[player] playback command failed:', err)
    if (disposed) return false
    if (shouldPlay) {
      state.isPlaying = false
      stopPoll()
    }
    state.error = (err && err.message) || String(err)
    notify()
    return false
  }
  return mustLoad ? playIndex(state.index, false) : true
}

export const player = {
  on(name, fn) { return emitter.on(name, fn) },
  off(name, fn) { emitter.off(name, fn) },
  getState() { return snapshot() },

  /** 歌词异步晚到时也通知（暂停时没有 position 轮询，不能等下一次 tick）。 */
  updateTrackAssets(track) {
    if (disposed || currentTrack() !== track) return false
    notify()
    return true
  },

  /** 切换音频输出设备（蓝牙排查/手动切换用）；传空串恢复自动。返回实际生效的设备名。 */
  async setOutputDevice(device) {
    /*
     * 先 ensurePlatform：蓝牙策略在**还没播过任何歌**的时候也要能钉设备
     * （手动模式下必须在第一次 play 之前就把输出钉在扬声器上，否则引擎会自己跑到蓝牙）。
     * 没有这一步，`audio` 还是 null，整个调用会被静默丢掉。
     */
    return enqueueOperation(async () => {
      await ensurePlatform()
      if (disposed) return null
      return setOutputDevice(device)
    })
  },

  /** 设置页改完「蓝牙断开自动暂停」之类的开关后调用，让播放器重新读一遍设置。 */
  async refreshSettings() {
    return refreshSettings()
  },

  /** 设置播放列表并从头（或指定曲目）开始播放。 */
  async setPlaylist(tracks, startIndex, autoPlay) {
    return enqueueOperation(async () => {
      await ensurePlatform()
      if (disposed) return false

      state.playlist = Array.isArray(tracks) ? tracks.slice() : []
      state.index = -1
      // 选择列表但不自动播放时，不能把上一首的「正在播放」套到新曲目上。
      if (state.playlist.length === 0 || autoPlay === false) {
        if (audio) {
          try { await audio.stop() } catch (err) { /* 忽略 */ }
        }
        if (disposed) return false
        loadedPath = ''
        state.isPlaying = false
        state.position = 0
        state.duration = 0
        stopPoll()
      }
      if (state.playlist.length === 0) {
        notify('playlistChanged')
        return false
      }
      const idx = clamp(Number(startIndex) || 0, 0, state.playlist.length - 1)
      notify('playlistChanged')
      if (autoPlay === false) {
        state.index = idx
        state.position = 0
        state.duration = Number(state.playlist[idx].duration) || 0
        notify('trackChanged')
        return true
      }
      return playIndex(idx, false)
    })
  },

  /** 曲库扫描完成后调用：把内存中的精简条目替换为带完整元信息的条目。 */
  attachLibrary(tracks) {
    if (disposed || !state.playlist.length || !tracks || !tracks.length) return
    const map = Object.create(null)
    for (let i = 0; i < tracks.length; i++) map[tracks[i].path] = tracks[i]
    let changed = false
    state.playlist = state.playlist.map((t) => {
      const hit = map[t.path]
      if (hit) { changed = true; return hit }
      return t
    })
    if (changed) notify('playlistChanged')
  },

  async playAt(index) {
    return enqueueOperation(() => playIndex(index, false))
  },

  async toggle() { return enqueuePlaybackCommand('toggle') },
  async play() { return enqueuePlaybackCommand('play') },
  async pause() { return enqueuePlaybackCommand('pause') },

  async getMediaKeyState() {
    await ensurePlatform()
    return mediaKeys.status()
  },

  async next() {
    return enqueueOperation(async () => {
      const next = stepIndex(1, false)
      if (next < 0) return false
      return playIndex(next, false)
    })
  },

  async previous() {
    return enqueueOperation(async () => {
      const prev = stepIndex(-1, false)
      if (prev < 0) return false
      return playIndex(prev, false)
    })
  },

  /** 拖动进度：seconds 为秒。 */
  async seek(seconds) {
    return enqueueOperation(async () => {

      if (state.index < 0) return false
      const target = clamp(Number(seconds) || 0, 0, state.duration > 0 ? state.duration : Number(seconds) || 0)
      state.position = target
      notify()
      if (!audio || !audio.seekSupported) return false
      let ok = false
      try {
        ok = await audio.seek(target)
      } catch (err) {
        console.log('[player] seek failed:', err)
      }
      return ok
    })
  },

  /** 按比例拖动进度：percent 为 0~100。 */
  async seekPercent(percent) {
    if (state.duration <= 0) return false
    const ratio = clamp(Number(percent) || 0, 0, 100) / 100
    return this.seek(state.duration * ratio)
  },

  /** 设置倍速。运行时不支持时返回 false（界面上会提示）。 */
  async setRate(rate) {
    return enqueueOperation(async () => {
      const value = Number(rate) || 1
      const steps = []
      steps.push('请求 ' + value)

      state.rate = value

      try {
        await store.setJson(KEY_STATE, persistPayload())
        steps.push('已持久化')
      } catch (err) {
        steps.push('持久化异常(' + ((err && err.message) || err) + ')')
      }

      if (!audio) {
        steps.push('无音频引擎')
        if (disposed) return false
        rateTrace = steps.join(' → ')
        notify()
        return false
      }

      if (disposed) return false
      steps.push('引擎=' + audio.engine)
      steps.push('setRate类型=' + (typeof audio.setRate))
      steps.push('rateSupported=' + audio.rateSupported)

      let ok = false
      try {
        ok = await audio.setRate(value)
        steps.push('调用结果=' + ok)
      } catch (err) {
        steps.push('调用异常(' + ((err && err.message) || err) + ')')
      }

      if (disposed) return false
      // 回读引擎真实倍速，确认是否真的落地
      try {
        if (audio.raw && typeof audio.raw.getState === 'function') {
          const engineState = await audio.raw.getState()
          steps.push('回读=' + engineState.rate + '/' + engineState.rateMode)
          if (engineState.error) steps.push('引擎错误=' + engineState.error)
        } else {
          steps.push('引擎不支持回读')
        }
      } catch (err) {
        steps.push('回读异常(' + ((err && err.message) || err) + ')')
      }

      if (disposed) return false
      rateTrace = steps.join(' → ')
      state.rateSupported = !!audio.rateSupported
      notify()
      return ok
    })
  },

  /** 切换播放模式。 */
  async cycleMode() {
    const values = PLAY_MODES.map((m) => m.value)
    const at = values.indexOf(state.mode)
    return this.setMode(values[(at + 1) % values.length])
  },

  async setMode(mode) {
    return enqueueOperation(async () => {
      state.mode = mode
      await store.setJson(KEY_STATE, persistPayload())
      if (disposed) return false
      notify()
      return true
    })
  },

  async stop() {
    return enqueueOperation(async () => {

      if (audio) {
        try { await audio.stop() } catch (err) { /* 忽略 */ }
      }
      if (disposed) return false
      state.isPlaying = false
      state.position = 0
      // 主动停止：清掉中断标记，下一次播放重新判定
      abortHandled = false
      stopPoll()
      notify()
    })
  },

  /** 记录当前曲目时长到曲库缓存（供「按时长排序」使用）。 */
  async rememberDuration() {
    if (!state.duration || !currentTrack()) return
    const { rememberDuration } = await import('./library.js')
    await rememberDuration(currentTrack().path, state.duration)
    if (currentTrack()) currentTrack().duration = Math.round(state.duration)
  },

  /* ---------------- 持久化 ---------------- */

  persistPayload() { return persistPayload() },

  /** 恢复上次的播放列表（仅路径，元信息等曲库扫描后再补全）。 */
  async restore() {
    return enqueueOperation(async () => {
      if (restoring) return false
      restoring = true
      try {
        await ensurePlatform()
        if (disposed) return false
        const saved = await store.getJson(KEY_STATE, null)
        if (disposed || !saved) return false
        if (saved.rate) state.rate = saved.rate
        if (saved.mode) state.mode = saved.mode
        if (Array.isArray(saved.paths) && saved.paths.length) {
          state.playlist = saved.paths.map((p) => ({
            path: p,
            name: p.split('/').pop(),
            title: p.split('/').pop(),
            artist: '',
            duration: 0
          }))
          state.index = clamp(Number(saved.index) || 0, 0, state.playlist.length - 1)
          state.duration = 0
          state.position = 0
          notify('playlistChanged')
          return true
        }
        notify()
        return false
      } finally {
        restoring = false
      }
    })
  },

  /** 页面卸载时无需停止播放（音乐要跨页继续），仅在应用退出时清理。 */
  dispose() {
    disposed = true
    state.loading = false
    state.isPlaying = false
    stopPoll()
    return mediaKeys.dispose()
  }
}

export default player

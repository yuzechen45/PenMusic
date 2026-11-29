/**
 * 播放队列 —— 音源插件产出的「曲目」由它来排、来切、来报进度。
 *
 * ## 它解决什么问题
 *
 * 插件搜出来的条目几乎都只有 `id / title / artist / platform`，没有本地文件路径，
 * 播放地址还要另外调 `getMediaSource` 现取（而且会过期）。这件事需要一份状态：
 * 当前第几首、取到的地址是什么、放完了该不该切下一首、进度从哪读。
 * 这些就是本文件的内容。
 *
 * ## 与「应用自带的播放器」的关系（重要）
 *
 * 应用里已经有一个本地播放器（`services/player.js`），**本文件一行都不改它**，
 * 只调用它的公开方法。两者通过一个可替换的「适配器」对接，各管一段：
 *
 *   - `custom.Player`（原生侧还没实现）：队列**自己**管列表和切歌，
 *     播完由原生侧回调（`player:complete`），队列据此切下一首；
 *   - `app.player`（用现有播放器当引擎）：现有播放器有完整的顺序/随机/单曲逻辑，
 *     列表全是本地文件时就把整份列表交给它、由它自己接续（`playlist` 交接）；
 *     列表里有插件条目（地址得现取、会过期）时只交**当前这一首**，
 *     切歌改由队列驱动，避免两边各切一次。
 *
 * 这两种交接方式用 `state.handoff` 记录（'playlist' / 'single'），
 * 队列里只有 `next()` 与状态镜像两处要看它。
 *
 * ## 事件
 *
 *   state        状态快照有变化（列表/当前曲/播放中/错误）
 *   trackChanged 换曲了
 *   complete     一首放完了（同时也会发 player:complete，兼容按名字订阅的写法）
 *   progress     { position, duration, progress }，播放中每 pollInterval 毫秒一次
 *   error        { message }
 *
 * ## 用法
 *
 *   const queue = createTrackQueue()
 *   queue.on('trackChanged', fn)
 *   await queue.setList(pluginItems, 0, true)
 *
 * 本文件只依赖 adapter/ 与 core/ 里的新增文件，外加 services/player.js 的**公开方法**。
 */
import { createEmitter } from '../utils/emitter.js'
import { getByMedia, setup as setupPlugins } from './pluginManager.js'

/** 默认轮询间隔（毫秒）：进度、播放状态都靠它刷新 */
export const DEFAULT_POLL_INTERVAL = 500
/** 认定为「放到结尾」的容差（秒）*/
export const END_EPSILON = 0.75
/** 播放模式（与现有播放器同名，便于互相映射） */
export const QUEUE_MODES = ['list_loop', 'list_seq', 'single', 'shuffle']

/* ------------------------------------------------------------------ */
/* 适配器：custom.Player（原生，尚未实现时优雅降级）                    */
/* ------------------------------------------------------------------ */

/** 动态加载私有模块（与 adapter/http.js 同一套写法） */
async function loadCustomNamespace() {
  try {
    return await import(/* @vite-ignore */ 'custom')
  } catch (err) {
    console.log('[trackQueue] import("custom") 失败: ' + ((err && err.message) || err))
    return null
  }
}

function pickExport(ns, name) {
  if (!ns) return null
  if (ns[name]) return ns[name]
  if (ns.default && ns.default[name]) return ns.default[name]
  return null
}

function hasFn(obj, name) {
  return !!(obj && typeof obj[name] === 'function')
}

/**
 * 原生播放器适配器。
 *
 * 原生侧接口（`jsapi/src/Net/JSPlayer.hpp` 里定义，与本文件同名同义）：
 *   load({ url, headers, userAgent, title, artist }) -> bool
 *   play() / pause() / stop()
 *   seek(seconds) -> bool
 *   setRate(rate) -> bool
 *   getState() -> { position, duration, isPlaying, error, completed }
 *   on('complete', fn)        （JSAPI 事件，原生用 JQPublishObject 推）
 *
 * 缺哪个方法就降级哪个能力，不假装支持 —— 队列和诊断页都能看出来。
 */
export async function createCustomPlayerAdapter() {
  const ns = await loadCustomNamespace()
  const instance = pickExport(ns, 'Player')
  if (!instance || !hasFn(instance, 'load')) return null

  const capabilities = {
    autoNext: false,   /* 列表与切歌由队列自己管 */
    seek: hasFn(instance, 'seek'),
    rate: hasFn(instance, 'setRate'),
    playlist: false,   /* 原生侧按「单曲」用，列表在队列里 */
    headers: true      /* 能把 headers / userAgent 一起交给 ffmpeg */
  }

  async function getNativeState() {
    if (!hasFn(instance, 'getState')) {
      return { position: 0, duration: 0, isPlaying: false, error: '', completed: false }
    }
    try {
      const raw = await instance.getState()
      return {
        position: Number(raw && raw.position) || 0,
        duration: Number(raw && raw.duration) || 0,
        isPlaying: !!(raw && raw.isPlaying),
        error: (raw && raw.error) ? String(raw.error) : '',
        completed: !!(raw && raw.completed)
      }
    } catch (err) {
      return { position: 0, duration: 0, isPlaying: false, error: (err && err.message) || String(err), completed: false }
    }
  }

  return {
    kind: 'custom.Player',
    capabilities: capabilities,
    available: true,

    load: async function (track) {
      return !!(await instance.load({
        url: String(track.url || ''),
        headers: track.headers || {},
        userAgent: String(track.userAgent || ''),
        title: String(track.title || ''),
        artist: String(track.artist || '')
      }))
    },
    play: async function () {
      if (hasFn(instance, 'play')) return !!(await instance.play())
      return false
    },
    pause: async function () {
      if (hasFn(instance, 'pause')) return !!(await instance.pause())
      return false
    },
    stop: async function () {
      if (hasFn(instance, 'stop')) return !!(await instance.stop())
      return false
    },
    seek: async function (seconds) {
      if (!capabilities.seek) return false
      return !!(await instance.seek(Number(seconds) || 0))
    },
    setRate: async function (rate) {
      if (!capabilities.rate) return false
      return !!(await instance.setRate(Number(rate) || 1))
    },
    poll: getNativeState,
    onComplete: function (callback) {
      if (!hasFn(instance, 'on')) return function () {}
      try {
        instance.on('complete', function () { callback() })
      } catch (err) {
        console.log('[trackQueue] 订阅原生 complete 失败: ' + ((err && err.message) || err))
        return function () {}
      }
      return function () {
        try {
          if (hasFn(instance, 'off')) instance.off('complete', callback)
        } catch (err) { /* 忽略 */ }
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 适配器：应用自带播放器（现有的 services/player.js）                  */
/* ------------------------------------------------------------------ */

/**
 * 把现有播放器当引擎用（只调公开方法，不改它一行）。
 *
 * `loadList` 是「整份列表交出去」的用法，只在本队列的条目全都能直接播
 * （都有本地路径）时才会被调用；否则队列用 `load` 一首一首交。
 */
export async function createAppPlayerAdapter() {
  let player = null
  try {
    const mod = await import('../services/player.js')
    player = mod.player || mod.default || null
  } catch (err) {
    console.log('[trackQueue] 加载 services/player.js 失败: ' + ((err && err.message) || err))
    return null
  }
  if (!player || typeof player.setPlaylist !== 'function') return null

  /** 现有播放器的条目字段：path 是唯一硬要求（本地文件或 http 地址都放这里） */
  function toPlayerTrack(track) {
    return {
      path: String(track.url || track.path || ''),
      name: String(track.title || track.name || ''),
      title: String(track.title || track.name || ''),
      artist: String(track.artist || ''),
      cover: String(track.cover || ''),
      duration: Number(track.duration) || 0,
      /* 插件条目原样带着，界面要显示来源时用得上 */
      platform: String(track.platform || '')
    }
  }

  return {
    kind: 'app.player',
    capabilities: {
      autoNext: false,   /* 播完怎么办由队列决定（见文件头的「交接」说明） */
      seek: true,
      rate: true,
      playlist: true,
      headers: false     /* 现有引擎只吃一个路径字符串，没有自定义请求头 */
    },
    available: true,

    /** 整份列表交给播放器（仅当条目全都有本地路径时队列才会走这里） */
    loadList: async function (tracks, index, autoPlay) {
      const list = []
      for (let i = 0; i < tracks.length; i++) list.push(toPlayerTrack(tracks[i]))
      return !!(await player.setPlaylist(list, Number(index) || 0, autoPlay !== false))
    },

    /** 只交一首（插件条目走这条） */
    load: async function (track, autoPlay) {
      return !!(await player.setPlaylist([toPlayerTrack(track)], 0, autoPlay !== false))
    },

    play: async function (index) {
      const state = player.getState() || {}
      /* 已经停在结尾时再「继续」是没意义的，直接从头播这一首 */
      const atEnd = Number(state.duration) > 0 && Number(state.position) >= Number(state.duration) - END_EPSILON
      if (state.isPlaying && !atEnd) return true
      if (atEnd || !state.hasTrack) {
        return !!(await player.playAt(Number(index) || 0))
      }
      return !!(await player.toggle())
    },
    pause: async function () {
      const state = player.getState() || {}
      if (state.isPlaying) return !!(await player.toggle())
      return true
    },
    stop: async function () {
      if (typeof player.stop === 'function') await player.stop()
      return true
    },
    seek: async function (seconds) {
      return !!(await player.seek(Number(seconds) || 0))
    },
    setRate: async function (rate) {
      return !!(await player.setRate(Number(rate) || 1))
    },
    next: async function () {
      return !!(await player.next())
    },
    previous: async function () {
      return !!(await player.previous())
    },
    setMode: async function (mode) {
      if (typeof player.setMode === 'function') return !!(await player.setMode(mode))
      return false
    },
    poll: async function () {
      const state = player.getState() || {}
      return {
        position: Number(state.position) || 0,
        duration: Number(state.duration) || 0,
        isPlaying: !!state.isPlaying,
        index: Number(state.index),
        error: state.error ? String(state.error) : '',
        loading: !!state.loading
      }
    },
    /** 现有播放器推状态（stateChanged）：镜像用 */
    subscribe: function (handler) {
      const off = player.on('stateChanged', handler)
      return function () {
        try {
          if (typeof off === 'function') off()
          else player.off('stateChanged', handler)
        } catch (err) { /* 忽略 */ }
      }
    }
  }
}

/** 不可用适配器：任何播放动作都明确报错，不静默失败 */
function createNoopAdapter(reason) {
  function fail() {
    throw new Error('没有可用的播放能力：' + reason)
  }
  return {
    kind: 'noop',
    capabilities: { autoNext: false, seek: false, rate: false, playlist: false, headers: false },
    available: false,
    reason: reason,
    load: async function () { fail() },
    play: async function () { fail() },
    pause: async function () { return false },
    stop: async function () { return false },
    seek: async function () { return false },
    setRate: async function () { return false },
    poll: async function () { return { position: 0, duration: 0, isPlaying: false, error: reason } },
    onComplete: function () { return function () {} }
  }
}

/** 按名字/对象解析适配器 */
async function resolveAdapter(spec) {
  if (spec && typeof spec === 'object' && typeof spec.load === 'function') return spec

  const kind = String(spec || 'auto')
  if (kind === 'custom') {
    const custom = await createCustomPlayerAdapter()
    return custom || createNoopAdapter('私有模块 custom.Player 未加载（原生播放器还没编进 .amr）')
  }
  if (kind === 'app') {
    const app = await createAppPlayerAdapter()
    return app || createNoopAdapter('services/player.js 不可用')
  }

  /* auto：原生优先（能自定义请求头），没有就退回应用自带播放器 */
  const custom = await createCustomPlayerAdapter()
  if (custom) return custom
  const app = await createAppPlayerAdapter()
  if (app) return app
  return createNoopAdapter('custom.Player 与 services/player.js 都不可用')
}

/* ------------------------------------------------------------------ */
/* 队列本体                                                            */
/* ------------------------------------------------------------------ */

/**
 * @param {Object} [options]
 *   - {string|Object} [adapter='auto']  'auto' / 'custom' / 'app' / 自定义适配器对象
 *   - {number} [pollInterval=500]
 *   - {boolean} [autoNext=true]        队列驱动切歌时，播完是否自动下一首
 *   - {string} [quality='standard']
 *   - {Function} [mediaResolver]       自定义取地址逻辑 (track, quality) => { url, headers }
 *   - {Function} [onError]             出错时的旁路回调（界面可用来弹提示）
 */
export function createTrackQueue(options) {
  const opts = options || {}
  const emitter = createEmitter()

  const state = {
    list: [],
    index: -1,
    isPlaying: false,
    loading: false,
    position: 0,
    duration: 0,
    rate: 1,
    mode: 'list_loop',
    quality: String(opts.quality || 'standard'),
    error: '',
    /** 当前曲目的解析结果（播放地址 + 请求头） */
    source: null,
    /** 适配器类型（诊断用） */
    adapterKind: '未就绪',
    /** 列表交接方式：'playlist' 整份交给播放器 / 'single' 队列驱动 / '' 还没播过 */
    handoff: ''
  }

  let adapter = null
  let adapterReady = null
  let pollTimer = null
  let unsubscribeComplete = null
  let unsubscribeAdapter = null
  let disposed = false
  /** 上一轮看到的状态，用来识别「放完了」（去重，避免重复切歌） */
  const lastSeen = { atEnd: false, isPlaying: false, completed: false }
  const pollInterval = Number(opts.pollInterval) > 0 ? Number(opts.pollInterval) : DEFAULT_POLL_INTERVAL

  /* ---------------- 内部工具 ---------------- */

  function snapshot() {
    return {
      list: state.list,
      index: state.index,
      track: current(),
      isPlaying: state.isPlaying,
      loading: state.loading,
      position: state.position,
      duration: state.duration,
      progress: state.duration > 0 ? Math.min(100, Math.max(0, (state.position / state.duration) * 100)) : 0,
      rate: state.rate,
      mode: state.mode,
      quality: state.quality,
      error: state.error,
      source: state.source,
      adapterKind: state.adapterKind,
      handoff: state.handoff,
      hasTrack: state.index >= 0 && state.index < state.list.length
    }
  }

  function notify(name) {
    emitter.emit(name || 'state', snapshot())
  }

  function fail(message) {
    state.error = String(message || '未知错误')
    state.loading = false
    console.log('[trackQueue] ' + state.error)
    if (typeof opts.onError === 'function') {
      try { opts.onError(new Error(state.error)) } catch (err) { /* 忽略 */ }
    }
    emitter.emit('error', { message: state.error })
    notify()
    return false
  }

  function current() {
    if (state.index < 0 || state.index >= state.list.length) return null
    return state.list[state.index] || null
  }

  function clampIndex(index, total) {
    const value = Math.floor(Number(index) || 0)
    if (value < 0) return 0
    if (value > total - 1) return total - 1
    return value
  }

  /**
   * 下一首/上一首的下标（-1 = 应当停止）。
   * 只给「队列驱动切歌」的路径用；整份列表交出去时由播放器自己算。
   */
  function stepIndex(direction, auto) {
    const total = state.list.length
    if (total === 0) return -1
    if (total === 1) return (auto && state.mode === 'list_seq') ? -1 : state.index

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

  async function ensureAdapter() {
    if (adapter) return adapter
    if (!adapterReady) {
      adapterReady = resolveAdapter(opts.adapter === undefined ? 'auto' : opts.adapter).then(function (resolved) {
        adapter = resolved
        state.adapterKind = resolved.kind + (resolved.available === false ? '（不可用）' : '')
        /* 原生侧能自己报「播完」时接上；应用播放器那条路靠轮询/事件识别 */
        if (typeof resolved.onComplete === 'function') {
          unsubscribeComplete = resolved.onComplete(onCompleteFromAdapter)
        }
        if (typeof resolved.subscribe === 'function') {
          unsubscribeAdapter = resolved.subscribe(onAdapterState)
        }
        return resolved
      })
    }
    return adapterReady
  }

  /* ---------------- 播完的处理 ---------------- */

  function emitComplete(index) {
    const track = (index >= 0 && index < state.list.length) ? state.list[index] : null
    const payload = { index: index, track: track }
    emitter.emit('complete', payload)
    /* 兼容按 'player:complete' 订阅的写法（方案里就是这么写的） */
    emitter.emit('player:complete', payload)
  }

  /** 队列驱动切歌：报 complete，然后按设置决定是否下一首 */
  function advanceAfterComplete() {
    const finished = state.index
    emitComplete(finished)
    if (opts.autoNext === false) {
      state.isPlaying = false
      notify()
      return Promise.resolve(false)
    }
    const nextIndex = stepIndex(1, true)
    if (nextIndex < 0) {
      /* 顺序模式放到最后一首：停住，不回到开头 */
      state.isPlaying = false
      state.position = state.duration
      stopPoll()
      notify()
      return Promise.resolve(false)
    }
    if (nextIndex === finished) {
      /* 单曲循环：同一首重放 */
      return playIndex(finished, true)
    }
    return playIndex(nextIndex, true)
  }

  /** 原生适配器回调（单曲交接时它会主动报） */
  function onCompleteFromAdapter() {
    if (disposed) return
    if (state.handoff === 'playlist') return   /* 整份列表交出去了，播放器自己接续 */
    advanceAfterComplete()
  }

  /**
   * 镜像现有播放器推来的状态（单曲交接时**不**镜像它的 index ——
   * 那时播放器里只有一首，「index 变了」不代表队列该换曲）。
   */
  function onAdapterState(payload) {
    if (disposed) return
    const info = payload || {}
    const wasPlaying = lastSeen.isPlaying
    const prevPosition = state.position
    const prevDuration = state.duration

    state.isPlaying = !!info.isPlaying
    state.position = Number(info.position) || 0
    state.duration = Number(info.duration) || 0
    state.loading = !!info.loading
    if (info.error) state.error = String(info.error)

    if (state.handoff === 'playlist' && typeof info.index === 'number' &&
        info.index >= 0 && info.index < state.list.length && info.index !== state.index) {
      /* 播放器自己往前走了：队列跟着走，并补一个 complete */
      if (wasPlaying) emitComplete(state.index)
      state.index = info.index
      lastSeen.completed = false
      emitter.emit('trackChanged', snapshot())
    }

    if (state.handoff === 'single') {
      /* 情况一：停在结尾（顺序模式放完最后一首，或引擎播完就停） */
      const atEnd = state.duration > 0 && state.position >= state.duration - END_EPSILON
      if (wasPlaying && !state.isPlaying && atEnd && !lastSeen.completed) {
        lastSeen.completed = true
        advanceAfterComplete()
        return
      }
      /* 情况二：列表循环/单曲模式下播放器自己从结尾跳回了开头（位置归零重播） */
      const replayed = wasPlaying && state.isPlaying && prevDuration > 0 &&
        prevPosition >= prevDuration - END_EPSILON && state.position < 1 && !lastSeen.completed
      if (replayed) {
        lastSeen.completed = true
        advanceAfterComplete()
        return
      }
    }

    if (state.isPlaying) lastSeen.completed = false
    lastSeen.atEnd = state.duration > 0 && state.position >= state.duration - END_EPSILON
    lastSeen.isPlaying = state.isPlaying
    notify('progress')
  }

  /**
   * 整份列表交给播放器时，索引以**播放器实际所在的那一首**为准
   * （随机模式下队列自己算不出播放器会跳到哪）。
   */
  async function syncIndexFromAdapter() {
    if (typeof adapter.poll !== 'function') return false
    try {
      const info = await adapter.poll()
      const index = Number(info.index)
      if (!(index >= 0 && index < state.list.length) || index === state.index) return false
      state.index = index
      lastSeen.completed = false
      state.position = Number(info.position) || 0
      state.duration = Number(info.duration) || 0
      emitter.emit('trackChanged', snapshot())
      return true
    } catch (err) {
      return false
    }
  }

  /* ---------------- 取播放地址 ---------------- */

  /**
   * 解析一首曲目的播放地址。
   * 本地文件（有 path 且不是插件条目）直接用；插件条目走 core/plugin.js 的五级回退。
   */
  async function resolveSource(track, quality) {
    if (!track) throw new Error('没有可播放的曲目')
    if (track.path && !track.platform) {
      return { url: String(track.path), headers: null, userAgent: '', local: true }
    }
    if (typeof opts.mediaResolver === 'function') {
      const custom = await opts.mediaResolver(track, quality)
      if (!custom || !custom.url) throw new Error('自定义取地址逻辑没有返回 url')
      return custom
    }

    await setupPlugins()
    const plugin = getByMedia(track)
    if (!plugin) {
      if (track.path) return { url: String(track.path), headers: null, userAgent: '', local: true }
      throw new Error('找不到这首曲目所属的音源插件：' + String(track.platform || '（条目没有 platform 字段）'))
    }
    const source = await plugin.getMediaSource(track, quality)
    return {
      url: String(source.url),
      headers: source.headers || null,
      userAgent: String(source.userAgent || ''),
      quality: source.quality || quality,
      fromCache: !!source.fromCache
    }
  }

  /* ---------------- 轮询 ---------------- */

  async function tick() {
    if (disposed || !adapter) return
    try {
      const info = await adapter.poll()
      if (disposed) return
      const wasPlaying = state.isPlaying
      state.position = Number(info.position) || 0
      state.duration = Number(info.duration) || 0

      /* 适配器自己不推状态时（原生），由这里维护播放标记 */
      if (typeof info.isPlaying === 'boolean' && typeof adapter.subscribe !== 'function') {
        state.isPlaying = info.isPlaying
      }
      if (info.error && !state.error) state.error = String(info.error)

      /* 原生侧明确给出 completed：用它触发切歌 */
      if (info.completed && !lastSeen.completed) {
        lastSeen.completed = true
        onCompleteFromAdapter()
      } else if (!info.completed) {
        lastSeen.completed = false
      } else if (wasPlaying) {
        lastSeen.completed = false
      }

      emitter.emit('progress', {
        position: state.position,
        duration: state.duration,
        progress: state.duration > 0 ? (state.position / state.duration) * 100 : 0,
        isPlaying: state.isPlaying
      })
      notify('progress')
    } catch (err) {
      fail((err && err.message) || String(err))
    }
  }

  function startPoll() {
    if (pollTimer || disposed) return
    pollTimer = setInterval(tick, pollInterval)
  }

  function stopPoll() {
    if (!pollTimer) return
    clearInterval(pollTimer)
    pollTimer = null
  }

  /* ---------------- 播放控制 ---------------- */

  /** 列表里是不是每一首都带本地路径（都能直接播） */
  function allLocal(list) {
    for (let i = 0; i < list.length; i++) {
      const item = list[i]
      if (!item || !item.path) return false
    }
    return list.length > 0
  }

  /** 播第 index 首 */
  async function playIndex(index, autoPlay) {
    if (disposed) return false
    if (index < 0 || index >= state.list.length) return false

    await ensureAdapter()

    state.index = index
    state.position = 0
    state.duration = Number(state.list[index].duration) || 0
    state.error = ''
    state.loading = true
    lastSeen.completed = false
    lastSeen.isPlaying = false
    lastSeen.atEnd = false
    notify('trackChanged')

    let source = null
    try {
      source = await resolveSource(state.list[index], state.quality)
    } catch (err) {
      return fail((err && err.message) || String(err))
    }

    state.source = source
    state.loading = false

    const track = Object.assign({}, state.list[index], {
      url: source.url,
      headers: source.headers || null,
      userAgent: source.userAgent || ''
    })

    try {
      let ok = false
      const wantPlaylist = adapter.capabilities.playlist && allLocal(state.list)
      if (wantPlaylist) {
        /* 整份列表交出去：让现有播放器自己接续（含它自己的模式逻辑） */
        const view = state.list.map(function (item, i) {
          return i === index ? track : item
        })
        ok = await adapter.loadList(view, index, autoPlay !== false)
        state.handoff = 'playlist'
      } else {
        ok = await adapter.load(track, autoPlay !== false)
        state.handoff = 'single'
      }
      if (!ok) return fail('播放器没有受理这首曲目')
    } catch (err) {
      return fail((err && err.message) || String(err))
    }

    if (autoPlay !== false) {
      state.isPlaying = true
      startPoll()
      if (state.handoff === 'single' && typeof adapter.play === 'function') {
        /* 有的适配器 load 只装载不起播（settle 之后再起） */
        try { await adapter.play(state.handoff === 'playlist' ? index : 0) } catch (err) { /* 忽略 */ }
      }
    }
    if (typeof adapter.subscribe === 'function') tick()
    notify()
    return true
  }

  /* ---------------- 对外接口 ---------------- */

  const queue = {
    /* --- 列表 --- */

    /** 整份替换列表并（可选）开播 */
    async setList(tracks, startIndex, autoPlay) {
      const list = Array.isArray(tracks) ? tracks.slice() : []
      state.list = list
      state.index = -1
      state.position = 0
      state.duration = 0
      state.error = ''
      state.source = null
      state.handoff = ''
      notify('state')
      if (!list.length) {
        stopPoll()
        state.isPlaying = false
        return false
      }
      return playIndex(clampIndex(Number(startIndex) || 0, list.length), autoPlay)
    },

    /** 追加到队尾 */
    async add(tracks) {
      const list = Array.isArray(tracks) ? tracks : [tracks]
      for (let i = 0; i < list.length; i++) {
        if (list[i]) state.list.push(list[i])
      }
      notify('state')
      return state.list.length
    },

    /** 插到当前曲目后面（「下一首播放」） */
    async addNext(tracks) {
      const list = Array.isArray(tracks) ? tracks : [tracks]
      const at = state.index < 0 ? state.list.length : state.index + 1
      const args = [at, 0]
      for (let i = 0; i < list.length; i++) {
        if (list[i]) args.push(list[i])
      }
      Array.prototype.splice.apply(state.list, args)
      notify('state')
      return state.list.length
    },

    async removeAt(index) {
      const at = Number(index)
      if (!(at >= 0 && at < state.list.length)) return false
      state.list.splice(at, 1)
      if (state.list.length === 0) {
        state.index = -1
        state.isPlaying = false
        state.source = null
        stopPoll()
        notify('state')
        return true
      }
      if (at < state.index) {
        state.index--
      } else if (at === state.index) {
        /* 删掉的正是在放的那首：留在原位接着放新的那一首 */
        return playIndex(Math.min(at, state.list.length - 1), state.isPlaying)
      }
      notify('state')
      return true
    },

    clear() {
      state.list = []
      state.index = -1
      state.isPlaying = false
      state.position = 0
      state.duration = 0
      state.source = null
      state.handoff = ''
      stopPoll()
      notify('state')
    },

    getList() { return state.list.slice() },
    getIndex() { return state.index },
    getCurrent() { return current() },
    getState() { return snapshot() },
    getSource() { return state.source },

    /* --- 控制 --- */

    /** 播第 index 首；不传则继续播当前（停在结尾时就重播这一首） */
    async play(index) {
      if (typeof index === 'number') return playIndex(clampIndex(index, state.list.length), true)
      if (state.index < 0) return state.list.length ? playIndex(0, true) : false
      await ensureAdapter()
      try {
        const ok = await adapter.play(state.handoff === 'playlist' ? state.index : 0)
        state.isPlaying = !!ok
        if (ok) startPoll()
        notify()
        return !!ok
      } catch (err) {
        return fail((err && err.message) || String(err))
      }
    },

    async pause() {
      await ensureAdapter()
      try {
        const ok = await adapter.pause()
        state.isPlaying = false
        stopPoll()
        notify()
        return !!ok
      } catch (err) {
        return fail((err && err.message) || String(err))
      }
    },

    async toggle() {
      if (state.isPlaying) return queue.pause()
      return queue.play()
    },

    /**
     * 下一首。
     * 整份列表交给播放器时直接用它的 next（两边索引才不会错位）；
     * 队列驱动时自己算下一个下标。
     */
    async next(auto) {
      if (!state.list.length) return false
      await ensureAdapter()
      if (state.handoff === 'playlist' && typeof adapter.next === 'function') {
        const ok = await adapter.next()
        if (ok) await syncIndexFromAdapter()
        return !!ok
      }
      const nextIndex = stepIndex(1, !!auto)
      if (nextIndex < 0) return false
      return playIndex(nextIndex, true)
    },

    async previous() {
      if (!state.list.length) return false
      await ensureAdapter()
      if (state.handoff === 'playlist' && typeof adapter.previous === 'function') {
        const ok = await adapter.previous()
        if (ok) await syncIndexFromAdapter()
        return !!ok
      }
      const prevIndex = stepIndex(-1, false)
      if (prevIndex < 0) return false
      return playIndex(prevIndex, true)
    },

    async seek(seconds) {
      await ensureAdapter()
      const target = Math.max(0, Number(seconds) || 0)
      const ok = await adapter.seek(target)
      if (ok) {
        state.position = target
        notify('progress')
      }
      return !!ok
    },

    async seekPercent(percent) {
      if (state.duration <= 0) return false
      const ratio = Math.min(100, Math.max(0, Number(percent) || 0)) / 100
      return queue.seek(state.duration * ratio)
    },

    async setRate(rate) {
      await ensureAdapter()
      const value = Number(rate) || 1
      const ok = await adapter.setRate(value)
      if (ok) state.rate = value
      notify()
      return !!ok
    },

    async setMode(mode) {
      const value = QUEUE_MODES.indexOf(String(mode)) >= 0 ? String(mode) : 'list_loop'
      state.mode = value
      if (adapter && typeof adapter.setMode === 'function') {
        try { await adapter.setMode(value) } catch (err) { /* 适配器不支持就算了 */ }
      }
      notify()
      return true
    },

    async stop() {
      await ensureAdapter()
      try { await adapter.stop() } catch (err) { /* 忽略 */ }
      state.isPlaying = false
      state.position = 0
      stopPoll()
      notify()
      return true
    },

    /* --- 配置 --- */

    setQuality(quality) {
      state.quality = String(quality || 'standard')
      return state.quality
    },

    getQuality() { return state.quality },

    /* --- 事件 --- */

    on(name, fn) { return emitter.on(name, fn) },
    off(name, fn) { emitter.off(name, fn) },

    /* --- 其它 --- */

    /** 适配器信息（诊断页：跑的是原生还是应用自带播放器、支持哪些能力） */
    async getAdapterInfo() {
      await ensureAdapter()
      return {
        kind: adapter.kind,
        available: adapter.available !== false,
        reason: adapter.reason || '',
        capabilities: adapter.capabilities,
        handoff: state.handoff,
        error: state.error
      }
    },

    /** 重取当前这首的地址并重新起播（地址过期时用） */
    async reload() {
      if (state.index < 0) return false
      return playIndex(state.index, state.isPlaying)
    },

    dispose() {
      disposed = true
      stopPoll()
      if (unsubscribeComplete) {
        try { unsubscribeComplete() } catch (err) { /* 忽略 */ }
        unsubscribeComplete = null
      }
      if (unsubscribeAdapter) {
        try { unsubscribeAdapter() } catch (err) { /* 忽略 */ }
        unsubscribeAdapter = null
      }
      emitter.clear()
    }
  }

  return queue
}

export default createTrackQueue

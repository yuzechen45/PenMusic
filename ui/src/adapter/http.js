/**
 * HTTP 传输层 —— 音源插件运行时的网络底座。
 *
 * 为什么需要它：本应用的 JS 侧没有任何可用的 HTTP（系统模块只有 global / http，
 * 而 http 在部分固件上根本不存在）。音源插件却全靠联网，
 * 所以这里把「能发请求的东西」按可靠程度排成一条阶梯，逐个尝试：
 *
 *   1. `custom.Fetch.fetchAsync` + `fetch_done` 事件
 *      —— 请求在后台线程做，**不卡界面**，是首选；
 *   2. `custom.Fetch.fetch`
 *      —— 同步实现，实现简单、行为可预测：请求期间占用 JS 线程，
 *         所以只在异步那条路没按时回来时兜底；
 *   3. 系统模块 `http`（有些固件有）
 *      —— 尽力适配，接口形状各固件不一，能拿到什么用什么；
 *   4. 都没有 → 明确报错，并说明缺什么。
 *
 * 返回统一成 `{ status, ok, headers, body }`：
 *   - 头名一律转小写（插件按 `res.headers['set-cookie']` 取值）；
 *   - 同名头多值用 `\n` 连接（原生侧就是这么拼的，见 Fetch.cpp 的 HeaderCallback）。
 *
 * 注意：这个文件**只新增能力**，没有改动 AudioBridge / FileShell 的任何行为。
 */
import { getPlatform } from '../services/platform.js'

/** 已选定的传输实现；null = 还没探测过 */
let transport = null
/** 异步请求的配对表：id -> { payload }（事件先到就存这里，轮询循环会先看它） */
const pending = Object.create(null)
let pendingSeq = 0
let subscribed = false
/** 异步这条路是不是已经判定「用不了」（超时过 / 原生没有 pollResult） */
let asyncBroken = false

/** 轮询间隔：与现有播放器的进度轮询同一个量级，界面不会被卡住 */
const POLL_INTERVAL_MS = 200
/** 解析传输实现的等待上限：`import('custom')` 万一不返回，也得有个头 */
const TRANSPORT_WAIT_MS = 4000
/** 同步兜底的超时（秒）。同步调用会**占住 JS 线程**，所以给得很短 */
const SYNC_FALLBACK_TIMEOUT_S = 6

function nowMs() {
  return new Date().getTime()
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms) })
}

/**
 * 给任意 Promise 套一个硬超时。
 *
 * 为什么每个原生调用都要套：这台设备上的原生调用偶尔「不返回也不报错」
 * （`import('custom')`、跨线程事件推送都出现过）。没有硬超时，界面就永远停在
 * 「下载中」—— 而用户只看到「卡住了」，看不出卡在哪一层。
 * 有了它，每一层都会明确失败，并且能说清是哪一层。
 */
export function withTimeout(promise, ms, message, code) {
  return new Promise(function (resolve, reject) {
    let settled = false
    const timer = setTimeout(function () {
      if (settled) return
      settled = true
      const err = new Error(message || ('操作超时（' + ms + 'ms）'))
      err.code = code || 'TIMEOUT'
      reject(err)
    }, ms)
    Promise.resolve(promise).then(function (value) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }, function (err) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
  })
}

/** 列出对象上的方法名（诊断用：一眼看出这版 .so 有哪些能力） */
export function methodNames(target, limit) {
  const out = []
  if (!target) return out
  const keys = Object.keys(target)
  for (let i = 0; i < keys.length; i++) {
    let value = null
    try {
      value = target[keys[i]]
    } catch (err) {
      value = null
    }
    if (typeof value === 'function') out.push(keys[i])
    if (limit && out.length >= limit) break
  }
  return out
}

/**
 * 私有模块的加载器。
 *
 * 包一层是为了**能被测试替换**：`import('custom')` 只有在真机上才有意义，
 * 单测里没法执行它；把它做成一个可替换的变量，测试就能塞一个假 Fetch 进来，
 * 把「受理 → 轮询 → 取结果」「事件不来 → 超时」这些路径真正跑一遍。
 * （这正是修「一直显示下载中」时需要的回归测试。）
 */
let namespaceLoader = function () {
  return import(/* @vite-ignore */ 'custom')
}

/** 仅供测试：替换 / 还原私有模块加载器（传 null 还原） */
export function setNamespaceLoader(fn) {
  namespaceLoader = (typeof fn === 'function') ? fn : function () {
    return import(/* @vite-ignore */ 'custom')
  }
}

/** 仅供测试：清掉已选定的传输实现，让下一次调用重新探测 */
export function resetTransport() {
  transport = null
  asyncBroken = false
  subscribed = false
  downloadSubscribed = false
}

/** 动态加载私有 jsapi 模块（与 platform.js 同一套写法） */
async function loadCustomNamespace() {
  try {
    return await namespaceLoader()
  } catch (err) {
    console.log('[adapter/http] import("custom") 失败:', err && err.message)
    return null
  }
}

function pickExport(ns, name) {
  if (!ns) return null
  if (ns[name]) return ns[name]
  if (ns.default && ns.default[name]) return ns.default[name]
  return null
}

/** 把任意形状的响应归一化成 { status, ok, headers, body }（导出以便单测） */
export function normalizeResponse(raw) {
  const out = { status: 0, ok: false, headers: {}, body: '' }
  if (raw === null || raw === undefined) return out

  if (typeof raw === 'string') {
    out.status = 200
    out.ok = true
    out.body = raw
    return out
  }

  out.status = Number(raw.status) || 0
  out.ok = raw.ok === true || (out.status >= 200 && out.status < 300)
  out.body = typeof raw.body === 'string' ? raw.body : (raw.data === undefined ? '' : String(raw.data))

  const headers = raw.headers || {}
  const keys = Object.keys(headers)
  for (let i = 0; i < keys.length; i++) {
    const name = String(keys[i]).toLowerCase()
    const value = headers[keys[i]]
    out.headers[name] = typeof value === 'string' ? value : String(value === undefined || value === null ? '' : value)
  }
  return out
}

/**
 * 订阅异步结果事件（只需一次）。
 *
 * **注意：这里只把结果存起来，不再靠它来「叫醒」等待方。**
 * 这台设备的 miniapp 运行时里，后台线程 publish 到 JS 线程这条通路并不可靠
 * （应用里所有原生调用都是同步的，连音频进度都是 JS 侧轮询出来的）。
 * 事件能到就用（少等一个轮询周期），到不了也不影响结果。
 */
function subscribeFetchEvents(instance) {
  if (subscribed) return
  if (!instance || typeof instance.on !== 'function') return
  subscribed = true
  try {
    instance.on('fetch_done', function (payload) {
      const id = payload && payload.id ? String(payload.id) : ''
      const waiter = pending[id]
      if (!waiter) return
      waiter.payload = payload
    })
  } catch (err) {
    console.log('[adapter/http] 订阅 fetch_done 失败:', err && err.message)
    subscribed = false
  }
}

/**
 * 走异步 Fetch：受理后**轮询**取结果。
 *
 * 两条取结果的通路，谁先到算谁的：
 *   1. `fetch_done` 事件（快，但在这台设备上不一定到）；
 *   2. `pollResult` 轮询（每个周期一次同步原生调用，200ms 一次，稳）。
 * 原生没有 `pollResult`（旧 .so）时才退回「等事件」的老写法。
 */
async function requestAsync(instance, options, timeoutMs) {
  const id = 'f' + (++pendingSeq) + '_' + Date.now()
  const pollable = typeof instance.pollResult === 'function'
  /*
   * 有 pollResult：按请求超时 + 3 秒余量等（轮询每 200ms 一次，稳）。
   * 没有 pollResult（旧 .so）：只能等事件，而事件在这台设备上不可靠 ——
   * 那就只等 3 秒，等不到立刻交给同步那条路，别让用户白等。
   */
  const waitMs = pollable
    ? Math.min(15000, Math.max(8000, Number(timeoutMs) * 1000 + 3000))
    : 3000

  pending[id] = { payload: null, at: nowMs() }

  try {
    /* 受理这一步也要有超时：fetchAsync 不返回的话，后面全都无从谈起 */
    await withTimeout(
      Promise.resolve(instance.fetchAsync(Object.assign({}, options, { id: id }))),
      5000,
      '原生 fetchAsync 没有受理请求（自定义模块没有响应）',
      'ACCEPT_TIMEOUT'
    )

    const deadline = nowMs() + waitMs
    for (;;) {
      const waiter = pending[id]
      if (waiter && waiter.payload) {
        const payload = waiter.payload
        delete pending[id]
        if (payload.error) {
          const err = new Error('网络请求失败: ' + payload.error)
          err.code = 'NETWORK_ERROR'
          throw err
        }
        return normalizeResponse(payload)
      }

      if (pollable) {
        let result = null
        try {
          result = await instance.pollResult({ id: id })
        } catch (err) {
          result = null
        }
        if (result && result.ready) {
          delete pending[id]
          if (result.error) {
            const err = new Error('网络请求失败: ' + result.error)
            err.code = 'NETWORK_ERROR'
            throw err
          }
          return normalizeResponse(result)
        }
      }

      if (nowMs() >= deadline) {
        delete pending[id]
        const err = new Error('请求超时（' + Math.round(waitMs / 1000) + ' 秒内没有结果' +
          (pollable ? '' : '，且这版原生模块没有 pollResult，只能等事件'))
        err.code = 'ASYNC_TIMEOUT'
        throw err
      }
      await sleep(POLL_INTERVAL_MS)
    }
  } catch (err) {
    delete pending[id]
    throw err
  }
}

/** 走同步 Fetch（**会占住 JS 线程**，只作为兜底，超时给得很短） */
async function requestSync(instance, options, timeoutSeconds) {
  const payload = Object.assign({}, options)
  if (timeoutSeconds > 0) payload.timeout = Math.min(Number(payload.timeout) || timeoutSeconds, timeoutSeconds)
  const raw = await withTimeout(
    Promise.resolve(instance.fetch(payload)),
    (payload.timeout + 5) * 1000,
    '同步网络请求没有返回（原生模块卡住了）',
    'SYNC_TIMEOUT'
  )
  return normalizeResponse(raw)
}

/** 系统 http 模块（形状因固件而异，尽力适配） */
function createSystemHttpTransport(mod) {
  const fn = mod.get || mod.request || mod.httpGet
  if (typeof fn !== 'function') return null
  return {
    kind: 'system.http',
    request: function (options) {
      return Promise.resolve()
        .then(function () {
          /* 固件版本差异大：有的收 (url, cb)，有的收 (options)。先按对象试。 */
          return fn(options)
        })
        .then(function (raw) {
          if (raw && typeof raw === 'object' && typeof raw.then === 'function') return raw
          return raw
        })
        .then(normalizeResponse)
    }
  }
}

/** 探测并选定传输实现 */
export async function resolveTransport() {
  if (transport) return transport

  /*
   * `import('custom')` 也要有超时：这条 import 在这台设备上曾经「不返回也不报错」，
   * 而它一旦挂住，后面所有网络调用都跟着永远等下去 —— 用户看到的就是「一直下载中」。
   */
  let ns = null
  try {
    ns = await withTimeout(loadCustomNamespace(), TRANSPORT_WAIT_MS,
      '私有模块 custom 加载超时（.so 没加载好？）', 'CUSTOM_IMPORT_TIMEOUT')
  } catch (err) {
    console.log('[adapter/http] import("custom") 超时或失败:', err && err.message)
    ns = null
  }
  const instance = pickExport(ns, 'Fetch')

  if (instance && typeof instance.fetch === 'function') {
    const canAsync = typeof instance.fetchAsync === 'function'
    const canPoll = typeof instance.pollResult === 'function'
    if (canAsync) subscribeFetchEvents(instance)
    transport = {
      kind: 'custom.Fetch' + (canAsync ? (canPoll ? '(async+poll)' : '(async)') : '(sync)'),
      instance: instance,
      canAsync: canAsync,
      canPoll: canPoll,
      request: async function (options, timeoutMs) {
        /* 优先异步 + 轮询；异步这条路判定不可用（或没有）时才退回同步 */
        if (canAsync && !asyncBroken) {
          try {
            return await requestAsync(instance, options, timeoutMs)
          } catch (err) {
            if (err && (err.code === 'ASYNC_TIMEOUT' || err.code === 'ACCEPT_TIMEOUT')) {
              asyncBroken = true
              console.log('[adapter/http] 异步这条路不通（' + err.message + '），本次改用同步请求')
            } else {
              throw err
            }
          }
        }
        return await requestSync(instance, options, SYNC_FALLBACK_TIMEOUT_S)
      }
    }
    return transport
  }

  /* 退到系统 http 模块 */
  try {
    const httpNs = await import(/* @vite-ignore */ 'http')
    const sysTransport = createSystemHttpTransport(httpNs || {})
    if (sysTransport) {
      transport = sysTransport
      return transport
    }
  } catch (err) {
    /* 没有就算了，继续往下报错 */
  }

  transport = {
    kind: 'none',
    request: function () {
      return Promise.reject(new Error(
        '没有可用的网络能力：私有模块 custom.Fetch 未加载，系统也没有 http 模块。' +
        '请确认 .amr 里的 libs/ 原生库装上了（诊断页可查「自带模块」）。'))
    }
  }
  return transport
}

/**
 * 发一次请求。
 *
 * @param {Object} options { url, method, headers, body, timeout, followRedirects }
 * @returns {Promise<{status:number, ok:boolean, headers:Object, body:string}>}
 */
export async function httpRequest(options) {
  const opts = options || {}
  if (!opts.url) throw new Error('httpRequest: 缺少 url')

  const timeout = Number(opts.timeout) > 0 ? Number(opts.timeout) : 10
  const payload = {
    url: String(opts.url),
    method: String(opts.method || 'GET').toUpperCase(),
    headers: opts.headers || {},
    body: typeof opts.body === 'string' ? opts.body : (opts.body === undefined || opts.body === null ? '' : String(opts.body)),
    timeout: timeout,
    followRedirects: opts.followRedirects !== false
  }

  const chosen = await resolveTransport()
  if (chosen.kind === 'none') return chosen.request(payload)
  return chosen.request(payload, timeout)
}

/** 供诊断页/设置页显示：当前用的是哪条链路（含异步/轮询能力与「异步已判死」状态） */
export function getTransportInfo() {
  if (!transport) return '未探测'
  const extra = []
  if (transport.canAsync === false) extra.push('仅同步')
  if (transport.canPoll) extra.push('可轮询')
  if (asyncBroken) extra.push('异步不通，已走同步')
  return transport.kind + (extra.length ? '（' + extra.join(' · ') + '）' : '')
}

/* ------------------------------------------------------------------ */
/* 下载到文件                                                          */
/* ------------------------------------------------------------------ */

/** 下载结果的配对表：id -> { payload, onProgress }（事件先到就存这里） */
const downloads = Object.create(null)
let downloadSeq = 0
let downloadSubscribed = false

function subscribeDownloadEvents(instance) {
  if (downloadSubscribed) return
  if (!instance || typeof instance.on !== 'function') return
  downloadSubscribed = true
  try {
    instance.on('download_progress', function (payload) {
      const id = payload && payload.id ? String(payload.id) : ''
      const waiter = downloads[id]
      if (!waiter) return
      waiter.progress = {
        received: Number(payload && payload.received) || 0,
        total: Number(payload && payload.total) || -1
      }
    })
    instance.on('download_done', function (payload) {
      const id = payload && payload.id ? String(payload.id) : ''
      const waiter = downloads[id]
      if (!waiter) return
      waiter.payload = payload
    })
  } catch (err) {
    console.log('[adapter/http] 订阅 download_done 失败: ' + ((err && err.message) || err))
    downloadSubscribed = false
  }
}

/** 取私有模块里的 Fetch 实例（下载只在原生侧做得了：JS 拿到的是字符串，二进制会被破坏） */
async function resolveFetchInstance() {
  let ns = null
  try {
    ns = await withTimeout(loadCustomNamespace(), TRANSPORT_WAIT_MS,
      '私有模块 custom 加载超时（.so 没加载好？）', 'CUSTOM_IMPORT_TIMEOUT')
  } catch (err) {
    console.log('[adapter/http] 下载前加载 custom 模块失败: ' + ((err && err.message) || err))
    return null
  }
  const instance = pickExport(ns, 'Fetch')
  if (instance && typeof instance.downloadAsync === 'function') return instance
  if (instance && typeof instance.download === 'function') return instance
  return null
}

/**
 * 把 URL 下载到本地文件。
 *
 * **为什么必须走原生**：`fetch` 的返回体是字符串（按 UTF-8 处理），
 * 音频/图片这类二进制过一遍字符串会被替换字符破坏 —— 下下来的文件能播才怪。
 *
 * 结果同样**轮询取**（`pollResult`），进度**轮询读**（`pollDownload`）：
 * 不依赖后台线程推事件，所以不会出现「一直显示下载中」这种卡死。
 *
 * @param {Object} options
 *   - {string} url
 *   - {string} path        本地目标路径（父目录会自动创建）
 *   - {Object} [headers]   自定义请求头（Referer / User-Agent / Cookie 都能带）
 *   - {number} [timeout]   秒，默认 120
 *   - {Function} [onProgress] (received, total) => void
 *   - {boolean} [sync]     强制用同步下载（装插件那种小文件，一步到位更省事）
 * @returns {Promise<{ok:boolean,status:number,path:string,size:number,error:string}>}
 */
export async function downloadFile(options) {
  const opts = options || {}
  if (!opts.url) throw new Error('downloadFile: 缺少 url')
  if (!opts.path) throw new Error('downloadFile: 缺少 path')

  const instance = await resolveFetchInstance()
  if (!instance) {
    throw new Error('下载需要私有模块 custom.Fetch.download（当前 .so 里没有），' +
      '请确认装的是新包；也可以先在本机走「直链播放」')
  }

  const payload = {
    url: String(opts.url),
    path: String(opts.path),
    headers: opts.headers || {},
    timeout: Number(opts.timeout) > 0 ? Number(opts.timeout) : 120
  }

  /* 只有同步下载（旧 .so），或者调用方明确要求同步 */
  if (typeof instance.downloadAsync !== 'function' || opts.sync === true) {
    if (typeof instance.download !== 'function') {
      throw new Error('这版原生模块只有 downloadAsync，没有同步 download')
    }
    const raw = await withTimeout(
      Promise.resolve(instance.download(payload)),
      (payload.timeout + 10) * 1000,
      '下载没有返回（原生模块卡住了）',
      'DOWNLOAD_TIMEOUT'
    )
    return normalizeDownload(raw)
  }

  subscribeDownloadEvents(instance)

  const id = 'd' + (++downloadSeq) + '_' + Date.now()
  const pollable = typeof instance.pollResult === 'function'
  const canPollProgress = typeof instance.pollDownload === 'function'
  const waitMs = (payload.timeout + 20) * 1000

  downloads[id] = { payload: null, progress: null, onProgress: opts.onProgress }

  try {
    await withTimeout(
      Promise.resolve(instance.downloadAsync(Object.assign({}, payload, { id: id }))),
      5000,
      '原生 downloadAsync 没有受理请求',
      'ACCEPT_TIMEOUT'
    )

    const deadline = nowMs() + waitMs
    let lastReportAt = 0

    for (;;) {
      const waiter = downloads[id]
      if (waiter && waiter.payload) {
        const result = normalizeDownload(waiter.payload)
        delete downloads[id]
        return result
      }

      /* 进度：优先轮询读（稳），没有 pollDownload 才用事件里存的 */
      if (typeof opts.onProgress === 'function') {
        let received = 0
        let total = -1
        if (canPollProgress) {
          try {
            const info = await instance.pollDownload({ id: id })
            if (info) {
              received = Number(info.received) || 0
              total = Number(info.total) || -1
            }
          } catch (err) { /* 进度读不到不影响下载 */ }
        } else if (waiter && waiter.progress) {
          received = waiter.progress.received
          total = waiter.progress.total
        }
        if (nowMs() - lastReportAt >= 300) {
          lastReportAt = nowMs()
          try {
            opts.onProgress(received, total)
          } catch (err) { /* 回调出错不影响下载 */ }
        }
      }

      if (pollable) {
        let result = null
        try {
          result = await instance.pollResult({ id: id })
        } catch (err) {
          result = null
        }
        if (result && result.ready) {
          delete downloads[id]
          return normalizeDownload(result)
        }
      }

      if (nowMs() >= deadline) {
        delete downloads[id]
        const err = new Error('下载超时（' + Math.round(waitMs / 1000) + ' 秒）')
        err.code = 'DOWNLOAD_TIMEOUT'
        throw err
      }
      await sleep(POLL_INTERVAL_MS)
    }
  } catch (err) {
    delete downloads[id]
    throw err
  }
}

/** 取消一个还没完成的下载（页面退出、切歌时用） */
export async function cancelDownload(id) {
  if (!id) return false
  const instance = await resolveFetchInstance()
  if (!instance || typeof instance.cancelDownload !== 'function') return false
  try {
    const res = await instance.cancelDownload({ id: String(id) })
    return !!(res && res.cancelled)
  } catch (err) {
    return false
  }
}

function normalizeDownload(raw) {
  const out = { ok: false, status: 0, path: '', size: 0, error: '' }
  if (!raw || typeof raw !== 'object') {
    out.error = '下载没有返回结果'
    return out
  }
  out.ok = raw.ok === true
  out.status = Number(raw.status) || 0
  out.path = String(raw.path || '')
  out.size = Number(raw.size) || 0
  out.error = raw.error ? String(raw.error) : ''
  return out
}

/* ------------------------------------------------------------------ */
/* 逐层探测（诊断页用）                                                */
/* ------------------------------------------------------------------ */

/**
 * 把「联网」这件事拆成一层层单独试，每层都带耗时与结果。
 *
 * 为什么值得单独写：用户看到的现象只有一个（「一直下载中」），
 * 但可能卡在 import('custom')、fetchAsync 受理、事件/轮询、下载写文件
 * 中的任何一层。逐层试一遍，一眼就能看出是哪一层不通 ——
 * 而不是再靠猜。
 *
 * @param {Object} [options] { url, probePath, writeProbe }
 * @returns {Promise<Array<{label:string, ok:boolean, detail:string, ms:number}>>}
 */
export async function probeNetwork(options) {
  const opts = options || {}
  const url = String(opts.url || 'http://connect.rom.miui.com/generate_204')
  const steps = []

  async function step(label, fn) {
    const began = nowMs()
    try {
      const detail = await fn()
      steps.push({ label: label, ok: true, detail: String(detail === undefined ? 'OK' : detail), ms: nowMs() - began })
    } catch (err) {
      steps.push({
        label: label,
        ok: false,
        detail: (err && err.message) ? err.message : String(err),
        ms: nowMs() - began
      })
    }
  }

  let instance = null

  await step('加载私有模块 custom', async function () {
    const ns = await withTimeout(loadCustomNamespace(), TRANSPORT_WAIT_MS,
      'import("custom") 超时（不返回）', 'CUSTOM_IMPORT_TIMEOUT')
    if (!ns) throw new Error('import("custom") 返回空')
    instance = pickExport(ns, 'Fetch')
    const names = methodNames(instance, 20)
    return '导出：' + names.join(', ')
  })

  await step('读 Fetch 版本', async function () {
    if (!instance || typeof instance.getModuleInfo !== 'function') throw new Error('没有 Fetch 导出')
    const info = await instance.getModuleInfo()
    return 'build=' + String((info && info.build) || '?') + ' arch=' + String((info && info.arch) || '?')
  })

  await step('同步 fetch（最短路径）', async function () {
    if (!instance || typeof instance.fetch !== 'function') throw new Error('没有 fetch 方法')
    const raw = await withTimeout(
      Promise.resolve(instance.fetch({ url: url, method: 'GET', timeout: 8 })),
      15000, '同步 fetch 没有返回（卡住了）', 'SYNC_TIMEOUT')
    const res = normalizeResponse(raw)
    if (!res.status) throw new Error('没有状态码（' + (raw && raw.error ? raw.error : '未知') + '）')
    return 'HTTP ' + res.status + ' · ' + res.body.length + ' 字节'
  })

  await step('异步 fetch + 轮询取结果', async function () {
    if (!instance || typeof instance.fetchAsync !== 'function') throw new Error('没有 fetchAsync 方法')
    const res = await requestAsync(instance, { url: url, method: 'GET', body: '', headers: {}, timeout: 8, followRedirects: true }, 8)
    if (!res.status) throw new Error('没有状态码')
    return 'HTTP ' + res.status + ' · ' + res.body.length + ' 字节'
  })

  await step('轮询接口 pollResult', async function () {
    if (!instance || typeof instance.pollResult !== 'function') {
      throw new Error('这版 .so 没有 pollResult（异步只能靠事件，容易卡住）')
    }
    const res = await instance.pollResult({ id: 'probe-not-exist' })
    return '可用（空 id 返回 ready=' + String(res && res.ready) + '）'
  })

  if (opts.probePath) {
    await step('下载到文件（' + String(opts.probePath) + '）', async function () {
      if (!instance) throw new Error('没有 Fetch 导出')
      const result = await downloadFile({
        url: url,
        path: String(opts.probePath),
        timeout: 15
      })
      if (!result.ok) throw new Error(result.error || ('HTTP ' + result.status))
      return result.size + ' 字节 · ' + result.path
    })
  }

  return steps
}

/**
 * 原生视频播放桥 —— 迁移自 https://github.com/zhougeihong/douyin 的
 * `src/services/native-player.js`（同一台机器、同一个宿主、同一套原生契约）。
 *
 * ## 为什么换掉原来的做法
 *
 * 本项目原来的视频模式是「用 `FileShell.exec` 拉起固件的 `gst-play-1.0`」——
 * 发一条命令就撒手，JS 侧**拿不到进度、拿不到时长、不能暂停、不能拖动**，
 * 而且播放进程完全在小程序之外（退出页面还在放，只能靠 `pkill` 收拾）。
 *
 * 视频内核是**本工程自己写的**（`jsapi/src/Video/`）：宿主里 `custom` 模块多了一个
 * `VideoBridge` 导出，内部 dlopen 固件的 GStreamer（`mppvideodec` 硬解 + `waylandsink`），
 * 给到 JS 的就是下面这套能力。这一层负责把它包成界面好用的形状（毫米、错误兜底、
 * 首帧轮询、候选重试）。
 *
 *   play(path, screenW, screenH, rectX, rectY, rectW, rectH, rate, volume)
 *        -> {ok, error?, videoW?, videoH?, durationMs?, backend?}
 *   pause() / resume() / stop()          -> {ok}
 *   seek(秒)                             -> {ok}      （本层对外收毫秒）
 *   setRate(倍速) / setVolume(0..100)     -> {ok}
 *   setView(x, y, w, h)                  -> {ok}
 *   getPosition() -> {ms}   getDuration() -> {ms}
 *   getStatus()   -> {ok, playing, paused, eos, videoW, videoH, positionMs, durationMs, backend, error}
 *
 * 全部是 `SetProtoMethodPromise` 出来的**异步方法**，调用后必须 await。
 * 曾经借过一个第三方模块（`libjsapi_better_video.so`，FFmpeg + 直写 /dev/fb0）：
 * 它只有 armv7、且模块名会让宿主 `import()` 卡死，已经彻底删掉，见 ui/README.md §22。
 *
 * ## 三条必须守住的纪律（都是对方踩出来的）
 *
 * 1. **JS 永不碰媒体字节。** 地址直接交给原生 FFmpeg，它自己跟 302、自己走 TLS。
 *    用 `$falcon.jsapi.http` 去 GET 视频地址会把二进制灌进原生字符串通道 ——
 *    实测会让词典笔软重启。所以这里**没有任何「探测」视频地址的代码**，
 *    只做「按 CDN 主机黑名单沉底 + 多候选重试」这套安全策略。
 * 2. **`play()` 返回 ok 只代表「输入打开了」**，画面几何要等解出第一帧才填。
 *    必须轮询 `getStatus()` 等 `videoW/videoH` 真的出现，否则会把「黑屏」当成
 *    「播放成功」。`waitFirstFrame()` 就是干这个的。
 * 3. **画面是原生直接写在 framebuffer 上的**，与 Falcon UI 共用同一块 fb ——
 *    播放期间页面每重绘一次就会把视频帧盖掉。所以控制栏必须是**收缩画面**换来的空间
 *    （`setView`），而不是压在画面上；进度轮询也只能写非响应式字段。
 *
 * ## 没有这个模块时
 *
 * `available()` 返回 false，调用方退回「外部播放器」（services/video.js）或
 * 「只播声音」。模块缺失的典型原因：机型是 aarch64 而只带了 armv7 的 `.so`，
 * 或固件没有 FFmpeg 4.4 共享库（`libav*.so.58`）。
 */
import { LAYOUT } from '../utils/screen.js'

/**
 * 逻辑横屏尺寸（原生的坐标系就用这个）。
 * `$falcon.env` 报得出真实分辨率时用它，否则用这台笔的已知值 800×254。
 */
export const SCREEN_W = LAYOUT.source === 'env' ? LAYOUT.width : 800
export const SCREEN_H = LAYOUT.source === 'env' ? LAYOUT.height : 254

/** 控制栏唤出时把画面收缩到的高度（剩余那一截留给 UI 画控制条） */
export const RECT_FULL = { rectX: 0, rectY: 0, rectW: SCREEN_W, rectH: SCREEN_H }
export const RECT_WITH_REOPEN = {
  rectX: 0,
  rectY: 0,
  rectW: SCREEN_W,
  rectH: SCREEN_H - Math.round(SCREEN_H * 0.1)
}
export const RECT_WITHBAR = {
  rectX: 0,
  rectY: 0,
  rectW: SCREEN_W,
  rectH: Math.max(1, SCREEN_H - Math.round(SCREEN_H * 0.26))
}

/**
 * 显示后端（原生的第 12 个参数，`VideoOptions::sinkMode`）。
 *
 * 三个「在界面里」的路线失败方式完全不同，所以不做自动降级以外的猜测：
 *
 * - `0 auto`    自动：贴宿主主表面 → KMS 平面 → 报错（**绝不另开窗口**）
 * - `1 host`    只贴宿主主表面：画面成为应用窗口的子表面，UI 重绘盖不掉它
 * - `2 kms`     KMS 平面：硬件视频平面直接扫描出去，UI 走自己的合成层
 *
 * 第四个 `3 window` 是 waylandsink 自建窗口 —— 它**不在应用界面里**（会盖住整个
 * 屏幕），只留给「先确认解码器是好的」这种排查场景，所以默认不和上面三个并列。
 */
export const SINK_MODES = [
  { value: 0, key: 'auto', label: '自动', hint: '先贴进界面，不行退 KMS 平面' },
  { value: 1, key: 'host', label: '贴进界面', hint: '画面做成应用窗口的子表面' },
  { value: 2, key: 'kms', label: 'KMS 平面', hint: '硬件平面直接扫描，UI 走自己的层' },
  { value: 3, key: 'window', label: '独立窗口', hint: '另开一个窗口盖住界面（排查用）' }
]

/** 把任意输入收敛成 0/1/2/3；认不出就当自动 */
export function normalizeSinkMode(value) {
  const n = Math.round(Number(value))
  if (!isFinite(n) || n < 0 || n > 3) return 0
  return n
}

/** 给界面显示用的一行字 */
export function sinkModeLabel(value) {
  const mode = SINK_MODES[normalizeSinkMode(value)]
  return mode ? mode.label : '自动'
}

/** undefined = 还没探测过；false = 不可用；对象 = 原生模块 */
let modState
/**
 * 最近一次 `import('video')` 失败的原因。
 *
 * 这条信息在真机上是**唯一能区分**「模块没打进包」「架构不匹配」「宿主不认这个模块名」
 * 的证据 —— 页面把它显示出来，省得每次都要靠猜。
 */
let modError = ''

function num(value, fallback) {
  const n = Number(value)
  return isFinite(n) ? n : fallback
}

/**
 * 动态 import 原生模块。
 *
 * 参数必须是**变量**并带 `/* @vite-ignore *\/`：写死字面量 `import('video')`
 * 会让打包器去解析一个不存在的 npm 包而构建失败。`platform.js` 读 `fs`/`global`
 * 用的是同一招。
 */
async function loadNative(name) {
  try {
    const ns = await import(/* @vite-ignore */ name)
    return ns || null
  } catch (err) {
    modError = String((err && err.message) || err || '导入失败')
    console.log('[videoNative] module "' + name + '" unavailable:', modError)
    return null
  }
}

async function api() {
  if (modState !== undefined) return modState || null
  /*
   * 视频内核现在是**本工程自己的**导出，挂在 `custom` 模块里：
   *   即 `custom.VideoBridge`（本工程自己导出的具名成员）。
   *
   * 以前是去借第三方的 `libjsapi_better_video.so`（模块名 `video`）。不这么干了，两个原因：
   *   1. 那个 .so 只有 armv7，本机是 aarch64，加载不了；
   *   2. 宿主遇到不认识的模块名时 `import()` 既不 resolve 也不 reject，
   *      一调用就把 JS 线程卡死（页面永远停在「正在检查播放内核」）。
   * `custom` 是早就验证过能加载的路，不会再出那种事。
   */
  const ns = await loadNative('custom')
  const root = ns && ns.default
  const mod = ns && (ns.VideoBridge || (root && root.VideoBridge))
  if (mod && typeof mod.play === 'function') {
    modState = mod
    return mod
  }
  if (ns) {
    modError = '本机 libjsapi_baigei.so 里没有 VideoBridge（旧版原生库）'
    console.log('[videoNative] custom 存在但没有 VideoBridge，视为不可用')
  }
  modState = false
  return null
}

/** 正在进行的探测（同一个 Promise 只创建一次，避免重复 import） */
let modPromise = null

function apiOnce() {
  if (modState !== undefined) return Promise.resolve(modState || null)
  if (!modPromise) modPromise = api()
  return modPromise
}

/**
 * 内核能不能用。
 *
 * 超时保护保留着（`custom` 一般秒回，但**绝不拿界面去赌一次 import**）：
 * 超时就判不可用，并把原因记进 `modError` 显示到界面上。
 *
 * @param {number} [timeoutMs] 默认 4000
 */
export async function available(timeoutMs) {
  const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : 4000
  const raced = await Promise.race([
    apiOnce().then(
      (mod) => ({ settled: true, mod: mod }),
      (err) => {
        modError = String((err && err.message) || err || '导入失败')
        return { settled: true, mod: null }
      }
    ),
    new Promise((resolve) => setTimeout(() => resolve({ settled: false }), ms))
  ])
  if (!raced.settled) {
    modError = '导入超时（' + ms + 'ms 没有回调）'
    console.log('[videoNative] 等待 VideoBridge 超时，按不可用处理')
    return false
  }
  return !!raced.mod
}

/** 原生模块加载失败的原因（空串 = 没失败过 / 已经加载成功）。 */
export function lastError() {
  return modState && typeof modState === 'object' ? '' : modError
}

/** 测试用：把「探测结果」清掉 */
export function resetProbe() {
  modState = undefined
  modPromise = null
  modError = ''
}

/**
 * 内核能力（诊断用）：
 *
 *   gst=1.14.4 elements=mppvideodec+,waylandsink-,kmssink+…
 *
 * 「放不出来」时这一行能立刻分清是**硬解不在**、**显示元件不在**，还是
 * **符号/版本**的问题。拿不到返回空串 —— 调用方只当多一行信息，不据此决策。
 */
export async function capabilities() {
  const mod = await apiOnce()
  if (!mod || typeof mod.getCapabilities !== 'function') return ''
  try {
    const result = await mod.getCapabilities()
    if (result && typeof result === 'object') return result.text ? String(result.text) : ''
    return typeof result === 'string' ? result : ''
  } catch (err) {
    return ''
  }
}

/* ------------------------------------------------------------------ */
/* 播放控制（一对一映射原生方法）                                        */
/* ------------------------------------------------------------------ */

export async function play(options) {
  const mod = await api()
  if (!mod) return { ok: false, error: 'no-video-module' }
  const opt = options || {}
  const screenW = num(opt.screenW, SCREEN_W)
  const screenH = num(opt.screenH, SCREEN_H)
  try {
    /*
     * 原生签名是**位置参数、全部字符串**（`info[0].is_string()` 那一套）：
     *   play(path, screenW, screenH, rectX, rectY, rectW, rectH, rate, volume,
     *        hostSurface, controls, sinkMode)
     * 以前借第三方模块时是传一个对象、`rate` 用千分比 —— 这里是本工程自己的实现，
     * 直接传倍速，别再拿 `ratePermillage` 去凑。
     *
     * 第 10 个是「贴到宿主主表面」，第 11 个是「控制栏可见」（内核据此算画面矩形，
     * 也决定推不推位置事件），第 12 个是**显示后端**（见 SINK_MODES）：
     * 内核不再自己猜降级，界面说走哪条就走哪条，失败就如实报错。
     */
    const sinkMode = normalizeSinkMode(opt.sinkMode)
    const args = [
      String(opt.path || ''),
      String(Math.round(screenW)),
      String(Math.round(screenH)),
      String(Math.round(num(opt.rectX, 0))),
      String(Math.round(num(opt.rectY, 0))),
      String(Math.round(num(opt.rectW, screenW))),
      String(Math.round(num(opt.rectH, screenH))),
      String(num(opt.rate, 1)),
      String(Math.round(num(opt.volume, 70))),
      opt.hostSurface ? '1' : '0',
      opt.controls === false ? '0' : '1',
      String(sinkMode),
      String(opt.audioDevice || ''),
      String(Math.round(num(opt.alignmentY, 0)))
    ]
    /* 宿主把方法挂在原型上，`.apply` 偶发不认 —— 显式写一次最稳 */
    const result = await mod.play(
      args[0], args[1], args[2], args[3], args[4], args[5],
      args[6], args[7], args[8], args[9], args[10], args[11], args[12], args[13]
    )
    if (!result || typeof result !== 'object') return { ok: !!result }
    /* 时长口径统一毫秒：原生给 durationMs，老接口给 duration（秒）也认。 */
    const durationMs = result.durationMs !== undefined
      ? num(result.durationMs, 0)
      : Math.round(num(result.duration, 0) * 1000)
    return {
      ok: result.ok !== false,
      error: result.error ? String(result.error) : '',
      videoW: num(result.videoW, 0),
      videoH: num(result.videoH, 0),
      durationMs: durationMs,
      backend: result.backend ? String(result.backend) : '',
      /* 画面落在哪、有没有贴上宿主表面：界面起播后立刻能显示 */
      rectX: num(result.rectX, 0),
      rectY: num(result.rectY, 0),
      rectW: num(result.rectW, 0),
      rectH: num(result.rectH, 0),
      hostNote: result.hostNote ? String(result.hostNote) : ''
    }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
}

/**
 * 按参数个数显式转发到原生方法。
 *
 * 不用 `.apply`：宿主把方法挂在原型上，`Function.prototype.apply` 在我们的
 * 运行里偶发不认（拿不到正确的 this），显式调用最稳。参数都是字符串。
 */
function callNative(mod, name, list) {
  const a = list || []
  switch (a.length) {
    case 0: return mod[name]()
    case 1: return mod[name](a[0])
    case 2: return mod[name](a[0], a[1])
    case 3: return mod[name](a[0], a[1], a[2])
    case 4: return mod[name](a[0], a[1], a[2], a[3])
    default: return mod[name].apply(mod, a)
  }
}

/**
 * 调一个「无参/单参」的原生方法。
 * 原生那边全是 `SetProtoMethodPromise`，所以**必须 await**（以前借的模块是同步返回）。
 */
async function simple(name, args) {
  const mod = await api()
  if (!mod || typeof mod[name] !== 'function') return { ok: false, error: 'no-video-module' }
  try {
    /*
     * 用 `.apply` 一次性转发最省事，但宿主那边的原型方法**不保证吃 apply**，
     * 所以这里按每个方法的真实参数个数写死分支 —— 少一层不确定性。
     */
    const list = Array.isArray(args) ? args : (args === undefined ? [] : [args])
    const result = await callNative(mod, name, list)
    if (result && typeof result === 'object') return result
    return { ok: result !== false }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
}

/** 切换画面矩形（控制栏唤出/收起时用）。 */
export function setView(rect) {
  const r = rect || {}
  return simple('setView', [
    String(Math.round(num(r.rectX, 0))),
    String(Math.round(num(r.rectY, 0))),
    String(Math.round(num(r.rectW, SCREEN_W))),
    String(Math.round(num(r.rectH, SCREEN_H)))
  ])
}

export const pause = () => simple('pause')
export const resume = () => simple('resume')
export const stop = () => simple('stop')

/**
 * 告诉内核「控制栏现在可不可见」。
 *
 * 这是界面唯一需要提供的几何输入：内核据此算画面矩形，并决定**推不推事件**。
 * 隐藏时内核一个字节都不推 —— 页面不再有 500ms 定时器去跨线程问位置，
 * 这就是「播放页面不再卡钝」的那一半。
 */
export const setControls = (visible) => simple('setControls', visible ? '1' : '0')
export const setViewport = (view) => simple('setViewport', [String(view.zoom), String(view.x), String(view.y)])
export const setAlignment = (y) => simple('setAlignment', String(y))

/**
 * 一次问全「显示层现状 + 播放现状」。
 *
 *   { ok, screenW, screenH, controls, rectX, rectY, rectW, rectH,
 *     videoW, videoH, backend, hostNote, playing, paused, eos,
 *     positionMs, durationMs, error }
 *
 * 取代以前「position() + status() 两次跨线程往返」。
 */
export async function info() {
  const mod = await api()
  if (!mod || typeof mod.getInfo !== 'function') return null
  try {
    const result = await mod.getInfo()
    if (!result || typeof result !== 'object') return null
    return {
      ok: result.ok !== false,
      screenW: num(result.screenW, SCREEN_W),
      screenH: num(result.screenH, SCREEN_H),
      controls: result.controls !== false,
      rectX: num(result.rectX, 0),
      rectY: num(result.rectY, 0),
      rectW: num(result.rectW, 0),
      rectH: num(result.rectH, 0),
      videoW: num(result.videoW, 0),
      videoH: num(result.videoH, 0),
      backend: result.backend ? String(result.backend) : '',
      hostNote: result.hostNote ? String(result.hostNote) : '',
      playing: result.playing === true,
      paused: result.paused === true,
      eos: result.eos === true,
      positionMs: num(result.positionMs, 0),
      durationMs: num(result.durationMs, 0),
      error: result.error ? String(result.error) : ''
    }
  } catch (err) {
    return null
  }
}

/**
 * 订阅内核推上来的事件。
 *
 * 话题（都由内核自己发起，JS 不用轮询）：
 *   onPosition { ms, durMs, playing } / onState { state }
 *   onInfo { durMs, videoW, videoH, backend, hostNote } / onView { x, y, w, h, controls }
 *   onComplete { ms } / onSeek { ms }
 *
 * 返回订阅凭证（给 off 用）；拿不到模块时返回 null。
 */
export async function on(topic, fn) {
  if (!topic || typeof fn !== 'function') return null
  const mod = await api()
  if (!mod || typeof mod.on !== 'function') return null
  try {
    return mod.on(topic, fn)
  } catch (err) {
    return null
  }
}

/** 退订（页面销毁时必须调，否则内核还在往一个已经拆掉的页面里推）。 */
export async function off(topic, token) {
  if (!topic || token === null || token === undefined) return
  const mod = await api()
  if (!mod || typeof mod.off !== 'function') return
  try {
    mod.off(topic, token)
  } catch (err) {
    /* 退出时忽略 */
  }
}

/** 拖动进度：对外是毫秒，原生收**秒**。 */
export const seek = (ms) => simple('seek', String(Math.max(0, Number(ms) || 0) / 1000))
/** 倍速：原生直接收倍速（不是千分比）。 */
export const setRate = (rate) => simple('setRate', String(num(rate, 1)))
export const setVolume = (v) => simple('setVolume', String(Math.min(100, Math.max(0, Math.round(Number(v) || 0)))))

/**
 * 读一个「毫秒」型只读方法。
 *
 * 不走 `simple()`：那里会把非对象返回值统一包成 `{ok:…}`，纯数字就丢了。
 * 契约写的是 `getPosition() -> {ms}`，但别的版本可能直接返回数字，两种都吃。
 */
async function readMs(method) {
  const mod = await api()
  if (!mod || typeof mod[method] !== 'function') return 0
  try {
    const r = await mod[method]()
    if (r && typeof r === 'object') return num(r.ms, 0)
    return num(r, 0)
  } catch (err) {
    return 0
  }
}

/** 当前播放位置（毫秒）。 */
export function position() {
  return readMs('getPosition')
}

/** 视频总时长（毫秒）。 */
export function duration() {
  return readMs('getDuration')
}

const EMPTY_STATUS = { ok: false, playing: false, paused: false, eos: false, videoW: 0, videoH: 0, positionMs: 0, durationMs: 0 }

export async function status() {
  const mod = await api()
  if (!mod || typeof mod.getStatus !== 'function') return EMPTY_STATUS
  try {
    const r = await mod.getStatus()
    if (!r || typeof r !== 'object') return EMPTY_STATUS
    /* 原生给 positionMs/durationMs；这里补齐老字段名，页面两种都能读。 */
    if (r.positionMs === undefined && r.position !== undefined) {
      r.positionMs = Math.round(num(r.position, 0) * 1000)
    }
    if (r.durationMs === undefined && r.duration !== undefined) {
      r.durationMs = Math.round(num(r.duration, 0) * 1000)
    }
    return {
      ok: r.ok !== false,
      playing: r.playing === true,
      paused: r.paused === true,
      eos: r.eos === true,
      videoW: num(r.videoW, 0),
      videoH: num(r.videoH, 0),
      positionMs: num(r.positionMs, 0),
      durationMs: num(r.durationMs, 0),
      backend: r.backend ? String(r.backend) : '',
      error: r.error ? String(r.error) : ''
    }
  } catch (err) {
    return EMPTY_STATUS
  }
}

/* ------------------------------------------------------------------ */
/* 首帧轮询（「ok 但黑屏」的唯一对策）                                   */
/* ------------------------------------------------------------------ */

/**
 * 等第一帧真的解出来。
 *
 * `play()` 返回 `ok:true` 只说明**输入打开了**；`videoW/videoH` 要等解码器吐出
 * 第一帧才有值。原项目里这一条是黑屏问题的根因修复：上一版直接 `await play()`
 * 就认为成功，于是「打不开」和「能打开但解不出画面」看起来一模一样。
 *
 * 这里做成「依赖注入」的形状（`read` 是取状态的回调），既方便单测，
 * 也让调用方决定「什么算失败」（例如 eos 已到也算失败）。
 *
 * @param {Object} options
 *   - read: () => Promise<{videoW, videoH, playing, eos}>
 *   - initial: 第一次 play() 的返回值（可能已经带了几何）
 *   - timeoutMs: 总预算（默认 6000）
 *   - stepMs: 轮询间隔（默认 400）
 * @returns {Promise<{ok:boolean, w:number, h:number, waited:number}>}
 */
export async function waitFirstFrame(options) {
  const opt = options || {}
  const read = typeof opt.read === 'function' ? opt.read : null
  const cancelled = typeof opt.cancelled === 'function' ? opt.cancelled : () => false
  const timeoutMs = Math.max(800, num(opt.timeoutMs, 6000))
  const stepMs = Math.max(100, num(opt.stepMs, 400))

  let w = num(opt.initial && opt.initial.videoW, 0)
  let h = num(opt.initial && opt.initial.videoH, 0)
  let waited = 0

  if (w > 0 && h > 0) return { ok: true, w: w, h: h, waited: 0 }
  if (!read) return { ok: false, w: 0, h: 0, waited: 0 }

  while ((w <= 0 || h <= 0) && waited < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, stepMs))
    waited += stepMs
    if (cancelled()) break
    let st = null
    try {
      st = await read()
    } catch (err) {
      st = null
    }
    if (st && st.error) return { ok: false, w: 0, h: 0, waited, error: st.error }
    const sw = num(st && st.videoW, 0)
    const sh = num(st && st.videoH, 0)
    if (sw > 0 && sh > 0) { w = sw; h = sh; break }
    /* 已经放到结尾还没几何 = 这条候选死透了，不用再等 */
    if (st && st.playing === false && st.eos === true) break
  }

  return { ok: w > 0 && h > 0, w: w, h: h, waited: waited }
}

/* ------------------------------------------------------------------ */
/* 地址候选与「坏主机」黑名单（纯 JS，与内核无关）                        */
/* ------------------------------------------------------------------ */

/** 已知/已失败的落点主机（内存级，本次运行有效） */
const BAD_HOSTS = Object.create(null)

function hostOf(url) {
  const m = /^https?:\/\/([^/?#]+)/i.exec(String(url || ''))
  return m ? m[1].toLowerCase() : ''
}

export function markHostBad(url, reason) {
  const h = hostOf(url)
  if (!h) return
  BAD_HOSTS[h] = { reason: String(reason || '').slice(0, 60), at: Date.now() }
}

export function isHostBad(url) {
  const h = hostOf(url)
  return !!(h && BAD_HOSTS[h])
}

export function badHostList() {
  return Object.keys(BAD_HOSTS)
}

/** 测试用：清空黑名单 */
export function clearBadHosts() {
  for (const key in BAD_HOSTS) delete BAD_HOSTS[key]
}

/**
 * 把候选按「主机是否已知坏」排序：没坏过的排前面（保持原相对顺序），坏过的沉底。
 * **不删除**坏主机的候选 —— 万一是临时抖动，沉底后仍有机会被试到。
 */
export function orderByHostHealth(urls) {
  const list = (Array.isArray(urls) ? urls : []).filter(Boolean)
  const fresh = []
  const stale = []
  for (let i = 0; i < list.length; i++) {
    (isHostBad(list[i]) ? stale : fresh).push(list[i])
  }
  return fresh.concat(stale)
}

/**
 * 生成候选地址列表。
 *
 * 本地文件只有它自己；`http(s)` 地址按抖音那套「同一 uri 多个等价入口」展开 ——
 * 每次重新请求会重抽落点主机，总有一次落到能连上的那台。
 * 本条不涉及任何网络请求，只是拼字符串。
 */
export function playUrlCandidates(url, extra) {
  const raw = String(url || '')
  const out = []
  const push = (u) => {
    const s = String(u || '')
    if (s && out.indexOf(s) < 0) out.push(s)
  }

  if (Array.isArray(extra)) {
    for (let i = 0; i < extra.length; i++) push(extra[i])
  }

  const uri = (/\bvideos?_id=([^&]+)/.exec(raw) || /[?&]video_id=([^&]+)/.exec(raw) || [])[1] || ''
  if (uri) {
    push('https://aweme.snssdk.com/aweme/v1/play/?video_id=' + uri)
    push('https://aweme.snssdk.com/aweme/v1/play/?video_id=' + uri + '&ratio=720p&line=0')
    push('https://aweme.snssdk.com/aweme/v1/play/?video_id=' + uri + '&ratio=540p&line=0')
    push('https://aweme.snssdk.com/aweme/v1/play/?video_id=' + uri + '&ratio=480p&line=0')
  }
  push(raw)
  return out
}

export default {
  available,
  lastError,
  play,
  pause,
  resume,
  stop,
  seek,
  setRate,
  setVolume,
  setView,
  setControls,
  setViewport,
  setAlignment,
  info,
  on,
  off,
  position,
  duration,
  status,
  waitFirstFrame,
  capabilities,
  playUrlCandidates,
  orderByHostHealth,
  markHostBad,
  isHostBad,
  badHostList,
  SCREEN_W,
  SCREEN_H,
  RECT_FULL,
  RECT_WITH_REOPEN,
  RECT_WITHBAR,
  SINK_MODES,
  normalizeSinkMode,
  sinkModeLabel
}

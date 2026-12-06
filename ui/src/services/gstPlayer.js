/**
 * 系统播放器（GStreamer 命令行）—— 本项目在**没有原生视频模块**的机型上的主播放内核。
 *
 * ## 为什么是它
 *
 * 这台笔的固件里有 GStreamer 1.14 + Rockchip 的硬解元件，厂商自带的示例就是：
 *
 *   gst-launch-1.0 filesrc location=/oem/SampleVideo_1280x720_5mb.mp4 \
 *     ! qtdemux ! h264parse ! mppvideodec ! waylandsink
 *
 * 所以「能放视频」这件事不需要我们自己写解码器 —— 把这条管道拼对、再给它加上
 * **能暂停 / 能停 / 能改画面尺寸**的控制，就够用了。
 *
 * ## 控制是怎么做到的（没有 IPC 的解码进程，只能靠信号）
 *
 * `gst-launch-1.0` 没有控制接口，但它是一个普通进程：
 *
 * | 操作 | 做法 | 说明 |
 * |---|---|---|
 * | 暂停 | `kill -STOP <pid>` | 整个进程（含解码线程）冻住，画面和声音一起停 |
 * | 继续 | `kill -CONT <pid>` | 从冻住的地方接着走，不会重头 |
 * | 停止 | `kill -TERM` 再 `-KILL` | 兜底必杀，避免残留占屏 |
 * | 改画面大小 | 换参数**重新拉起** | 尺寸是 sink 建窗口时定的，进程里改不了 |
 *
 * 所以这里有一条**必须如实告知**的限制：**改尺寸会从头开始播**。
 * 没有 seek 能力（`gst-launch` 不认 `-ss` 这种参数，`filesrc` 也没有偏移属性），
 * 想要「改尺寸不丢进度」只能上真正的原生模块 —— 那条路在本机不通（见 README §21）。
 *
 * ## 为什么 `$!` 必须是 gst-launch 本身
 *
 * 暂停靠给 pid 发信号，所以 pid 绝不能是 `sh`/`timeout`/`nohup` 这层壳：
 *   - 不用 `sh -c`（直接给 gst-launch 传参数，路径用单引号转义）；
 *   - **不套 `timeout`**（coreutils/busybox 的 timeout 都是 fork 一个新进程，
 *     `$!` 会变成 timeout 的 pid，SIGSTOP 停的是壳而不是解码进程）。
 * 残留进程靠「进页面/退出页面时 pkill」兜，而不是靠 timeout。
 *
 * ## 尺寸怎么定（不猜，问 sink）
 *
 * `waylandsink` 改过属性名：1.14 上是 `window-width/window-height`，
 * 新版本换成 `render-rectangle`。这里在第一次播放前跑一次
 * `gst-inspect-1.0 waylandsink`，**按它真正有的属性**拼参数；两个都没有就不传，
 * 让 sink 自己决定（至少能放）。
 */
import { createEmitter } from '../utils/emitter.js'
import { getProbeShell, execViaShell } from './probe.js'

const emitter = createEmitter()

/** 播放日志（起不来时看它） */
export const GST_LOG = '/tmp/mlp-video-gst.log'

/** 画面尺寸预设。宽高按**逻辑横屏 800×254** 给，sink 会自己缩放到这个窗口 */
export const SIZES = [
  { value: 'full', label: '铺满', width: 800, height: 254 },
  { value: 'bar', label: '留控制条', width: 800, height: 196 },
  { value: 'small', label: '小窗', width: 400, height: 127 }
]

const state = {
  /** gst-launch 的 pid（0 = 没在跑） */
  pid: 0,
  /** 正在播的文件 */
  path: '',
  playing: false,
  /** 被 SIGSTOP 冻住了 */
  paused: false,
  /** 真正成功的那条管道（vendor / vendor-audio / playbin） */
  variant: '',
  size: 'full',
  /** 起播时刻（毫秒），暂停时把已播时长「冻结」下来 */
  startedAt: 0,
  elapsedMs: 0,
  /** sink 支持的几何属性：'render-rectangle' | 'window-size' | '' */
  geometry: '',
  /** 最后一次失败的输出（页面直接显示） */
  log: ''
}

/* ------------------------------------------------------------------ */
/* 拼命令（纯函数，测试直接调）                                          */
/* ------------------------------------------------------------------ */

/** POSIX 单引号转义（路径里有中文/空格/引号都不会散架） */
export function shellQuote(text) {
  return "'" + String(text == null ? '' : text).replace(/'/g, "'\\''") + "'"
}

/** 路径 → `file://` URI（playbin 那条要用） */
export function toFileUri(path) {
  const p = String(path == null ? '' : path)
  if (!p) return ''
  if (p.indexOf('file://') === 0) return p
  return 'file://' + (p.charAt(0) === '/' ? p : '/' + p)
}

/**
 * waylandsink 的几何参数。
 * @param {Object} size `{ width, height }`
 * @param {string} geometry `describeSinkGeometry()` 的结论
 */
export function buildSinkArgs(size, geometry) {
  const w = Math.max(1, Math.round(Number(size && size.width) || 0))
  const h = Math.max(1, Math.round(Number(size && size.height) || 0))
  if (!w || !h) return ''
  if (geometry === 'render-rectangle') return ' render-rectangle="<0,0,' + w + ',' + h + '>"'
  if (geometry === 'window-size') return ' window-width=' + w + ' window-height=' + h
  return ''
}

/**
 * 拼 gst-launch 的参数（不含 `nohup … &` 那层壳，方便测试与阅读）。
 *
 * 三条候选按「最贴近厂商示例 → 通用」排：
 *   vendor       厂商示例原样（纯视频，最可能出画面）
 *   vendor-audio 同一套再加一条音频分支（有音轨的文件才能听到声音）
 *   playbin      万能兜底（autoplug，尺寸控制会失效）
 *
 * @param {string} path 视频文件路径
 * @param {Object} options `{ variant, size, geometry }`
 * @returns {string}
 */
export function buildPipelineArgs(path, options) {
  const opt = options || {}
  const variant = opt.variant || 'vendor'
  const file = shellQuote(path)
  const sinkArgs = buildSinkArgs(opt.size, opt.geometry)
  const device = String(opt.audioDevice || '')
  const pcm = device ? 'alsasink device=' + shellQuote(device) : 'autoaudiosink'

  if (variant === 'playbin') {
    /* playbin 自己找解码器；waylandsink 当视频 sink（几何参数在这里通常不认，
       所以只在明确支持时才带） */
    const audio = device ? ' audio-sink=' + shellQuote('alsasink device="' +
      device.replace(/["\\]/g, '\\$&') + '"') : ''
    return 'playbin uri=' + shellQuote(toFileUri(path)) + audio +
      (sinkArgs ? ' video-sink="videoconvert ! waylandsink"' : '')
  }

  const head = 'filesrc location=' + file + ' ! qtdemux name=d ' +
    'd. ! queue ! h264parse ! mppvideodec ! videoconvert ! waylandsink' + sinkArgs

  if (variant === 'vendor-audio') {
    return head + ' d. ! queue ! decodebin ! audioconvert ! audioresample ! ' + pcm
  }
  return head
}

/**
 * 完整的启动命令：后台跑 + 把 pid 打回来 + 日志落盘。
 *
 * **`$!` 必须是 gst-launch 本身**（理由见文件头）：所以没有 `sh -c`、没有 `timeout`。
 */
export function buildLaunchCommand(path, options) {
  const opt = options || {}
  const args = buildPipelineArgs(path, opt)
  const logQ = shellQuote(opt.log || GST_LOG)
  const playQ = opt.player ? shellQuote(opt.player) : ''
  const player = opt.player || 'gst-launch-1.0'
  void playQ
  return [
    'if ! command -v ' + player + ' >/dev/null 2>&1; then echo "no-player"; exit 0; fi',
    'nohup ' + player + ' -q ' + args + ' >' + logQ + ' 2>&1 &',
    'echo "pid=$!"'
  ].join('\n')
}

/** 暂停 / 继续 / 停止 / 存活检查 / 看日志 —— 都是按 pid 的纯命令 */
export function buildSignalCommand(pid, action) {
  const p = Math.round(Number(pid) || 0)
  if (p <= 0) return 'echo "no-pid"'
  if (action === 'pause') return 'kill -STOP ' + p + ' 2>/dev/null; echo "stopped"'
  if (action === 'resume') return 'kill -CONT ' + p + ' 2>/dev/null; echo "continued"'
  if (action === 'alive') return 'kill -0 ' + p + ' 2>/dev/null && echo "alive" || echo "dead"'
  if (action === 'stop') {
    return 'kill -TERM ' + p + ' 2>/dev/null; sleep 0.3; kill -KILL ' + p +
      ' 2>/dev/null; echo "killed"'
  }
  return 'echo "unknown-action"'
}

/**
 * 清掉所有可能残留的视频进程。
 *
 * 只杀「带我们这条管道特征」的进程，不动系统里别的东西：
 * `filesrc location=` 是视频播放独有的（音频链路走的是 ffmpeg | aplay）。
 */
export function buildCleanupCommand() {
  return [
    'pkill -f "gst-launch-1.0 .*filesrc location=" 2>/dev/null',
    'pkill -f "gst-launch-1.0 .*playbin uri=file" 2>/dev/null',
    'pkill -f "gst-play-1.0" 2>/dev/null',
    'echo cleaned'
  ].join('; ')
}

/**
 * 从 `gst-inspect-1.0 waylandsink` 的输出里判断它支持哪种几何属性。
 * 两个都没有就返回空串（那就不传，交给 sink 自己决定）。
 */
export function describeSinkGeometry(inspectText) {
  const text = String(inspectText == null ? '' : inspectText)
  if (!text) return ''
  if (/render-rectangle/i.test(text)) return 'render-rectangle'
  if (/window-width/i.test(text) || /window-height/i.test(text)) return 'window-size'
  return ''
}

/** 从启动命令的回显里取 pid（`pid=1234`）；拿不到返回 0 */
export function parsePid(text) {
  const m = /pid=(\d+)/.exec(String(text == null ? '' : text))
  return m ? Number(m[1]) : 0
}

/* ------------------------------------------------------------------ */
/* 运行状态                                                            */
/* ------------------------------------------------------------------ */

function snapshot() {
  return {
    pid: state.pid,
    path: state.path,
    playing: state.playing,
    paused: state.paused,
    variant: state.variant,
    size: state.size,
    elapsedMs: elapsed(),
    geometry: state.geometry,
    log: state.log
  }
}

function notify() {
  emitter.emit('change', snapshot())
}

/** 已播放时长（毫秒）；暂停时停在冻结点上 */
function elapsed() {
  if (!state.startedAt) return state.elapsedMs
  if (state.paused) return state.elapsedMs
  return state.elapsedMs + (Date.now() - state.startedAt)
}

async function run(command) {
  const shell = await getProbeShell()
  if (!shell) return null
  return execViaShell(shell, command)
}

/** 一次性探测 sink 支持哪种几何属性（结果缓存在内存里） */
async function ensureGeometry() {
  if (state.geometry) return state.geometry
  const out = await run('gst-inspect-1.0 waylandsink 2>&1 | head -80')
  state.geometry = describeSinkGeometry(out)
  return state.geometry
}

/** 这条管道能不能活下来（1.2 秒后进程还在 = 起播成功） */
async function survives(pid) {
  await new Promise((resolve) => setTimeout(resolve, 1200))
  const out = await run(buildSignalCommand(pid, 'alive'))
  return String(out || '').indexOf('alive') >= 0
}

async function killPid(pid) {
  if (!pid) return
  await run(buildSignalCommand(pid, 'stop'))
}

/* ------------------------------------------------------------------ */
/* 对外接口                                                            */
/* ------------------------------------------------------------------ */

export const gstPlayer = {
  on(name, fn) { return emitter.on(name, fn) },
  off(name, fn) { emitter.off(name, fn) },
  snapshot() { return Object.assign(snapshot(), { elapsedMs: elapsed() }) },

  /** 换尺寸预设（下次起播生效；播放中换会重新拉起，所以调用方要先问用户） */
  setSize(value) {
    state.size = value || 'full'
    return state.size
  },

  /**
   * 起播。
   *
   * 依次试 `vendor` → `vendor-audio` → `playbin`，谁活下来用谁 ——
   * 不同固件的元件名/音轨情况差别很大，靠**进程活没活**来判，比猜元件可靠。
   */
  async play(path, options) {
    const opt = options || {}
    if (!path) return { ok: false, error: '没有视频路径' }
    await this.stop()
    if (opt.size) state.size = opt.size
    const geometry = await ensureGeometry()
    const size = SIZES.filter((s) => s.value === state.size)[0] || SIZES[0]

    const variants = opt.variant ? [opt.variant] : ['vendor-audio', 'playbin', 'vendor']
    const routes = opt.audioDevice ? [String(opt.audioDevice), ''] : ['']
    let lastLog = ''
    for (let i = 0; i < routes.length * variants.length; i++) {
      const variant = variants[i % variants.length]
      const audioDevice = routes[Math.floor(i / variants.length)]
      if (audioDevice && variant === 'vendor') continue
      const command = buildLaunchCommand(path, {
        variant: variant,
        size: size,
        geometry: geometry,
        audioDevice
      })
      const out = await run(command)
      if (out === null) return { ok: false, error: 'FileShell.exec 不可用' }
      const pid = parsePid(out)
      if (!pid) { lastLog = String(out || '').slice(0, 200); continue }
      if (!(await survives(pid))) {
        await killPid(pid)
        lastLog = (await run('tail -6 ' + shellQuote(GST_LOG))) || ''
        continue
      }
      state.pid = pid
      state.path = path
      state.variant = variant
      state.playing = true
      state.paused = false
      state.startedAt = Date.now()
      state.elapsedMs = 0
      state.log = ''
      notify()
      return { ok: true, pid: pid, variant: variant, geometry: geometry }
    }

    state.log = String(lastLog || '').trim().slice(0, 400)
    state.playing = false
    state.pid = 0
    notify()
    return { ok: false, error: '三种管道都没起来', log: state.log }
  },

  /** 暂停（SIGSTOP）：画面和声音一起冻住，不会重头 */
  async pause() {
    if (!state.pid || !state.playing || state.paused) return false
    const out = await run(buildSignalCommand(state.pid, 'pause'))
    if (String(out || '').indexOf('stopped') < 0) return false
    state.elapsedMs = elapsed()
    state.paused = true
    state.playing = true
    state.startedAt = 0
    notify()
    return true
  },

  /** 继续（SIGCONT）：从冻结点接着走 */
  async resume() {
    if (!state.pid || !state.paused) return false
    const out = await run(buildSignalCommand(state.pid, 'resume'))
    if (String(out || '').indexOf('continued') < 0) return false
    state.paused = false
    state.startedAt = Date.now()
    notify()
    return true
  },

  /** 停掉当前播放 */
  async stop() {
    const pid = state.pid
    state.pid = 0
    state.playing = false
    state.paused = false
    state.startedAt = 0
    state.elapsedMs = 0
    if (pid) await killPid(pid)
    notify()
    return true
  },

  /** 把可能残留的播放进程清干净（进/出页面各一次） */
  async cleanup() {
    await run(buildCleanupCommand())
    state.pid = 0
    state.playing = false
    state.paused = false
    return true
  },

  /** 清日志（下次失败时只显示这次的输出） */
  async clearLog() {
    await run('rm -f ' + shellQuote(GST_LOG))
  }
}

export default gstPlayer

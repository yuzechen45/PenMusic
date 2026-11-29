/**
 * 平台能力适配层。
 *
 * 词典笔运行时（WalOS / HaaS UI）内置了若干系统模块，任何 miniapp 都能直接 import，
 * **不需要自己交叉编译 .so**：
 *
 *   import fs from 'fs'          —— 文件系统：readdir / readFile / writeFile / mkdir / exists
 *   import global from 'global'  —— 系统能力：new Global().startTextEdit(...) / execShell(cmd)
 *   import http from 'http'      —— HTTP 客户端（本应用暂未用到）
 *
 * 播放能力由框架对象提供：$falcon.soundPlayer
 *   play(source) / pause() / resume() / stop() / seek(秒) / getPosition() / getDuration()
 *
 * 本模块统一封装上述能力，并做「存在性探测 + 优雅降级」：
 * 动态 import 失败只会降级，不会让页面加载失败。
 */

/* ------------------------------------------------------------------ */
/* 模块加载                                                            */
/* ------------------------------------------------------------------ */

async function loadNamespace(name) {
  try {
    const ns = await import(/* @vite-ignore */ name)
    return ns || null
  } catch (err) {
    console.log('[platform] module "' + name + '" unavailable:', err && err.message)
    return null
  }
}

/** 取模块的 default 导出（Node 风格模块，如 fs）。 */
async function loadDefault(name) {
  const ns = await loadNamespace(name)
  if (!ns) return null
  return ns.default || ns
}

/** 从命名空间里取具名导出，或 default 上的同名成员（如 global.Global）。 */
function pickExport(ns, name) {
  if (!ns) return null
  if (ns[name]) return ns[name]
  if (ns.default && ns.default[name]) return ns.default[name]
  return null
}

async function safeCall(fn, args) {
  if (typeof fn !== 'function') return undefined
  try {
    return await fn.apply(null, args || [])
  } catch (err) {
    console.log('[platform] call failed:', err && err.message)
    return undefined
  }
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

/** 本地绝对路径 -> 可被 <image> 使用的 file:// URL。 */
export function toLocalUrl(path) {
  const p = String(path || '')
  if (!p) return ''
  if (p.indexOf('://') >= 0 || p.indexOf('data:') === 0) return p
  if (p.charAt(0) === '/') return 'file://' + p
  return p
}

function joinPath(dir, name) {
  const d = String(dir || '').replace(/\/+$/, '')
  const n = String(name || '').replace(/^\/+/, '')
  return d ? d + '/' + n : '/' + n
}

function dirOf(path) {
  const p = String(path || '')
  const i = p.lastIndexOf('/')
  return i > 0 ? p.slice(0, i) : '/'
}

/* ------------------------------------------------------------------ */
/* 文件系统（fs 系统模块）                                              */
/* ------------------------------------------------------------------ */

function createFs(fs) {
  if (!fs || typeof fs.readdir !== 'function') return null

  const api = {
    available: true,
    raw: fs,
    /** 是否具备 stat（不同固件版本可能没有，缺失时时间/体积排序会降级） */
    hasStat: typeof fs.stat === 'function',
    hasMkdir: typeof fs.mkdir === 'function',
    hasExists: typeof fs.exists === 'function'
  }

  /**
   * 列目录，统一返回 [{ name, path, dir, size, mtime }]。
   * Node 风格 Dirent 只有 name / isDirectory()，size 与 mtime 依赖可选的 stat。
   */
  api.list = async function list(path) {
    let raw
    try {
      raw = await fs.readdir(path, { withFileTypes: true })
    } catch (err) {
      console.log('[platform] readdir failed for ' + path + ':', err && err.message)
      return []
    }
    if (!Array.isArray(raw)) return []

    const out = []
    for (let i = 0; i < raw.length; i++) {
      const e = raw[i]
      if (!e) continue
      // Dirent 形态：{ name, isDirectory() }；同时兼容纯字符串数组形态
      const name = typeof e === 'string' ? e : e.name
      if (!name) continue
      const isDir = typeof e === 'string'
        ? false
        : (typeof e.isDirectory === 'function' ? !!e.isDirectory() : !!e.dir)

      const item = {
        name: name,
        path: joinPath(path, name),
        dir: isDir,
        size: 0,
        mtime: 0
      }

      if (!isDir && api.hasStat) {
        const st = await safeCall(fs.stat.bind(fs), [item.path])
        if (st) {
          item.size = Number(st.size) || 0
          const t = Number(st.mtimeMs || st.mtime || 0)
          item.mtime = t > 0 && t < 1e11 ? t * 1000 : t
        }
      }
      out.push(item)
    }
    return out
  }

  /** 递归列目录（只把文件放进结果）。depth 限制层数，避免大目录卡死。 */
  api.listRecursive = async function listRecursive(path, depth, out) {
    const result = out || []
    if (depth < 0) return result
    const entries = await api.list(path)
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]
      if (e.dir) {
        if (depth > 0) await api.listRecursive(e.path, depth - 1, result)
      } else {
        result.push(e)
      }
    }
    return result
  }

  api.exists = async function exists(path) {
    if (api.hasExists) {
      const r = await safeCall(fs.exists.bind(fs), [path])
      if (r !== undefined) return r === true || r === 1 || r === '1'
    }
    if (api.hasStat) {
      const st = await safeCall(fs.stat.bind(fs), [path])
      if (st) return true
    }
    try {
      const content = await fs.readFile(path)
      return content !== undefined && content !== null
    } catch (err) {
      return false
    }
  }

  api.readText = async function readText(path) {
    try {
      const r = await fs.readFile(path)
      if (typeof r === 'string') return r
      if (r && typeof r.data === 'string') return r.data
      if (r && typeof r.content === 'string') return r.content
      return null
    } catch (err) {
      console.log('[platform] readFile failed for ' + path + ':', err && err.message)
      return null
    }
  }

  api.writeText = async function writeText(path, content) {
    if (typeof fs.writeFile !== 'function') return false
    try {
      await fs.writeFile(path, content)
      return true
    } catch (err) {
      console.log('[platform] writeFile failed for ' + path + ':', err && err.message)
      return false
    }
  }

  api.mkdirs = async function mkdirs(path) {
    if (!api.hasMkdir) return false
    try {
      await fs.mkdir(path)
      return true
    } catch (err) {
      return false
    }
  }

  api.removeFile = async function removeFile(path) {
    if (typeof fs.unlink !== 'function') return false
    try {
      await fs.unlink(path)
      return true
    } catch (err) {
      return false
    }
  }

  return api
}

/* ------------------------------------------------------------------ */
/* 自研私有 jsapi（libjsapi_*.so -> 模块名 custom 的 FileShell 导出）    */
/* ------------------------------------------------------------------ */

/**
 * 把 FileShell（C++）暴露的接口包装成与 createFs 一致的文件接口。
 *
 * 之所以需要它：部分固件（如 X3s）既没有系统模块 `fs`，也没有可用的 shell，
 * 纯 JS 拿不到本地文件列表。此时由本应用自带的 libjsapi_*.so 提供能力。
 */
function createCustomShell(shell) {
  if (!shell || typeof shell.listDirectory !== 'function') return null

  const api = {
    available: true,
    source: 'custom.FileShell',
    raw: shell,
    readOnly: false,
    hasStat: true,
    hasMkdir: typeof shell.makeDirs === 'function',
    hasExists: typeof shell.fileExists === 'function'
  }

  /** C++ 侧返回的字段已经是 name / path / dir / size / mtime，这里只做类型归一。 */
  function normalize(raw) {
    const list = Array.isArray(raw) ? raw : []
    const out = []
    for (let i = 0; i < list.length; i++) {
      const e = list[i]
      if (!e || !e.name) continue
      out.push({
        name: String(e.name),
        path: String(e.path || ''),
        dir: e.dir === true || e.isDirectory === true,
        size: Number(e.size) || 0,
        mtime: Number(e.mtime) || 0
      })
    }
    return out
  }

  api.list = async function list(path) {
    try {
      return normalize(await shell.listDirectory(String(path)))
    } catch (err) {
      console.log('[platform] FileShell.listDirectory failed:', err && err.message)
      return []
    }
  }

  api.listRecursive = async function listRecursive(path, depth) {
    const d = Number(depth) > 0 ? Math.floor(Number(depth)) : 4
    try {
      // 深度以字符串传入，规避不同固件 Bson 数值类型差异
      return normalize(await shell.listFilesRecursive(String(path), String(d)))
    } catch (err) {
      console.log('[platform] FileShell.listFilesRecursive failed:', err && err.message)
      return []
    }
  }

  api.exists = async function exists(path) {
    try {
      return !!(await shell.fileExists(String(path)))
    } catch (err) {
      return false
    }
  }

  api.readText = async function readText(path) {
    try {
      const text = await shell.readFile(String(path))
      return typeof text === 'string' ? text : null
    } catch (err) {
      console.log('[platform] FileShell.readFile failed:', err && err.message)
      return null
    }
  }

  api.writeText = async function writeText(path, content) {
    if (typeof shell.writeFile !== 'function') return false
    try {
      return !!(await shell.writeFile(String(path), String(content)))
    } catch (err) {
      return false
    }
  }

  api.mkdirs = async function mkdirs(path) {
    if (typeof shell.makeDirs !== 'function') return false
    try {
      return !!(await shell.makeDirs(String(path)))
    } catch (err) {
      return false
    }
  }

  api.removeFile = async function removeFile(path) {
    if (typeof shell.removeFile !== 'function') return false
    try {
      return !!(await shell.removeFile(String(path)))
    } catch (err) {
      return false
    }
  }

  /** 执行 shell 命令（自研模块内置 popen，这台固件没有 global.execShell）。 */
  api.exec = async function exec(command) {
    if (typeof shell.exec !== 'function') return ''
    try {
      const result = await shell.exec(String(command))
      return typeof result === 'string' ? result : String(result == null ? '' : result)
    } catch (err) {
      console.log('[platform] FileShell.exec failed:', err && err.message)
      return ''
    }
  }

  return api
}

/* ------------------------------------------------------------------ */
/* Shell（借道 global.execShell，仅用于少数需要执行命令的场景）           */
/* ------------------------------------------------------------------ */

function createShell(globalInstance) {
  if (!globalInstance || typeof globalInstance.execShell !== 'function') return null
  return {
    available: true,
    raw: globalInstance,
    exec: async function exec(cmd) {
      try {
        return await globalInstance.execShell(cmd)
      } catch (err) {
        console.log('[platform] execShell failed:', err && err.message)
        return null
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 文件访问兜底：用 global.execShell 实现（fs 模块不存在时）             */
/* ------------------------------------------------------------------ */

/** 单引号包裹并转义，避免文件名里的特殊字符破坏命令。 */
function escapeShellArg(value) {
  return "'" + String(value == null ? '' : value).replace(/'/g, "'\\''") + "'"
}

function normalizeShellOutput(result) {
  if (result === null || result === undefined) return ''
  if (typeof result === 'string') return result
  if (typeof result === 'object') {
    if (typeof result.stdout === 'string') return result.stdout
    if (typeof result.data === 'string') return result.data
    if (typeof result.output === 'string') return result.output
  }
  return String(result)
}

/** 执行 shell 命令并统一拿到文本输出（同步返回值 / Promise 都能吃）。 */
function runShell(globalInstance, command) {
  return new Promise((resolve) => {
    try {
      const result = globalInstance.execShell(command)
      if (result && typeof result.then === 'function') {
        result.then(
          (r) => resolve(normalizeShellOutput(r)),
          (err) => {
            console.log('[platform] execShell rejected:', err && err.message)
            resolve('')
          }
        )
      } else {
        resolve(normalizeShellOutput(result))
      }
    } catch (err) {
      console.log('[platform] execShell error:', err && err.message)
      resolve('')
    }
  })
}

function splitLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * 借道 shell 的文件访问实现，接口与 createFs 保持一致（只读）。
 * 用 `ls -1Ap`（目录带 / 后缀）和 `find -maxdepth -type f`，
 * 一次命令拿到整棵目录树，避免逐文件往返。
 */
function createShellFs(globalInstance) {
  if (!globalInstance || typeof globalInstance.execShell !== 'function') return null

  const MAX_ENTRIES = 3000

  const api = {
    available: true,
    source: 'shell',
    readOnly: true,
    hasStat: false,
    hasMkdir: false,
    hasExists: true
  }

  api.list = async function list(path) {
    const output = await runShell(globalInstance, 'ls -1Ap ' + escapeShellArg(path) + ' 2>/dev/null')
    const lines = splitLines(output)
    const entries = []
    for (let i = 0; i < lines.length && entries.length < MAX_ENTRIES; i++) {
      const raw = lines[i]
      if (!raw || raw === './' || raw === '../') continue
      const isDir = raw.charAt(raw.length - 1) === '/'
      const name = isDir ? raw.slice(0, -1) : raw
      if (!name) continue
      entries.push({ name: name, path: joinPath(path, name), dir: isDir, size: 0, mtime: 0 })
    }
    return entries
  }

  api.listRecursive = async function listRecursive(path, depth) {
    const d = Number(depth) > 0 ? Math.floor(Number(depth)) : 1
    const command = 'find ' + escapeShellArg(path) + ' -maxdepth ' + d + ' -type f 2>/dev/null'
    const lines = splitLines(await runShell(globalInstance, command))
    const out = []
    for (let i = 0; i < lines.length && out.length < MAX_ENTRIES; i++) {
      const full = lines[i]
      if (!full) continue
      const idx = full.lastIndexOf('/')
      const name = idx >= 0 ? full.slice(idx + 1) : full
      if (!name) continue
      out.push({ name: name, path: full, dir: false, size: 0, mtime: 0 })
    }
    return out
  }

  api.exists = async function exists(path) {
    const r = await runShell(globalInstance, 'test -e ' + escapeShellArg(path) + ' && echo 1')
    return r.indexOf('1') >= 0
  }

  api.readText = async function readText(path) {
    const r = await runShell(globalInstance, 'cat ' + escapeShellArg(path) + ' 2>/dev/null')
    return r || null
  }

  // 只读兜底：写入类操作不支持，本应用也不需要（设置走 jsapi.storage）
  api.writeText = async function writeText() { return false }
  api.mkdirs = async function mkdirs() { return false }
  api.removeFile = async function removeFile() { return false }

  return api
}

/* ------------------------------------------------------------------ */
/* 自研私有 jsapi：AudioBridge（ffmpeg | aplay 管道）                    */
/* ------------------------------------------------------------------ */

/**
 * 把 C++ 侧 AudioBridge 包装成与 createAudio 一致的接口。
 *
 * 这台固件的 JS 侧没有任何音频接口，播放完全由自带 .so 负责：
 * 内部启动 `ffmpeg -ss ... -i <file> -af atempo=<rate> -f wav - | aplay -q -`，
 * 暂停 / 拖动 / 变速都是「记录位置 -> 重启进程」。
 */
function createCustomAudio(bridge) {
  if (!bridge || typeof bridge.play !== 'function') return null

  return {
    available: true,
    engine: 'custom.AudioBridge',
    raw: bridge,
    seekSupported: typeof bridge.seek === 'function',
    rateSupported: typeof bridge.setRate === 'function',
    timeUnit: 's',

    async play(source, rate) {
      try {
        const r = await bridge.play(String(source), '0', String(rate || 1))
        return r !== false
      } catch (err) {
        console.log('[platform] AudioBridge.play failed:', err && err.message)
        return false
      }
    },

    async pause() {
      try {
        const result = await bridge.pause()
        if (result === false) return false
        const state = await bridge.getState()
        return !!state && state.playing === false
      } catch (err) {
        console.log('[platform] AudioBridge.pause failed:', err && err.message)
        return false
      }
    },

    async resume() {
      try {
        if (await bridge.resume() === false) return false
        // 老版 .so 的 resume() 总返回 true；只有引擎回读才证明真的恢复了。
        const state = await bridge.getState()
        return !!state && state.playing === true
      } catch (err) {
        console.log('[platform] AudioBridge.resume failed:', err && err.message)
        return false
      }
    },

    async stop() {
      try { await bridge.stop() } catch (err) { /* 忽略 */ }
    },

    async seek(seconds) {
      if (typeof bridge.seek !== 'function') return false
      try {
        return !!(await bridge.seek(String(Math.max(0, Number(seconds) || 0))))
      } catch (err) {
        return false
      }
    },

    async setRate(rate) {
      if (typeof bridge.setRate !== 'function') return false
      try {
        return !!(await bridge.setRate(String(Number(rate) || 1)))
      } catch (err) {
        return false
      }
    },

    /**
     * 指定 ALSA 输出设备（`bluealsa` 之类）；传空串 = 自动。
     * 蓝牙连上后固件会关掉板载扬声器通路，必须显式把音频送到蓝牙 PCM，
     * 否则表现为「连了蓝牙之后一点声音都没有」。
     * 返回实际生效的设备名（空串 = 系统默认设备）。
     */
    async setOutputDevice(device) {
      if (typeof bridge.setOutputDevice !== 'function') return null
      try {
        const result = await bridge.setOutputDevice(String(device == null ? '' : device))
        return typeof result === 'string' ? result : ''
      } catch (err) {
        console.log('[platform] AudioBridge.setOutputDevice failed:', err && err.message)
        return null
      }
    },

    async position() {
      try {
        const state = await bridge.getState()
        return Number(state && state.position) || 0
      } catch (err) {
        return 0
      }
    },

    async duration() {
      try {
        const state = await bridge.getState()
        return Number(state && state.duration) || 0
      } catch (err) {
        return 0
      }
    },

    /** 自然播完的判定：位置到结尾，或子进程已退出且不在暂停态。 */
    async isEnded() {
      try {
        const state = await bridge.getState()
        if (!state || !state.path) return false
        const duration = Number(state.duration) || 0
        const position = Number(state.position) || 0
        if (duration > 0 && position >= duration - 0.3) return true
        return state.playing !== true && state.paused !== true
      } catch (err) {
        return false
      }
    },

    /**
     * 上一次子进程退出的原因（引擎回读）：
     *   ''        还没退过 / 刚开始新的一次播放
     *   'eos'     正常播到结尾
     *   'aborted' 半路退出（蓝牙断开、设备被占用等）——
     *             引擎此时已停在本首当前位置并置为暂停态，不会再「假装播完」。
     */
    async endReason() {
      try {
        const state = await bridge.getState()
        return (state && state.endReason) || ''
      } catch (err) {
        return ''
      }
    },

    /** 当前实际生效的输出设备（空串 = 系统默认）。用来判断中断前是不是在走蓝牙。 */
    async outputDevice() {
      try {
        const state = await bridge.getState()
        return (state && state.output) || ''
      } catch (err) {
        return ''
      }
    },

    /**
     * **中断发生的那一刻**在用的输出设备（空串 = 当时走系统默认）。
     *
     * 和 outputDevice() 的区别很关键：引擎判定「半路中断」时会把当前设备
     * 缓存清空（那条通路已经不可信），所以事后再读 outputDevice() 只会得到空串。
     * 这一个读的是引擎在中断瞬间抄下来的快照，一直保留到下一次播放。
     */
    async endOutput() {
      try {
        const state = await bridge.getState()
        return (state && state.endOutput) || ''
      } catch (err) {
        return ''
      }
    },

    /**
     * 中断时那条通路是不是蓝牙（引擎侧直接判定的布尔值，不靠字符串猜）。
     *
     * 返回值有三种：
     *   true / false —— 引擎给的确切答案；
     *   null         —— **字段根本不存在**，说明机器上跑的还是旧版 .so
     *                   （ng 的那一版没有这个快照）。调用方据此走兼容分支，
     *                   界面也用它来提示「引擎没换」。
     * Bson 的布尔值理论上就是 JS boolean，但这里顺手把 0/1 和 "true"/"false"
     * 也认了 —— 认错的代价是一条永远不生效的「蓝牙断开暂停」，不值当。
     */
    async endWasBluetooth() {
      try {
        const state = await bridge.getState()
        const value = state ? state.endWasBluetooth : undefined
        if (value === true || value === false) return value
        if (value === 1 || value === 0) return value === 1
        if (value === 'true' || value === 'false') return value === 'true'
        return null
      } catch (err) {
        return null
      }
    },

    async calibrate() { return 's' }
  }
}

/* ------------------------------------------------------------------ */
/* 音频                                                                */
/* ------------------------------------------------------------------ */

/**
 * 收集所有可能的音频能力候选。
 *
 * 不同固件差别很大，这里把所有已知的落点都扫一遍：
 *   $falcon.soundPlayer                    —— 词典笔框架
 *   $falcon.jsapi.media / audio / player…  —— HaaS UI 文档里的多媒体模块
 *   系统模块 audio / media / player / …     —— 运行时注册的模块
 */
function collectAudioCandidates() {
  const found = []
  const seen = []
  const absent = []

  function add(name, target) {
    if (!target || typeof target !== 'object') {
      absent.push(name + ' → 不存在')
      return
    }
    for (let i = 0; i < seen.length; i++) {
      if (seen[i] === target) return
    }
    seen.push(target)
    found.push({ name: name, target: target })
  }

  try {
    add('$falcon.soundPlayer', $falcon && $falcon.soundPlayer)
  } catch (err) {
    absent.push('$falcon.soundPlayer → 读取异常')
  }

  const JSAPI_NAMES = ['media', 'audio', 'player', 'sound', 'mediaPlayer', 'audioPlayer', 'multimedia']
  try {
    const jsapi = $falcon && $falcon.jsapi
    if (jsapi && typeof jsapi === 'object') {
      for (let i = 0; i < JSAPI_NAMES.length; i++) {
        add('$falcon.jsapi.' + JSAPI_NAMES[i], jsapi[JSAPI_NAMES[i]])
      }
    } else {
      absent.push('$falcon.jsapi → 不存在')
    }
  } catch (err) {
    absent.push('$falcon.jsapi → 读取异常')
  }

  return { found: found, absent: absent }
}

/** 运行时模块形式的音频候选名。 */
const AUDIO_MODULE_NAMES = ['audio', 'media', 'player', 'sound', 'AudioBridge', 'avplayer']

/** 该对象是否看起来像个能播放的东西。 */
function looksPlayable(target) {
  if (!target || typeof target !== 'object') return false
  const names = ['play', 'playAudio', 'start', 'open']
  for (let i = 0; i < names.length; i++) {
    if (typeof target[names[i]] === 'function') return true
  }
  return false
}

/**
 * 时间单位在不同实现里可能是秒也可能是毫秒。
 * 默认按秒；若引擎名里带 AudioBridge（PulseBox 风格，返回毫秒）则按毫秒。
 * 播放器会在首次播放时实测位移自动纠正。
 */
function createAudio(target, engineName) {
  if (!target) return null

  const pick = function (names) {
    for (let i = 0; i < names.length; i++) {
      const fn = target[names[i]]
      if (typeof fn === 'function') return fn.bind(target)
    }
    return null
  }

  const playFn = pick(['play', 'playAudio', 'start'])
  const pauseFn = pick(['pause', 'pauseAudio'])
  const resumeFn = pick(['resume', 'resumeAudio'])
  const stopFn = pick(['stop', 'stopAudio'])
  const seekFn = pick(['seek', 'seekAudio', 'setPosition'])
  const posFn = pick(['getPosition', 'getCurrentPosition'])
  const durFn = pick(['getDuration'])
  const rateFn = pick(['setRate', 'setPlaybackRate', 'setSpeed'])

  const api = {
    available: !!playFn,
    engine: engineName || 'unknown',
    raw: target,
    seekSupported: !!seekFn,
    rateSupported: !!rateFn,
    timeUnit: 's',

    async play(source) {
      if (!playFn) return false
      // 不同实现的入参形态不一样：字符串路径 / {url} / {url, loop}
      const argSets = [
        [source],
        [{ url: source, path: source, src: source }],
        [{ url: source, loop: false }]
      ]
      for (let i = 0; i < argSets.length; i++) {
        try {
          const r = await playFn.apply(null, argSets[i])
          if (r === false) continue
          return true
        } catch (err) {
          // 换下一种入参形态
        }
      }
      console.log('[platform] play failed for all argument shapes: ' + source)
      return false
    },

    async pause() {
      if (!pauseFn) return false
      try { return await pauseFn() !== false } catch (err) { return false }
    },
    async resume() {
      if (!resumeFn) return false
      try { return await resumeFn() !== false } catch (err) { return false }
    },
    async stop() { await safeCall(stopFn, []) },

    /** 单位：秒 */
    async seek(seconds) {
      if (!seekFn) return false
      const r = await safeCall(seekFn, [Math.max(0, Number(seconds) || 0)])
      return r !== false
    },

    /** 单位：秒 */
    async position() {
      const n = Number(await safeCall(posFn, []))
      return isFinite(n) && n > 0 ? n : 0
    },

    /** 单位：秒 */
    async duration() {
      const n = Number(await safeCall(durFn, []))
      return isFinite(n) && n > 0 ? n : 0
    },

    async setRate(rate) {
      if (!rateFn) return false
      try {
        const r = await rateFn(Number(rate) || 1)
        return r !== false
      } catch (err) {
        return false
      }
    },

    /** soundPlayer 未暴露播放结束回调，用 position >= duration - 1 判定。 */
    async isEnded() {
      const duration = await api.duration()
      if (duration <= 0) return false
      const position = await api.position()
      return position >= duration - 1
    },

    async calibrate() { return 's' }
  }

  return api
}

/* ------------------------------------------------------------------ */
/* 探测入口                                                            */
/* ------------------------------------------------------------------ */

let probed = null
let probing = null

/** 文件模块的候选名字：不同固件可能叫 fs / file / fileSystem / io。 */
const FILE_MODULE_NAMES = ['fs', 'file', 'fileSystem', 'io']

function objectKeys(target, limit) {
  try {
    if (!target || typeof target !== 'object') return []
    const keys = Object.keys(target)
    return typeof limit === 'number' ? keys.slice(0, limit) : keys
  } catch (err) {
    return []
  }
}

async function doProbe() {
  // 0) 优先使用本应用自带的私有 jsapi（随 .amr 发布，最可靠）
  let fileApi = null
  let fileSource = 'none'
  const fileModuleProbe = {}

  const customNs = await loadNamespace('custom')
  const customShell = pickExport(customNs, 'FileShell')
  fileModuleProbe['custom.FileShell'] = customShell ? '可用' : '无此模块'
  if (customShell) {
    const api = createCustomShell(customShell)
    if (api) {
      fileApi = api
      fileSource = 'custom.FileShell'
    }
  }

  // 1) 系统文件模块（不同固件可能叫 fs / file / fileSystem / io）
  for (let i = 0; i < FILE_MODULE_NAMES.length; i++) {
    const name = FILE_MODULE_NAMES[i]
    const mod = await loadDefault(name)
    if (!mod) {
      fileModuleProbe[name] = '无此模块'
      continue
    }
    if (typeof mod.readdir !== 'function') {
      fileModuleProbe[name] = '有模块无 readdir'
      continue
    }
    fileModuleProbe[name] = '可用'
    if (!fileApi) {
      const api = createFs(mod)
      if (api) {
        api.source = name
        fileApi = api
        fileSource = name
      }
    }
  }

  // 2) global 模块：系统输入法与 shell 命令的来源
  const globalNs = await loadNamespace('global')
  const KeyboardCtor = pickExport(globalNs, 'Global')

  let globalInstance = null
  let globalCtorError = ''
  if (KeyboardCtor) {
    try {
      globalInstance = new KeyboardCtor()
    } catch (err) {
      globalCtorError = (err && err.message) || String(err)
    }
  }

  const globalProbe = {
    hasModule: !!globalNs,
    moduleKeys: objectKeys(globalNs, 12),
    hasCtor: !!KeyboardCtor,
    ctorOk: !!globalInstance,
    ctorError: globalCtorError,
    instanceKeys: objectKeys(globalInstance, 60),
    hasStartTextEdit: !!(globalInstance && typeof globalInstance.startTextEdit === 'function'),
    hasExecShell: !!(globalInstance && typeof globalInstance.execShell === 'function'),
    hasTextEditFinished: !!(globalInstance && globalInstance.textEditFinished)
  }

  // 3) 没有文件模块时，用 global.execShell 兜底
  if (!fileApi) {
    const shellFs = createShellFs(globalInstance)
    if (shellFs) {
      fileApi = shellFs
      fileSource = 'shell'
    }
  }

  // 3.5) 音频：先看自带模块，再扫框架侧与运行时模块
  const audioProbe = {}
  let audio = null
  let audioEngine = 'none'

  const customAudio = pickExport(customNs, 'AudioBridge')
  audioProbe['custom.AudioBridge'] = customAudio ? '可用 ✓' : '无此模块'
  if (customAudio) {
    const api = createCustomAudio(customAudio)
    if (api) {
      audio = api
      audioEngine = 'custom.AudioBridge'
    }
  }

  /** 标签 / 内嵌封面读取（同一个 .so 里的 TagReader）。 */
  const tagger = (customAudio && typeof customAudio.readTags === 'function')
    ? {
        readTags: async function (path, coverDir) {
          try {
            return await customAudio.readTags(String(path), String(coverDir || ''))
          } catch (err) {
            console.log('[platform] readTags failed:', err && err.message)
            return null
          }
        }
      }
    : null
  audioProbe['内嵌标签读取'] = tagger ? '可用 ✓' : '不可用'

  const candidates = collectAudioCandidates()
  for (let i = 0; i < candidates.found.length; i++) {
    const candidate = candidates.found[i]
    const playable = looksPlayable(candidate.target)
    audioProbe[candidate.name] = playable ? '可播放 ✓' : '存在但无 play 方法'
    if (!audio && playable) {
      audio = createAudio(candidate.target, candidate.name)
      audioEngine = candidate.name
    }
  }
  // 明确记录「框架侧本来就没有」的候选，避免诊断页看不出是漏探测还是真没有
  if (candidates.found.length === 0) {
    audioProbe['框架侧'] = candidates.absent.join(' ; ')
  }

  if (!audio) {
    for (let i = 0; i < AUDIO_MODULE_NAMES.length; i++) {
      const name = AUDIO_MODULE_NAMES[i]
      const ns = await loadNamespace(name)
      const target = ns ? (ns.default || ns) : null
      if (!target) {
        audioProbe['模块 ' + name] = '无此模块'
        continue
      }
      const playable = looksPlayable(target)
      audioProbe['模块 ' + name] = playable ? '可播放 ✓' : '存在但无 play 方法'
      if (!audio && playable) {
        audio = createAudio(target, '模块 ' + name)
        audioEngine = '模块 ' + name
      }
    }
  }

  // 4) 框架侧有哪些 jsapi 子模块（用于发现未知的文件/媒体接口）
  let falconKeys = []
  let jsapiKeys = []
  let jsapiDetail = {}
  let moduleKeys = []
  let serviceKeys = []
  try {
    falconKeys = objectKeys($falcon, 40)
    const jsapi = $falcon && $falcon.jsapi
    jsapiKeys = objectKeys(jsapi, 30)
    // 每个子模块下有哪些方法，便于发现真正的音频/文件接口
    for (let i = 0; i < jsapiKeys.length; i++) {
      const key = jsapiKeys[i]
      jsapiDetail[key] = objectKeys(jsapi[key], 24)
    }
    // 运行时内部注册表：可能列出所有已注册模块（含未挂到 jsapi 上的）
    moduleKeys = objectKeys($falcon && $falcon.__modules, 60)
    serviceKeys = objectKeys($falcon && $falcon.__serviceMap, 40)
  } catch (err) {
    console.log('[platform] enumerate $falcon failed:', err && err.message)
  }

  console.log('[platform] fileSource=' + fileSource +
    ' audioEngine=' + audioEngine +
    ' global=' + !!globalNs +
    ' startTextEdit=' + globalProbe.hasStartTextEdit +
    ' execShell=' + globalProbe.hasExecShell)
  console.log('[platform] $falcon.jsapi keys = ' + jsapiKeys.join(', '))
  console.log('[platform] file module probe = ' + JSON.stringify(fileModuleProbe))

  return {
    /** 文件访问接口：可能来自系统模块，也可能是 shell 兜底 */
    fs: fileApi,
    fileSource: fileSource,
    fileModuleProbe: fileModuleProbe,
    globalProbe: globalProbe,
    falconKeys: falconKeys,
    jsapiKeys: jsapiKeys,
    jsapiDetail: jsapiDetail,
    moduleKeys: moduleKeys,
    serviceKeys: serviceKeys,
    audioProbe: audioProbe,
    audioEngine: audioEngine,
    tagger: tagger,
    shell: createShell(globalInstance),
    audio: audio,
    KeyboardCtor: KeyboardCtor,
    globalInstance: globalInstance,
    customShell: customShell,
    hasFile: !!fileApi,
    hasFs: FILE_MODULE_NAMES.indexOf(fileSource) >= 0,
    hasAudio: !!(audio && audio.available),
    hasNativeKeyboard: !!KeyboardCtor,
    hasRate: !!(audio && audio.rateSupported),
    hasSeek: !!(audio && audio.seekSupported),
    hasFileMeta: !!(fileApi && fileApi.hasStat)
  }
}

/** 探测平台能力（结果缓存在模块级，只探测一次）。 */
export function getPlatform() {
  if (probed) return Promise.resolve(probed)
  if (!probing) {
    probing = doProbe()
      .catch((err) => {
        console.log('[platform] probe failed:', err)
        return {
          fs: null, fileSource: 'none', fileModuleProbe: {}, globalProbe: {},
          falconKeys: [], jsapiKeys: [], jsapiDetail: {}, audioProbe: {},
          moduleKeys: [], serviceKeys: {}, tagger: null,
          audioEngine: 'none', shell: null, audio: null,
          KeyboardCtor: null, globalInstance: null, customShell: null,
          hasFile: false, hasFs: false, hasAudio: false, hasNativeKeyboard: false,
          hasRate: false, hasSeek: false, hasFileMeta: false
        }
      })
      .then((result) => {
        probed = result
        return result
      })
  }
  return probing
}

/** 已探测完成时同步取结果，否则返回 null。 */
export function getPlatformSync() {
  return probed
}

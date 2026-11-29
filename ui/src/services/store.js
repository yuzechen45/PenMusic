/**
 * 存储适配层。
 *
 * 不同固件版本的 $falcon.jsapi.storage 形态不一致：
 *   A. setItem({ key, value }) / getItem({ key })        —— HaaS UI 文档形态
 *   B. setStorage({ key, data }) / getStorage({ key })   —— 模板 @types 形态
 *   C. setStorage(key, value)                            —— 位置参数形态
 * 这里逐个尝试。
 *
 * **但光靠系统存储不够**（实测踩到的坑）：这台固件上多套调用形态都写不进去，
 * 静默退回进程内内存 —— 表现就是「设置当场生效，关掉应用重开全没了」。
 *
 * 现在两道保险：
 *   1. **写后回读校验**：接口「收下但丢掉」的情况真实存在，写不报错 ≠ 真存住了。
 *   2. **文件兜底**：系统存储不可用时改用文件。而且**不赌单一目录/单一写法**：
 *      候选目录 × 两种写入方式（FileShell.writeFile / exec 重定向）逐个试，
 *      第一个「写完回读一致」的被记住；全失败则记下原因供诊断页显示。
 *
 * 为什么还要 exec 重定向：`exec` 是这条链路上**已被证明可用**的能力
 * （音频播放整条管线就是靠它跑的），而 JS 侧的 writeText 在本次之前从未被调用过。
 */

import { getPlatform } from './platform.js'

const memory = Object.create(null)

let storageApi
let storageResolved = false
/** 最近一次实际生效的存储后端：'storage' | 'file' | 'memory' */
let lastBackend = ''
/** 探测成功的兜底目录 / 文件路径（成功后优先复用） */
let activeDir = ''
let activePath = ''
/** 最近一次失败原因，供诊断页显示 */
let lastReason = ''

function resolveStorageApi() {
  if (storageResolved) return storageApi
  storageResolved = true
  try {
    const jsapi = $falcon && $falcon.jsapi
    const candidates = [jsapi && jsapi.storage, jsapi]
    for (let i = 0; i < candidates.length; i++) {
      const api = candidates[i]
      if (!api) continue
      if (typeof api.setItem === 'function' ||
          typeof api.setStorage === 'function' ||
          typeof api.getItem === 'function' ||
          typeof api.getStorage === 'function') {
        storageApi = api
        break
      }
    }
  } catch (err) {
    console.log('[store] resolve storage api failed:', err)
  }
  if (!storageApi) storageApi = null
  return storageApi
}

/**
 * 写操作：按「方法名 x 入参形态」笛卡尔积逐个尝试。
 * 只要有一次调用没有抛错就视为成功（写操作常见无返回值）。
 */
async function tryWrite(api, names, argSets) {
  if (!api) return false
  for (let i = 0; i < names.length; i++) {
    const fn = api[names[i]]
    if (typeof fn !== 'function') continue
    for (let j = 0; j < argSets.length; j++) {
      try {
        const result = await fn.apply(api, argSets[j])
        if (result === false) continue
        return true
      } catch (err) {
        // 换下一种调用形态
      }
    }
  }
  return false
}

/** 读操作：返回第一个非空结果。 */
async function tryRead(api, names, argSets) {
  if (!api) return undefined
  for (let i = 0; i < names.length; i++) {
    const fn = api[names[i]]
    if (typeof fn !== 'function') continue
    for (let j = 0; j < argSets.length; j++) {
      try {
        const result = await fn.apply(api, argSets[j])
        if (result !== undefined && result !== null) return result
      } catch (err) {
        // 换下一种调用形态
      }
    }
  }
  return undefined
}

function normalizeRead(result) {
  if (result === undefined || result === null) return undefined
  if (typeof result === 'string') return result
  if (typeof result === 'object') {
    const keys = ['data', 'value', 'result', 'val']
    for (let i = 0; i < keys.length; i++) {
      const v = result[keys[i]]
      if (typeof v === 'string') return v
    }
  }
  return undefined
}

/**
 * 以「回调式」再调一次。
 *
 * 官方文档（HaaS UI · Storage）给了两种写法：
 *   await storage.setStorage({ key, data })            // 同步/promise
 *   storage.setStorage({ key, data }, result => {})    // 回调
 * 部分固件只认后一种 —— 那种情况下前一种调用会**立刻返回 undefined**，
 * 看起来「没报错」，实际什么都没写。所以两种都要试，只有回读一致才算数。
 */
function invokeWithCallback(fn, api, args, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (!settled) {
        settled = true
        resolve(value)
      }
    }
    try {
      const maybe = fn.apply(api, args.concat([finish]))
      if (maybe && typeof maybe.then === 'function') {
        maybe.then(finish, () => finish(undefined))
      }
    } catch (err) {
      finish(undefined)
      return
    }
    setTimeout(() => finish(undefined), timeoutMs || 400)
  })
}

/** 真读一次（同步式 + 回调式都试），用于写后回读校验。 */
async function readBack(api, key) {
  if (!api) return undefined
  const names = ['getStorage', 'getItem', 'getStorageSync']
  for (let i = 0; i < names.length; i++) {
    const fn = api[names[i]]
    if (typeof fn !== 'function') continue

    let raw
    try {
      raw = await fn.apply(api, [{ key: key }])
    } catch (err) {
      raw = undefined
    }
    let value = normalizeRead(raw)
    if (value !== undefined) return value

    raw = await invokeWithCallback(fn, api, [{ key: key }], 400)
    value = normalizeRead(raw)
    if (value !== undefined) return value
  }
  return undefined
}

/** 列出对象上的方法名（诊断用：看清固件到底给了哪些接口）。 */
function memberNames(obj) {
  const out = []
  try {
    if (!obj) return out
    for (const key in obj) {
      try {
        if (typeof obj[key] === 'function') out.push(key)
      } catch (err) { /* 取不到的跳过 */ }
    }
  } catch (err) { /* 忽略 */ }
  return out
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 写完之后的确认：**带重试**。
 * 存储可能是异步落盘的，写调用返回后立刻读未必读得到 ——
 * 一次读不到就判失败的话，会把「只是还没落盘」误判成「写不进去」。
 */
async function confirmWrite(api, key, text) {
  const waits = [0, 150, 350]
  for (let i = 0; i < waits.length; i++) {
    if (waits[i]) await sleep(waits[i])
    if ((await readBack(api, key)) === text) return true
  }
  return false
}

async function confirmFileWrite(path, text) {
  const waits = [0, 120]
  for (let i = 0; i < waits.length; i++) {
    if (waits[i]) await sleep(waits[i])
    if ((await readTextAt(path)) === text) return true
  }
  return false
}

/* ------------------------------------------------------------------ */
/* 文件兜底                                                            */
/* ------------------------------------------------------------------ */

function readEnvPath(name) {
  try {
    return String(($falcon && $falcon[name]) || '').replace(/\/+$/, '')
  } catch (err) {
    return ''
  }
}

/**
 * 应用自己的数据目录 —— **首选落盘位置**。
 *
 * 千万别信 `$falcon.$dataDir`：这台固件上它给的是
 *
 *   /userdisk/miniapp/data/mini_app_pkg/8001749598192572/data
 *                                 ~~~~~~~~~~~~
 * 而真实路径是
 *
 *   /userdisk/miniapp/data/mini_app/pkg/8001749598192572/data
 *
 * **差别只有一处**：目录名是 `mini_app/pkg`（**带斜杠**，不是 `mini_app_pkg`），
 * 末尾的 `/data` 是**要保留**的（真机上它确实存在）。
 * 实测错路径 `ls: cannot access ...: No such file or directory` —— 根本不存在，
 * 往里写必然失败；早期几轮全栽在这上面。
 */
const APP_DIR = '/userdisk/miniapp/data/mini_app/pkg/8001749598192572/data'

/** 按同样的规则从 $dataDir 推出正确路径（换 appid / 固件时自愈）。 */
function deriveAppDir() {
  const dataDir = readEnvPath('$dataDir')
  if (!dataDir) return ''
  // 只纠正目录名，末尾的 /data 保持不变
  return dataDir.replace('/mini_app_pkg/', '/mini_app/pkg/')
}

/**
 * 宿主的通用持久化目录。
 * id 不是随机的：**md5(appid) 的第 8~24 个字符**
 *
 *   md5('8001749598192572') = cd8d1792 | cfa69caf756f9d63 | c179d880
 *                                       ↑ 取中间这 16 位
 *
 * 小程序里没有 crypto 算不了 md5，所以写成常量；换 appid 按上式重算。
 */
const PSTORE_DIR = '/userdisk/pstore/cfa69caf756f9d63'

/** 从 $falcon 上扫现成的 pstore 路径（换 appid / 换固件时的自愈手段）。 */
function findPstoreDir() {
  const found = []
  const consider = (value) => {
    if (typeof value !== 'string') return
    const m = value.match(/^(.*\/pstore\/[0-9a-zA-Z]+)/)
    if (m && found.indexOf(m[1]) < 0) found.push(m[1])
  }
  try {
    for (const key in $falcon) {
      try { consider($falcon[key]) } catch (err) { /* 取不到的跳过 */ }
    }
  } catch (err) { /* 忽略 */ }
  // for...in 在原生对象上未必枚举得出来，再点名几个常见字段
  const names = ['$pstoreDir', '$storeDir', '$filesDir', '$cacheDir', '$appDir', '$dataDir', '$workspace']
  for (let i = 0; i < names.length; i++) consider(readEnvPath(names[i]))
  return found.length ? found[0] : ''
}

/**
 * 候选目录，按「最可能可写」排序。
 * 第一个能成功写入的会被记住并优先复用。
 */
function candidateDirs() {
  const out = []
  const push = (value) => {
    const v = String(value || '').replace(/\/+$/, '')
    if (v && out.indexOf(v) < 0) out.push(v)
  }

  // 1) 应用自己的数据目录（就是它，缺了会被创建）
  push(APP_DIR)
  push(deriveAppDir())
  // 2) 宿主分配的通用持久化目录
  push(PSTORE_DIR)
  push(findPstoreDir())

  // 3) 以下都是历史候选。实测 /tmp、/userdisk、/userdisk/Music 都是可写的，
  //    留着当兜底；$dataDir 那条**必然失败**（路径不存在），放在最后。
  push('/userdisk/.mlp-cache/store')
  push('/userdisk/Music/.mlp-store')

  const workspace = readEnvPath('$workspace')
  if (workspace) push(workspace + '/store')

  const dataDir = readEnvPath('$dataDir')
  if (dataDir) push(dataDir + '/store')

  /*
   * 最后一层：**不建子目录**，直接把 json 写在可写目录里。
   * 诊断页实测 /tmp、/userdisk、/userdisk/Music 都能创建**文件**，
   * 但 `/userdisk/Music/.mlp-store/` 这类**子目录**建不出来
   * （writeFile 报「调用失败」、exec 的 mkdir 也失败）。
   * 所以这一层是必要的退路：宁可文件躺在音乐目录里，也别把设置丢了。
   */
  push('/userdisk/Music')
  push('/tmp')
  return out
}

function safeName(key) {
  return String(key).replace(/[^A-Za-z0-9_.-]/g, '_') + '.json'
}

function dirOf(path) {
  return String(path).replace(/\/[^/]*$/, '')
}

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'"
}

async function fileShell() {
  try {
    const platform = await getPlatform()
    return (platform && platform.customShell) || null
  } catch (err) {
    return null
  }
}

/**
 * 目录不存在就创建。
 * 需求明确要求「没有该目录则创建」，所以这里不等 writeFile 自动建父目录，
 * 而是显式建一次：原生 makeDirs 不行就走 exec 的 mkdir -p，两条路都试。
 */
async function ensureDir(dir) {
  const shell = await fileShell()
  if (!shell || !dir) return false
  try {
    if (typeof shell.makeDirs === 'function' && await shell.makeDirs(dir)) return true
  } catch (err) { /* 换 exec 试 */ }
  try {
    if (typeof shell.exec === 'function') {
      await shell.exec('mkdir -p ' + shellQuote(dir))
      return true
    }
  } catch (err) { /* 忽略 */ }
  return false
}

async function readTextAt(path) {
  const shell = await fileShell()
  if (!shell || typeof shell.readText !== 'function') return undefined
  try {
    const text = await shell.readText(path)
    return (typeof text === 'string' && text.length) ? text : undefined
  } catch (err) {
    return undefined
  }
}

/** 写法一：自研 FileShell 的 writeFile（POSIX，失败会抛错）。 */
async function writeViaShell(path, text) {
  const shell = await fileShell()
  if (!shell || typeof shell.writeText !== 'function') return false
  try {
    return !!(await shell.writeText(path, text))
  } catch (err) {
    return false
  }
}

/**
 * 写法二：走 exec 重定向。
 * `exec` 是整条音频链路的实现方式，在这台机器上已被证明可用，
 * 所以在 writeFile 不灵时它是很有希望的备份。
 * 拿不到返回码，**成功与否只靠后面的回读确认**。
 */
async function writeViaExec(path, text) {
  const shell = await fileShell()
  if (!shell || typeof shell.exec !== 'function') return false
  const command = 'mkdir -p ' + shellQuote(dirOf(path)) +
    ' && printf %s ' + shellQuote(text) + ' > ' + shellQuote(path)
  try {
    await shell.exec(command)
    return true
  } catch (err) {
    return false
  }
}

/** 读兜底文件：优先读上次成功的那个，否则按候选目录顺序找。 */
async function readFileValue(key) {
  const name = safeName(key)
  const paths = []
  if (activePath) paths.push(activePath)
  const dirs = candidateDirs()
  for (let i = 0; i < dirs.length; i++) {
    const p = dirs[i] + '/' + name
    if (paths.indexOf(p) < 0) paths.push(p)
  }
  for (let i = 0; i < paths.length; i++) {
    const text = await readTextAt(paths[i])
    if (text !== undefined) {
      activePath = paths[i]
      activeDir = dirOf(paths[i])
      return text
    }
  }
  return undefined
}

/** 写兜底文件：候选目录 × 两种写法，第一个「回读一致」的胜出。 */
async function writeFileValue(key, text) {
  const name = safeName(key)
  const dirs = []
  if (activeDir) dirs.push(activeDir)
  const all = candidateDirs()
  for (let i = 0; i < all.length; i++) {
    if (dirs.indexOf(all[i]) < 0) dirs.push(all[i])
  }

  const failures = []
  for (let i = 0; i < dirs.length; i++) {
    const path = dirs[i] + '/' + name
    // 没有该目录就先建出来（用户明确要求）
    await ensureDir(dirs[i])
    const methods = [
      { how: 'FileShell.writeFile', run: writeViaShell },
      { how: 'exec 重定向', run: writeViaExec }
    ]
    for (let j = 0; j < methods.length; j++) {
      let ok = false
      try {
        ok = await methods[j].run(path, text)
      } catch (err) {
        ok = false
      }
      if (!ok) {
        failures.push(methods[j].how + ' 调用失败 @ ' + path)
        continue
      }
      // 写完必须回读一致 —— 否则等于没写（带重试，避免把「还没落盘」误判成失败）
      if (await confirmFileWrite(path, text)) {
        activeDir = dirs[i]
        activePath = path
        lastReason = ''
        return true
      }
      failures.push(methods[j].how + ' 写入后回读不一致 @ ' + path)
    }
  }

  activeDir = ''
  activePath = ''
  lastReason = failures.join(' ； ')
  return false
}

async function removeFileValue(key) {
  const shell = await fileShell()
  if (!shell || typeof shell.removeFile !== 'function') return false
  const paths = []
  if (activePath) paths.push(activePath)
  const dirs = candidateDirs()
  for (let i = 0; i < dirs.length; i++) {
    paths.push(dirs[i] + '/' + safeName(key))
  }
  let ok = false
  for (let i = 0; i < paths.length; i++) {
    try {
      await shell.removeFile(paths[i])
      ok = true
    } catch (err) { /* 不存在就算了 */ }
  }
  return ok
}

/* ------------------------------------------------------------------ */
/* 对外接口                                                            */
/* ------------------------------------------------------------------ */

export async function setValue(key, value) {
  const text = String(value == null ? '' : value)
  memory[key] = text

  const api = resolveStorageApi()
  if (api) {
    /*
     * 逐个试「方法名 x 入参形态 x 调用方式」。
     * 官方文档（geekdaxue.co/read/wcye0k@haasui/oevydu）确认：
     *   - 写：setStorage({ key, data })
     *   - 读：getStorage({ key })  →  { data }
     *   - 成功回调里的 result.error 才是失败标志
     * 所以「没抛错」远不足以判定成功 —— 一律以回读结果为准。
     */
    const variants = [
      ['setStorage', [{ key: key, data: text }]],
      ['setItem', [{ key: key, value: text }]],
      ['setStorage', [key, text]],
      ['setItem', [key, text]]
    ]
    for (let i = 0; i < variants.length; i++) {
      const fn = api[variants[i][0]]
      if (typeof fn !== 'function') continue
      const args = variants[i][1]

      // 写法 A：直接 await
      let result
      try {
        result = await fn.apply(api, args)
      } catch (err) {
        result = undefined
      }
      if (!(result && result.error) && (await confirmWrite(api, key, text))) {
        lastBackend = 'storage'
        return true
      }

      // 写法 B：回调式（部分固件只认这种）
      result = await invokeWithCallback(fn, api, args, 400)
      if (!(result && result.error) && (await confirmWrite(api, key, text))) {
        lastBackend = 'storage'
        return true
      }
    }
  }

  // 系统存储靠不住：写文件兜底（重启后能读回设置就靠这一步）
  const ok = await writeFileValue(key, text)
  lastBackend = ok ? 'file' : 'memory'
  return ok
}

export async function getValue(key) {
  const api = resolveStorageApi()
  const text = await readBack(api, key)
  if (text !== undefined) {
    memory[key] = text
    if (!lastBackend) lastBackend = 'storage'
    return text
  }

  const fileText = await readFileValue(key)
  if (fileText !== undefined) {
    memory[key] = fileText
    lastBackend = 'file'
    return fileText
  }

  return memory[key]
}

export async function removeValue(key) {
  delete memory[key]
  const api = resolveStorageApi()
  const ok = await tryWrite(api, ['removeItem', 'removeStorage'], [
    [{ key: key }],
    [key]
  ])
  const okFile = await removeFileValue(key)
  return ok || okFile
}

export async function setJson(key, obj) {
  let text
  try {
    text = JSON.stringify(obj)
  } catch (err) {
    console.log('[store] stringify failed for ' + key + ':', err)
    return false
  }
  return setValue(key, text)
}

export async function getJson(key, fallback) {
  const text = await getValue(key)
  if (text === undefined || text === '') return fallback
  try {
    const parsed = JSON.parse(text)
    return parsed === null || parsed === undefined ? fallback : parsed
  } catch (err) {
    console.log('[store] parse failed for ' + key + ':', err)
    return fallback
  }
}

/** 同步读取本进程内已缓存的值（页面初始化时避免闪烁）。 */
export function getJsonSync(key, fallback) {
  const text = memory[key]
  if (text === undefined || text === '') return fallback
  try {
    const parsed = JSON.parse(text)
    return parsed === null || parsed === undefined ? fallback : parsed
  } catch (err) {
    return fallback
  }
}

export function hasStorageApi() {
  return !!resolveStorageApi()
}

/** 最近一次实际生效的后端：'storage' / 'file' / 'memory'（空串 = 还没写过）。 */
export function storeBackend() {
  return lastBackend
}

/** 兜底文件的实际落点（成功后才有值；诊断页显示用）。 */
export function storeFilePath() {
  return activePath
}

export function storeDir() {
  return activeDir
}

/**
 * 存储自检：真写一次再读回来，并报告落在哪、用的哪种写法。
 * 全失败时把每次尝试的原因拼成一串 —— 诊断页直接显示，免得再来回猜。
 */
export async function probeStore() {
  const key = 'mlp_probe_v1'
  const text = 'probe-' + Date.now()

  const hasApi = hasStorageApi()
  const shapeOk = await setValue(key, text)
  const back = await getValue(key)

  // 固件到底给了哪些存储接口 —— 直接列出来，省得靠猜
  let jsapiStorage = null
  try {
    jsapiStorage = ($falcon && $falcon.jsapi && $falcon.jsapi.storage) || null
  } catch (err) {
    jsapiStorage = null
  }

  return {
    backend: lastBackend || 'unknown',
    /** 真读回了刚才写的内容 */
    writeOk: shapeOk && back === text,
    dir: activeDir,
    path: activePath,
    /** 落在 /tmp 之类的地方时不算持久 */
    durable: activeDir ? activeDir.indexOf('/tmp') !== 0 : false,
    reason: lastReason,
    candidates: candidateDirs(),
    hasApi: hasApi,
    /** 诊断：$falcon.jsapi.storage 存在吗、上面有哪些方法 */
    storageObj: jsapiStorage ? '存在' : '不存在',
    storageMembers: memberNames(jsapiStorage),
    apiMembers: memberNames(resolveStorageApi())
  }
}

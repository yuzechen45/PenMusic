/**
 * 音源插件管理器 —— 安装 / 卸载 / 更新 / 启用 / 排序 / 变量。
 *
 * 落盘布局（与 MusicFree 的 `plugins/` 目录同构，方便直接搬运插件）：
 *
 *   <存储目录>/plugins/
 *     ├── index.json                 ← 插件清单（唯一事实来源）
 *     ├── <sha256 前 16 位>.js       ← 插件源码，文件名就是内容指纹
 *     └── <sha256 前 16 位>.js
 *
 * 为什么用内容指纹当文件名：
 *   1. 天然去重 —— 同一个插件装两遍（换个 URL、换个名字）只留一份；
 *   2. 更新可以「先写新文件、再删旧文件」，中途断电最多多一个孤儿文件，
 *      不会出现「index 指着一个写坏的半边文件」；
 *   3. 排查问题时看文件名就知道跑的是哪份代码。
 *
 * index.json 里每条记录：
 *   { platform, hash, file, version, srcUrl, author, description,
 *     enabled, addedAt, updatedAt, userVariables, missing }
 *
 * 三个刻意的设计取舍：
 *   - **挂载是懒的**：install/setup 只读代码不执行，真正 `mount()` 留到要用时。
 *     插件代码里有死循环或超大循环时，启动阶段不该被它拖死。
 *   - **一个插件坏了不牵连别人**：任何单插件失败都只落到它自己的 `error` 字段。
 *   - **写盘一律回读校验**：这台设备的文件接口在部分固件上「不报错但没写进去」，
 *     所以写完必须读回来对一遍（和 services/store.js 同一套教训）。
 *
 * 本文件只依赖 adapter/ 与 services/store.js 的既有导出，**不碰播放与页面逻辑**。
 */
import { getPlatform } from '../services/platform.js'
import { storeDir, setValue, getValue, getJson, setJson } from '../services/store.js'
/*
 * 装插件 / 更新插件都走 downloadFile（原生同步下载到文件），不再用 httpRequest：
 * 前者一步到位、二进制安全，而且**不依赖任何跨线程事件** —— 事件推送在这台设备上
 * 不可靠，之前「一直显示下载中」就是卡在那条路上。
 */
import { downloadFile } from '../adapter/http.js'
import { createStorage, load as loadStorage, flush as flushStorage } from '../adapter/storage.js'
import { sha256 } from '../vendor/hash.js'
import { createPlugin, PLUGIN_STATE } from './plugin.js'

/** 清单文件名 */
export const INDEX_FILE_NAME = 'index.json'
/**
 * 插件目录（**首选**）：用户指定放在 `/userdisk/musicfree`。
 *
 * 为什么不用「数据目录 + /plugins」：那是应用私有目录，
 * 用户既看不见也放不进去东西，出问题时无从下手。
 * `/userdisk/musicfree` 是看得见、能手动拷文件的公共位置 ——
 * 网络不通时，把 `.js` 拷进去再点「重新扫描插件目录」就能用。
 * 这个目录建不出来（只读 / 没有 userdisk）时才退回私有目录，再不行退 /tmp。
 */
export const PLUGIN_DIR_PREFERRED = '/userdisk/musicfree'
/** 退回用的目录名（跟在数据目录后面） */
export const PLUGIN_DIR_NAME = 'plugins'
/** 清单的 KV 备份键（文件读不出来时的第二落点，也负责把存储目录「顶」出来） */
export const KEY_PLUGIN_INDEX = 'mlp_plugin_index_v1'
/**
 * 歌单存储：文件落在**数据目录**下（不是插件目录）。
 *
 * 为什么不跟 index.json 放一起：插件目录是用户能手动翻的公共位置，
 * 歌单是应用数据，混进去只会让人以为「这个文件也是插件」。
 */
export const SHEETS_FILE_NAME = 'musicfree-sheets.json'
/** 歌单存储的 KV 备份键 */
export const KEY_SHEETS = 'mlp_musicfree_sheets_v1'
/** 歌单格式版本 */
export const SHEETS_VERSION = 1
/** 一个歌单最多留多少首（防止某个音源一次吐回几千首把内存和存储撑爆） */
export const SHEET_MAX_TRACKS = 500
/** 兜底探针键：仅仅为了触发一次真实写盘，从而确定可用目录 */
const KEY_DIR_PROBE = 'mlp_plugin_dir_probe_v1'
/** 目录可用性探针文件名（建目录后真写一次试试，写完就删） */
const WRITE_PROBE_NAME = '.mlp-write-test'
/** 装插件时的临时文件名前缀（下完校验通过后才改成正式名字） */
const TEMP_PREFIX = '.incoming-'
/** 清单格式版本 */
export const INDEX_VERSION = 1
/** 插件安装的下载超时（秒）。插件是几十 KB 的文本，给 20 秒足够 */
export const PLUGIN_DOWNLOAD_TIMEOUT = 20

/** 内置默认排序（认识的音源排前面，其余按安装时间） */
const DEFAULT_SORT_ORDER = ['netease', 'qq', 'kugou', 'kuwo', 'migu', 'bilibili', 'local']

/** 内存态：platform -> 插件实例 */
const plugins = Object.create(null)
/** 内存态：清单记录数组（顺序即展示顺序） */
let records = []
/** 内存态：已导入的歌单记录数组 */
let sheets = []
/** 歌单是否已经从磁盘读过（读一次就够，之后以内存为准） */
let sheetsLoaded = false
/** 解析出来的插件目录（'' = 还没确定） */
let dir = ''
/** setup 是否跑过 */
let ready = false
/** setup 进行中的 Promise（并发调用共享同一次扫描） */
let setupPromise = null
/** 变更订阅者 */
const listeners = []

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function nowMs() {
  return new Date().getTime()
}

function isFn(value) {
  return typeof value === 'function'
}

/** 短指纹：sha256 的前 16 位十六进制 */
function shortHash(code) {
  return sha256(String(code)).slice(0, 16)
}

function joinPath(base, name) {
  if (!base) return name
  return base.charAt(base.length - 1) === '/' ? base + name : base + '/' + name
}

/** 这些错误消息里**不含任何标识符**，光看它根本不知道是谁炸的（见 describePluginError） */
const OPAQUE_MESSAGES = [
  'is not a function',
  'not a function',
  'is not defined',
  'Cannot read propert',
  'Cannot read properties',
  'undefined is not an object',
  'null is not an object'
]

/**
 * 把插件抛出来的错误补成「看得懂」的一句话（只管日志，不管界面文案）。
 *
 * 起因：真机上「元力QQ」报的是 `not a function` —— 这种消息**没有标识符**，
 * 因为插件是打包压缩过的，`axios({...})` 被 Babel 编成 `(0, _Zw.default)({...})`，
 * QuickJS 对「把非函数当函数调」的报错就是这三个词。离开插件上下文，
 * 这句话既看不出是哪个插件、也看不出是哪一行，排查只能靠猜。
 *
 * 所以：消息不透明时，把**插件自己那一层的第一个栈帧**附在后面，
 * 例如 `not a function @ eval at mount (core/plugin.js:233:25), <anonymous>:14:5677`。
 * 栈里那个 `<anonymous>:行:列` 配上插件源码就是准确位置。
 */
function describePluginError(err, pluginName) {
  const message = (err && err.message) || String(err)
  let opaque = false
  for (let i = 0; i < OPAQUE_MESSAGES.length; i++) {
    if (message.indexOf(OPAQUE_MESSAGES[i]) >= 0) { opaque = true; break }
  }
  if (!opaque) return message
  const stack = err && typeof err.stack === 'string' ? err.stack : ''
  const at = stack.indexOf(' at ')
  if (at < 0) return message + '（' + pluginName + '，插件没给出栈）'
  let frame = stack.slice(at + 3)
  const nl = frame.indexOf('\n')
  if (nl >= 0) frame = frame.slice(0, nl)
  frame = frame.replace(/^\s+|\s+$/g, '')
  if (frame.length > 240) frame = frame.slice(0, 240) + '…'
  return message + ' @ ' + frame + '（' + pluginName + '）'
}

/** 取路径最后一段（文件名） */
function baseName(path) {
  const text = String(path || '')
  const at = text.lastIndexOf('/')
  return at >= 0 ? text.slice(at + 1) : text
}

/** 只保留文件系统能安全承载的字符（platform 名是插件写的，不能信） */
function safeName(text) {
  const raw = String(text === undefined || text === null ? '' : text)
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charAt(i)
    if (/[A-Za-z0-9_.-]/.test(ch)) out += ch
    else out += '_'
  }
  return out || 'plugin'
}

function emit(event, payload) {
  for (let i = 0; i < listeners.length; i++) {
    try {
      listeners[i](event, payload)
    } catch (err) {
      console.log('[pluginManager] 订阅者回调失败: ' + ((err && err.message) || err))
    }
  }
}

/** 订阅插件列表变化；返回取消订阅的函数 */
export function subscribe(fn) {
  if (!isFn(fn)) return function () {}
  listeners.push(fn)
  return function () {
    const index = listeners.indexOf(fn)
    if (index >= 0) listeners.splice(index, 1)
  }
}

/* ------------------------------------------------------------------ */
/* 目录与文件                                                          */
/* ------------------------------------------------------------------ */

async function fsApi() {
  try {
    const platform = await getPlatform()
    return (platform && platform.fs) || null
  } catch (err) {
    console.log('[pluginManager] 取文件接口失败: ' + ((err && err.message) || err))
    return null
  }
}

/**
 * 确定「应用的可写数据目录」。
 * 存储目录由 services/store.js 在**第一次成功写盘**时才确定，
 * 所以这里按「读一眼 → 还没有就写一个探针键」的顺序把它逼出来。
 *
 * 单独导出是因为在线缓存（下到本地的音频 / 封面 / 歌词）也落在同一个目录下，
 * 不该各自再猜一遍路径。
 */
export async function resolveStoreDir() {
  let base = storeDir()
  if (!base) {
    /* 读一遍应用设置：设置文件通常已存在，读回即可确定目录 */
    await getValue('mlp_settings_v1')
    base = storeDir()
  }
  if (!base) {
    /* 还不行就直接写一次 —— 写成功一定会确定目录 */
    await setValue(KEY_DIR_PROBE, String(nowMs()))
    base = storeDir()
  }
  return base || ''
}

/**
 * 插件目录的候选顺序：
 *   1. `/userdisk/musicfree`（用户指定；看得见、能手动放文件）
 *   2. `<应用数据目录>/plugins`（应用私有，一定能写）
 *   3. `/tmp/musicfree`（最后一招：重启会丢，但总比不能装强）
 */
async function pluginDirCandidates() {
  const list = [PLUGIN_DIR_PREFERRED]
  const base = await resolveStoreDir()
  if (base) {
    const priv = joinPath(base, PLUGIN_DIR_NAME)
    if (priv !== PLUGIN_DIR_PREFERRED) list.push(priv)
  }
  list.push('/tmp/musicfree')
  return list
}

/** 建目录 + 真写一次探针文件（写完删掉）：能写才算可用 */
async function ensureDirWritable(path) {
  const fs = await fsApi()
  if (!fs || !path) return false

  try {
    if (isFn(fs.mkdirs)) await fs.mkdirs(path)
  } catch (err) {
    console.log('[pluginManager] 建目录失败 ' + path + ': ' + ((err && err.message) || err))
  }

  /* 目录在不在 */
  try {
    if (isFn(fs.exists) && !(await fs.exists(path))) return false
  } catch (err) { /* 不能判断就靠下面的写入探针 */ }

  const probe = joinPath(path, WRITE_PROBE_NAME)
  const stamp = 'probe-' + nowMs()
  const written = await writeFileVerified(fs, probe, stamp)
  if (!written) return false
  try {
    if (isFn(fs.removeFile)) await fs.removeFile(probe)
  } catch (err) { /* 删不掉无所谓，就是个空文件 */ }
  return true
}

/**
 * 找出插件目录。
 *
 * 逐个候选目录试「建目录 + 写入探针」，第一个写得进去的就是它。
 * 结果缓存在内存里（一次会话只探一次），并且会写进清单文件旁边的一个小标记，
 * 方便诊断页显示「插件到底在哪」。
 */
export async function resolvePluginDir() {
  if (dir) return dir

  const candidates = await pluginDirCandidates()
  for (let i = 0; i < candidates.length; i++) {
    if (await ensureDirWritable(candidates[i])) {
      dir = candidates[i]
      if (i > 0) {
        console.log('[pluginManager] ' + PLUGIN_DIR_PREFERRED + ' 不可写，改用 ' + dir)
      }
      return dir
    }
    console.log('[pluginManager] 目录不可写，换下一个：' + candidates[i])
  }

  /* 全都不行：仍然返回首选路径，让上层拿到明确的失败（写文件时会报错） */
  dir = PLUGIN_DIR_PREFERRED
  return dir
}

/** 供界面/诊断显示：插件目录、候选、是否可写 */
export async function pluginDirInfo() {
  const target = await resolvePluginDir()
  const candidates = await pluginDirCandidates()
  const fs = await fsApi()
  let files = []
  try {
    if (fs && isFn(fs.list)) {
      const entries = await fs.list(target)
      for (let i = 0; i < entries.length; i++) {
        if (!entries[i].dir) {
          files.push({ name: entries[i].name, size: entries[i].size, mtime: entries[i].mtime })
        }
      }
    }
  } catch (err) { /* 列不出来就空着 */ }
  return {
    dir: target,
    preferred: PLUGIN_DIR_PREFERRED,
    candidates: candidates,
    /** 首选目录就是当前目录 = 用户指定的那个生效了 */
    onPreferred: target === PLUGIN_DIR_PREFERRED,
    files: files
  }
}

/** 写文件并回读校验（这台设备的文件接口不能只信返回值） */
async function writeFileVerified(fs, path, text) {
  try {
    if (!isFn(fs.writeText)) return false
    await fs.writeText(path, text)
  } catch (err) {
    console.log('[pluginManager] 写文件失败 ' + path + ': ' + ((err && err.message) || err))
    return false
  }
  try {
    const back = await fs.readText(path)
    if (typeof back === 'string' && back === text) return true
  } catch (err) { /* 读不会来就按失败处理 */ }
  return false
}

async function readTextAt(fs, path) {
  try {
    const text = await fs.readText(path)
    return typeof text === 'string' && text.length ? text : ''
  } catch (err) {
    return ''
  }
}

/** 删文件，失败不吭声（临时文件、探针文件都用它） */
async function removeFileQuiet(fs, path) {
  try {
    if (fs && isFn(fs.removeFile)) await fs.removeFile(path)
  } catch (err) { /* 忽略 */ }
}

async function ensurePluginDir() {
  const target = await resolvePluginDir()
  if (!target) return ''
  await ensureDirWritable(target)
  return target
}

/* ------------------------------------------------------------------ */
/* 清单读写                                                            */
/* ------------------------------------------------------------------ */

function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  const platform = String(raw.platform || '')
  const file = String(raw.file || '')
  if (!platform || !file) return null
  return {
    platform: platform,
    hash: String(raw.hash || ''),
    file: file,
    version: String(raw.version || ''),
    srcUrl: String(raw.srcUrl || ''),
    author: String(raw.author || ''),
    description: String(raw.description || ''),
    enabled: raw.enabled !== false,
    addedAt: Number(raw.addedAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
    userVariables: (raw.userVariables && typeof raw.userVariables === 'object') ? raw.userVariables : {},
    missing: raw.missing === true
  }
}

function buildIndex() {
  const list = []
  for (let i = 0; i < records.length; i++) list.push(records[i])
  return { version: INDEX_VERSION, updatedAt: nowMs(), plugins: list }
}

/** 落盘：plugins/index.json + KV 备份（两边都失败才算真失败） */
async function saveIndex() {
  const index = buildIndex()
  const target = await ensurePluginDir()
  let fileOk = false
  if (target) {
    const fs = await fsApi()
    if (fs) fileOk = await writeFileVerified(fs, joinPath(target, INDEX_FILE_NAME), JSON.stringify(index, null, 2))
  }
  const kvOk = await setJson(KEY_PLUGIN_INDEX, index)
  if (!fileOk && !kvOk) {
    console.log('[pluginManager] 清单保存失败：文件与 KV 都没写进去')
  }
  return { file: fileOk, kv: kvOk }
}

async function loadIndex() {
  const target = await resolvePluginDir()
  let raw = null

  if (target) {
    const fs = await fsApi()
    if (fs) {
      const text = await readTextAt(fs, joinPath(target, INDEX_FILE_NAME))
      if (text) {
        try {
          raw = JSON.parse(text)
        } catch (err) {
          console.log('[pluginManager] index.json 解析失败，改用 KV 备份')
        }
      }
    }
  }

  if (!raw) {
    const backup = await getJson(KEY_PLUGIN_INDEX, null)
    if (backup && typeof backup === 'object') raw = backup
  }

  const list = (raw && Array.isArray(raw.plugins)) ? raw.plugins : []
  const out = []
  for (let i = 0; i < list.length; i++) {
    const rec = normalizeRecord(list[i])
    if (rec) out.push(rec)
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 歌单读写                                                            */
/* ------------------------------------------------------------------ */

/**
 * 歌单记录的归一化。
 *
 * **曲目不在这里存**：一个歌单可能几百首、每首带封面地址与几十个插件私有字段，
 * 全塞进 JSON 会把这台设备的小存储写爆。存储里只留「怎么再取回来」——
 * 来源插件 + 链接 + 插件自己吐出的那个对象（它是取详情的入参，丢了就再也取不回来）。
 */
function normalizeSheetRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  const platform = String(raw.platform || '')
  const url = String(raw.url || '')
  if (!platform) return null
  const id = String(raw.id || '') || shortHash(platform + '|' + url + '|' + String(raw.title || ''))
  return {
    id: id,
    title: String(raw.title || '') || '未命名歌单',
    platform: platform,
    url: url,
    /** 插件 importMusicSheet / getTopLists 给的那个对象（取详情时的入参） */
    sheetItem: (raw.sheetItem && typeof raw.sheetItem === 'object') ? raw.sheetItem : null,
    /** 导入时这首歌单里有多少首（只是显示用；详情是分页取的） */
    size: Number(raw.size) || 0,
    cover: String(raw.cover || ''),
    createdAt: Number(raw.createdAt) || nowMs(),
    updatedAt: Number(raw.updatedAt) || nowMs(),
    /** 详情是否已取到末尾（false = 还能「加载更多」） */
    isEnd: raw.isEnd === true
  }
}

function buildSheets() {
  const list = []
  for (let i = 0; i < sheets.length; i++) list.push(sheets[i])
  return { version: SHEETS_VERSION, updatedAt: nowMs(), sheets: list }
}

/**
 * 歌单落盘：数据目录下的 musicfree-sheets.json + KV 备份。
 *
 * 与插件清单同一套两落点写法（写文件后回读校验 + KV 兜底），
 * 因为这台设备的文件接口返回值不可信 —— 只信「读回来一样」。
 */
async function saveSheets() {
  const payload = buildSheets()
  let fileOk = false
  const base = await resolveStoreDir()
  if (base) {
    const fs = await fsApi()
    if (fs) {
      try {
        if (isFn(fs.mkdirs)) await fs.mkdirs(base)
      } catch (err) { /* 已存在也会返回 false，交给写入结果说话 */ }
      fileOk = await writeFileVerified(fs, joinPath(base, SHEETS_FILE_NAME), JSON.stringify(payload, null, 2))
    }
  }
  const kvOk = await setJson(KEY_SHEETS, payload)
  if (!fileOk && !kvOk) {
    console.log('[pluginManager] 歌单保存失败：文件与 KV 都没写进去')
  }
  return { file: fileOk, kv: kvOk }
}

async function loadSheets() {
  if (sheetsLoaded) return sheets

  let raw = null
  const base = await resolveStoreDir()
  if (base) {
    const fs = await fsApi()
    if (fs) {
      const text = await readTextAt(fs, joinPath(base, SHEETS_FILE_NAME))
      if (text) {
        try {
          raw = JSON.parse(text)
        } catch (err) {
          console.log('[pluginManager] musicfree-sheets.json 解析失败，改用 KV 备份')
        }
      }
    }
  }
  if (!raw) {
    const backup = await getJson(KEY_SHEETS, null)
    if (backup && typeof backup === 'object') raw = backup
  }

  const list = (raw && Array.isArray(raw.sheets)) ? raw.sheets : []
  const out = []
  for (let i = 0; i < list.length; i++) {
    const rec = normalizeSheetRecord(list[i])
    if (rec) out.push(rec)
  }
  sheets = out
  sheetsLoaded = true
  return sheets
}

/** 已导入的歌单列表（新导入的排最前），顺带补上「这个插件还在不在」 */
export async function getSheets() {
  await loadSheets()
  const out = []
  for (let i = 0; i < sheets.length; i++) {
    const rec = sheets[i]
    const item = {}
    for (const key in rec) item[key] = rec[key]
    item.pluginReady = !!plugins[rec.platform]
    out.push(item)
  }
  out.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0) })
  return out
}

export async function getSheet(id) {
  await loadSheets()
  const key = String(id || '')
  for (let i = 0; i < sheets.length; i++) {
    if (sheets[i].id === key) return sheets[i]
  }
  return null
}

/** 新增 / 覆盖一个歌单（同一个插件 + 同一个链接视为同一个歌单） */
export async function putSheet(raw) {
  await loadSheets()
  const rec = normalizeSheetRecord(raw)
  if (!rec) return { ok: false, error: '歌单信息不完整' }

  for (let i = 0; i < sheets.length; i++) {
    if (sheets[i].id === rec.id) {
      rec.createdAt = sheets[i].createdAt
      sheets[i] = rec
      await saveSheets()
      return { ok: true, sheet: rec, replaced: true }
    }
  }
  sheets.push(rec)
  await saveSheets()
  return { ok: true, sheet: rec, replaced: false }
}

export async function updateSheet(id, patch) {
  await loadSheets()
  const key = String(id || '')
  for (let i = 0; i < sheets.length; i++) {
    if (sheets[i].id !== key) continue
    const next = sheets[i]
    const patchObj = patch || {}
    for (const field in patchObj) next[field] = patchObj[field]
    next.updatedAt = nowMs()
    sheets[i] = normalizeSheetRecord(next) || next
    await saveSheets()
    return sheets[i]
  }
  return null
}

export async function removeSheet(id) {
  await loadSheets()
  const key = String(id || '')
  for (let i = 0; i < sheets.length; i++) {
    if (sheets[i].id !== key) continue
    sheets.splice(i, 1)
    await saveSheets()
    return { ok: true }
  }
  return { ok: false, error: '没有这个歌单' }
}

/* ------------------------------------------------------------------ */
/* 歌单：把插件吐回来的曲目补齐归属信息                                  */
/* ------------------------------------------------------------------ */

/**
 * 目录里出现了清单没记录的文件（上次写清单时断电 / 清单被删）。
 * 文件名就是指纹，代码读回来后重新挂一次即可恢复。
 */
async function recoverOrphans(existing) {
  const target = dir
  if (!target) return []
  const fs = await fsApi()
  if (!fs || !isFn(fs.list)) return []

  let entries = []
  try {
    entries = await fs.list(target)
  } catch (err) {
    return []
  }

  const known = Object.create(null)
  for (let i = 0; i < existing.length; i++) known[existing[i].file] = true

  const recovered = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (!entry || entry.dir) continue
    const name = String(entry.name || '')
    if (!/\.js$/i.test(name) || known[name]) continue
    /* 点开头的是临时文件 / 探针文件（下载中途断电留下的），不是插件 */
    if (name.charAt(0) === '.') continue

    const code = await readTextAt(fs, joinPath(target, name))
    if (!code) continue

    const mounted = createPlugin({ code: code, define: { hash: shortHash(code), file: name } })
    mounted.mount()
    if (mounted.state !== PLUGIN_STATE.Mounted) {
      console.log('[pluginManager] 孤儿插件 ' + name + ' 挂载失败: ' + mounted.error)
      continue
    }
    const rec = normalizeRecord({
      platform: mounted.platform,
      hash: mounted.hash,
      file: name,
      version: mounted.version,
      srcUrl: mounted.srcUrl,
      author: mounted.author,
      description: mounted.description,
      enabled: true,
      addedAt: nowMs()
    })
    if (rec) {
      recovered.push(rec)
      console.log('[pluginManager] 从磁盘恢复插件: ' + rec.platform + '（' + name + '）')
    }
  }
  return recovered
}

/* ------------------------------------------------------------------ */
/* 插件实例装配                                                        */
/* ------------------------------------------------------------------ */

function buildPlugin(record, code) {
  return createPlugin({
    code: code,
    platform: record.platform,
    userVariables: record.userVariables,
    define: {
      hash: record.hash,
      file: record.file,
      version: record.version,
      srcUrl: record.srcUrl
    },
    /* 插件可选地拿一份自己的 KV（MusicFree 没有，纯属增强） */
    storage: createStorage('plugin:' + record.platform)
  })
}

/** 用记录和代码替换内存里的插件实例 */
function putPlugin(record, code) {
  const instance = buildPlugin(record, code)
  /* 立即挂一次：挂载失败要让调用方知道，而不是等第一次搜索才炸 */
  instance.mount()
  instance.enabled = record.enabled !== false
  plugins[record.platform] = instance
  return instance
}

/** 清掉某个 platform 的内存实例（同一 platform 换插件时用） */
function dropPlugin(platform) {
  delete plugins[platform]
}

/* ------------------------------------------------------------------ */
/* 对外：初始化                                                        */
/* ------------------------------------------------------------------ */

/**
 * 扫描插件目录并装配插件对象（幂等，可重复调用 —— 相当于「刷新」）。
 * 只读代码、只挂载，不执行任何插件方法，也不联网。
 *
 * @returns {Promise<{ dir:string, count:number, mounted:number, failed:number, plugins:Array }>}
 */
export async function setup() {
  if (ready) return getManagerInfo()
  if (setupPromise) return setupPromise

  setupPromise = (async function run() {
    await loadStorage()

    const target = await ensurePluginDir()
    if (!target) {
      console.log('[pluginManager] 拿不到可写目录，插件将只能留在内存里')
    }

    records = await loadIndex()

    /* 补文件、挂实例；文件丢了的记录标记 missing，不直接删（用户还能看到并重装） */
    const fs = await fsApi()
    const kept = []
    let mounted = 0
    let failed = 0

    for (let i = 0; i < records.length; i++) {
      const rec = records[i]
      const code = (fs && target) ? await readTextAt(fs, joinPath(target, rec.file)) : ''
      if (!code) {
        rec.missing = true
        kept.push(rec)
        failed++
        continue
      }
      rec.missing = false
      const instance = putPlugin(rec, code)
      if (instance.state === PLUGIN_STATE.Mounted) {
        mounted++
        /* 清单里缺的元信息用插件自己的声明补齐（手写 index 也能救回来） */
        if (!rec.hash) rec.hash = shortHash(code)
        if (!rec.version) rec.version = instance.version
        if (!rec.srcUrl) rec.srcUrl = instance.srcUrl
      } else {
        failed++
        console.log('[pluginManager] 插件 ' + rec.platform + ' 挂载失败: ' + instance.error)
      }
      kept.push(rec)
    }

    records = kept

    const recovered = await recoverOrphans(records)
    if (recovered.length) {
      for (let i = 0; i < recovered.length; i++) {
        const rec = recovered[i]
        const code = (fs && target) ? await readTextAt(fs, joinPath(target, rec.file)) : ''
        if (code) {
          const instance = putPlugin(rec, code)
          if (instance.state === PLUGIN_STATE.Mounted) mounted++
          else failed++
        }
        records.push(rec)
      }
      await saveIndex()
    }

    ready = true
    emit('setup', { count: records.length })
    return getManagerInfo()
  })()

  try {
    return await setupPromise
  } finally {
    setupPromise = null
  }
}

/** 确保 setup 跑过（其它接口内部用） */
async function ensureReady() {
  if (!ready) await setup()
  return ready
}

/**
 * 重新扫描插件目录（用户在文件管理器里手改了 plugins/ 时用）。
 * 只清内存实例，不动磁盘。
 */
export async function refresh() {
  const keys = Object.keys(plugins)
  for (let i = 0; i < keys.length; i++) delete plugins[keys[i]]
  records = []
  ready = false
  return setup()
}

/* ------------------------------------------------------------------ */
/* 对外：查询                                                          */
/* ------------------------------------------------------------------ */

/** 全部插件实例（未 setup 时为空数组） */
export function getPlugins() {
  const out = []
  for (let i = 0; i < records.length; i++) {
    const instance = plugins[records[i].platform]
    if (instance) out.push(instance)
  }
  return out
}

export function getPlugin(platform) {
  return plugins[String(platform || '')] || null
}

/** 清单记录（含 enabled / userVariables / missing），诊断页用 */
export function getRecords() {
  const out = []
  for (let i = 0; i < records.length; i++) out.push(records[i])
  return out
}

export function getEnabledPlugins() {
  const out = []
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]
    if (rec.enabled === false || rec.missing) continue
    const instance = plugins[rec.platform]
    if (instance && instance.state === PLUGIN_STATE.Mounted) out.push(instance)
  }
  return out
}

/**
 * 可搜索的插件，按「内置顺序 → 安装时间」排好。
 * 搜索多音源时按这个顺序并发，结果聚合后才有稳定的展示顺序。
 */
export function getSortedSearchablePlugins() {
  const list = []
  for (let i = 0; i < records.length; i++) {
    const rec = records[i]
    if (rec.enabled === false || rec.missing) continue
    const instance = plugins[rec.platform]
    if (!instance || instance.state !== PLUGIN_STATE.Mounted) continue
    if (!instance.hasMethod('search')) continue
    list.push({ rec: rec, instance: instance })
  }

  list.sort(function (a, b) {
    const ai = DEFAULT_SORT_ORDER.indexOf(a.rec.platform)
    const bi = DEFAULT_SORT_ORDER.indexOf(b.rec.platform)
    const ar = ai < 0 ? DEFAULT_SORT_ORDER.length : ai
    const br = bi < 0 ? DEFAULT_SORT_ORDER.length : bi
    if (ar !== br) return ar - br
    if (a.rec.addedAt !== b.rec.addedAt) return a.rec.addedAt - b.rec.addedAt
    return a.rec.platform < b.rec.platform ? -1 : (a.rec.platform > b.rec.platform ? 1 : 0)
  })

  const out = []
  for (let i = 0; i < list.length; i++) out.push(list[i].instance)
  return out
}

/**
 * 按条目归属找插件：条目上的 `platform` 就是来源插件的标识
 * （core/plugin.js 在 search 结果里补过这个字段）。
 */
export function getByMedia(mediaItem) {
  if (!mediaItem || typeof mediaItem !== 'object') return null
  const platform = mediaItem.platform || (mediaItem.__plugin && mediaItem.__plugin.platform)
  if (!platform) return null
  const instance = plugins[String(platform)]
  if (!instance) return null
  return instance.state === PLUGIN_STATE.Mounted ? instance : null
}

/** 全音源搜索：逐个插件搜，一个一个都不成功才算失败（部分成功也算成功） */
export async function searchAll(query, page, type) {
  await ensureReady()
  const list = getSortedSearchablePlugins()
  if (!list.length) {
    throw new Error('没有可用的音源插件（先在设置里装一个）')
  }

  const results = await Promise.all(list.map(async function (instance) {
    try {
      const result = await instance.search(query, page, type)
      return { platform: instance.platform, isEnd: result.isEnd, data: result.data, error: '' }
    } catch (err) {
      /* 全音源模式下这个字符串会拼进「所有音源都搜失败了 —— …」，
         不透明的消息（"not a function"）在这里也要带上是谁、在哪一行 */
      const message = describePluginError(err, instance.platform)
      console.log('[pluginManager] 音源 ' + instance.platform + ' 搜索失败: ' + message)
      return { platform: instance.platform, isEnd: true, data: [], error: message }
    }
  }))

  let anyOk = false
  const sources = []
  const errors = []
  for (let i = 0; i < results.length; i++) {
    if (results[i].error) errors.push(results[i].platform + ': ' + results[i].error)
    else anyOk = true
    sources.push({ platform: results[i].platform, isEnd: results[i].isEnd, data: results[i].data, error: results[i].error })
  }
  if (!anyOk && errors.length) {
    throw new Error('所有音源都搜失败了 —— ' + errors.join('；'))
  }
  return { sources: sources, errors: errors, query: String(query || '') }
}

/**
 * 只搜一个音源（搜索页顶部那排音源按钮选中某一个时用）。
 *
 * 与 searchAll 的差别不只是「少搜几个」：**单音源的失败要直接抛出去**。
 * 全音源时某个音源报错可以悄悄记进 errors 继续用别人的结果，
 * 但用户明确点了「网易云」，那就必须告诉他网易云为什么没结果，
 * 否则表现成「点了这个音源什么都没有」，看起来像按钮坏了。
 *
 * @returns {Promise<{sources:Array, errors:Array, query:string}>} 与 searchAll 同形
 */
export async function searchPlatform(platform, query, page, type) {
  await ensureReady()
  const instance = plugins[String(platform || '')]
  if (!instance) throw new Error('没有这个音源插件：' + String(platform || '（空）'))
  if (instance.hasMethod && !instance.hasMethod('search')) {
    throw new Error('这个插件不支持搜索：' + instance.platform)
  }
  try {
    const result = await instance.search(query, page, type)
    return {
      sources: [{ platform: instance.platform, isEnd: result.isEnd, data: result.data, error: '' }],
      errors: [],
      query: String(query || '')
    }
  } catch (err) {
    const message = (err && err.message) || String(err)
    /* 抛之前记一条日志：界面上只有一句话，排查时还是要看得到原始错误。
       消息不透明（"not a function" 这种）时 describePluginError 会附上插件栈帧。 */
    console.log('[pluginManager] 音源 ' + instance.platform + ' 搜索失败: ' + describePluginError(err, instance.platform))
    throw new Error(instance.platform + ' 搜索失败：' + message)
  }
}

/** 声明了 importMusicSheet 的插件（歌单导入只该问这些） */
export function getSortedImportablePlugins() {
  const all = getSortedSearchablePlugins()
  const out = []
  for (let i = 0; i < all.length; i++) {
    if (all[i].hasMethod && all[i].hasMethod('importMusicSheet')) out.push(all[i])
  }
  return out
}

/**
 * 从一条链接导入歌单。
 *
 * 两种用法：
 *  - **不传 `platform`**：每个支持的插件都试一遍，谁认领算谁的。这是歌单页
 *    「导入歌单」按钮走的路 —— 用户手上只有一条链接（音乐 App 的分享链接），
 *    哪条链接归哪个音源是插件的私事，用户不该知道、也记不住。
 *  - **传 `platform`**：只问那一个插件。这是音源页每个音源旁边的「导入歌单」
 *    按钮走的路 —— 用户已经明确点了某个音源，那就别再拿别的音源去试，
 *    试了反而危险（链接本来该归 A，B 却半路认领走了）。
 *
 * 不传 platform 时**串行**是故意的：并发问五个插件会同时打五路网络，
 * 这台设备扛不住，而且多数会立刻失败。
 *
 * 失败时返回 ok:false + 每个试过的插件的原话，界面照着显示即可
 * （常见的是「插件没实现导入」与「链接格式不对」两类，要能分得清）。
 *
 * @param {string} urlLike 分享链接
 * @param {string} [type] 搜索类型，一般不用传
 * @param {string} [platform] 指定音源；空 = 挨个试
 * @returns {Promise<{ok:boolean, platform:string, url:string, rows:Array,
 *                    sheetItem:Object|null, size:number, errors:Array, error:string}>}
 */
export async function importSheetFromUrl(urlLike, type, platform) {
  await ensureReady()
  const text = String(urlLike == null ? '' : urlLike).trim()
  const fail = function (message, errors) {
    return { ok: false, platform: '', url: text, rows: [], sheetItem: null, size: 0, errors: errors || [], error: message }
  }
  if (!text) return fail('请先粘贴歌单链接')

  const want = String(platform == null ? '' : platform).trim()
  let list
  if (want) {
    /*
     * 指定了音源：**只问它一个**，而且先把它到底支不支持讲清楚。
     * 这里刻意不走 getSortedImportablePlugins() —— 那是「所有支持导入的插件」，
     * 拿它来兜底会把用户明确点的那一个音源悄悄换成别人。
     */
    const instance = plugins[want]
    if (!instance) {
      return fail('没找到音源「' + want + '」（可能已经被删掉了）')
    }
    if (!instance.hasMethod || !instance.hasMethod('importMusicSheet')) {
      return fail(instance.platform + ' 不支持导入歌单（插件没实现 importMusicSheet）')
    }
    list = [instance]
  } else {
    list = getSortedImportablePlugins()
    if (!list.length) {
      return fail('已装的音源都不支持导入歌单（插件需要实现 importMusicSheet）')
    }
  }

  const errors = []
  for (let i = 0; i < list.length; i++) {
    const instance = list[i]
    let rows = []
    try {
      rows = await instance.importMusicSheet(text, type)
    } catch (err) {
      const message = (err && err.message) || String(err)
      errors.push(instance.platform + '：' + message)
      continue
    }
    if (!rows || !rows.length) {
      errors.push(instance.platform + '：没能从这条链接里解析出歌曲')
      continue
    }
    return {
      ok: true,
      platform: instance.platform,
      url: text,
      rows: rows.slice(0, SHEET_MAX_TRACKS),
      /*
       * 插件吐回来的第一条曲目里通常带着 sheetId / albumId 这类字段，
       * 但**它不是一个歌单对象**。详情用到的入参由 services/musicfree.js
       * 按 MusicFree 的惯例拼（platform + id + title），这里不猜。
       */
      sheetItem: null,
      size: rows.length,
      errors: errors,
      error: ''
    }
  }

  /* 指定了音源时，措辞要落在那个音源身上 —— 用户点的就是它，
     说「试过：a、b、c」会让人以为我们拿别的音源去试了 */
  return fail((want ? want + ' 没能从这条链接里解析出歌曲'
    : '这条链接没有音源认得出来（试过：' +
      list.map(function (p) { return p.platform }).join('、') + '）'), errors)
}

/**
 * 取歌单详情（分页）。传进来的 sheetItem 必须是当初插件给的那个对象
 * （或它的一份可序列化副本）—— 插件按里面的 id 去请求，少字段就取不回来。
 *
 * @returns {Promise<{ok:boolean, isEnd:boolean, sheetItem:Object|null, rows:Array, error:string}>}
 */
export async function fetchSheetInfo(platform, sheetItem, page) {
  await ensureReady()
  const instance = plugins[String(platform || '')]
  if (!instance) {
    return { ok: false, isEnd: true, sheetItem: null, rows: [], error: '这个歌单所属的音源插件已经没了：' + String(platform || '') }
  }
  if (!instance.hasMethod || !instance.hasMethod('getMusicSheetInfo')) {
    return { ok: false, isEnd: true, sheetItem: null, rows: [], error: instance.platform + ' 不支持取歌单详情' }
  }
  try {
    const result = await instance.getMusicSheetInfo(sheetItem, page)
    return {
      ok: true,
      isEnd: result.isEnd === true,
      sheetItem: result.sheetItem || sheetItem || null,
      rows: result.data || [],
      error: ''
    }
  } catch (err) {
    const message = (err && err.message) || String(err)
    console.log('[pluginManager] 取歌单详情失败 ' + instance.platform + ': ' + describePluginError(err, instance.platform))
    return { ok: false, isEnd: true, sheetItem: null, rows: [], error: instance.platform + '：' + message }
  }
}

/** 榜单目录（每个支持的插件一份，给歌单页的「榜单」入口用） */
export async function fetchTopLists() {
  await ensureReady()
  const all = getSortedSearchablePlugins()
  const out = []
  const errors = []
  for (let i = 0; i < all.length; i++) {
    const instance = all[i]
    if (!instance.hasMethod || !instance.hasMethod('getTopLists')) continue
    try {
      const groups = await instance.getTopLists()
      out.push({ platform: instance.platform, groups: Array.isArray(groups) ? groups : [] })
    } catch (err) {
      errors.push(instance.platform + '：' + ((err && err.message) || err))
    }
  }
  return { lists: out, errors: errors }
}

/* ------------------------------------------------------------------ */
/* 对外：安装 / 卸载 / 更新                                            */
/* ------------------------------------------------------------------ */

/**
 * 安装一个插件。
 *
 * 从 URL 安装时**先下到插件目录里的临时文件、再读回来**，而不是用 `fetch` 拿字符串：
 *   1. 下载是**原生同步调用**（`custom.Fetch.download`），不依赖任何跨线程事件 ——
 *      这台设备上事件推送不可靠，之前「一直显示下载中」就卡在这一层；
 *   2. 落地路径看得见（`/userdisk/musicfree`），失败时用户能自己去翻；
 *   3. 下完先校验再改名，坏文件不会留在插件目录里。
 *
 * @param {Object} options
 *   - {string} [url]   插件地址（联网拉取）
 *   - {string} [code]  插件源码（本地粘贴 / 从文件读出来的）
 *   - {boolean} [enabled=true]
 *   - {boolean} [overwrite=false] 同 platform 已存在时是否覆盖
 *   - {Function} [onStage]  (text) => void 每一步都报一下，界面据此显示进度
 *   - {Function} [onProgress] (received, total) => void
 * @returns {Promise<{ ok:boolean, duplicated:boolean, updated:boolean, platform:string, hash:string, error:string, path:string }>}
 */
export async function installPlugin(options) {
  const opts = options || {}
  const stage = isFn(opts.onStage) ? opts.onStage : function () {}
  let code = typeof opts.code === 'string' ? opts.code : ''
  const srcUrl = String(opts.url || '')

  if (!code && !srcUrl) throw new Error('installPlugin: 需要 url 或 code')

  const target = await ensurePluginDir()
  if (!target) throw new Error('没有可写的插件目录')
  const fs = await fsApi()
  if (!fs) throw new Error('没有可用的文件接口，无法保存插件')

  /* ---------- 1. 取插件源码 ---------- */
  let downloadedPath = ''
  if (!code) {
    const tempName = TEMP_PREFIX + nowMs() + '.js'
    downloadedPath = joinPath(target, tempName)
    stage('下载插件到 ' + downloadedPath)

    let result = null
    try {
      result = await downloadFile({
        url: srcUrl,
        path: downloadedPath,
        timeout: PLUGIN_DOWNLOAD_TIMEOUT,
        sync: true,
        onProgress: opts.onProgress
      })
    } catch (err) {
      throw new Error('下载插件失败：' + ((err && err.message) || err))
    }
    if (!result || !result.ok) {
      throw new Error('下载插件失败：' + ((result && result.error) || '未知原因') +
        (result && result.status ? '（HTTP ' + result.status + '）' : ''))
    }

    stage('读取插件（' + (result.size || 0) + ' 字节）')
    code = await readTextAt(fs, downloadedPath)
    if (!code.trim()) {
      await removeFileQuiet(fs, downloadedPath)
      throw new Error('下载到的插件是空文件（地址可能不是插件源码）')
    }
  }

  if (!code.trim()) throw new Error('插件内容为空')

  const hash = shortHash(code)
  const fileName = hash + '.js'
  const finalPath = joinPath(target, fileName)

  /* 内容已在库里 —— 直接当成功返回，不当错误（用户重复点安装是常事） */
  const duplicate = findRecordByHash(hash)
  if (duplicate && !opts.overwrite) {
    if (downloadedPath) await removeFileQuiet(fs, downloadedPath)
    stage('这个插件已经装过了')
    return {
      ok: true, duplicated: true, updated: false,
      platform: duplicate.platform, hash: hash, error: '', path: finalPath
    }
  }

  /* 先挂一次确认是合法插件，再落盘 —— 坏文件不该进插件目录 */
  stage('检查插件代码')
  const probe = createPlugin({ code: code, define: { hash: hash, file: fileName, srcUrl: srcUrl } })
  probe.mount()
  if (probe.state !== PLUGIN_STATE.Mounted) {
    if (downloadedPath) await removeFileQuiet(fs, downloadedPath)
    throw new Error('插件加载失败：' + (probe.error || '未知原因'))
  }

  const record = normalizeRecord({
    platform: probe.platform,
    hash: hash,
    file: fileName,
    version: probe.version,
    srcUrl: srcUrl || probe.srcUrl,
    author: probe.author,
    description: probe.description,
    enabled: opts.enabled === false ? false : true,
    addedAt: nowMs(),
    updatedAt: nowMs(),
    userVariables: (opts.userVariables && typeof opts.userVariables === 'object') ? opts.userVariables : {}
  })

  /* 同 platform 的老插件：先把旧实例摘掉，避免新旧两个实例同时存在 */
  const old = findRecordByPlatform(record.platform)
  let oldFile = ''
  if (old) {
    oldFile = old.file
    record.addedAt = old.addedAt || record.addedAt
    /* 用户变量跟着 platform 走，升级不该把 Cookie 弄丢 */
    if (!opts.userVariables && old.userVariables) record.userVariables = old.userVariables
    if (opts.enabled === undefined) record.enabled = old.enabled !== false
    dropPlugin(old.platform)
  }

  /* ---------- 2. 落盘 ---------- */
  stage('写入 ' + finalPath)
  let savedFile = fileName
  if (downloadedPath) {
    /*
     * 已经下到目录里了：再按内容指纹写一份正式文件（等价 rename；
     * 文件接口没有 mv，所以是读 + 写 + 删）。
     * 写不进去（目录只读之类）时**保留下下来的那份**，让这次安装仍然可用。
     */
    const ok = await writeFileVerified(fs, finalPath, code)
    if (ok) {
      await removeFileQuiet(fs, downloadedPath)
    } else {
      savedFile = baseName(downloadedPath)
      console.log('[pluginManager] 正式文件写不进去，改用下载下来的那份: ' + savedFile)
    }
  } else if (!(await writeFileVerified(fs, finalPath, code))) {
    /* 源码安装且写不进去：只留在内存里（本次会话可用，重启会丢） */
    console.log('[pluginManager] 插件文件写入失败，仅保留在内存里: ' + fileName)
    savedFile = ''
  }
  if (savedFile && savedFile !== fileName) record.file = savedFile

  if (old) removeRecord(old.platform)
  records.push(record)
  putPlugin(record, code)

  /* 新文件写成功、清单也更新成功后，才删旧文件 */
  await saveIndex()
  if (oldFile && oldFile !== fileName && fs && target) {
    try {
      if (isFn(fs.removeFile)) await fs.removeFile(joinPath(target, oldFile))
    } catch (err) { /* 删不掉最多留个孤儿文件，下次 setup 会恢复它 —— 无所谓 */ }
  }

  emit('install', { platform: record.platform, hash: hash })
  return {
    ok: true, duplicated: false, updated: !!old,
    platform: record.platform, hash: hash, error: ''
  }
}

/** 从 URL 安装（语义化包装，便于调用处表意） */
export async function installPluginFromUrl(url, options) {
  const opts = Object.assign({}, options || {}, { url: String(url || '') })
  return installPlugin(opts)
}

/** 从源码安装 */
export async function installPluginFromCode(code, options) {
  const opts = Object.assign({}, options || {}, { code: String(code || '') })
  return installPlugin(opts)
}

/**
 * 从插件目录里的一个文件安装（手动把 .js 拷进去之后用）。
 *
 * 这条路完全不需要网络 —— 联网不通时它就是唯一的办法：
 * 把插件文件放进 `/userdisk/musicfree`，再点首页的「重新扫描插件目录」。
 * （`setup()` 的孤儿文件恢复也会自动认领，这个函数是给「指定某一个文件」用的。）
 */
export async function installPluginFromFile(path, options) {
  const fs = await fsApi()
  if (!fs) throw new Error('没有可用的文件接口')
  const filePath = String(path || '')
  if (!filePath) throw new Error('installPluginFromFile: 缺少路径')

  const code = await readTextAt(fs, filePath)
  if (!code.trim()) throw new Error('文件是空的：' + filePath)

  return installPlugin(Object.assign({}, options || {}, { code: code }))
}

/**
 * 卸载插件：清单、文件、内存实例一起清。
 * 即使文件删不掉也**不阻止**卸载 —— 清单里没它了，setup 就不会再加载，
 * 留着个孤儿文件最多占几 KB。
 */
export async function uninstallPlugin(platform) {
  await ensureReady()
  const key = String(platform || '')
  const rec = findRecordByPlatform(key)
  if (!rec) return { ok: false, error: '没有这个插件：' + key }

  removeRecord(key)
  dropPlugin(key)

  const target = await resolvePluginDir()
  const fs = target ? await fsApi() : null
  let fileRemoved = false
  if (fs && target) {
    try {
      if (isFn(fs.removeFile)) fileRemoved = !!(await fs.removeFile(joinPath(target, rec.file)))
    } catch (err) {
      fileRemoved = false
    }
  }

  await saveIndex()
  emit('uninstall', { platform: key })
  return { ok: true, fileRemoved: fileRemoved, error: '' }
}

/**
 * 更新插件：从记录里的 srcUrl 重新拉一份。
 * 内容没变就什么都不做（省一次写盘，也保住 mediaSource 缓存）。
 */
export async function updatePlugin(platform) {
  await ensureReady()
  const key = String(platform || '')
  const rec = findRecordByPlatform(key)
  if (!rec) return { ok: false, updated: false, error: '没有这个插件：' + key }
  if (!rec.srcUrl) return { ok: false, updated: false, error: '这个插件没有来源地址（srcUrl），没法更新' }

  /* 走和安装同一条路：下到目录里再读回来（不依赖 fetch 的字符串与事件） */
  const tempPath = joinPath(await ensurePluginDir(), TEMP_PREFIX + nowMs() + '.js')
  const fs = await fsApi()
  let code = ''
  try {
    const result = await downloadFile({
      url: rec.srcUrl,
      path: tempPath,
      timeout: PLUGIN_DOWNLOAD_TIMEOUT,
      sync: true
    })
    if (!result || !result.ok) throw new Error((result && result.error) || '下载失败')
    code = await readTextAt(fs, tempPath)
  } finally {
    if (fs) await removeFileQuiet(fs, tempPath)
  }
  if (!code.trim()) throw new Error('下载到的插件内容为空')

  const hash = shortHash(code)
  if (hash === rec.hash && !rec.missing) {
    logger('插件已是最新（内容指纹未变）')
    return { ok: true, updated: false, platform: key, hash: hash, error: '' }
  }

  const result = await installPlugin({
    code: code,
    url: rec.srcUrl,
    overwrite: true,
    enabled: rec.enabled,
    userVariables: rec.userVariables
  })
  emit('update', { platform: key, hash: hash })
  return { ok: true, updated: true, platform: result.platform, hash: hash, error: '' }
}

function logger(text) {
  console.log('[pluginManager] ' + text)
}

function findRecordByHash(hash) {
  for (let i = 0; i < records.length; i++) {
    if (records[i].hash === hash) return records[i]
  }
  return null
}

function findRecordByPlatform(platform) {
  for (let i = 0; i < records.length; i++) {
    if (records[i].platform === platform) return records[i]
  }
  return null
}

function removeRecord(platform) {
  for (let i = records.length - 1; i >= 0; i--) {
    if (records[i].platform === platform) records.splice(i, 1)
  }
}

/* ------------------------------------------------------------------ */
/* 对外：启用 / 变量                                                   */
/* ------------------------------------------------------------------ */

export async function setPluginEnabled(platform, enabled) {
  await ensureReady()
  const rec = findRecordByPlatform(String(platform || ''))
  if (!rec) return { ok: false, error: '没有这个插件：' + platform }
  rec.enabled = enabled !== false
  const instance = plugins[rec.platform]
  if (instance) instance.enabled = rec.enabled
  await saveIndex()
  emit('enable', { platform: rec.platform, enabled: rec.enabled })
  return { ok: true, enabled: rec.enabled, error: '' }
}

/** 用户变量（Cookie / 音质偏好之类），存清单里，随插件走 */
export function getUserVariables(platform) {
  const rec = findRecordByPlatform(String(platform || ''))
  return rec ? rec.userVariables : {}
}

export async function setUserVariables(platform, variables) {
  await ensureReady()
  const rec = findRecordByPlatform(String(platform || ''))
  if (!rec) return { ok: false, error: '没有这个插件：' + platform }
  rec.userVariables = (variables && typeof variables === 'object') ? variables : {}
  const instance = plugins[rec.platform]
  if (instance) instance.userVariables = rec.userVariables
  await saveIndex()
  emit('variables', { platform: rec.platform })
  return { ok: true, error: '' }
}

/** 手动调整展示顺序：按传入的 platform 数组重排，未提到的排在后面 */
export async function setPluginOrder(order) {
  await ensureReady()
  const list = Array.isArray(order) ? order : []
  const picked = []
  for (let i = 0; i < list.length; i++) {
    const rec = findRecordByPlatform(String(list[i]))
    if (rec && picked.indexOf(rec) < 0) picked.push(rec)
  }
  for (let i = 0; i < records.length; i++) {
    if (picked.indexOf(records[i]) < 0) picked.push(records[i])
  }
  records = picked
  await saveIndex()
  emit('order', {})
  return { ok: true, error: '' }
}

/* ------------------------------------------------------------------ */
/* 对外：诊断                                                          */
/* ------------------------------------------------------------------ */

/** 一览：给诊断页直接用（同步，不含任何 IO） */
export function getManagerInfo() {
  const list = []
  let mounted = 0
  let failed = 0
  let missing = 0

  for (let i = 0; i < records.length; i++) {
    const rec = records[i]
    const instance = plugins[rec.platform]
    if (rec.missing) missing++
    if (instance && instance.state === PLUGIN_STATE.Mounted) mounted++
    else if (!rec.missing) failed++
    list.push({
      platform: rec.platform,
      hash: rec.hash,
      file: rec.file,
      version: rec.version || (instance ? instance.version : ''),
      srcUrl: rec.srcUrl,
      author: rec.author || (instance ? instance.author : ''),
      description: rec.description || (instance ? instance.description : ''),
      enabled: rec.enabled !== false,
      missing: rec.missing === true,
      state: instance ? instance.state : 'NotLoaded',
      error: instance ? instance.error : '',
      methods: instance ? instance.supportedMethods() : []
    })
  }

  return {
    ready: ready,
    dir: dir,
    count: records.length,
    mounted: mounted,
    failed: failed,
    missing: missing,
    plugins: list
  }
}

/** 把内存里的 KV 立刻写盘（切后台/退出前调用） */
export function flushAll() {
  try {
    flushStorage(true)
  } catch (err) { /* 忽略 */ }
}

/** 清空内存态（仅测试用；不动磁盘） */
export function resetManagerForTest() {
  const keys = Object.keys(plugins)
  for (let i = 0; i < keys.length; i++) delete plugins[keys[i]]
  records = []
  dir = ''
  ready = false
  setupPromise = null
}

export default {
  setup: setup,
  installPlugin: installPlugin,
  installPluginFromUrl: installPluginFromUrl,
  installPluginFromCode: installPluginFromCode,
  uninstallPlugin: uninstallPlugin,
  updatePlugin: updatePlugin,
  getPlugins: getPlugins,
  getPlugin: getPlugin,
  getEnabledPlugins: getEnabledPlugins,
  getSortedSearchablePlugins: getSortedSearchablePlugins,
  getByMedia: getByMedia,
  searchAll: searchAll,
  setPluginEnabled: setPluginEnabled,
  getUserVariables: getUserVariables,
  setUserVariables: setUserVariables,
  subscribe: subscribe,
  getManagerInfo: getManagerInfo
}

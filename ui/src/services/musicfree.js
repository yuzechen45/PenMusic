/**
 * MusicFree 模式（在线音源）—— 插件管理 + 搜索 + 在线播放。
 *
 * ## 三条铁律
 *
 * 1. **本地播放仍是主模式**。本文件只在「实验室 + MusicFree」都开着时被调用，
 *    首页以外的任何页面、以及本地曲库那一套流程都不知道它的存在。
 * 2. **播放复用现有 `services/player.js`，一行都没改它**。在线音频对它来说只是
 *    「一个路径」：要么是 http(s) 直链，要么是下到本地的文件。播放列表用的是
 *    同一个 `setPlaylist`，进度/倍速/拖动/蓝牙那一整套能力原样吃到。
 * 3. **在线音频两条路，按可靠性排序**（PulseBox 用的是第一条）：
 *      ① 直链：把插件给的 URL 直接交给现有引擎 —— 引擎是
 *         `ffmpeg -i <地址> | aplay`，ffmpeg 带 `--enable-network`，秒开、能拖进度；
 *      ② 下载后本地播：插件要求自定义请求头（Referer / UA / Cookie）、
 *         或者直链放不出来时，用原生 libcurl 把文件下到缓存目录再交给引擎 ——
 *         走的是**已在真机上验证过的本地播放链路**，一定能放。
 *    直链失败会被引擎如实报出来（启动后 180ms 存活确认），所以①→②的切换
 *    是有依据的，不是「大概也许」。
 *
 * ## 与首页的分工
 *
 * 本文件只做「数据 + 播放」，不碰任何 UI。首页负责把返回的行渲染出来。
 */

import player from './player.js'
import { getPlatform, toLocalUrl } from './platform.js'
import { downloadFile } from '../adapter/http.js'
import { sha256 } from '../vendor/hash.js'
/*
 * 下面这一串导入**故意不写别名**。
 *
 * 曾经写成 `searchPlatform as searchOnePlatform`，结果运行期 ReferenceError：
 * 本项目测试用的模块加载器（.tools_tmp/test-musicfree.js 的 loadModule）
 * 是把 import 整段删掉、再把导出名原样塞进 sandbox 的 —— 别名会让调用点
 * 留成一个谁都没定义的名字。所以这里的名字与 pluginManager 的导出名一一对应。
 *
 * 另外：**导入块里不要写注释**。`.tools_tmp/check-refs.js` 判断「这个名字有没有
 * 定义」时会按逗号切分导入块，注释里只要出现 as 字样就会把名字切坏，报
 * 「未定义却被调用: searchPlatform」这种假警报。注释一律写在 import 之外。
 */
import {
  setup as setupPlugins,
  refresh as refreshPlugins,
  installPluginFromUrl,
  installPluginFromCode,
  installPluginFromFile,
  uninstallPlugin,
  setPluginEnabled,
  getSortedSearchablePlugins,
  getByMedia,
  getManagerInfo,
  resolveStoreDir,
  pluginDirInfo,
  searchAll,
  searchPlatform,
  getSheets,
  getSheet,
  putSheet,
  updateSheet,
  removeSheet,
  importSheetFromUrl,
  fetchSheetInfo,
  fetchTopLists
} from '../core/pluginManager.js'
import { parsePluginLyric } from '../core/lrcParser.js'

/** 在线缓存目录名（数据目录下）：下到本地的音频 / 封面 / 歌词都放这里 */
export const ONLINE_DIR_NAME = 'online'
/** 缓存文件上限：超过就按修改时间删最旧的（词典笔磁盘不大） */
export const MAX_CACHE_FILES = 40
/**
 * **起播后不再后台预取后面的歌**（默认 0 = 关）。
 *
 * 曾经是 4：起播后把后面几首的播放地址取好，点「下一首」不卡一下。
 * 但取址对一部分音源意味着**真的去下载**（插件要求自定义请求头时，
 * 引擎只吃一个路径、带不了头，只能先下到本地），表现为
 * 「play 之后它自己一直在下后面的歌、占带宽也占磁盘」。
 * 现在一律不预取：要哪首才取哪首，想留下就显式点「下载」。
 * 留着这个开关是为了以后想恢复时改一个数就行（不要改成隐式行为）。
 */
export const PRE_RESOLVE_AHEAD = 0
/** 封面 / 歌词这类附属资源的等待上限（毫秒）：超时就先播，不能让它们拖住起播 */
export const META_WAIT_MS = 2500
/**
 * 一次给多少行补封面（首页搜索结果用，见 `loadRowCovers`）。
 *
 * 封面是**一张一张串行下**的，不并发：翻到第 2 页时只补新出现的那一批，
 * 已经下过的行会被 `row.cover` 非空直接跳过（等于命中缓存）。
 * 30 约等于一页结果，所以正常情况下点一次「搜索」就把当前这页补齐。
 */
export const ROW_COVER_LIMIT = 30

/**
 * 显式下载（用户点「下载」）的落盘目录 —— 音乐目录，
 * 下完就是一首普通本地曲目，重新扫描曲库就能看到（能排序/加歌词/放本地列表里听）。
 */
export const DOWNLOAD_DIR = '/userdisk/Music'

/**
 * 允许落盘的音频扩展名。**必须与 library.js 的 AUDIO_EXTS 一脉相承**，
 * 但不能直接引用它（会把整个本地曲库模块拉进在线包）。
 * 目录里出现别的后缀时（例如音源给的是 .m4a 之外的冷门容器），
 * 宁可报错让用户知道，也不要写一个本地扫描不认的文件。
 */
export const DOWNLOAD_EXTS = [
  'mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'ape', 'wma', 'mp2', 'mpga', 'm4b'
]

/** 可选音质（MusicFree 的 quality 取值） */
export const QUALITY_OPTIONS = [
  { value: 'standard', label: '标准' },
  { value: 'high', label: '高' },
  { value: 'super', label: '无损' }
]

let quality = 'standard'
let hookBound = false
/** 当前这次播放用的「播放器条目」列表（player 持有的是同一批对象引用） */
let activeViews = []
/** 正在后台预解析的下标，避免重复起任务 */
let resolving = Object.create(null)

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function nowMs() {
  return new Date().getTime()
}

function shortHash(text) {
  return sha256(String(text)).slice(0, 16)
}

function joinPath(base, name) {
  if (!base) return name
  return base.charAt(base.length - 1) === '/' ? base + name : base + '/' + name
}

async function fsApi() {
  try {
    const platform = await getPlatform()
    return (platform && platform.fs) || null
  } catch (err) {
    return null
  }
}

/** 在线缓存目录；拿不到数据目录时退到 /tmp（重启会丢，但总比不能播强） */
export async function cacheDir() {
  const base = await resolveStoreDir()
  return base ? joinPath(base, ONLINE_DIR_NAME) : '/tmp/mlp-online'
}

/** 从 URL 里猜扩展名（决定缓存文件名，也影响 ffmpeg 的探测） */
function extFromUrl(url) {
  const text = String(url || '').split('?')[0].split('#')[0]
  const at = text.lastIndexOf('.')
  if (at < 0) return ''
  const ext = text.slice(at + 1).toLowerCase()
  return /^[a-z0-9]{2,5}$/.test(ext) ? ext : ''
}

/** 时长归一化：插件给的可能是毫秒（MusicFree 两种都有） */
function normalizeDuration(value) {
  const n = Number(value) || 0
  if (n <= 0) return 0
  return n > 10000 ? Math.round(n / 1000) : Math.round(n)
}

/* ------------------------------------------------------------------ */
/* 插件管理                                                            */
/* ------------------------------------------------------------------ */

/** 初始化（幂等）：扫描插件目录、装配插件对象 */
export async function init() {
  const info = await setupPlugins()
  bindPlayerHook()
  return info
}

/** 插件列表（给首页渲染用） */
export async function plugins() {
  const info = getManagerInfo()
  return info.plugins || []
}

export function managerInfo() {
  return getManagerInfo()
}

/** 重新扫描插件目录（用户自己往目录里丢过文件时用） */
export async function reload() {
  const info = await refreshPlugins()
  return info.plugins || []
}

/**
 * 安装插件。
 * @param {Object} options { url } 或 { code }
 * @param {Object} [hooks] { onStage(text), onProgress(received,total) }
 * @returns {Promise<{ok,platform,duplicated,updated,error}>}
 */
export async function install(options, hooks) {
  const opts = options || {}
  const callbacks = {
    onStage: (hooks && hooks.onStage) || null,
    onProgress: (hooks && hooks.onProgress) || null
  }
  if (opts.code) {
    return installPluginFromCode(String(opts.code), callbacks)
  }
  if (!opts.url) throw new Error('请填写插件地址，或粘贴插件代码')
  return installPluginFromUrl(String(opts.url), callbacks)
}

/**
 * 从插件目录里的一个文件安装（手动拷进去之后用）。
 * 联网不通时这条路一定能走：文件放进 /userdisk/musicfree，再点「重新扫描」。
 */
export async function installFile(fileName) {
  const info = await pluginDirInfo()
  const name = String(fileName || '')
  if (!name) throw new Error('缺少文件名')
  const path = info.dir.charAt(info.dir.length - 1) === '/' ? info.dir + name : info.dir + '/' + name
  return installPluginFromFile(path)
}

/** 插件目录信息（界面/诊断显示「插件到底放在哪、里面有什么」） */
export async function pluginDir() {
  return pluginDirInfo()
}

export async function remove(platform) {
  return uninstallPlugin(String(platform || ''))
}

export async function setEnabled(platform, enabled) {
  return setPluginEnabled(String(platform || ''), enabled !== false)
}

/** 能搜的音源数量（没插件时首页要显示「先导入插件」） */
export async function searchableCount() {
  return getSortedSearchablePlugins().length
}

/**
 * 能搜的音源列表（搜索页顶部那排按钮用）。
 *
 * 返回的顺序就是 `getSortedSearchablePlugins()` 的顺序（常用音源在前、
 * 同优先级按装的时间），**界面不要自己再排**：那个顺序是用户装插件的顺序，
 * 重排会让按钮位置每次都变，肌肉记忆就没了。
 */
export async function sources() {
  const list = getSortedSearchablePlugins()
  const out = []
  for (let i = 0; i < list.length; i++) {
    out.push({
      platform: list[i].platform,
      /** 插件自己声明的名字（可能没有，界面回退到 platform） */
      name: String((list[i].define && (list[i].define.name || list[i].define.displayName)) || '') || list[i].platform,
      /** 插件图标地址（多数插件没声明，界面就画首字母） */
      icon: String((list[i].define && (list[i].define.icon || list[i].define.srcUrl)) || '')
    })
  }
  return out
}

export function getQuality() {
  return quality
}

export function setQuality(value) {
  const text = String(value || '')
  const hit = QUALITY_OPTIONS.filter(function (item) { return item.value === text })[0]
  quality = hit ? hit.value : 'standard'
  return quality
}

/** 清掉在线缓存目录里的文件（设置页/首页「清理缓存」用） */
export async function clearCache() {
  const dir = await cacheDir()
  const fs = await fsApi()
  if (!fs || typeof fs.list !== 'function') return 0
  let entries = []
  try {
    entries = await fs.list(dir)
  } catch (err) {
    return 0
  }
  let removed = 0
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].dir) continue
    try {
      if (typeof fs.removeFile === 'function' && await fs.removeFile(entries[i].path)) removed++
    } catch (err) { /* 删不掉就算了 */ }
  }
  return removed
}

/** 缓存文件太多时删最旧的（每次下载后调一次，代价很小） */
async function pruneCache() {
  const dir = await cacheDir()
  const fs = await fsApi()
  if (!fs || typeof fs.list !== 'function' || typeof fs.removeFile !== 'function') return
  let entries = []
  try {
    entries = await fs.list(dir)
  } catch (err) {
    return
  }
  const files = entries.filter(function (e) { return !e.dir })
  if (files.length <= MAX_CACHE_FILES) return
  files.sort(function (a, b) { return (Number(a.mtime) || 0) - (Number(b.mtime) || 0) })
  const extra = files.length - MAX_CACHE_FILES
  for (let i = 0; i < extra; i++) {
    try {
      await fs.removeFile(files[i].path)
    } catch (err) { /* 忽略 */ }
  }
}

/* ------------------------------------------------------------------ */
/* 搜索                                                                */
/* ------------------------------------------------------------------ */

/**
 * 把插件条目变成首页能直接渲染的一行。
 * 各插件的字段名不完全一样，这里统一一遍（MusicFree 自己也做这件事）。
 */
export function toRow(item) {
  const it = item || {}
  const platform = String(it.platform || '')
  const id = String(it.id === undefined || it.id === null ? '' : it.id)
  return {
    key: platform + '::' + (id || String(it.title || '')),
    platform: platform,
    id: id,
    title: String(it.title || it.name || '未知歌曲'),
    artist: String(it.artist || it.singer || ''),
    album: String(it.album || ''),
    /*
     * `cover` 是**已经下到本地**的封面（file://），一开始是空的。
     * 在线封面地址放在 coverUrl：渲染器的 <image> 能不能直接吃 http 没验证过，
     * 而「没有封面」是已知能正确显示的占位状态（CoverArt 会画唱片），
     * 所以先空着 —— 搜索结果里由 `loadRowCovers()` 在后台一张张下好再填，
     * 下不到的保持空串（列表显示唱片占位，不会出现加载不出来的空白框）。
     */
    cover: '',
    coverUrl: String(it.artwork || it.cover || it.albumArt || ''),
    /** 卡片右下角那行小字：本地曲目显示格式（MP3），在线曲目显示 ONLINE */
    ext: 'online',
    duration: normalizeDuration(it.duration),
    item: it
  }
}

/**
 * 搜索。
 *
 * @param {string} keyword
 * @param {number} [page]
 * @param {Object} [options] `{ platform }`：只搜这一个音源（搜索页顶部按钮选了某个音源时）；
 *        不传或传 `''` = 搜全部启用的音源（按钮组里的「全部」）。
 * @returns {Promise<{rows:Array, errors:Array, sources:number, platform:string}>}
 */
export async function search(keyword, page, options) {
  const text = String(keyword || '').trim()
  if (!text) return { rows: [], errors: [], sources: 0, platform: '' }

  const opts = options || {}
  const platform = String(opts.platform || '')
  const at = Number(page) > 0 ? Number(page) : 1
  /*
   * 单音源走 searchPlatform：它在音源报错时**直接抛**，而不是像 searchAll 那样
   * 把错误藏进 errors 里返回空列表 —— 用户点的是具体某个音源，
   * 我们必须把「这个音源为什么没结果」原样告诉他，否则看起来就是按钮坏了。
   */
  const result = platform
    ? await searchPlatform(platform, text, at, 'music')
    : await searchAll(text, at, 'music')

  const rows = []
  for (let i = 0; i < result.sources.length; i++) {
    const source = result.sources[i]
    const list = source.data || []
    for (let j = 0; j < list.length; j++) {
      if (!list[j]) continue
      if (!list[j].platform) list[j].platform = source.platform
      rows.push(toRow(list[j]))
    }
  }
  return { rows: rows, errors: result.errors || [], sources: result.sources.length, platform: platform }
}

/* ------------------------------------------------------------------ */
/* 歌单                                                                */
/* ------------------------------------------------------------------ */

/**
 * 已导入的歌单列表（歌单页第一屏）。
 * 每项：`{id,title,platform,url,size,cover,pluginReady,createdAt,isEnd}`。
 * 返回的是副本，界面直接改它不会污染存储。
 */
export async function sheets() {
  return getSheets()
}

export async function sheet(id) {
  return getSheet(String(id || ''))
}

export async function removeSheetById(id) {
  return removeSheet(String(id || ''))
}

/**
 * 导入一条歌单链接。
 *
 * 不传 `platform`：依次问每个实现了 `importMusicSheet` 的插件，谁认出来就是谁的。
 * 传 `platform`：只问那一个 —— 音源页每个音源旁边的「导入歌单」按钮走这条，
 * 用户已经点了具体音源，就不该再让别的音源半路把链接认领走。
 *
 * 成功之后**立刻落盘**（只存「怎么再取回来」：插件 + 链接 + 标题 + 曲数），
 * 曲目等用户点进去再分页取 —— 几百首全存下来会把这台设备的存储写爆。
 *
 * @param {string} url 分享链接
 * @param {string} [platform] 指定音源；空 = 挨个试
 * @returns {Promise<{ok,sheet,rows,platform,size,error,attempts}>}
 *          `rows` 是插件顺手吐回来的第一批曲目，界面可以立刻显示，也可以丢掉。
 */
export async function importSheet(url, platform) {
  const result = await importSheetFromUrl(String(url || ''), undefined, String(platform || ''))
  if (!result.ok) {
    return { ok: false, sheet: null, rows: [], platform: '', size: 0, error: result.error, attempts: result.errors || [] }
  }

  const rows = (result.rows || []).map(function (row) {
    /* 插件吐回来的条目常常没带 platform（它只认自己那一亩三分地），
       这里按「认领这条链接的音源」补上 —— toRow 的 key 要用它 */
    if (!row.platform) row.platform = result.platform
    return toRow(row)
  })
  /*
   * 歌单标题：插件吐回来的曲目里常带 `sheetTitle` 这类字段，但没有统一约定；
   * 有就用，没有就退到「音源 + 日期」，让用户自己认得出是哪一条。
   * 曲数用导入时拿到的行数（可能只是一部分，详情页会刷新成真实的）。
   */
  const first = (result.rows && result.rows[0]) || {}
  const title = String(first.sheetTitle || first.sheetName || first.playListName || '') ||
    (result.platform + ' 歌单 ' + sheetStamp())

  const saved = await putSheet({
    title: title,
    platform: result.platform,
    url: result.url,
    sheetItem: result.sheetItem || null,
    size: rows.length,
    cover: String(first.artwork || first.cover || ''),
    isEnd: false
  })
  if (!saved.ok) {
    return { ok: false, sheet: null, rows: rows, platform: result.platform, size: rows.length, error: saved.error, attempts: [] }
  }
  return {
    ok: true,
    sheet: saved.sheet,
    replaced: saved.replaced === true,
    rows: rows,
    platform: result.platform,
    size: rows.length,
    error: '',
    attempts: result.errors || []
  }
}

/**
 * 取歌单里的曲目（分页）。
 *
 * `sheetRecord` 必须是 `sheets()` / `importSheet()` 给的那一条 ——
 * 插件按里面的 `sheetItem` 去请求详情。插件给的 `sheetItem` 可能是 null
 * （导入型插件不吐歌单对象），这时用 `platform + id + title` 拼一个：
 * 这是 MusicFree 的惯例，多数插件的 `getMusicSheetInfo` 就认这几个字段。
 */
export async function sheetTracks(sheetRecord, page) {
  const rec = sheetRecord || {}
  const at = Number(page) > 0 ? Number(page) : 1
  const item = rec.sheetItem || {
    id: String(rec.id || ''),
    platform: String(rec.platform || ''),
    title: String(rec.title || ''),
    /* `worksheetId` 是部分插件对「歌单 id」的叫法，一起给上，插件按自己的习惯取 */
    worksheetId: String(rec.id || '')
  }
  const result = await fetchSheetInfo(rec.platform, item, at)
  if (!result.ok) {
    return { ok: false, rows: [], isEnd: true, error: result.error, sheetItem: rec.sheetItem || null }
  }

  const rows = (result.rows || []).map(function (row) {
    if (!row.platform) row.platform = rec.platform
    return toRow(row)
  })

  /*
   * 把插件这次给的 sheetItem 存回去：有些插件第一次请求后才补齐 id 之类的字段，
   * 不存的话第二次「加载更多」又要从零开始猜。
   */
  if (result.sheetItem && rec.id && !rec.sheetItem) {
    try {
      await updateSheet(rec.id, { sheetItem: result.sheetItem, isEnd: result.isEnd === true })
    } catch (err) { /* 存不进去不影响这次显示 */ }
  } else if (rec.id && result.isEnd === true && rec.isEnd !== true) {
    try {
      await updateSheet(rec.id, { isEnd: true })
    } catch (err) { /* 同上 */ }
  }

  return { ok: true, rows: rows, isEnd: result.isEnd === true, error: '', sheetItem: result.sheetItem || null }
}

/**
 * 榜单目录：`[{platform, groups:[{title,data:[{id,title,cover,description,...}]}]}]`。
 * 歌单页的「榜单」标签用；用户点某个榜单时把它当成一个歌单记录导入即可
 * （榜单条目本身就是 `getMusicSheetInfo` 认的那种对象）。
 */
export async function topLists() {
  return fetchTopLists()
}

/** 时间戳后缀（歌单没标题时兜底用），形如 10-02 17:50 */
function sheetStamp() {
  const d = new Date()
  const pad = function (n) { return (n < 10 ? '0' : '') + n }
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

/* ------------------------------------------------------------------ */
/* 在线播放                                                            */
/* ------------------------------------------------------------------ */

/** 把一行搜索结果变成「播放器条目」（player 里存的就是这些对象） */
export function toView(row) {
  return {
    path: '',
    name: row.title,
    title: row.title,
    artist: row.artist,
    album: row.album,
    cover: row.cover || '',
    /** 原始封面地址（下到本地后写进 cover） */
    coverUrl: row.coverUrl || '',
    duration: row.duration || 0,
    /** 卡片右下角那行小字显示成 ONLINE */
    ext: 'online',
    platform: row.platform,
    pluginItem: row.item,
    /** 反查回列表那一行：封面下好之后要同步过去（列表也就能显示封面了） */
    __row: row,
    /** 标记：这条是 MusicFree 曲目（本地文件没有这个字段） */
    __mf: true,
    __state: 'idle',
    __error: ''
  }
}

function isOnlineView(track) {
  return !!(track && track.__mf === true)
}

/**
 * 封面缓存文件用的扩展名。
 *
 * 原先一律写 `.jpg`，而音源给的封面经常是 png —— 名字和内容对不上，
 * 渲染器按什么解码不好赌（本平台声明支持的只有 JPEG/PNG/GIF/BMP）。
 * 所以按地址里的真实后缀走，认不出来才退回 jpg。
 */
const COVER_URL_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'bmp']
function coverExt(url) {
  const ext = extFromUrl(url)
  return COVER_URL_EXTS.indexOf(ext) >= 0 ? ext : 'jpg'
}

/**
 * 缓存文件名：内容身份 + 用途（音频要带扩展名，ffmpeg 会参考它）。
 *
 * `view` 既可能是**播放用的条目**（字段是 `pluginItem`），也可能是
 * **首页那一行**（字段是 `item`）—— 列表封面要在没有播放的情况下也能缓存，
 * 所以两个字段都认。
 */
async function cachePathFor(view, kind, url) {
  const dir = await cacheDir()
  const item = view.pluginItem || view.item
  const ext = kind === 'lrc' ? 'lrc' : (kind === 'cover' ? coverExt(url) : (extFromUrl(url) || 'mp3'))
  const key = String(view.platform) + '|' + String(item && item.id) +
    '|' + (kind === 'audio' ? String(quality) : '') + '|' + String(url).slice(-64)
  return joinPath(dir, shortHash(key) + '.' + ext)
}

async function fileExists(path) {
  const fs = await fsApi()
  if (!fs || typeof fs.exists !== 'function') return false
  try {
    return !!(await fs.exists(path))
  } catch (err) {
    return false
  }
}

/**
 * 取到播放地址（插件给的那一份）。
 * 走的是 core/plugin.js 的五级回退（缓存 → 插件 → qualities → 重试 → 写回缓存）。
 */
async function resolveSource(view) {
  const plugin = getByMedia(view.pluginItem)
  if (!plugin) {
    throw new Error('找不到这首曲目所属的音源插件：' + (view.platform || '未知'))
  }
  const source = await plugin.getMediaSource(view.pluginItem, quality)
  if (!source || !source.url) throw new Error('音源没有返回播放地址')
  return source
}

/** 下载到缓存目录；已存在就直接复用 */
async function downloadToCache(view, url, headers, onProgress) {
  const target = await cachePathFor(view, 'audio', url)
  if (await fileExists(target)) return target
  const result = await downloadFile({
    url: url,
    path: target,
    headers: headers || {},
    timeout: 120,
    onProgress: onProgress
  })
  if (!result.ok) {
    throw new Error(result.error || ('下载失败：HTTP ' + result.status))
  }
  await pruneCache()
  return target
}

/* ------------------------------------------------------------------ */
/* 显式下载（用户点「下载」→ 落到音乐目录）                              */
/* ------------------------------------------------------------------ */

/**
 * 文件名净化。
 *
 * **不能照 store.js 的 safeName 那样把非 ASCII 全换成 `_`** —— 那是存储键的规矩，
 * 用在歌曲名上会把中文歌名整条抹掉（`_ _ _ _.mp3`）。
 * 这里按「文件系统真正不接受的字符」黑名单过滤：斜杠、冒号、星号等一律换成空格，
 * 控制字符直接删，中文/日文/拉丁原样保留。
 */
export function safeMusicName(text, fallback) {
  let name = String(text == null ? '' : text)
  /* 控制字符与换行：直接删（它们是路径分隔以外的另一类麻烦） */
  name = name.replace(/[\u0000-\u001f\u007f]/g, '')
  /* 路径分隔与各家文件系统的保留字符：换成空格而不是删除，
   * 删除会把「A/B」变成「AB」，语义都变了 */
  name = name.replace(/[\\/:*?"<>|]/g, ' ')
  name = name.replace(/\s+/g, ' ').trim()
  /* 结尾的点/空格在部分文件系统上会被悄悄吃掉，导致「下完找不到」 */
  name = name.replace(/[. ]+$/, '')
  if (!name) name = String(fallback || '')
  /* 名字太长会被截断到系统上限（一般是 255 字节，中文一个字 3 字节），
   * 留出扩展名与去重后缀的余量 */
  if (name.length > 80) name = name.slice(0, 80)
  return name
}

/**
 * 从播放地址猜容器扩展名，并**限定在白名单内**。
 *
 * 音源给的地址常常带署名参数（`...mp3?auth=xxx`）甚至没有后缀，
 * 所以先去掉 query/hash 再取扩展名；拿不到就按 mp3。
 * 白名单之外的一律拒绝 —— 写一个本地扫描不认的文件比报错更糟
 * （用户会以为下载成功了，回到曲库却找不到）。
 */
export function downloadExtFor(url) {
  const raw = String(url == null ? '' : url)
  const clean = raw.split('#')[0].split('?')[0]
  const dot = clean.lastIndexOf('.')
  const ext = dot > 0 ? clean.slice(dot + 1).toLowerCase() : ''
  if (DOWNLOAD_EXTS.indexOf(ext) >= 0) return ext
  return ext ? '' : 'mp3'
}

/** 目标音乐目录（可用 options.dir 覆盖，测试与非默认音乐目录都用它） */
export function musicDir(options) {
  const dir = String((options && options.dir) || DOWNLOAD_DIR).replace(/\/+$/, '')
  return dir || DOWNLOAD_DIR
}

/**
 * 把一首在线曲目下载到音乐目录。**只应由用户点「下载」触发**。
 *
 * 与 `downloadToCache` 的区别（两者不能互相替代）：
 *   - 缓存那份文件名是内容哈希、落在私有数据目录，会被 `pruneCache()` 按
 *     「最多 40 个」清掉 —— 那是**播放用的临时文件**；
 *   - 这份是「歌名 - 歌手.mp3」，落在音乐目录，是**用户的文件**，永远不清理。
 *
 * 已存在同名文件时**不静默覆盖**（会白耗一次流量、也可能盖掉用户自己放进来的同名歌），
 * 直接返回 exists:true 让界面说清楚。
 *
 * @param {Object} view  toView() 出来的播放器条目
 * @param {Object} [options]
 *   - {Function} [onProgress] (received, total) => void，total 为 -1 表示未知
 *   - {Function} [onNote] 阶段提示（"正在取地址…" / "已存在" / …）
 *   - {string} [dir] 覆盖音乐目录
 * @returns {Promise<{ok:boolean, path:string, name:string, exists:boolean,
 *                    size:number, title:string, lyricPath:string,
 *                    coverPath:string, error:string}>}
 */
export async function downloadView(view, options) {
  const opts = options || {}
  const note = function (text) {
    if (typeof opts.onNote === 'function') opts.onNote(text)
  }
  const title = String((view && (view.title || view.name)) || '未知歌曲')
  const artist = String((view && view.artist) || '')
  const fail = function (message) {
    return {
      ok: false, path: '', name: '', exists: false, size: 0, title: title,
      lyricPath: '', coverPath: '', error: message
    }
  }

  if (!view || !view.__mf) return fail('这不是在线曲目，本地文件不需要下载')
  if (!view.pluginItem) return fail('这条曲目缺少音源信息，无法取地址')

  /* 1) 扩展名：下不了的类型当场说清，不要写个坏文件出来 */
  note('正在取播放地址…')
  let source = null
  try {
    /* 已经解析过（正在放的那首）就直接复用，省一次插件调用 */
    source = (view.__source && view.__source.url) ? view.__source : await resolveSource(view)
  } catch (err) {
    return fail('取播放地址失败：' + ((err && err.message) || err))
  }
  if (!source || !source.url) return fail('音源没有返回播放地址')

  const ext = downloadExtFor(source.url)
  if (!ext) {
    return fail('这个音源给的不是常见的音频格式（' +
      String(source.url).split('#')[0].split('?')[0].split('.').pop() + '），没有下载')
  }

  const dir = musicDir(opts)
  const name = safeMusicName(artist ? title + ' - ' + artist : title, '在线歌曲') + '.' + ext
  const path = dir.charAt(dir.length - 1) === '/' ? dir + name : dir + '/' + name

  /* 2) 目标目录得先建出来（父目录不存在时原生下载会直接失败） */
  const fs = await fsApi()
  if (fs && typeof fs.mkdirs === 'function') {
    try {
      await fs.mkdirs(dir)
    } catch (err) {
      /* 建不出来不一定是错（目录已存在也会返回 false），交给下载结果说话 */
    }
  }

  /* 3) 已有同名文件：不覆盖 */
  if (await fileExists(path)) {
    note('音乐目录里已经有这首歌了')
    return {
      ok: true, path: path, name: name, exists: true, size: 0, title: title,
      lyricPath: '', coverPath: '', error: ''
    }
  }

  /* 4) 下载。带请求头（Referer / UA / Cookie）——很多音源缺这个就是 403 */
  note('正在下载…')
  let result = null
  try {
    result = await downloadFile({
      url: source.url,
      path: path,
      headers: source.headers || {},
      timeout: 300,
      onProgress: function (received, total) {
        if (typeof opts.onProgress === 'function') opts.onProgress(received, total)
      }
    })
  } catch (err) {
    return fail('下载失败：' + ((err && err.message) || err))
  }
  if (!result || !result.ok) {
    return fail((result && result.error) || ('下载失败：HTTP ' + ((result && result.status) || 0)))
  }

  const size = Number(result.size) || 0
  /*
   * 大小是 0 也当失败：原生侧对「下载到空文件」本来就会报错，
   * 但不同固件版本不一定，坏文件留在音乐目录里比报错更难查。
   */
  if (size <= 0) {
    try { if (fs && typeof fs.removeFile === 'function') await fs.removeFile(path) } catch (err) { /* 忽略 */ }
    return fail('下载下来的文件是空的，已删除')
  }

  /*
   * 5) 歌词顺手落一份同名 .lrc。
   *    失败**不算下载失败** —— 歌已经下好了，缺歌词是小事，
   *    不能让用户以为整件事没成。
   */
  let lyricPath = ''
  try {
    lyricPath = await downloadLyricBeside(view, path)
  } catch (err) {
    console.log('[musicfree] 歌词下载失败（不影响歌曲）: ' + ((err && err.message) || err))
  }

  /*
   * 6) 封面同样顺手落一份同名图片（`歌名 - 歌手.jpg`）。
   *    同样失败不算失败；没有封面地址就什么都不做。
   */
  let coverPath = ''
  try {
    coverPath = await downloadCoverBeside(view, path)
  } catch (err) {
    console.log('[musicfree] 封面下载失败（不影响歌曲）: ' + ((err && err.message) || err))
  }

  note('已下载到 ' + path)
  return {
    ok: true,
    path: path,
    name: name,
    exists: false,
    size: size,
    title: title,
    lyricPath: lyricPath,
    coverPath: coverPath,
    error: ''
  }
}

/**
 * 批量下载一组曲目（搜索页/歌单页侧边那个下载按钮的第二步）。
 *
 * ## 为什么是串行
 *
 * 这台设备的带宽本来就只够一路流媒体，五个音源同时下载会互相把速度打到
 * 几十 KB/s，还会被音源侧限流（表现为「下载到一半 403」）。所以**一首一首来**，
 * 代价是慢，好处是每一首都拿到全部带宽，而且中途能一首一首地看到结果。
 *
 * ## 为什么要先按文件名去重
 *
 * `downloadView` 遇到同名文件会返回 `{ok:true, exists:true}` ——
 * 单首下载时这是对的（「你要的这首已经有了」），但批量时会被读成
 * 「这一首下好了」，于是**「选 8 首下了 6 首」而界面报 8 首全成功**。
 * 所以这里先把同一批里文件名相同的挑出来，第二首及以后直接标成
 * `duplicated` 并说清楚原因，不进去白跑一趟网络。
 *
 * @param {Array} rows 搜索结果/歌单曲目（`toRow` 的产物）
 * @param {Object} [options]
 *        - `onStart(index, total, row)` 每首开始
 *        - `onProgress(received, total, index)` 当前这首的字节进度
 *        - `onNote(text)` 提示文字（与单首下载一致）
 *        - `dir` 目标目录（默认 `/userdisk/Music`）
 * @returns {Promise<{ok:boolean,total:number,saved:number,existed:number,duplicated:number,
 *                    failed:number,files:Array,errors:Array,error:string}>}
 */
export async function downloadRows(rows, options) {
  const opts = options || {}
  const list = Array.isArray(rows) ? rows : []
  const failAll = function (message) {
    return {
      ok: false, total: list.length, saved: 0, existed: 0, duplicated: 0, failed: list.length,
      files: [], errors: [], error: message
    }
  }
  if (!list.length) return failAll('没有选中任何歌曲')

  /* 先算一遍目标文件名，用于「同一批里重名」的判断 —— 不去问磁盘，纯字符串比较 */
  const dir = musicDir(opts)
  const names = {}
  const files = []
  const errors = []
  let saved = 0
  let existed = 0
  let duplicated = 0
  let failed = 0

  for (let i = 0; i < list.length; i++) {
    const row = list[i]
    const title = String((row && (row.title || row.name)) || '未知歌曲')
    const artist = String((row && row.artist) || '')

    if (typeof opts.onStart === 'function') opts.onStart(i, list.length, row)

    /*
     * 重名判断用的是「标题 - 歌手」这个基名，不含扩展名：
     * 扩展名要等拿到播放地址才知道，而同一首歌在不同音源下换个扩展名
     * 照样会撞成同一个 .mp3/.flac 对，报重名比覆盖安全。
     */
    const base = safeMusicName(artist ? title + ' - ' + artist : title, '在线歌曲')
    const seen = names[base]
    if (seen) {
      duplicated++
      files.push({
        ok: true, duplicated: true, title: title, artist: artist, path: '', name: '', size: 0,
        error: '与第 ' + seen.order + ' 首《' + seen.title + '》文件名相同，已跳过（同一批里不重复下）'
      })
      if (typeof opts.onNote === 'function') {
        opts.onNote('第 ' + (i + 1) + '/' + list.length + ' 首与前面重名，跳过：' + title)
      }
      continue
    }
    names[base] = { order: i + 1, title: title }

    if (typeof opts.onNote === 'function') {
      opts.onNote('正在下载第 ' + (i + 1) + '/' + list.length + ' 首：' + title)
    }

    let result = null
    try {
      result = await downloadView(row.__view || (row.__view = toView(row)), {
        dir: dir,
        onNote: opts.onNote,
        onProgress: function (received, total) {
          if (typeof opts.onProgress === 'function') opts.onProgress(received, total, i)
        }
      })
    } catch (err) {
      /* downloadView 自己基本不抛（内部都转成了 ok:false），这里兜底防插件炸出来 */
      result = { ok: false, error: (err && err.message) || String(err), title: title, path: '', name: '', size: 0, exists: false }
    }

    if (result && result.ok) {
      if (result.exists) existed++
      else saved++
      files.push({
        ok: true, duplicated: false, title: title, artist: artist,
        path: result.path || '', name: result.name || '', size: result.size || 0,
        lyricPath: result.lyricPath || '', coverPath: result.coverPath || '', error: ''
      })
    } else {
      failed++
      const message = (result && result.error) || '未知原因'
      errors.push(title + '：' + message)
      files.push({
        ok: false, duplicated: false, title: title, artist: artist, path: '', name: '', size: 0, error: message
      })
      /* 单首失败不影响后面的：网络抖一下不该让整批停在这里 */
      console.log('[musicfree] 批量下载第 ' + (i + 1) + ' 首失败: ' + message)
    }
  }

  /*
   * 汇总文案刻意把「新下」「本来就有」「重名跳过」「失败」分开报 ——
   * 只报一个成功数字的话，用户没法判断到底缺了哪首。
   */
  const parts = []
  if (saved) parts.push('新下载 ' + saved + ' 首')
  if (existed) parts.push('已有 ' + existed + ' 首')
  if (duplicated) parts.push('重名跳过 ' + duplicated + ' 首')
  if (failed) parts.push('失败 ' + failed + ' 首')
  const summary = '共 ' + list.length + ' 首：' + (parts.join('、') || '没有可下载的曲目')

  return {
    ok: failed < list.length,
    total: list.length,
    saved: saved,
    existed: existed,
    duplicated: duplicated,
    failed: failed,
    files: files,
    errors: errors,
    error: failed ? errors.join('；') : '',
    note: summary
  }
}

/**
 * 取歌词并写到音频旁边（同名 .lrc），返回路径；没有歌词或写失败返回 ''。
 * **走的是同一套缓存歌词逻辑**（fetchLyric 已经会写缓存并挂 lyricPath），
 * 这里只负责把它复制成音乐目录里的同名文件。
 */
async function downloadLyricBeside(view, audioPath) {
  const lrcPath = String(audioPath).replace(/\.[^./]+$/, '') + '.lrc'
  const fs = await fsApi()
  if (!fs || typeof fs.writeText !== 'function') return ''

  let text = ''
  /* 已经取过歌词（正在播的那首）就直接用内存里那份，不再打一次接口 */
  if (view.__lrcText) {
    text = view.__lrcText
  } else {
    const plugin = getByMedia(view.pluginItem)
    /* 与 fetchLyric 同一条判据：插件没实现 getLyric 就直接跳过，
     * 不要调一个不存在的方法（有的音源只有搜索与取址） */
    if (!plugin || typeof plugin.hasMethod !== 'function' || !plugin.hasMethod('getLyric')) return ''
    if (typeof plugin.getLyric !== 'function') return ''
    const raw = await plugin.getLyric(view.pluginItem)
    if (!raw) return ''
    const parsed = parsePluginLyric(raw)
    text = (parsed && parsed.raw) || raw.rawLrc || ''
    /* 留着给播放页和「下载」用，免得同一首再取一次 */
    view.__lrcText = text
  }
  if (!text) return ''
  const okWrite = await fs.writeText(lrcPath, text)
  return okWrite ? lrcPath : ''
}

/**
 * 从任意「行/条目」里挖出封面地址。
 *
 * 三个来源都得认：`coverUrl`（我们列表条目上的字段）、`cover`
 * （插件原始字段，也有音源叫 `cover`）、`artwork/albumArt`（插件条目里最常见的两个名字）。
 * **只接受 http(s)** —— `view.cover` 可能是已经缓存到本地的 `file://` 地址，
 * 拿去下载会把本地路径当 URL 打出去。
 */
function coverUrlOf(target) {
  if (!target) return ''
  const item = target.pluginItem || target.item || target
  const list = [
    target.coverUrl,
    target.cover,
    item && item.artwork,
    item && item.cover,
    item && item.albumArt,
    item && item.picUrl
  ]
  for (let i = 0; i < list.length; i++) {
    const value = String(list[i] == null ? '' : list[i])
    if (/^https?:\/\//i.test(value)) return value
  }
  return ''
}

/**
 * 取封面并写到音频旁边（同名，扩展名跟着地址走），返回路径；没有封面或写失败返回 ''。
 *
 * 与歌词同一条纪律：**失败不算下载失败** —— 歌已经下好了，缺一张图是小事，
 * 不能让用户以为整件事没成。
 *
 * 扩展名按地址里的真实后缀走（`coverExt`），因为音源给的经常是 png，
 * 一律写 .jpg 会出现「名字是 jpg、内容是 png」，渲染器按哪个解码不好赌。
 */
async function downloadCoverBeside(view, audioPath) {
  const url = coverUrlOf(view)
  if (!url) return ''
  const dest = String(audioPath).replace(/\.[^./]+$/, '') + '.' + coverExt(url)
  if (await fileExists(dest)) return dest

  let result = null
  try {
    result = await downloadFile({ url: url, path: dest, timeout: 30 })
  } catch (err) {
    console.log('[musicfree] 封面下载失败（不影响歌曲）: ' + ((err && err.message) || err))
    return ''
  }
  if (!result || !result.ok) return ''
  /* 空文件当失败并删掉：留个 0 字节的 .jpg 在音乐目录里，比没有更难查 */
  if ((Number(result.size) || 0) <= 0) {
    try {
      const fs = await fsApi()
      if (fs && typeof fs.removeFile === 'function') await fs.removeFile(dest)
    } catch (err) { /* 忽略 */ }
    return ''
  }
  return dest
}


/**
 * 解析一首曲目的播放地址（幂等，同一首并发调用只解析一次）。
 * @param {Object} view
 * @param {Object} [options] { onProgress(received, total) }
 */
export async function resolveView(view, options) {
  if (!view || !view.__mf) return view
  if (view.__state === 'ready' && view.path) return view
  if (view.__resolving) return view.__resolving

  const opts = options || {}
  view.__state = 'resolving'
  view.__error = ''

  view.__resolving = (async function run() {
    try {
      const source = await resolveSource(view)
      view.__source = source

      const headers = source.headers || null
      const hasHeaders = !!(headers && Object.keys(headers).length)

      /*
       * 有自定义请求头 → 只能下载（引擎只吃一个路径字符串，没法带头）。
       * 没有 → 先直链，秒开；直链放不出来时 player 会返回 false，
       *       那时在 startViews 里再退回下载。
       */
      if (hasHeaders) {
        view.path = await downloadToCache(view, source.url, headers, opts.onProgress)
        view.__stream = false
      } else {
        view.path = source.url
        view.__stream = true
      }
      view.__state = 'ready'
      return view
    } catch (err) {
      view.__state = 'failed'
      view.__error = (err && err.message) || String(err)
      throw err
    } finally {
      view.__resolving = null
    }
  })()

  return view.__resolving
}

/**
 * 封面：下到本地换成 `file://`（渲染器的 `<image>` 只认本地文件最稳）。
 *
 * 播放用的条目（`toView` 的产物）与列表行（`toRow` 的产物）字段名一致
 * （都有 `cover` / `coverUrl`），所以同一个函数两边都能用 ——
 * 播放页取封面和列表补封面走的必须是同一条路，否则缓存也会对不上。
 *
 * @returns {Promise<string>} 成功返回 file:// 地址；无地址或失败返回空串
 */
async function fetchCover(target) {
  if (!target || !target.coverUrl || target.cover) return (target && target.cover) || ''
  try {
    const path = await cachePathFor(target, 'cover', target.coverUrl)
    if (!(await fileExists(path))) {
      const result = await downloadFile({ url: target.coverUrl, path: path, timeout: 20 })
      if (!result.ok) return ''
    }
    target.cover = toLocalUrl(path)
    /* 列表那一行也换成同一张图（列表和播放页显示同一份封面） */
    if (target.__row && !target.__row.cover) target.__row.cover = target.cover
    return target.cover
  } catch (err) {
    console.log('[musicfree] 封面下载失败: ' + ((err && err.message) || err))
    return ''
  }
}

/**
 * 给一批**列表行**补封面（首页搜索结果用）。
 *
 * 行为约定（都是为了让「搜索」这个动作保持干脆）：
 *   - **串行**：一张下完再下一张。原生所有请求共用一个取件箱通道，
 *     并发十几个只会让每张都变慢，还要把这一屏的带宽占满；
 *   - **可中断**：每张之前问一次 `shouldContinue()`。用户换关键词 / 换音源 /
 *     退出 MusicFree 模式时上一轮立刻自然停下，不会把旧封面写进新列表
 *     （页面传进去的是「结果列表还是我这一批吗」）；
 *   - **下好一张就改一行**：`row.cover` 是 `toRow` 里就存在的键（初值空串），
 *     直接赋值就是响应式的，列表会一张张亮起来，不用等全部下完；
 *   - **失败静默**：下不到就保持空串，列表显示 CoverArt 的唱片占位，
 *     不弹提示、不打断搜索 —— 封面是附属资源，不该抢戏。
 *
 * @param {Array} rows `toRow` 出来的行
 * @param {Object} [options] `{ limit, shouldContinue, onRow }`
 * @returns {Promise<{total:number, done:number, failed:number, skipped:number}>}
 *          `skipped` = **没有发网络请求的行数**（本来就有封面 + 压根没有封面地址，
 *          两者都不该占用 limit 名额，所以在循环里直接跳过、只计数）
 */
export async function loadRowCovers(rows, options) {
  const opts = options || {}
  const onRow = typeof opts.onRow === 'function' ? opts.onRow : null
  const keep = typeof opts.shouldContinue === 'function' ? opts.shouldContinue : null
  const limit = Number(opts.limit) > 0 ? Math.floor(Number(opts.limit)) : ROW_COVER_LIMIT
  const list = Array.isArray(rows) ? rows : []

  let done = 0
  let failed = 0
  let skipped = 0

  for (let i = 0; i < list.length; i++) {
    if (done + failed >= limit) break
    if (keep && !keep()) break
    const row = list[i]
    /* 已经有封面的行（上次下过的，或播放时顺手填的）直接跳过，等于命中缓存 */
    if (!row || !row.coverUrl || row.cover) { skipped++; continue }
    const cover = await fetchCover(row)
    if (cover) {
      done++
      if (onRow) {
        try { onRow(row, i) } catch (err) { /* 回调自己出错不影响后面的行 */ }
      }
    } else {
      failed++
    }
  }

  return { total: list.length, done: done, failed: failed, skipped: skipped }
}

/**
 * 歌词：取回来写成 .lrc 落到缓存目录，再把路径挂到条目上。
 *
 * 起播只等 META_WAIT_MS：超时后歌词可能晚到，所以完成时更新资源 revision
 * 并通知播放器；播放页按资源 key 重读，不再只等 state.index 改变。
 */
async function fetchLyric(view) {
  if (view.lyricPath) return
  const plugin = getByMedia(view.pluginItem)
  if (!plugin || !plugin.hasMethod('getLyric')) return
  try {
    const raw = await plugin.getLyric(view.pluginItem)
    const parsed = parsePluginLyric(raw)
    if (!parsed.lines.length) return

    const text = parsed.raw || ''
    if (!text) return

    /* 先发布内存结果：缓存目录/写盘出错或很慢也不能挡住逐字显示。 */
    view.__lrcText = text
    view.__lyricLines = parsed.lines
    view.__lyricMeta = parsed.meta
    view.hasTranslation = parsed.hasTranslation
    view.__lyricRevision = (view.__lyricRevision || 0) + 1
    player.updateTrackAssets(view)
    try {
      const target = await cachePathFor(view, 'lrc', String(view.pluginItem && view.pluginItem.id))
      const fs = await fsApi()
      if (fs && typeof fs.writeText === 'function') {
        const ok = await fs.writeText(target, text)
        if (ok !== false) {
          view.lyricPath = target
          player.updateTrackAssets(view)
        }
      }
    } catch (err) {
      console.log('[musicfree] 歌词缓存写入失败: ' + ((err && err.message) || err))
    }
  } catch (err) {
    console.log('[musicfree] 歌词获取失败: ' + ((err && err.message) || err))
  }
}

/** 附属资源（封面 / 歌词）并行准备，但**不让它们拖住起播** */
async function prepareMeta(view) {
  const tasks = [fetchCover(view), fetchLyric(view)]
  await Promise.race([
    Promise.all(tasks),
    new Promise(function (resolve) { setTimeout(resolve, META_WAIT_MS) })
  ])
}

/**
 * 起播：先解析当前这首，再整份列表交给现有播放器。
 *
 * 为什么整份交出去：现有播放器自己管上一首/下一首/随机/单曲，
 * 交一份列表它就能一直往下走；**列表里其余条目先留空 path，
 * 等播放器真的切到哪一首，再由 `bindPlayerHook()` 现场解析那一首**。
 *
 * 注意这里**不再后台预取后面的歌**（`PRE_RESOLVE_AHEAD = 0`）：
 * 取址可能触发下载，用户没点就不该动；要留下某首就显式点「下载」。
 */
async function startViews(views, index, options) {
  const opts = options || {}
  const view = views[index]
  if (!view) return false

  await resolveView(view, opts)
  await prepareMeta(view)

  let ok = await player.setPlaylist(views, index, true)

  /*
   * 直链没放出来：引擎的「启动后 180ms 存活确认」会如实返回 false
   * （地址 404 / 需要请求头 / 证书不对都会走到这里）。
   * 这时退回「下到本地再放」—— 走的是本地文件那条已验证的路。
   *
   * 这是**为了把这一首放出来**而下载，属于起播必需；
   * 与「批量预取后面的歌」是两件事，不受 PRE_RESOLVE_AHEAD 影响。
   */
  if (!ok && view.__stream) {
    console.log('[musicfree] 直链播放失败，改用下载后播放: ' + (view.title || ''))
    if (typeof opts.onNote === 'function') opts.onNote('直链放不出来，正在下载后再播…')
    try {
      view.path = await downloadToCache(view, view.__source.url, null, opts.onProgress)
      view.__stream = false
      ok = await player.setPlaylist(views, index, true)
    } catch (err) {
      view.__state = 'failed'
      view.__error = (err && err.message) || String(err)
      ok = false
    }
  }

  /* 预取在默认配置下是空转（PRE_RESOLVE_AHEAD = 0），留着是为了可恢复 */
  preResolve(views, index, opts)
  return ok
}

/**
 * 后台预解析当前之后的若干首。
 *
 * **现在是关着的**（`PRE_RESOLVE_AHEAD = 0`，循环一次都不进）：
 * 取址对一部分音源意味着「真的去下载」，起播后接着下后面的歌既占带宽也占磁盘，
 * 用户要的是「我点哪首才动哪首」。想恢复就把那个常量改成大于 0 的数。
 *
 * 保留实现是因为它本身是对的：一次只起一个（插件接口多数限流，并发容易被掐），
 * 完成后再接着补下一个，每首最多试 2 次 —— 失败的曲目不能把后台队列永远占着。
 */
function preResolve(views, index, options) {
  for (let step = 1; step <= PRE_RESOLVE_AHEAD; step++) {
    const at = index + step
    if (at < 0 || at >= views.length) return
    const view = views[at]
    if (!view || !view.__mf) continue
    if (view.path || view.__state === 'ready') continue
    if ((view.__attempts || 0) >= 2) continue

    const key = String(at) + ':' + String(view.pluginItem && view.pluginItem.id)
    if (resolving[key]) return

    resolving[key] = true
    view.__attempts = (view.__attempts || 0) + 1
    resolveOne(view, options).then(function () {
      delete resolving[key]
      /* 接着补下一首（仍然一次只跑一个） */
      preResolve(views, index, options)
    })
    return
  }
}

async function resolveOne(view, options) {
  try {
    await resolveView(view, options)
    fetchCover(view)
    return true
  } catch (err) {
    return false
  }
}

/**
 * 播放在线列表里的第 index 首。
 * @param {Array} rows search() 返回的行
 * @param {number} index
 * @param {Object} [options] { onProgress, onNote }
 */
export async function playRows(rows, index, options) {
  const list = Array.isArray(rows) ? rows : []
  const at = Math.max(0, Math.min(list.length - 1, Number(index) || 0))
  if (!list.length) return false

  const views = list.map(function (row) {
    /* 已经建过 view 的行（翻页回来再点同一首）复用，省一次解析 */
    return row.__view || (row.__view = toView(row))
  })

  activeViews = views
  bindPlayerHook()
  return startViews(views, at, options)
}

/**
 * 换一首（首页的「下一首」/播放器里的下一首都走现有播放器，不用管），
 * 这里只处理「播放器跳到了一首还没解析地址的曲目」这种情形。
 */
function bindPlayerHook() {
  if (hookBound) return
  hookBound = true

  player.on('trackChanged', function () {
    const state = player.getState()
    const track = state && state.track
    if (!isOnlineView(track)) return
    if (track.path) return // 地址已经好了，播放器自己能放

    /* 还没解析（用户直接点到了列表后面某首）：立刻解析并重新起播这一首 */
    if (track.__state === 'resolving') return
    resolveView(track, {}).then(function () {
      return player.playAt(state.index)
    }).catch(function (err) {
      console.log('[musicfree] 播放失败: ' + ((err && err.message) || err))
    })
  })
}

/**
 * 关掉 MusicFree 模式时调用。
 *
 * **为什么必须清播放列表**：现有播放器会把当前列表持久化（`player_last_state`），
 * 下次启动 `restore()` 出来的就是一条在线曲目 —— 而本地模式（主模式）里
 * 那条曲目既没有本地文件、也未必还有效。所以切回本地模式时，
 * 如果当前放的正是在线曲目，就停掉并清空列表；本地曲目一律不碰。
 */
export async function deactivate() {
  const state = player.getState()
  const track = state && state.track
  if (!isOnlineView(track)) return false
  try {
    await player.stop()
  } catch (err) { /* 忽略 */ }
  try {
    await player.setPlaylist([], 0, false)
  } catch (err) { /* 忽略 */ }
  activeViews = []
  return true
}

/** 当前是否正在播在线曲目（首页用来决定播放条下面那行小字） */
export function currentView() {
  const state = player.getState()
  const track = state && state.track
  return isOnlineView(track) ? track : null
}

export default {
  init: init,
  plugins: plugins,
  managerInfo: managerInfo,
  pluginDir: pluginDir,
  reload: reload,
  install: install,
  installFile: installFile,
  remove: remove,
  setEnabled: setEnabled,
  searchableCount: searchableCount,
  sources: sources,
  search: search,
  playRows: playRows,
  resolveView: resolveView,
  toRow: toRow,
  toView: toView,
  loadRowCovers: loadRowCovers,
  getQuality: getQuality,
  setQuality: setQuality,
  cacheDir: cacheDir,
  clearCache: clearCache,
  deactivate: deactivate,
  currentView: currentView,
  sheets: sheets,
  sheet: sheet,
  importSheet: importSheet,
  sheetTracks: sheetTracks,
  removeSheet: removeSheetById,
  topLists: topLists,
  downloadView: downloadView,
  downloadRows: downloadRows,
  QUALITY_OPTIONS: QUALITY_OPTIONS
}

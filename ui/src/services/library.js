/**
 * 本地曲库：扫描、元信息补全、排序、筛选与持久化。
 *
 * 目录扫描依赖系统模块 `fs`（词典笔运行时内置，无需自带 .so）；
 * 老机型若没有 `fs`，则退回「上次扫描结果」，界面会明确提示。
 */

import { getPlatform, toLocalUrl } from './platform.js'
import * as store from './store.js'
import { parseLrc } from './lyrics.js'
import { parseFileName, baseName, stripExt, compareText, dirName } from '../utils/format.js'

export const AUDIO_EXTS = [
  'mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'opus',
  'ape', 'wma', 'amr', 'mp2', 'mpga', 'm4b', 'aif', 'aiff'
]
/**
 * 视频扩展名（「实验室 → 视频模式」用）。
 *
 * 说明：**扫描与列表是确定能做的，能不能真的放出画面还没验证** ——
 * 这台设备的渲染器是否实现 `<video>` 组件、固件里有没有视频解码器与显示面，
 * 都要在真机上探测（诊断页有「视频能力探测」）。
 * 所以这一整套藏在「实验室」开关后面，默认关闭，不影响原来的纯音频用法。
 */
export const VIDEO_EXTS = [
  'mp4', 'mkv', 'avi', 'mov', 'flv', 'webm', 'm4v', 'ts',
  '3gp', 'rmvb', 'wmv', 'mpg', 'mpeg', 'vob', 'ogv', 'rm'
]
// 只读解码后的文本；加密 QRC / 压缩 KRC 仍需音源先解码。
export const LYRIC_EXTS = ['lrc', 'yrc', 'qrc', 'ttml', 'krc']
export const COVER_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'bmp']

/** 常见音乐目录，按优先级尝试。 */
export const CANDIDATE_DIRS = [
  '/userdisk/Music',
  '/userdisk/music',
  '/userdisk/音乐',
  '/sdcard/Music',
  '/userdisk'
]

export const KEY_LIBRARY = 'mlp_library_v1'
export const KEY_SETTINGS = 'mlp_settings_v1'

export const SORT_MODES = [
  { value: 'default', label: '默认顺序' },
  { value: 'name_asc', label: '名称 A → Z' },
  { value: 'name_desc', label: '名称 Z → A' },
  { value: 'time_desc', label: '时间 新 → 旧' },
  { value: 'time_asc', label: '时间 旧 → 新' },
  { value: 'size_desc', label: '体积 大 → 小' },
  { value: 'size_asc', label: '体积 小 → 大' },
  { value: 'duration_desc', label: '时长 长 → 短' },
  { value: 'duration_asc', label: '时长 短 → 长' }
]

const DEFAULT_SETTINGS = {
  dirs: ['/userdisk/Music'],
  sortMode: 'name_asc',
  scanDepth: 3,
  /** 歌词是否显示翻译行 */
  showTranslation: true,
  /** 仅用户明确开启才拆字高亮；旧设置升级后保持普通歌词。 */
  karaokeEnabled: false,
  wordLiftEnabled: false,
  /**
   * 歌词字号倍率（1 = 设计稿字号）。
   *
   * 作用对象是播放页歌词面板的**当前行与邻行**：两者同比缩放，
   * 「当前行比邻行大 21%」这个关系不会被破坏，行高由字号 ×1.3 现算。
   * 用倍率而不是直接给 vh，是因为字号同时被三处消费（内联样式、折行估算、
   * 逐字节点），倍率只乘一次，三处永远同源。
   */
  lyricScale: 1,
  /**
   * 翻译行字号倍率（**独立于歌词**）。
   * 译文往往比原文长，需要单独调小或调大，不能跟着歌词一起动。
   */
  lyricTransScale: 1,
  /**
   * ALSA 输出设备。空串 = 自动（引擎自己判断有没有蓝牙连着，连着就走蓝牙）。
   * 只有自动挑错时才需要钉死一个设备名，诊断页可以逐个试听确定。
   */
  outputDevice: '',
  /**
   * 设置自动保存。
   * 开（默认）：设置页里改排序 / 目录 / 翻译立刻写盘并生效。
   * 关：改动只暂存在设置页，点「保存设置」才统一应用。
   */
  autoSave: true,
  /**
   * 蓝牙断开自动暂停（默认开）。
   * 开：走蓝牙播放时被中断（蓝牙断开 → aplay 进程被杀）就停在本首当前位置，
   *     不再自动跳下一首；再点播放可从原处继续。
   * 关：沿用旧行为 —— 当作播完，切下一首。
   */
  pauseOnBluetoothLost: true,
  /**
   * 蓝牙手动切换（默认关）。
   *
   * 关（默认）：保持原来的自动切换 —— 连上蓝牙就走蓝牙，引擎自己判定。
   * 开：**不自动切**。检测到蓝牙设备时先弹一句「是否切换到蓝牙播放」，
   *     答「是」才切、答「否」留在机身扬声器；蓝牙断开后重新连上会再问一次。
   *
   * 实现见 `services/bluetooth.js`：手动模式下会先把输出钉在扬声器上
   * （否则引擎会在下一次 play 时自己跑到蓝牙去），再等用户的回答。
   */
  manualBluetooth: false,
  /**
   * 排除 .amr 文件（默认开）。
   * 这台设备上 .amr 既是音频格式、又是小程序安装包格式
   * （本应用自己的安装包就是 .amr），曲库很容易把安装包当成歌扫进来。
   * 关掉则恢复把 .amr 当音频处理。
   */
  excludeAmr: true,
  /**
   * 首页「单次加载数目」（默认 15）。
   *
   * 曲库大时一次渲染几百个卡片会卡（每张卡片含一次封面解码），
   * 所以首页**先只渲染这么多**，列表底部给「加载更多」。
   *
   * **播放列表不受它影响**：`visibleTracks` 始终是全部歌曲，
   * 点第 3 首播的就是全部歌曲里的第 3 首，播放/上一首/下一首都在整库里走。
   * 0 = 不限制（一次全渲染）。
   */
  pageSize: 15,
  /**
   * 实验室总开关（默认关）。
   * 关着的时候下面那些实验性项目在设置页里根本不出现 ——
   * 万一某个实验特性在真机上会崩，默认状态是安全的。
   */
  labs: false,
  /**
   * 视频模式（默认关，且要先开实验室）。
   * 开：首页只扫描并展示视频文件（音频曲库不受影响，排序/目录设置照旧）。
   * 关：就是原来的纯音频模式。
   */
  videoMode: false,
  /**
   * 原生视频内核（默认开，且要先开实验室）。
   *
   * 这个内核是**本工程自己写的**：`jsapi/src/Video/` 里用 GStreamer 的 API
   * （`mppvideodec` 硬解 + `waylandsink`）实现，挂在 `custom` 模块的
   * `VideoBridge` 导出上。它能给真正的暂停/seek/位置/时长。
   *
   * 留这个开关是为了保险：万一某台机器上 GStreamer 起不来（或缺插件），
   * 关掉它就退回 `services/gstPlayer.js` 那条「自己拉 gst-launch 进程」的路。
   */
  nativeVideo: true,
  /**
   * 视频画面走哪条显示路（**这一个设置取代了原来的 `cloudSurface` 布尔**）。
   *
   *   0 自动      —— 先试贴宿主主表面，不行退 KMS 平面，再不行如实报错
   *   1 贴进界面  —— 只试把画面做成应用窗口的子表面；做不到就报错，不换形态
   *   2 KMS 平面  —— 用硬件视频平面直接扫描出去，UI 走自己的合成层
   *   3 独立窗口  —— waylandsink 自建窗口，画面不在应用界面里（只用于验证解码）
   *
   * 为什么做成四选一而不是一个开关：这三条路的**失败方式完全不同**，
   * 而且每一项都要单独验证。以前用「布尔 + 内核自动降级」，降级一次就得
   * 重新编译、装机、看现象，猜错一次就是一轮九分钟 —— 交给用户选，
   * 现场就能把四态各试一遍，反馈也变成「第几项不行」而不是「没画面」。
   */
  videoSink: 0,
  videoAlignmentY: 0,
  /**
   * MusicFree 音源模式（默认关，且要先开实验室）。
   *
   * 开：首页进入 MusicFree 模式 —— 装音源插件、搜在线歌曲、点一首在线播放。
   * 关：就是原来的本地曲库模式（**主模式**）。
   *
   * 三种模式互斥（本地 / 视频 / MusicFree），因为首页只有一个列表位置：
   * 打开 MusicFree 会顺手关掉视频模式，反之亦然（见 settings.vue）。
   */
  musicfree: false,
  /**
   * 播放时把设置页左下角的封面转起来（默认关）。
   *
   * 转的时候封面会切成圆形并放大到 142% —— 不放大就会看到一张
   * 「旋转的四方形」在圆里翻角。只在正在播放时转，暂停就停住。
   */
  coverRotate: false,
  /**
   * 取消底部悬浮条的高亮（默认关 = 保留高亮）。
   *
   * 「高亮」就是播放时给悬浮条描的那圈淡绿边（NowPlayingBar 的 borderColor）。
   * 开成 true 之后那圈边不再出现，安静的深色条更适合夜里看。
   */
  barGlowOff: false,
  /**
   * 蓝牙配置文件（'auto' 默认 / 'a2dp' 高音质 / 'hfp' 低延迟）。
   *
   * 只影响**钉设备时用的 PCM 名**：A2DP 走 bluealsa 的 a2dp，HFP 走 hfp。
   * 自动模式下引擎本来就会按 a2dp 试，所以默认值不改变任何既有行为。
   */
  btProfile: 'auto',
  /**
   * 音源商店的地址（默认空 = 没配，商店页里点一下就能填）。
   *
   * 只接受 `http(s)://主机[:端口][/路径]`，指向自己搭的插件服务端
   * （`server/plugin-store/`）。商店只做两件事：读 `<地址>/manifest.json`、
   * 按清单里的文件名下载插件 —— 地址由用户自己填，所以不会去连陌生站点。
   */
  pluginStoreUrl: 'https://musicfree.furina1314.top'
}

/** 蓝牙配置文件的合法取值（settings.vue 的循环切换与蓝牙服务共用） */
export const BT_PROFILES = ['auto', 'a2dp', 'hfp']

/** 把落盘值收敛到 BT_PROFILES 之一（老配置 / 脏数据都归 'auto'） */
export function normalizeBtProfile(value) {
  const s = String(value == null ? '' : value)
  return BT_PROFILES.indexOf(s) >= 0 ? s : 'auto'
}

/** 「单次加载数目」可选项。0 = 全部 */
export const PAGE_SIZE_OPTIONS = [
  { value: 10, label: '10 首' },
  { value: 15, label: '15 首' },
  { value: 20, label: '20 首' },
  { value: 30, label: '30 首' },
  { value: 50, label: '50 首' },
  { value: 0, label: '全部' }
]

/** 归一化「单次加载数目」：非法值一律退回默认 15 */
export function normalizePageSize(value) {
  const n = Number(value)
  if (!isFinite(n) || n < 0) return DEFAULT_SETTINGS.pageSize
  return Math.floor(n)
}

export function pageSizeLabel(value) {
  const n = normalizePageSize(value)
  if (n === 0) return '全部'
  return n + ' 首'
}

/**
 * 歌词 / 翻译字号的可选倍率。
 *
 * 为什么用**倍率**而不是直接给 vh：面板里的字号、行高与折行估算必须同源
 * （见 `components/LyricPanel.vue` 顶部常量），倍率只乘一次，三者永远一致；
 * 直接给 vh 就变成「样式、估算、逐字节点」三处各调一遍，迟早对不上。
 */
export const LYRIC_SCALE_OPTIONS = [
  { value: 0.85, label: '小' },
  { value: 1, label: '标准' },
  { value: 1.15, label: '大' },
  { value: 1.35, label: '特大' },
  { value: 1.6, label: '超大' }
]

/**
 * 倍率归一化：非法值退回 1，并夹在 `[0.5, 2]`。
 * 上限取 2 是因为再大就会把 59vh 的歌词窗口挤到只剩一行。
 */
export function normalizeLyricScale(value) {
  const n = Number(value)
  if (!isFinite(n) || n <= 0) return 1
  return Math.min(2, Math.max(0.5, Math.round(n * 100) / 100))
}

/** 倍率的显示文案：命中预设就用它的名字（标准 / 大 / …），否则显示 `1.2×` */
export function lyricScaleLabel(value) {
  const n = normalizeLyricScale(value)
  for (let i = 0; i < LYRIC_SCALE_OPTIONS.length; i++) {
    if (Math.abs(LYRIC_SCALE_OPTIONS[i].value - n) < 0.001) return LYRIC_SCALE_OPTIONS[i].label
  }
  return n + '×'
}

/**
 * 「视频模式」到底有没有生效 —— **只有一处判断**。
 *
 * 必须同时满足「实验室开着」+「视频模式开着」：
 * 设置页在关掉实验室时会顺手把视频模式也关掉，但万一存储里的旧值没同步
 * （比如降级安装、或手改过配置文件），这里再兜一道，
 * 免得出现「实验室明明关着、首页却在放视频」这种解释不通的状态。
 */
export function isVideoModeOn(source) {
  const st = source || settings
  return st.labs === true && st.videoMode === true
}

/**
 * 「MusicFree 模式」有没有生效 —— 同样只有一处判断。
 *
 * **只看 musicfree 自己，不看实验室。**
 * 早先它和视频模式一样被「实验室」挡着，结果用户装了插件、开了音源商店，
 * 首页却还是本地曲库 —— 商店、歌单、下载都成了点了没反应的入口。
 * MusicFree 现在是正式功能（音源商店就在设置里），实验室只留真·实验项（视频）。
 *
 * 与视频模式仍然互斥：两者同时开着时以 MusicFree 为准（首页只可能是一种模式）。
 */
export function isMusicfreeOn(source) {
  const st = source || settings
  return st.musicfree === true
}

let settings = Object.assign({}, DEFAULT_SETTINGS)
let settingsLoaded = false
/** 播放过程中学到的时长（路径 -> 秒），用于「按时长排序」。 */
let durationCache = {}
/** 文件「入库时间」（路径 -> 毫秒）。没有 fs.stat 时用它支撑时间排序。 */
let addedCache = {}
/** ID3 标签缓存（路径 -> { mtime, title, artist, album, coverPath, duration }）。 */
let tagCache = {}

/** 内嵌封面落盘目录（优先用运行时给的私有数据目录）。 */
function coverCacheDir() {
  let base = ''
  try {
    base = String(($falcon && $falcon.$dataDir) || '')
  } catch (err) {
    base = ''
  }
  if (!base) base = '/userdisk/.mlp-cache'
  return base.replace(/\/+$/, '') + '/covers'
}

function extOf(name) {
  const s = String(name || '')
  const i = s.lastIndexOf('.')
  return i > 0 ? s.slice(i + 1).toLowerCase() : ''
}

/**
 * 扩展名是不是音频。
 * @param {string} name
 * @param {boolean} [excludeAmr] 覆盖设置里的「排除 .amr」；
 *        传 undefined 则用当前设置。显式传参是为了让设置页一改就生效
 *        （自动保存关掉时，设置还没落盘，重扫也得按新值来）。
 */
function isAudioNamed(name, excludeAmr) {
  const ext = extOf(name)
  /*
   * .amr 在这台设备上**既是音频格式、又是小程序安装包格式**
   * （本应用自己的包就是 xxx.amr），曲库把安装包当歌扫进来很常见。
   * 所以默认排除，用户可以在设置里关掉。
   */
  const excl = (excludeAmr === undefined) ? (settings.excludeAmr !== false) : (excludeAmr !== false)
  if (ext === 'amr' && excl) return false
  return AUDIO_EXTS.indexOf(ext) >= 0
}

function isAudio(name) {
  return isAudioNamed(name, undefined)
}

export function isAudioFile(name) {
  return isAudio(name)
}

/** 扩展名是不是视频（不依赖设置，纯扩展名判断） */
function isVideoNamed(name) {
  return VIDEO_EXTS.indexOf(extOf(name)) >= 0
}

export function isVideoFile(name) {
  return isVideoNamed(name)
}

/* ------------------------------------------------------------------ */
/* 「刚点开的那个视频」—— 跨页面交接                                     */
/* ------------------------------------------------------------------ */

/**
 * 首页点到视频时先把条目存在这里，视频页再取走。
 *
 * **为什么不用 navTo 的参数传**：这台设备上的传参方式没能验证成功 ——
 * 第一版写的是 `$page.params.path`，真机上取不到，点在视频上只显示「没有视频路径」；
 * 后来在 `base-page.js` 里查到真正的机制是页面生命周期的
 * `onLoad(options)` / `onNewOptions(options)`（`this.options`），
 * 但那属于框架内部约定、没法在这里试。
 * 模块状态则是**同一个 JS 上下文里**的变量，`player.js` 早就靠它跨页面保持播放状态，
 * 在真机上一直是好的 —— 用这个一定通。
 * （navTo 的参数照旧带着，视频页会按 顺序 尝试多种来源，并把结果写进界面，
 *   万一以后哪条路通了也自动用上。）
 */
let selectedVideo = null

export function setSelectedVideo(track) {
  selectedVideo = track || null
}

export function getSelectedVideo() {
  return selectedVideo
}

/* ------------------------------------------------------------------ */
/* 设置                                                                */
/* ------------------------------------------------------------------ */

export async function loadSettings() {
  if (settingsLoaded) return settings
  const saved = await store.getJson(KEY_SETTINGS, null)
  if (saved && typeof saved === 'object') {
    settings = Object.assign({}, DEFAULT_SETTINGS, saved)
    if (!Array.isArray(settings.dirs) || settings.dirs.length === 0) {
      settings.dirs = DEFAULT_SETTINGS.dirs.slice()
    }
  }
  settingsLoaded = true
  return settings
}

export function getSettingsSync() {
  return settings
}

export async function saveSettings(patch) {
  settings = Object.assign({}, settings, patch || {})
  settingsLoaded = true
  await store.setJson(KEY_SETTINGS, settings)
  return settings
}

export async function loadDurationCache() {
  const saved = await store.getJson('mlp_durations_v1', null)
  durationCache = saved && typeof saved === 'object' ? saved : {}
  const savedAdded = await store.getJson('mlp_added_v1', null)
  if (savedAdded && typeof savedAdded === 'object') {
    addedCache = savedAdded
  }
  return durationCache
}

export async function rememberDuration(path, seconds) {
  const s = Math.round(Number(seconds) || 0)
  if (!path || s <= 0) return
  if (durationCache[path] === s) return
  durationCache[path] = s
  await store.setJson('mlp_durations_v1', durationCache)
}

export function getCachedDuration(path) {
  return Number(durationCache[path]) || 0
}

/** 读取 ID3 标签缓存。 */
export async function loadTagCache() {
  const saved = await store.getJson('mlp_tags_v1', null)
  tagCache = saved && typeof saved === 'object' ? saved : {}
  return tagCache
}

/**
 * 读取单个文件的标签（带 mtime 失效的缓存）。
 * 返回值可能为 null（无标签或平台不支持）。
 */
async function readTrackTags(platform, track) {
  if (!platform || !platform.tagger) return null

  const cached = tagCache[track.path]
  if (cached && track.mtime && cached.mtime === track.mtime) return cached

  const result = await platform.tagger.readTags(track.path, coverCacheDir())
  if (!result) return null

  const entry = {
    mtime: track.mtime || 0,
    title: result.title || '',
    artist: result.artist || '',
    album: result.album || '',
    coverPath: result.coverPath || '',
    duration: Number(result.duration) || 0,
    source: result.source || 'none'
  }
  tagCache[track.path] = entry
  return entry
}

/* ------------------------------------------------------------------ */
/* 扫描                                                                */
/* ------------------------------------------------------------------ */

function siblingKey(dir, stem) {
  return dir + '\u0000' + stem
}

/**
 * 扫描目录，返回曲目数组。
 * @returns {Promise<{ ok: boolean, reason: string, tracks: Array, scannedDirs: Array }>}
 */
export async function scanLibrary(options) {
  const opts = options || {}
  const platform = await getPlatform()
  const dirs = (opts.dirs && opts.dirs.length ? opts.dirs : settings.dirs).slice()
  const depth = Number(opts.depth != null ? opts.depth : settings.scanDepth) || 3
  // 「排除 .amr」允许按本次调用覆盖（设置页改完立刻按新值重扫）
  const excludeAmr = (opts.excludeAmr === undefined)
    ? (settings.excludeAmr !== false)
    : (opts.excludeAmr !== false)
  /*
   * 扫音频还是扫视频（实验室 → 视频模式）。
   * 只影响「哪些文件算条目」，其余流程（去重、封面/歌词同名文件、排序字段）完全一样。
   */
  const kind = opts.kind === 'video' ? 'video' : 'audio'

  if (!platform.fs) {
    const cached = await store.getJson(KEY_LIBRARY, [])
    return {
      ok: false,
      reason: 'no-fs',
      tracks: Array.isArray(cached) ? cached : [],
      scannedDirs: []
    }
  }

  const all = []
  const scannedDirs = []
  for (let i = 0; i < dirs.length; i++) {
    const dir = String(dirs[i] || '').replace(/\/+$/, '')
    if (!dir) continue
    try {
      const entries = await platform.fs.listRecursive(dir, depth, [])
      if (entries && entries.length) {
        scannedDirs.push(dir)
        for (let j = 0; j < entries.length; j++) all.push(entries[j])
      }
    } catch (err) {
      console.log('[library] scan failed for ' + dir + ':', err)
    }
  }

  // 建立「目录 + 文件名主体 -> 同主体文件列表」索引，用于查找同名歌词与封面
  const index = Object.create(null)
  for (let i = 0; i < all.length; i++) {
    const e = all[i]
    const key = siblingKey(dirName(e.path), stripExt(e.name).toLowerCase())
    if (!index[key]) index[key] = []
    index[key].push(e)
  }

  const now = Date.now()
  const seen = Object.create(null)
  const tracks = []
  for (let i = 0; i < all.length; i++) {
    const e = all[i]
    if (kind === 'video') {
      if (!isVideoNamed(e.name)) continue
    } else if (!isAudioNamed(e.name, excludeAmr)) {
      continue
    }
    if (seen[e.path]) continue
    seen[e.path] = true

    const dir = dirName(e.path)
    const stem = stripExt(e.name).toLowerCase()
    const parsed = parseFileName(e.name)

    const coverEntry = findSibling(index, dir, stem, COVER_EXTS)
    const lyricEntry = findSibling(index, dir, stem, LYRIC_EXTS)

    // 没有 fs.stat 时，用「首次入库时间」替代文件修改时间
    if (!addedCache[e.path]) addedCache[e.path] = now
    const mtime = Number(e.mtime) || 0

    tracks.push({
      id: e.path,
      path: e.path,
      name: e.name,
      title: parsed.title || stripExt(e.name),
      artist: parsed.artist,
      ext: extOf(e.name),
      size: Number(e.size) || 0,
      mtime: mtime,
      addedAt: addedCache[e.path],
      dir: dir,
      duration: getCachedDuration(e.path),
      cover: coverEntry ? toLocalUrl(coverEntry.path) : '',
      coverPath: coverEntry ? coverEntry.path : '',
      lyricPath: lyricEntry ? lyricEntry.path : ''
    })
  }

  // 读 ID3 标签：标题 / 歌手 / 专辑 / 内嵌封面 / 时长
  // 有标签就用标签，没有才退回文件名推断（文件名推断只在前一步填过一次）
  if (platform.tagger) {
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i]
      let tags = null
      try {
        tags = await readTrackTags(platform, track)
      } catch (err) {
        console.log('[library] readTags failed for ' + track.path + ':', err)
      }
      if (!tags) continue
      if (tags.title) track.title = tags.title
      if (tags.artist) track.artist = tags.artist
      if (tags.album) track.album = tags.album
      if (tags.coverPath) {
        track.coverPath = tags.coverPath
        track.cover = toLocalUrl(tags.coverPath)
      }
      if (tags.duration > 0) track.duration = Math.round(tags.duration)
      track.tagSource = tags.source
    }
    await store.setJson('mlp_tags_v1', tagCache)
  }

  await store.setJson(KEY_LIBRARY, tracks)
  await store.setJson('mlp_added_v1', addedCache)

  return {
    ok: true,
    reason: tracks.length ? 'ok' : 'empty',
    tracks: tracks,
    scannedDirs: scannedDirs
  }
}

/** 在「目录 + 主体名」索引里按扩展名优先级找同名文件。 */
function findSibling(index, dir, stem, exts) {
  const list = index[siblingKey(dir, stem)]
  if (!list) return null
  for (let i = 0; i < exts.length; i++) {
    for (let j = 0; j < list.length; j++) {
      if (extOf(list[j].name) === exts[i]) return list[j]
    }
  }
  return null
}

/* ------------------------------------------------------------------ */
/* 排序与筛选                                                          */
/* ------------------------------------------------------------------ */

export function sortTracks(list, mode) {
  const tracks = (list || []).slice()
  const byName = (a, b) => compareText(a.title || a.name, b.title || b.name)
  // 优先用文件真实修改时间；没有 fs.stat 时退回「入库时间」
  const timeOf = (t) => Number(t.mtime) || Number(t.addedAt) || 0

  switch (mode) {
    case 'name_asc':
      tracks.sort(byName)
      break
    case 'name_desc':
      tracks.sort((a, b) => byName(b, a))
      break
    case 'time_desc':
      tracks.sort((a, b) => timeOf(b) - timeOf(a) || byName(a, b))
      break
    case 'time_asc':
      tracks.sort((a, b) => timeOf(a) - timeOf(b) || byName(a, b))
      break
    case 'size_desc':
      tracks.sort((a, b) => (b.size || 0) - (a.size || 0) || byName(a, b))
      break
    case 'size_asc':
      tracks.sort((a, b) => (a.size || 0) - (b.size || 0) || byName(a, b))
      break
    case 'duration_desc':
      tracks.sort((a, b) => (b.duration || 0) - (a.duration || 0) || byName(a, b))
      break
    case 'duration_asc':
      tracks.sort((a, b) => (a.duration || 0) - (b.duration || 0) || byName(a, b))
      break
    default:
      break
  }
  return tracks
}

export function filterTracks(list, keyword) {
  const kw = String(keyword || '').trim().toLowerCase()
  if (!kw) return (list || []).slice()
  return (list || []).filter((t) => {
    const hay = ((t.title || '') + ' ' + (t.artist || '') + ' ' + (t.name || '')).toLowerCase()
    return hay.indexOf(kw) >= 0
  })
}

export function sortModeLabel(mode) {
  for (let i = 0; i < SORT_MODES.length; i++) {
    if (SORT_MODES[i].value === mode) return SORT_MODES[i].label
  }
  return SORT_MODES[0].label
}

/* ------------------------------------------------------------------ */
/* 歌词读取                                                            */
/* ------------------------------------------------------------------ */

/**
 * 读取并解析某首歌曲的歌词。
 * 优先使用扫描时发现的同名歌词；缺失时探测 LRC/YRC/QRC/TTML/KRC 的大小写组合。
 * @returns {Promise<{ lines: Array, meta: Object, path: string, raw: string }>}
 */
export async function readLyrics(track) {
  const empty = { lines: [], meta: {}, path: '', raw: '' }
  if (!track || !track.path) return empty
  // 在线歌词晚到或缓存写盘失败时仍可显示，翻译和逐字时间轴都不丢。
  if (Array.isArray(track.__lyricLines) && track.__lyricLines.length) {
    return { lines: track.__lyricLines, meta: track.__lyricMeta || {}, path: track.lyricPath || '', raw: track.__lrcText || '' }
  }

  const platform = await getPlatform()
  if (!platform.fs) return empty

  let path = track.lyricPath || ''
  const dir = dirName(track.path)
  const stem = stripExt(track.name || baseName(track.path))

  if (!path) {
    const candidates = []
    for (let e = 0; e < LYRIC_EXTS.length; e++) {
      const ext = LYRIC_EXTS[e]
      candidates.push(dir + '/' + stem + '.' + ext)
      candidates.push(dir + '/' + stem + '.' + ext.toUpperCase())
      candidates.push(dir + '/' + stem + '.' + ext.charAt(0).toUpperCase() + ext.slice(1))
    }
    for (let i = 0; i < candidates.length; i++) {
      try {
        if (await platform.fs.exists(candidates[i])) { path = candidates[i]; break }
      } catch (err) { /* 继续尝试 */ }
    }
  }

  if (!path) return empty

  let text = null
  try {
    text = await platform.fs.readText(path)
  } catch (err) {
    console.log('[library] read lyric failed:', err)
  }
  if (!text) return { lines: [], meta: {}, path: path, raw: '' }

  const parsed = parseLrc(text)
  // 读取不能改正在观察的资源 key；首次发现同名歌词也仅从 result.path 返回。
  // 否则播放器 await 后会把自己的读词结果误判为过期，暂停时还可能一直不显示。
  return { lines: parsed.lines, meta: parsed.meta, path: path, raw: text }
}

function stripFileUrl(value) {
  const s = String(value || '')
  return s.indexOf('file://') === 0 ? s.slice(7) : s
}

function shellQuote(value) {
  return "'" + String(value == null ? '' : value).replace(/'/g, "'\\''") + "'"
}

/** FNV-1a，用于生成缓存文件名。 */
function shortHash(text) {
  let hash = 2166136261
  const s = String(text)
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i)
    hash = (hash * 16777619) >>> 0
  }
  return hash.toString(16)
}

/**
 * 生成「模糊」背景图。
 *
 * 本平台明确不支持 CSS filter（滤镜属于被排除的高级视觉效果），
 * 所以走另一条路：用设备上的 ffmpeg 把封面缩到 24px 宽，
 * 再由渲染层放大铺满整屏 —— 双线性放大的结果就是模糊。
 *
 * @returns {Promise<string>} file:// URL；失败返回空串
 */
export async function buildBackdrop(track) {
  if (!track) return ''
  const raw = track.coverPath || stripFileUrl(track.cover)
  if (!raw) return ''

  const platform = await getPlatform()
  if (!platform.fs || typeof platform.fs.exec !== 'function') return ''

  const dir = coverCacheDir()
  const target = dir + '/' + shortHash(raw) + '_blur.jpg'

  try {
    if (await platform.fs.exists(target)) return toLocalUrl(target)
    await platform.fs.mkdirs(dir)

    const command = 'ffmpeg -y -hide_banner -loglevel error -i ' + shellQuote(raw) +
      ' -vf scale=24:-2 -q:v 12 ' + shellQuote(target) + ' 2>&1'
    await platform.fs.exec(command)

    if (await platform.fs.exists(target)) return toLocalUrl(target)
  } catch (err) {
    console.log('[library] buildBackdrop failed:', err)
  }
  return ''
}

/**
 * 探测封面：扫描阶段已找到就直接用，否则现场探测同名图片。
 * 返回值是可直接给 <image src> 使用的 file:// URL（本地绝对路径需要加前缀）。
 * @returns {Promise<string>}
 */export async function resolveCover(track) {
  if (!track || !track.path) return ''
  if (track.cover) return track.cover

  const platform = await getPlatform()
  if (!platform.fs) return ''

  const dir = dirName(track.path)
  const stem = stripExt(track.name || baseName(track.path))
  for (let i = 0; i < COVER_EXTS.length; i++) {
    const candidate = dir + '/' + stem + '.' + COVER_EXTS[i]
    try {
      if (await platform.fs.exists(candidate)) {
        track.coverPath = candidate
        track.cover = toLocalUrl(candidate)
        return track.cover
      }
    } catch (err) { /* 继续尝试 */ }
  }
  return ''
}

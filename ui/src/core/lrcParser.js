/**
 * 歌词解析 —— 音源插件层的统一入口。
 *
 * 应用里本来就有解析器（`services/lyrics.js`，播放页一直在用），
 * 这里**不重写一遍**，只做三件事：
 *
 *   1. 原样转发 `parseLrc` / `findLyricIndex` / `stripLrcTags`，
 *      保证「插件来的歌词」和「本地 lrc 文件的歌词」走同一套解析，
 *      时间轴行为不会出现两套标准；
 *   2. 补齐插件常见返回形态：字符串 / `{ rawLrc, translation }` / `{ lyric }`；
 *   3. 处理翻译：插件既可能把翻译另给一份（`translation`），
 *      也可能直接塞在 `rawLrc` 里（同一时间戳两行）—— 两种都要吃得下。
 *
 * 输出统一成 `{ meta, lines }`，`lines[i] = { time, text, trans, words? }`，
 * 与播放页现在用的结构完全一致 —— 上层不需要为「插件歌词」写分支。
 * `words`（逐字时间轴）只在歌词原文本身带字级时间戳时才有，
 * 下面所有处理都是**原地改** `lines[i]` 的字段，不会重建行对象，所以它不会在这里丢掉。
 */
import {
  parseLrc as parseLrcBase,
  findLyricIndex as findLyricIndexBase,
  stripLrcTags as stripLrcTagsBase
} from '../services/lyrics.js'

/** 同一时间戳的容差（秒）：翻译行与主行在这个范围内视为同一句 */
const TIME_EPSILON = 0.06
/** 按时间配对翻译时允许的最大偏差（秒） */
const TRANSLATION_MATCH_WINDOW = 0.5

/**
 * 解析 LRC 原文。
 * @param {string} text
 * @returns {{ meta:Object, lines:Array<{time:number,text:string,trans:string}> }}
 */
export function parseLrc(text) {
  return parseLrcBase(text)
}

/** 当前时间对应的行下标（-1 = 还没到第一句） */
export function findLyricIndex(lines, seconds) {
  return findLyricIndexBase(lines, seconds)
}

/** 去掉时间标签，纯文本降级展示用 */
export function stripLrcTags(text) {
  return stripLrcTagsBase(text)
}

/** 解开常见接口的 { lyric: '…' }，不把对象误写成 [object Object]。 */
function lyricText(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  if (typeof value.lyric === 'string') return value.lyric
  if (typeof value.rawLrc === 'string') return value.rawLrc
  if (typeof value.content === 'string') return value.content
  return ''
}

/**
 * 插件歌词只在这里归一化。优先选有可信 words 的原文，再回退普通 LRC。
 * 不能只取 rawLrc：不少音源同时给 rawLrc + yrc/qrc/ttml；逐字数据以前在两层被丢掉。
 * 也不能仅凭字段名优先：字段可能是空串、对象或坏时间轴，解析确实成功才选它。
 */
export function normalizePluginLyric(result) {
  const out = { rawLrc: '', translation: '' }
  if (!result) return out
  if (typeof result === 'string') {
    out.rawLrc = result
    return out
  }

  const keys = ['ttml', 'qrc', 'yrc', 'krc', 'wordLyric', 'rawLyric', 'rawLrc', 'lyric', 'lrc']
  let fallback = ''
  for (let i = 0; i < keys.length; i++) {
    const text = lyricText(result[keys[i]])
    if (!text.trim()) continue
    const parsed = parseLrcBase(text)
    const lines = parsed.lines || []
    if (!fallback && lines.length) fallback = text
    for (let j = 0; j < lines.length; j++) {
      if (lines[j].words && lines[j].words.length) {
        out.rawLrc = text
        break
      }
    }
    if (out.rawLrc) break
  }
  out.rawLrc = out.rawLrc || fallback || lyricText(result.rawLrc) || lyricText(result.lyric) || lyricText(result.lrc)
  out.translation = lyricText(result.translation) || lyricText(result.tlyric) || lyricText(result.trans)
  return out
}

/**
 * 把一份翻译歌词合进主歌词。
 *
 * 两条路，按可靠程度取：
 *   1. 行数相同 → 直接按行号对齐（网易云/QQ 的翻译通常是逐行对应的，最准）；
 *   2. 行数不同 → 按时间戳就近配对（容差 0.5s）。
 * 已经带翻译的行（`rawLrc` 里同时间戳两行，由 parseLrc 处理过）不覆盖。
 *
 * @param {Array} lines 主歌词行
 * @param {string} translationText 翻译 LRC 原文
 */
export function mergeTranslation(lines, translationText) {
  if (!lines || !lines.length || !translationText) return lines

  const parsed = parseLrcBase(translationText)
  const transLines = parsed.lines || []
  if (!transLines.length) return lines

  /* 路径 1：逐行对应 */
  if (transLines.length === lines.length) {
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trans && transLines[i].text) lines[i].trans = transLines[i].text
    }
    return lines
  }

  /* 路径 2：按时间就近配对（两边都是按时间排好序的，走一趟双指针即可） */
  let cursor = 0
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trans) continue
    const target = lines[i].time
    while (cursor < transLines.length - 1 && transLines[cursor + 1].time <= target) cursor++
    let best = -1
    let bestGap = TRANSLATION_MATCH_WINDOW
    for (let j = cursor; j < transLines.length; j++) {
      const gap = Math.abs(transLines[j].time - target)
      if (gap > TRANSLATION_MATCH_WINDOW && transLines[j].time > target) break
      if (gap <= bestGap) {
        bestGap = gap
        best = j
      }
    }
    if (best >= 0 && transLines[best].text) lines[i].trans = transLines[best].text
  }
  return lines
}

/**
 * 解析插件歌词（主 + 翻译），一次到位。
 *
 * @param {Object|string} result 插件 `getLyric` 的返回值
 * @returns {{ meta:Object, lines:Array, raw:string, translation:string, hasTimeline:boolean, hasTranslation:boolean }}
 */
export function parsePluginLyric(result) {
  const normalized = normalizePluginLyric(result)
  const parsed = parseLrcBase(normalized.rawLrc)
  const lines = parsed.lines || []

  /* rawLrc 里没有翻译时，再试插件单独给的那一份 */
  let hasTranslation = false
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trans) { hasTranslation = true; break }
  }
  if (!hasTranslation && normalized.translation) {
    mergeTranslation(lines, normalized.translation)
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trans) { hasTranslation = true; break }
    }
  }

  return {
    meta: parsed.meta || {},
    lines: lines,
    raw: normalized.rawLrc,
    translation: normalized.translation,
    /** 有可用时间轴（>0 行且第一行时间有效） */
    hasTimeline: lines.length > 0,
    hasTranslation: hasTranslation
  }
}

/**
 * 同一时间戳出现两行文本时的处理已经在 parseLrc 里做了，
 * 这里只针对「插件把翻译贴成一段无时间戳的纯文本」的少数情况：
 * 行数与主歌词一致时按行号贴上去。
 */
export function attachPlainTranslation(lines, plainText) {
  if (!lines || !lines.length || !plainText) return lines
  const rows = String(plainText)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map(function (row) { return row.trim() })
    .filter(Boolean)

  if (rows.length !== lines.length) return lines
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trans) lines[i].trans = rows[i]
  }
  return lines
}

/** 当前时间点的歌词行（含翻译），没有就返回空对象 */
export function lyricAt(lines, seconds) {
  const index = findLyricIndexBase(lines, seconds)
  if (index < 0) return { index: -1, text: '', trans: '', time: 0 }
  const line = lines[index]
  return { index: index, text: line.text || '', trans: line.trans || '', time: line.time || 0 }
}

/**
 * 反向：把行数组拼回 LRC 文本（导出/调试用，插件的 `getLyric` 若只认文本也能用上）。
 */
export function buildLrc(lines, meta) {
  const head = []
  const info = meta || {}
  const keys = Object.keys(info)
  for (let i = 0; i < keys.length; i++) head.push('[' + keys[i] + ':' + info[keys[i]] + ']')

  const body = []
  const list = lines || []
  for (let i = 0; i < list.length; i++) {
    const line = list[i]
    if (!line || typeof line.time !== 'number' || !line.text) continue
    const seconds = Math.max(0, line.time)
    const minutes = Math.floor(seconds / 60)
    const rest = seconds - minutes * 60
    const sec = Math.floor(rest)
    const centi = Math.round((rest - sec) * 100)
    const stamp = '[' + pad(minutes, 2) + ':' + pad(sec, 2) + '.' + pad(centi, 2) + ']'
    body.push(stamp + line.text)
    if (line.trans) body.push(stamp + line.trans)
  }
  return head.concat(body).join('\n')
}

function pad(value, width) {
  let text = String(Math.max(0, Math.floor(value)))
  while (text.length < width) text = '0' + text
  return text
}

export { TIME_EPSILON, TRANSLATION_MATCH_WINDOW }

export default {
  parseLrc: parseLrc,
  parsePluginLyric: parsePluginLyric,
  mergeTranslation: mergeTranslation,
  attachPlainTranslation: attachPlainTranslation,
  findLyricIndex: findLyricIndex,
  lyricAt: lyricAt,
  buildLrc: buildLrc,
  stripLrcTags: stripLrcTags
}

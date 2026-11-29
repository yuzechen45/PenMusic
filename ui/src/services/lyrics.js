/**
 * LRC 歌词解析。
 *
 * 支持：
 *   [mm:ss.xx] / [mm:ss.xxx] / [mm:ss:xx] / [mm:ss]
 *   一行多个时间标签
 *   同一时间戳出现两条文本时，第二条视为翻译
 *   [ti:] [ar:] [al:] [by:] [offset:] 元信息
 *
 * 逐字歌词（QRC / YRC / KRC / 增强型 LRC / TTML）在 `services/wordLyrics.js` 里解析，
 * 这里只负责**先试逐字、再退普通**：这些格式的行头是 `[毫秒,毫秒]`（没有冒号），
 * 普通 LRC 的时间标签一个都匹配不上 —— 不接这一步，这类歌词会一行都显示不出来。
 */
import { parseWordLyric } from './wordLyrics.js'

const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
const META_TAG = /^\[(ti|ar|al|by|offset|length|re|ve):(.*)\]$/i

function toSeconds(min, sec, frac) {
  const m = parseInt(min, 10) || 0
  const s = parseInt(sec, 10) || 0
  let ms = 0
  if (frac !== undefined && frac !== null && frac !== '') {
    const f = String(frac)
    // 两位按百分秒、三位按毫秒
    ms = f.length >= 3 ? parseInt(f.slice(0, 3), 10) : parseInt(f, 10) * 10
  }
  return m * 60 + s + ms / 1000
}

/** 「同一时间戳」的容差（秒）：译文行与原文行的时间标签常有 1ms 级差异 */
const SAME_TIME = 0.05
/** 中日韩汉字：用来判断两条文本是不是「中外对照」 */
const CJK_CHAR = /[\u3400-\u9fff\uf900-\ufaff]/

/**
 * 同一时间戳出现两条文本时，第二条视为翻译。
 *
 * 普通 LRC 一直这么做；**逐字格式必须同样做**（2026-08 修）：
 * LDDC 这类工具导出的双语增强型 LRC 是「原文行（内联字级时间戳）+ 译文行（同一开始时间）」
 * 交替排列，逐字那条路以前不配对翻译，于是译文变成一行独立的歌词 ——
 * 它比原文晚 1ms 落地，`findLyricIndex` 取「最后一个 time ≤ 当前时间」的行，
 * 当前行就成了译文：逐字高亮整句跑到译文上，原文反而暗着（用户报的「歌词和翻译错位」）。
 *
 * 合并规则：
 *   - 第二条没有字级时间轴 → 它就是译文（双语导出的译文行只有首尾两个标签）；
 *   - 第二条有、第一条没有 → 译文在前，把带逐字的那条换上来当原文；
 *   - 第二条整句只有一个「字」（同一个开始标签 + 一个收尾标签）→ 译文（判定与语种无关，
 *     英文原文 + 非中文译文也照样配对）；
 *   - 两条都有逐字、又都是同一种文字（多字）→ 对唱/重叠的两句，各自成行，不吞掉任何一条。
 *
 * @param {Array} lines 已按时间排好序的行
 */
function mergeSameTime(lines) {
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const prev = out[out.length - 1]
    if (!prev || Math.abs(prev.time - line.time) >= SAME_TIME) {
      out.push(line)
      continue
    }
    if (!line.text || prev.trans) continue /* 第三条起只丢不记：一行只放一句译文 */
    /* 整句只有一个字段的第二条是译文行 —— 这条判定跟语种无关，
       所以「英文原文 + 俄语/日语罗马字译文」这类也能配对上 */
    const loneSeg = !!(line.words && line.words.length === 1)
    if (prev.words && line.words && !loneSeg && CJK_CHAR.test(prev.text) === CJK_CHAR.test(line.text)) {
      out.push(line)
      continue
    }
    if (!prev.words && line.words) {
      const text = prev.text
      prev.text = line.text
      prev.words = line.words
      if (typeof line.endTime === 'number') prev.endTime = line.endTime
      prev.trans = text
    } else {
      prev.trans = line.text
    }
  }
  return out
}

/**
 * @param {string} text LRC 原文
 * @returns {{ meta: Object, lines: Array<{time:number,text:string,trans:string}> }}
 */
export function parseLrc(text) {
  const meta = {}
  const collected = []

  if (!text) return { meta: meta, lines: [] }

  const rawLines = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')

  /* 元信息先抽一遍：两条解析路都要用（尤其 offset） */
  for (let i = 0; i < rawLines.length; i++) {
    const metaMatch = rawLines[i].match(META_TAG)
    if (metaMatch) meta[metaMatch[1].toLowerCase()] = metaMatch[2].trim()
  }

  const offset = Number(meta.offset) || 0 // 毫秒，正数表示提前
  const shift = offset / 1000

  /* 逐字格式优先（认不出来就是空数组，原样走下面的普通 LRC） */
  const word = parseWordLyric(text)
  if (word.lines.length) {
    const lines = []
    for (let i = 0; i < word.lines.length; i++) {
      const line = word.lines[i]
      if (!line.text) continue
      line.time = Math.max(0, line.time - shift)
      if (typeof line.endTime === 'number') line.endTime = Math.max(line.time, line.endTime - shift)
      const words = line.words
      if (words) {
        for (let w = 0; w < words.length; w++) {
          words[w].startTime = Math.max(0, words[w].startTime - shift)
          words[w].endTime = Math.max(words[w].startTime, words[w].endTime - shift)
        }
      }
      lines.push(line)
    }
    lines.sort((a, b) => a.time - b.time)
    /* 逐字格式的双语导出也要配对翻译，见 mergeSameTime */
    return { meta: meta, lines: mergeSameTime(lines), wordFormat: word.format }
  }

  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i]
    if (!line) continue

    if (META_TAG.test(line)) continue

    TIME_TAG.lastIndex = 0
    const times = []
    let match
    while ((match = TIME_TAG.exec(line)) !== null) {
      times.push(toSeconds(match[1], match[2], match[3]))
    }
    if (times.length === 0) continue

    const content = line.replace(TIME_TAG, '').trim()
    for (let t = 0; t < times.length; t++) {
      collected.push({ time: times[t], text: content, order: i * 1000 + t })
    }
  }

  collected.sort((a, b) => (a.time === b.time ? a.order - b.order : a.time - b.time))

  const lines = []
  for (let i = 0; i < collected.length; i++) {
    const item = collected[i]
    lines.push({ time: Math.max(0, item.time - shift), text: item.text, trans: '' })
  }

  /* 同一时间戳的第二条当作翻译（逐字那条路用的是同一套规则） */
  return { meta: meta, lines: mergeSameTime(lines) }
}

/**
 * 找到当前时间对应的歌词行下标（最后一个 time <= seconds 的行）。
 * 没有任何匹配时返回 -1。
 */
export function findLyricIndex(lines, seconds) {
  if (!lines || lines.length === 0) return -1
  const t = Number(seconds) || 0
  if (t < lines[0].time) return -1
  let low = 0
  let high = lines.length - 1
  let result = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (lines[mid].time <= t) {
      result = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return result
}

/** 去掉常见歌词文件里的时间标签，用于无时间轴时的纯文本降级展示。 */
export function stripLrcTags(text) {
  if (!text) return ''
  const raw = String(text)
  /* 逐字格式（QRC/YRC/KRC/TTML）连行头都不认识，先让逐字解析器把纯文本取出来 */
  const word = parseWordLyric(raw)
  if (word.lines.length) {
    return word.lines.map((line) => line.text).filter(Boolean).join('\n')
  }
  return raw
    .replace(TIME_TAG, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
}

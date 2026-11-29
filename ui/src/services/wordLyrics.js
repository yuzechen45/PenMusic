/**
 * 逐字歌词解析（「字跟着时间亮」的卡拉OK 歌词）。
 *
 * ## 为什么自己写，而不是直接用 `@applemusic-like-lyrics/lyric`
 *
 * 上游那套（https://amll.dev/）数据模型是对的，但**产物进不来**：
 *   - 本项目零第三方运行时依赖，构建链是仓库里 vendored 的 aiot-vue-cli，
 *     没有 `node_modules` 打包管线 —— 要接 npm 产物得先另建一套 vendor 流程；
 *   - 上游为了 TTML 的 zlib 解压带了一个 2.4MB 的 pako，而这里真正要用的
 *     只有「字符串 → 时间轴」这一段纯逻辑；
 *   - 渲染层（Weex 的 `<text>` 不能嵌套，见 `知识.txt:288-308`）本来就必须自研。
 *
 * 所以这里**对齐模型、不搬代码**。渲染层只认下面这些字段：
 *
 *   Line: { time, endTime?, text, trans, words? }
 *   Word: { startTime, endTime, word, spaceAfter }
 *
 * 时间单位统一是**秒**（和 `services/lyrics.js` 里 `lines[i].time` 一致，
 * 不引入第二套单位）；毫秒只出现在解析的中间态。
 *
 * ## 支持的格式
 *
 *   `[mm:ss.xx]`                              普通 LRC（不是逐字，不带 words）
 *   `[mm:ss.xx]<mm:ss.xx>字<mm:ss.xx>字`       增强型 LRC（A2 / 网易云逐字导出）
 *   `[mm:ss.xx]字[mm:ss.xx]字[mm:ss.xx]`        增强型 LRC（方括号内联 / LDDC 等工具导出）
 *   `[1234,5678]字(1234,100,0)字(1334,100,0)`  QRC（解码后的文本，字时间戳在**后面**）
 *   `[1234,5678](1234,100,0)字(1334,100,0)字`  YRC（网易云，字时间戳在**前面**）
 *   `[1234,5678]<0,100,0>字<100,100,0>字`      KRC（酷狗，同上但用尖括号）
 *   `<tt><body><p begin=…><span begin=…>字</span>`  TTML（Apple Music 导出；
 *                                               显式绝对时间、`end` / `dur`）
 *   不是通用 TTML 渲染器：嵌套/继承时间容器保守退回；不解密/解压二进制 KRC。
 *
 * ## 一条硬规矩：宁可没有逐字，也不要错的逐字
 *
 * 解析出来的时间轴一旦不可信（缺真实起点、时间倒流、起点不动、字过多），
 * **整行退回普通歌词**（`words` 不挂）—— 错误的时间轴会让字「跳着亮」，
 * 比整行不亮更难看，而且没法在真机上排查。
 */

/* ------------------------------------------------------------------ *
 * 一、常量
 * ------------------------------------------------------------------ */

/** 毫秒 → 秒 */
const MS = 1000

/** 一行的字级时间戳上限：再多基本是把别的格式认串了，整行退回普通歌词 */
export const MAX_WORDS_PER_LINE = 120

/** 字的最短亮起时长（秒）：上游给 0 时长时，给一个能看见、能点到的区间 */
const MIN_WORD_SECONDS = 0.02

/** 普通 LRC 行头 / 增强型 LRC 的字级行头 */
const LRC_TIME = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
/** QRC / YRC / KRC 的行头：`[起始毫秒,持续毫秒]`（**没有冒号**，普通 LRC 的解析器认不出来） */
const MS_HEADER = /^\s*\[(\d{1,7}),(\d{1,7})\]\s*/
/** 字级时间戳：圆括号（QRC/YRC）或尖括号（KRC），都是「毫秒,毫秒[,忽略]」 */
const WORD_STAMP = /\((\d{1,7}),(\d{1,7})(?:,(\d{1,7}))?\)|<(\d{1,7}),(\d{1,7})(?:,(\d{1,7}))?>/g
/** 增强型 LRC 的字级时间戳：`<mm:ss.xx>` */
const A2_STAMP = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g
/** TTML：支持默认命名空间和显式前缀；复杂嵌套的 span 只保留整行文本。 */
const TTML_LINE = /<(?:[\w.-]+:)?p\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?p>/gi
const TTML_WORD = /<(?:[\w.-]+:)?span\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?span>/gi
const TTML_ATTR = /\b(begin|end|dur)\s*=\s*["']([^"']*)["']/gi
/** 任何标签（取纯文本时用） */
const ANY_TAG = /<[^>]*>/g
const BR_TAG = /<(?:[\w.-]+:)?br\s*\/?>/gi

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' '
}

/* ------------------------------------------------------------------ *
 * 二、小工具
 * ------------------------------------------------------------------ */

/** `mm:ss.xx` → 秒（两位按百分秒、三位按毫秒，与 services/lyrics.js 同规则） */
function lrcSeconds(min, sec, frac) {
  const m = parseInt(min, 10) || 0
  const s = parseInt(sec, 10) || 0
  let ms = 0
  if (frac !== undefined && frac !== null && frac !== '') {
    const f = String(frac)
    ms = f.length >= 3 ? parseInt(f.slice(0, 3), 10) : parseInt(f, 10) * 10
  }
  return m * 60 + s + ms / MS
}

/** 导出型 TTML 的单位：默认帧率 30，tick 未声明时不猜它是多少秒。 */
function ttmlRates(raw) {
  const root = /<(?:[\w.-]+:)?tt\b([^>]*)>/i.exec(raw)
  const attrs = root ? root[1] : ''
  function read(name) {
    const match = new RegExp('(?:^|\\s)(?:[\\w.-]+:)?' + name + '\\s*=\\s*["\']([^"\']+)["\']', 'i').exec(attrs)
    return match ? match[1].trim() : ''
  }
  let frameRate = 30
  const declaredFrame = read('frameRate')
  if (declaredFrame) frameRate = Number(declaredFrame)
  const multiplier = read('frameRateMultiplier')
  if (multiplier) {
    const pair = /^(\d+)\s+(\d+)$/.exec(multiplier)
    frameRate = pair && Number(pair[2]) > 0 ? frameRate * Number(pair[1]) / Number(pair[2]) : 0
  }
  return {
    frameRate: isFinite(frameRate) && frameRate > 0 ? frameRate : 0,
    tickRate: Number(read('tickRate')) || 0
  }
}

/** TTML 的时间：`HH:MM:SS.mmm` / `MM:SS.mmm` / `HH:MM:SS:FF` / 纯秒数 */
function ttmlSeconds(value, rates) {
  if (value === undefined || value === null || value === '') return null
  const text = String(value).trim()
  const metric = /^(\d+(?:\.\d+)?)(ms|h|m|s|f|t)$/.exec(text)
  if (metric) {
    const amount = Number(metric[1])
    if (!isFinite(amount)) return null
    if (metric[2] === 'ms') return amount / 1000
    if (metric[2] === 'h') return amount * 3600
    if (metric[2] === 'm') return amount * 60
    if (metric[2] === 's') return amount
    const rate = rates && (metric[2] === 'f' ? rates.frameRate : rates.tickRate)
    return isFinite(rate) && rate > 0 ? amount / rate : null
  }
  if (/^\d+(?:\.\d+)?$/.test(text)) return isFinite(Number(text)) ? Number(text) : null
  let clock = /^(\d+):(\d{1,2})(?:\.(\d+))?$/.exec(text)
  if (clock) {
    if (Number(clock[2]) >= 60) return null
    return Number(clock[1]) * 60 + Number(clock[2]) + (clock[3] ? Number('0.' + clock[3]) : 0)
  }
  clock = /^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d+))?(?::(\d+))?$/.exec(text)
  if (!clock || Number(clock[2]) >= 60 || Number(clock[3]) >= 60) return null
  const frameRate = rates && rates.frameRate
  if (clock[5] && !(frameRate > 0)) return null
  return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) +
    (clock[4] ? Number('0.' + clock[4]) : 0) + (clock[5] ? Number(clock[5]) / frameRate : 0)
}

/** XML/HTML 实体：只认常见的几个（不引 vendor/he.js 那 100KB） */
function decodeEntities(text) {
  return String(text === undefined || text === null ? '' : text)
    .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, function (all, body) {
      if (body.charAt(0) === '#') {
        const hex = body.charAt(1) === 'x' || body.charAt(1) === 'X'
        const code = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
        return isFinite(code) && code > 0 ? String.fromCharCode(code) : all
      }
      const named = NAMED_ENTITIES[body.toLowerCase()]
      return named === undefined ? all : named
    })
}

/** 去掉残留的时间戳标签并压平空白（整行没有逐字信息时用） */
function plainText(text) {
  return String(text === undefined || text === null ? '' : text)
    .replace(WORD_STAMP, '')
    .replace(A2_STAMP, '')
    .replace(LRC_TIME, '')
    .replace(ANY_TAG, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 取 `<p>` / `<span>` 上的 begin/end/dur */
function readTtmlAttrs(text) {
  const out = {}
  TTML_ATTR.lastIndex = 0
  let match
  while ((match = TTML_ATTR.exec(text)) !== null) out[String(match[1]).toLowerCase()] = match[2]
  return out
}

/** 结束时间：`end` 没写就按 `dur` 换算（TTML 两种写法都合法），都没有就是 null */
function ttmlEnd(attrs, begin, rates) {
  const end = ttmlSeconds(attrs.end, rates)
  if (end !== null) return end
  const dur = ttmlSeconds(attrs.dur, rates)
  if (dur === null || dur <= 0) return null
  return begin + dur
}

/** 造一行：`endTime` 只在真的比 `time` 大时才写，免得给渲染层一个假区间 */
function makeLine(timeSec, endSec, text, words) {
  const line = { time: timeSec, text: text || '', trans: '' }
  if (endSec > timeSec) line.endTime = endSec
  if (words && words.length) line.words = words
  return line
}

/**
 * 把一个字塞进数组。
 *
 * 空白**不单独占一个节点**（Weex 里一个只有空格的 `<text>` 既量不准也容易丢），
 * 而是记在「前一个字后面有没有空格」上，渲染层用 margin 把它画出来 ——
 * 这样折行估算和真实排版用的是同一份数据。
 *
 * `endSec` 传 `null` = 这个字**只有起点**（增强型 LRC、TTML 没写 end、
 * 上游时长给 0）。这种字的收尾要等整行对齐之后才知道（见 `fillEndTimes`），
 * 先用 `openEnd` 标出来 —— 不标的话最后一个字会在整句唱完之前就暗掉。
 */
function pushWord(words, piece, startSec, endSec) {
  const raw = piece === undefined || piece === null ? '' : String(piece)
  const text = raw.trim()
  if (!text) {
    if (raw && words.length) words[words.length - 1].spaceAfter = true
    return false
  }
  if (/^\s/.test(raw) && words.length) words[words.length - 1].spaceAfter = true
  const known = typeof endSec === 'number' && endSec > startSec
  const word = {
    startTime: startSec,
    endTime: known ? endSec : startSec + MIN_WORD_SECONDS,
    word: text,
    spaceAfter: /\s$/.test(raw)
  }
  if (!known) word.openEnd = true
  words.push(word)
  return true
}

/**
 * 逐字时间轴的体检 + 修补。返回 `null` = 这行的逐字信息不可信，整行退回普通歌词。
 *
 * 修的：
 *   - 起点为负 / 时长为 0（上游给 0 的不少，尤其纯音乐段落）；
 *   - 与下一个字重叠（时间戳是「起点+时长」的格式里很常见）。
 * 判死的：
 *   - 起点非有限数、时间倒流（二分查询必须按文本顺序递增）；
 *   - 多个字全停在同一个起点（等于没有可用的逐字推进）。
 */
function finalizeWords(words) {
  if (!words || !words.length) return null

  if (words.length > 1) {
    let moving = false
    for (let i = 1; i < words.length; i++) {
      if (words[i].startTime > words[0].startTime) { moving = true; break }
    }
    if (!moving) return null
  }

  let previous = -1
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (!isFinite(word.startTime) || word.startTime < 0 || word.startTime < previous) return null
    previous = word.startTime
    if (!(word.endTime > word.startTime)) word.endTime = word.startTime + MIN_WORD_SECONDS
    const next = words[i + 1]
    if (next && next.startTime > word.startTime && word.endTime > next.startTime) {
      word.endTime = next.startTime
    }
  }
  return words
}

/** 逐字数组拼回一整行文本（翻译配对、导出、降级渲染都要用） */
export function wordsPlainText(words) {
  if (!words || !words.length) return ''
  let out = ''
  for (let i = 0; i < words.length; i++) {
    out += words[i].word + (words[i].spaceAfter ? ' ' : '')
  }
  return out.trim()
}

/* ------------------------------------------------------------------ *
 * 三、格式识别
 * ------------------------------------------------------------------ */

/**
 * 这份歌词里有没有逐字信息（只看格式特征，不做完整解析）。
 * @returns {''|'ttml'|'ms'|'lrc-a2'|'lrc-inline'} `'ms'` = QRC/YRC/KRC 这一族（行头是毫秒对）
 */
export function detectWordFormat(text) {
  if (!text) return ''
  const raw = String(text)
  if (/<(?:[\w.-]+:)?p\b[^>]*\bbegin\s*=/i.test(raw)) return 'ttml'
  /* `[1234,5678]` 行头：普通 LRC 的 `[mm:ss.xx]` 里一定有冒号，两者不会混 */
  if (/^[ \t]*\[\d{1,7},\d{1,7}\]/m.test(raw)) return 'ms'
  /* 增强型 LRC：行头之后紧跟着字级时间戳 `<mm:ss.xx>` */
  if (/\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*<\d{1,3}:\d{1,2}/.test(raw)) return 'lrc-a2'
  /* 增强型 LRC（方括号内联）：`[t]字[t]字…`，见 inlineRowStamps */
  if (detectInlineLrc(raw)) return 'lrc-inline'
  return ''
}

/* ------------------------------------------------------------------ *
 * 四、各族格式的解析
 * ------------------------------------------------------------------ */

/** `[1234,5678]字(0,100,0)字…` 一行 */
function parseMsLine(raw) {
  const head = MS_HEADER.exec(raw)
  if (!head) return null
  const startSec = (Number(head[1]) || 0) / MS
  const endSec = startSec + (Number(head[2]) || 0) / MS
  const content = raw.slice(head[0].length)

  const stamps = []
  WORD_STAMP.lastIndex = 0
  let match
  while ((match = WORD_STAMP.exec(content)) !== null) {
    const startMs = Number(match[1] !== undefined ? match[1] : match[4]) || 0
    const durationMs = Number(match[2] !== undefined ? match[2] : match[5]) || 0
    stamps.push({
      index: match.index,
      /* `stop` = 这个时间戳在**字符串**里的结束位置（`end` 是时间，别混） */
      stop: match.index + match[0].length,
      start: startMs / MS,
      dur: durationMs / MS,
      angle: match[4] !== undefined
    })
  }

  if (!stamps.length || stamps.length > MAX_WORDS_PER_LINE) {
    const text = plainText(content)
    if (!text) return null
    return { line: makeLine(startSec, endSec, text, null), style: '' }
  }

  /*
   * 时间戳在字**前面**（YRC/KRC）还是**后面**（QRC）？
   * 只看「第一个戳的位置」不够：行首多一个空格的 QRC 行会被误判成前缀格式，
   * 于是每个字都配上后一个字的文本、第一个字直接空掉。两边一起看更稳：
   *   前面是空白 + 后面还有字 → 前缀；前面有字 + 后面是空白 → 后缀；
   * 两边都有字（带尾部注解之类）就退回老规则。
   */
  const before = content.slice(0, stamps[0].index)
  const after = content.slice(stamps[stamps.length - 1].stop)
  let prefix
  if (!before.trim() && after.trim()) prefix = true
  else if (before.trim() && !after.trim()) prefix = false
  else prefix = stamps[0].index === 0

  /* KRC 尖括号是相对行首的偏移，即使第一个字很晚开口也必须加回行首。
     圆括号 QRC/YRC 才是绝对时间；同一行混两种标记则不猜，保留整行。 */
  const angle = stamps[0].angle
  for (let i = 1; i < stamps.length; i++) {
    if (stamps[i].angle !== angle) {
      return { line: makeLine(startSec, endSec, plainText(content), null), style: '' }
    }
  }
  const base = angle ? startSec : 0

  const words = []
  for (let i = 0; i < stamps.length; i++) {
    const stamp = stamps[i]
    let piece
    if (prefix) {
      const next = stamps[i + 1]
      piece = content.slice(stamp.stop, next ? next.index : content.length)
    } else {
      piece = content.slice(i === 0 ? 0 : stamps[i - 1].stop, stamp.index)
    }
    pushWord(words, piece, base + stamp.start, stamp.dur > 0 ? base + stamp.start + stamp.dur : null)
  }

  /* 未带标签的 QRC 尾巴没有真实起点；不能把前字终点当成它的歌唱时间。
     丢掉整行 words 而非丢字，普通行文本仍包含尾巴。 */
  const incomplete = !prefix && !!after.trim()
  const fixed = incomplete ? null : finalizeWords(words)
  const text = fixed ? wordsPlainText(fixed) : plainText(content)
  if (!text) return null
  return {
    line: makeLine(startSec, endSec, text, fixed),
    style: fixed ? (stamps[0].angle ? 'krc' : (prefix ? 'yrc' : 'qrc')) : ''
  }
}

/**
 * 一行普通 LRC（`[mm:ss.xx]词`），**只给混排文件兜底**。
 *
 * 有的歌词文件一部分行带字级时间戳、另一部分就是普通行（副歌重复、对话行、
 * 上游只给了一部分逐字）。以前这些行会被整行丢掉 —— 比没有逐字更糟。
 */
/** 一行里所有 `[mm:ss.xx]` 标签（字符串位置 + 秒） */
function lrcHeads(row) {
  LRC_TIME.lastIndex = 0
  const heads = []
  let match
  while ((match = LRC_TIME.exec(row)) !== null) {
    heads.push({ index: match.index, end: LRC_TIME.lastIndex, sec: lrcSeconds(match[1], match[2], match[3]) })
  }
  return heads
}

function parsePlainLrcLines(raw) {
  if (!raw) return []
  const heads = lrcHeads(raw)
  if (!heads.length) return []
  let cut = 0
  for (let h = 0; h < heads.length; h++) {
    if (heads[h].index <= cut) cut = heads[h].end
    else break
  }
  const text = plainText(raw.slice(cut))
  if (!text) return []

  /*
   * 每个标签都是新的一句 —— 除了**收尾标签**：
   * 双语增强型 LRC 的译文行写成 `[00:10.00]译文[00:15.00]`（前面有字、后面没字），
   * 那个尾巴是这一句的结束时间。以前照收，一行译文会变出两行一模一样的歌词，
   * 其中一行还比原文晚 1ms 落地 —— 逐字高亮就跑到那行重复的译文上去了。
   */
  const starts = []
  let endSec = 0
  for (let h = 0; h < heads.length; h++) {
    const head = heads[h]
    const stop = h + 1 < heads.length ? heads[h + 1].index : raw.length
    if (!raw.slice(head.end, stop).trim() && raw.slice(0, head.index).trim()) {
      endSec = head.sec
      continue
    }
    starts.push(head.sec)
  }
  if (!starts.length) return []

  const lines = []
  for (let s = 0; s < starts.length; s++) {
    lines.push(makeLine(starts[s], s === starts.length - 1 ? endSec : 0, text, null))
  }
  return lines
}

/** 「同一句」的指纹：时间差 50ms 以内、去掉空白后文本一样，就当成同一句 */
function lineKey(line) {
  return Math.round(line.time * 20) + '|' + String(line.text || '').replace(/\s+/g, '')
}

/** 同一句既有逐字行、又有普通 LRC 副本时只留逐字那份 */
function dropPlainCopies(lines) {
  const seen = {}
  let hasWords = false
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].words) continue
    hasWords = true
    seen[lineKey(lines[i])] = true
  }
  if (!hasWords) return lines
  const kept = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.words && seen[lineKey(line)]) continue
    kept.push(line)
  }
  return kept
}

/**
 * 「内联方括号」字级时间戳（LDDC 等工具导出的增强型 LRC）：
 *   `[00:02.803]Hear [00:03.467]the [00:03.740]melody[00:04.169]`
 *
 * 和普通 LRC 的唯一区别是**标签中间夹着字**：
 *   `[00:10.00][01:20.00]词`  行首连着两个标签 = 同一句重复唱，中间没有字 → 不是逐字；
 *   `[00:10.00]词[00:10.50]词` 中间夹着字 → 就是字级时间轴。
 * 所以判据只看「相邻两个标签之间有没有非空文本」，普通的重复行不会被误判。
 *
 * @returns {Array|null} 标签列表（可直接当字级时间轴用）；null = 这行不是这种格式
 */
function inlineRowStamps(row) {
  const heads = lrcHeads(row)
  if (heads.length < 3 || heads.length > MAX_WORDS_PER_LINE) return null
  let pieces = 0
  let previous = -Infinity
  for (let i = 0; i < heads.length; i++) {
    if (!(heads[i].sec >= previous)) return null   /* 时间倒流：不是时间轴 */
    previous = heads[i].sec
    const next = heads[i + 1]
    if (next && row.slice(heads[i].end, next.index).trim()) pieces++
  }
  return pieces >= 2 ? heads : null
}

/**
 * 整份文件是不是「内联方括号」格式。
 * 一行孤例可能只是普通 LRC 里恰好夹了个时间戳，所以要求两行以上
 * （或唯一那一行里有很多个标签）。
 */
function detectInlineLrc(raw) {
  const rows = raw.split('\n')
  let inlineRows = 0
  let stamps = 0
  for (let i = 0; i < rows.length; i++) {
    const heads = inlineRowStamps(rows[i])
    if (!heads) continue
    inlineRows++
    stamps += heads.length
  }
  return inlineRows >= 2 || (inlineRows === 1 && stamps >= 5)
}

/** 内联方括号整份（混排文件里的普通行照样收下，见 parsePlainLrcLines） */
function parseInlineLyrics(raw) {
  const rows = raw.split('\n')
  const lines = []
  let format = ''
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!row) continue
    const heads = inlineRowStamps(row)
    if (!heads) {
      const plain = parsePlainLrcLines(row)
      for (let p = 0; p < plain.length; p++) lines.push(plain[p])
      continue
    }
    const startSec = heads[0].sec
    const last = heads[heads.length - 1]
    /* 最后一个标签后面没有字 = 整句的收尾时间（LDDC 就是这么写的） */
    const endSec = row.slice(last.end).trim() ? 0 : last.sec

    const words = []
    for (let h = 0; h < heads.length; h++) {
      const head = heads[h]
      const next = heads[h + 1]
      const piece = row.slice(head.end, next ? next.index : row.length)
      if (!next && !piece.trim()) break   /* 收尾标签：时间已经记进 endSec */
      pushWord(words, piece, head.sec, next ? next.sec : null)
    }
    const fixed = finalizeWords(words)
    const text = fixed ? wordsPlainText(fixed) : plainText(row)
    if (!text) continue
    if (fixed && !format) format = 'lrc-inline'
    lines.push(makeLine(startSec, endSec, text, fixed))
  }
  return { lines: dropPlainCopies(lines), format: format }
}

/** QRC / YRC / KRC 整份（途中遇到普通 LRC 行也收下来，见 `parsePlainLrcLines`） */
function parseMsLyrics(raw) {
  const rows = raw.split('\n')
  const lines = []
  let format = ''
  for (let i = 0; i < rows.length; i++) {
    const parsed = parseMsLine(rows[i])
    if (parsed) {
      if (parsed.style && !format) format = parsed.style
      lines.push(parsed.line)
      continue
    }
    const plain = parsePlainLrcLines(rows[i])
    for (let p = 0; p < plain.length; p++) lines.push(plain[p])
  }

  /* 有的文件同时带「普通 LRC 副本」和逐字行（同一句两种写法）：只留逐字那份 */
  return { lines: dropPlainCopies(lines), format: format }
}

/** 增强型 LRC：`[mm:ss.xx]<mm:ss.xx>字<mm:ss.xx>字` */
function parseA2Lyrics(raw) {
  const rows = raw.split('\n')
  const lines = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!row) continue

    const heads = lrcHeads(row)
    if (!heads.length) continue
    let match

    /* 行首可能连着好几个时间标签（同一句重复唱），逐字部分从最后一个之后开始 */
    let cut = 0
    for (let h = 0; h < heads.length; h++) {
      if (heads[h].index <= cut) cut = heads[h].end
      else break
    }
    const content = row.slice(cut)

    const stamps = []
    A2_STAMP.lastIndex = 0
    while ((match = A2_STAMP.exec(content)) !== null) {
      stamps.push({
        index: match.index,
        stop: A2_STAMP.lastIndex,
        sec: lrcSeconds(match[1], match[2], match[3])
      })
    }

    let words = null
    if (stamps.length && !content.slice(0, stamps[0].index).trim() && stamps.length <= MAX_WORDS_PER_LINE) {
      const collected = []
      for (let s = 0; s < stamps.length; s++) {
        const stamp = stamps[s]
        const next = stamps[s + 1]
        const piece = content.slice(stamp.stop, next ? next.index : content.length)
        pushWord(collected, piece, stamp.sec, next ? next.sec : null)
      }
      words = finalizeWords(collected)
    }

    const text = words ? wordsPlainText(words) : plainText(content)
    if (!text) continue
    lines.push(makeLine(heads[0].sec, 0, text, words))
    /* 重复的行首是行级时间，不是第二套字级时间：保文本，不平移/编造 words。 */
    for (let h = 1; h < heads.length; h++) lines.push(makeLine(heads[h].sec, 0, text, null))
  }
  return lines
}

/** TTML 导出型：只接受显式段落/字起点，不从 p.begin 生成 span 的假起点。 */
function parseTtml(raw) {
  const lines = []
  const rates = ttmlRates(raw)
  /* 不实现 TTML 的层级/顺序时间容器；不能把继承的相对时间当成歌曲绝对时间。 */
  if (/<(?:[\w.-]+:)?(?:body|div)\b[^>]*\b(?:begin|end|dur)\s*=/i.test(raw) ||
      /\btimeContainer\s*=\s*["']seq["']/i.test(raw)) return lines
  TTML_LINE.lastIndex = 0
  let match
  while ((match = TTML_LINE.exec(raw)) !== null) {
    const attrs = readTtmlAttrs(match[1])
    const begin = ttmlSeconds(attrs.begin, rates)
    if (begin === null) continue
    const end = ttmlEnd(attrs, begin, rates)
    const inner = match[2]
    const fullText = decodeEntities(inner.replace(BR_TAG, ' ').replace(ANY_TAG, '')).replace(/\s+/g, ' ').trim()
    if (!fullText) continue

    const collected = []
    let trusted = !((attrs.end || attrs.dur) && (end === null || end <= begin))
    let cursor = 0
    TTML_WORD.lastIndex = 0
    let span
    while ((span = TTML_WORD.exec(inner)) !== null) {
      const gap = decodeEntities(inner.slice(cursor, span.index).replace(BR_TAG, ' ').replace(ANY_TAG, ''))
      if (gap.trim()) trusted = false // 未定时的字/标点不可偷偷吞掉或补一个起点
      else if (/\s/.test(gap) && collected.length) collected[collected.length - 1].spaceAfter = true
      cursor = TTML_WORD.lastIndex
      const spanAttrs = readTtmlAttrs(span[1])
      const start = ttmlSeconds(spanAttrs.begin, rates)
      const spanText = decodeEntities(span[2].replace(BR_TAG, ' ').replace(ANY_TAG, '')).replace(/\s+/g, ' ')
      if (/<[^>]*>/.test(span[2]) || start === null || start < begin || (end !== null && start >= end)) {
        trusted = false
        continue
      }
      const spanEnd = ttmlEnd(spanAttrs, start, rates)
      /* 未写 end/dur 的真实起点可以补收尾；写了却解析失败/倒流的区间不能猜。 */
      if (((spanAttrs.end || spanAttrs.dur) && spanEnd === null) || (spanEnd !== null && spanEnd <= start)) {
        trusted = false
        continue
      }
      pushWord(collected, spanText, start, spanEnd)
    }
    const tail = decodeEntities(inner.slice(cursor).replace(BR_TAG, ' ').replace(ANY_TAG, ''))
    if (tail.trim()) trusted = false
    const words = trusted ? finalizeWords(collected) : null
    /* XML 空白在 span 外也有语义；文本往返不一致时只保留整行，不能丢字或改排版。 */
    const faithful = words && wordsPlainText(words) === fullText ? words : null
    lines.push(makeLine(begin, end === null ? 0 : end, fullText, faithful))
  }
  return lines
}

/**
 * 补齐每行的结束时间：没有 `endTime` 的（增强型 LRC、TTML 缺 end）
 * 用**下一行的起点**收尾，最后一行给 4 秒——这是渲染层判断
 * 「这句唱完了没有」的唯一依据，缺了会让最后一句一直亮着。
 */
function fillEndTimes(lines) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    let next = null
    /* 同起点的翻译/伴唱不应把这一行截成 0 秒；用下一条严格更晚的起点收尾。 */
    for (let n = i + 1; n < lines.length; n++) {
      if (lines[n].time > line.time) { next = lines[n]; break }
    }
    /* 行的结束：自己带就用（但不能越过下一行的起点），没带就用下一行的起点 */
    if (!(line.endTime > line.time)) line.endTime = next ? next.time : line.time + 4
    if (next && line.endTime > next.time) line.endTime = next.time
    /* 只有**不知道收尾时间**的字（增强型 LRC、TTML 没写 end、上游时长给 0）
       才需要补 —— 不补的话它只有 20ms 的窗口，一帧就闪过去了：
         - 中间的字补到**下一个字的起点**（唱到下一个字之前它都得亮着）；
         - 最后一个字补到这行的结束时间。
       带时长格式（QRC/YRC/KRC）的末字收尾是**真的**，它们没有 `openEnd`，不受影响。 */
    const words = line.words
    if (words && words.length) {
      for (let w = 0; w < words.length; w++) {
        const word = words[w]
        if (!word.openEnd) continue
        const after = words[w + 1]
        const until = after ? after.startTime : line.endTime
        if (until > word.endTime) word.endTime = until
      }
      const last = words[words.length - 1]
      if (!(last.endTime > last.startTime)) last.endTime = last.startTime + MIN_WORD_SECONDS
    }
    for (let w = 0; w < (words ? words.length : 0); w++) delete words[w].openEnd
  }
  return lines
}

/* ------------------------------------------------------------------ *
 * 五、对外接口
 * ------------------------------------------------------------------ */

/**
 * 解析逐字歌词。**认不出来就返回空**（`lines: []`），
 * 上层据此走原来的普通 LRC 解析，行为一个字都不变。
 *
 * @param {string} text 歌词原文
 * @returns {{ format: string, lines: Array }}
 */
export function parseWordLyric(text) {
  if (!text) return { format: '', lines: [] }
  const raw = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const family = detectWordFormat(raw)
  if (!family) return { format: '', lines: [] }

  let lines = []
  let format = ''
  if (family === 'ttml') {
    lines = parseTtml(raw)
    format = lines.length ? 'ttml' : ''
  } else if (family === 'ms') {
    const parsed = parseMsLyrics(raw)
    lines = parsed.lines
    format = parsed.format
  } else if (family === 'lrc-inline') {
    const parsed = parseInlineLyrics(raw)
    lines = parsed.lines
    format = parsed.format
  } else {
    lines = parseA2Lyrics(raw)
    format = lines.length ? 'lrc-a2' : ''
  }

  if (!lines.length) return { format: '', lines: [] }
  lines.sort((a, b) => a.time - b.time)
  fillEndTimes(lines)
  return { format: format || 'lrc', lines: lines }
}

/** 这一行有没有逐字信息（渲染层据此决定要不要拆字） */
export function lineHasWords(line) {
  return !!(line && line.words && line.words.length)
}

/** 当前时间落在第几个字上（最后一个 startTime <= seconds 的字），没有则 -1 */
export function findWordIndex(words, seconds) {
  if (!words || !words.length) return -1
  const t = Number(seconds) || 0
  if (t < words[0].startTime) return -1
  let low = 0
  let high = words.length - 1
  let result = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (words[mid].startTime <= t) {
      result = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return result
}

/** 当前这个字唱到几成（0=还没开口，1=唱完），用来做「正在唱的那个字」的渐变 */
export function wordProgress(word, seconds) {
  if (!word) return 0
  const t = Number(seconds) || 0
  if (t <= word.startTime) return 0
  if (t >= word.endTime) return 1
  const span = word.endTime - word.startTime
  return span > 0 ? (t - word.startTime) / span : 1
}

export default {
  parseWordLyric: parseWordLyric,
  detectWordFormat: detectWordFormat,
  wordsPlainText: wordsPlainText,
  lineHasWords: lineHasWords,
  findWordIndex: findWordIndex,
  wordProgress: wordProgress
}

<template>
  <div class="panel">
    <div v-if="lines.length === 0" class="panel-empty">
      <text class="t-mute t-center">{{ emptyText }}</text>
    </div>

    <div
      v-else
      class="viewport"
      @touchstart="onTouchStart"
      @touchmove="onTouchMove"
      @touchend="onTouchEnd"
      @touchcancel="onTouchEnd"
    >
      <div class="track" :style="trackStyle">
        <div
          v-for="row in rows"
          :key="row.key"
          class="line"
          :style="boxStyle(row)"
          @click="onLineTap(row)"
        >
          <div class="line-mark" :style="markStyle(row)"></div>
          <div class="line-text">
            <!-- 高频逐字上色隔离在单行组件；父面板不再每帧重绘/滚动。 -->
            <karaoke-line
              v-if="row.pieces"
              :pieces="row.pieces"
              :active="row.active"
              :distance="row.distance"
              :running="row.key === activeIndex && !!playing"
              :enabled="karaokeEnabled || wordLiftEnabled"
              :word-lift="wordLiftEnabled"
              :position="position"
              :rate="rate"
              :fs-main="fsMainVh"
              :fs-active="fsActiveVh"
              :lh-main="lhMainVh"
              :lh-active="lhActiveVh"
            ></karaoke-line>
            <text v-else class="line-main" :style="textStyle(row)">{{ row.text }}</text>
            <text
              v-if="row.trans && showTranslation"
              class="line-trans"
              :style="transStyle(row)"
            >{{ row.trans }}</text>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
/**
 * 歌词面板（变高度滚动版）。
 *
 * 关键点：**不截断**。
 * 之前用 `lines: 1`，falcon 的编译器会把它编译成
 *   overflow:hidden + text-overflow:ellipsis + -webkit-line-clamp:1
 * 于是长句一律变成 "Win it now! Be the sharp no one can i..."。
 * 现在去掉 lines / text-overflow，让 <text> 自然换行，整句完整显示。
 *
 * 代价：行高不再统一，老算法「行号 × 行高 直接算位移」失效。
 * 因此这里自己估算每行会折成几行（CJK 按 1 字宽、拉丁按词宽），
 * 算出每行的像素高度，再滚动累计高度把当前行顶到可视区中央。
 *
 * 换行规则（与运行时一致的部分）：
 *   - 中日韩字符：逐字折行，字宽 ≈ 1em；
 *   - 拉丁字母/数字：按「词」折行（遇到空格才断），宽度按字符估算；
 *   - 超长单词（无空格）按上限再补行数。
 *
 * 估算宁可偏大：盒子多留白只是行距松一点，估小了会把字压在一起。
 *
 * ---------------------------------------------------------------------------
 * 手动滚动（手指上下滑）
 *
 * 自动跟随的位移叫 `autoOffset`。手指按下时把当时的 autoOffset 与「窗口起点」
 * 一起**冻结**，拖动期间只改 `dragOffset`，松手后再解冻 —— 这样：
 *   - 拖动时不会被「唱到下一句」突然拽走；
 *   - 拖动时 1:1 跟手（transitionDuration 置 0ms），松手后 300ms 平滑回到当前行。
 *
 * 拖动范围按「轨道内容」夹紧，不允许拖出空白：位移上限 0（顶部贴可视区顶部），
 * 下限 `可视区高 - 轨道总高`；内容比可视区还短时直接不给拖。
 *
 * ---------------------------------------------------------------------------
 * 逐字（卡拉OK）歌词
 *
 * 数据层（services/wordLyrics.js）把 QRC / YRC / KRC / 增强型 LRC / TTML 解析成
 * `line.words = [{ startTime, endTime, word, spaceAfter }]`（单位：秒）。
 * 渲染这一侧的限制是：**`<text>` 组件不能嵌套任何组件或标签**（知识.txt），
 * 所以「一行里只有某几个字变色」没法用一个文本节点做出来 —— 只能把这一行按字
 * 拆成多个并列的 `<text>`，放进一个 `flex-wrap` 的行里（见 .line-words）。
 *
 * 默认关闭（karaokeEnabled 必须明确为 true）。开启时窗口内有 words 的行一直
 * 保持同一种节点结构，不在换句时来回切整行 text / flex，避免重建带来的闪烁。
 *
 * **普通 LRC（只有整句时间戳）也逐字**：按「本句时间戳 → 下一句时间戳」把这段时间
 * 按音节权重分给每个字（见 buildLrcPieces）—— 老歌词文件也能一个字一个字亮。
 * 远处（distance > KARAOKE_LRC_ROWS）的插值行仍走整行文本，省文本节点。
 * 只有正在唱的单行组件跑非响应式时钟，且只在字的颜色状态改变时发布 states；
 * 时钟的锚点、帧句柄都不在本面板 data 里，不触发整块面板/位移的逐帧重绘。
 */
import { LAYOUT } from '../utils/screen.js'
import { touchY } from '../utils/touch.js'
import KaraokeLine from './KaraokeLine.vue'

/* ------- 字号的 1× 基准：实际下发时乘以设置里的倍率（见 fsMainVh 等 computed） -------
 *
 * `<style>` 里 .line-main / .line-trans 也写着同一组数值，那是**默认值/兜底**：
 * 每行都会用内联 style 覆盖字号与行高（内联优先），所以改倍率不必动样式。
 * 三处消费同一组 computed：内联样式、行高估算（rows）、逐字节点（KaraokeLine props）。
 */
const FS_MAIN_VH = 6.6    /* 所有行共用的字号基准：**行高只由内容决定**，不随「谁是当前行」变 */
const FS_TRANS_VH = 5.6   /* .line-trans font-size */
/** 行高 = 字号 × 这个比例（三档字号共用同一个比例，缩放后关系不变） */
const LINE_RATIO = 1.3
const GAP_VH = 0.6        /* .line-trans margin-top */
const PAD_L_VH = 3        /* .line padding 左右 */
const MARK_W_VH = 0.6     /* .line-mark 宽 */
const MARK_GAP_VH = 2     /* .line-mark margin-right */
const BOX_PAD_VH = 1.8    /* 每行盒子上下留白（视觉行距） */
const VIEWPORT_VH = 59    /* .viewport height */

/*
 * 面板宽度与高度来自 player.vue 的布局，**改了那边必须同步改这里**：
 *   .pb-body    左右内边距 3vh        -> MAIN_PAD_VH
 *   .pb-left    封面列宽度 32vw       -> LEFT_COL_VW
 *   .pb-right   左内边距 2.4vh        -> RIGHT_PAD_VH
 *   .viewport   高度 59vh             -> VIEWPORT_VH
 * 漏掉左边 32vw 的话，可用宽度会按整屏算（约 1.5 倍），
 * 长句会被误判成一行，真机折成两三行后就会互相压字。
 */
const LEFT_COL_VW = 32    /* player 页 .pb-left 宽度 */
const MAIN_PAD_VH = 3     /* player 页 .pb-body 左右内边距 */
const RIGHT_PAD_VH = 2.4  /* player 页 .pb-right 左内边距 */

/** 文本可用宽度的安全系数：估宽一点，宁可早折行也不要溢出 */
const WIDTH_SAFETY = 1.08
/**
 * 逐字拆分与「极端长歌词」的窗口半径（每侧多渲染几行）。
 *
 * 正常歌词**不用**它：窗口恒为 0、整首渲染（见 windowStart）。
 * 只有在行数超过 MAX_LINES 时才退回「以当前行为中心开窗」的老策略。
 */
const SIDE = 10
/**
 * 整首渲染的行数上限。
 *
 * 一台词典笔同时挂着几百个行容器会明显掉帧，而正常歌曲的歌词在 40~120 行
 * （一首 5 分钟的中文歌大约 60~80 句）。500 行已经超出「正常歌词」的范畴
 * （多半是纯文本被当歌词、或极长的文本），此时宁可退回开窗策略。
 */
const MAX_LINES = 300
/** 单行最多按几行估（防止异常长文本撑出天价盒子） */
const MAX_ROWS = 12
/** 自动跟随时的滚动动画时长（毫秒），必须与 .track 的 transition 一致 */
const TRANSITION_MS = 300
/** 松手后停留多久再回到当前行（毫秒）：留出看歌词的时间 */
const RETURN_DELAY_MS = 3000
/**
 * 拖动看门狗（毫秒）。
 *
 * 「播放时一拖就回原位」还有一个只在真机上出现的成因：**有些固件不发 touchend**
 * （或手势被系统接管），于是 `dragging` 永远停在 true —— 画面卡在按下那一刻的
 * 位置，看起来就是「拖不动 / 被拽回原来那一行」。这里给按住状态一个上限：
 * 到点还没松手就自己收尾（停留 + 倒计时），至少不会一直卡住。
 * 取 60 秒：正常看歌词不会按着一分钟，真按到了也只是提前回到自动跟随。
 */
const DRAG_WATCHDOG_MS = 60000

/**
 * 拖动时 `transitionDuration` 用多少毫秒。
 *
 * **不能是 0**：0 在某些渲染器上会被当成「没设置」而回落到静态样式里的 300ms，
 * 那样拖动就是「慢半拍再追上」—— 典型的不跟手。1ms 与 0 观感无区别，
 * 但绕开了这个歧义。
 */
const DRAG_TRANSITION_MS = 1

/** vh -> px（不取整，用于估算；样式里再取整） */
function vh(percent) {
  return (LAYOUT.height * percent) / 100
}

/**
 * 事件里的触摸点列表（没有就返回 null）。
 * 用来判断「这个事件发生时手指还在不在屏幕上」—— 有的固件不发 touchend，
 * 但后续 touchmove 里 touches 已经是空的（见 onTouchMove 的收尾分支）。
 */
function touchListOf(event) {
  if (!event) return null
  if (event.touches && typeof event.touches.length === 'number') return event.touches
  const data = event.data || event.detail
  if (data && data.touches && typeof data.touches.length === 'number') return data.touches
  return null
}

/**
 * 两份歌词内容是否相同。
 *
 * 只比「内容」不比引用：父组件每次重渲染都可能生成一个新数组（`player.vue` 里
 * 位置每 250ms 更新一次，随时会触发重渲染），引用变了不代表换了歌。
 * 真换了歌时行数 / 时间戳 / 文本至少有一处不同，所以逐个比对足够可靠。
 */
function sameLyrics(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i] || {}
    const y = b[i] || {}
    if (x.time !== y.time || x.text !== y.text || (x.trans || '') !== (y.trans || '')) {
      return false
    }
  }
  return true
}

/** 是否东亚全角字符（占 1em） */
function isWide(code) {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0x303e) ||
    (code >= 0x3041 && code <= 0x33ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xa000 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  )
}

/** 单字符估算宽度（px） */
function charWidth(code, fontPx) {
  if (code === 32 || code === 9) return fontPx * 0.3
  if (isWide(code)) return fontPx
  if (code >= 48 && code <= 57) return fontPx * 0.56   /* 0-9 */
  if (code >= 65 && code <= 90) return fontPx * 0.66   /* A-Z */
  if (code >= 97 && code <= 122) return fontPx * 0.54  /* a-z */
  return fontPx * 0.44                                  /* 标点、空白符 */
}

/**
 * 估算一段文本在给定宽度下会占几行。
 * @param {string} text
 * @param {number} fontPx 字号
 * @param {number} limit  可用宽度
 * @return {number} 行数（至少 1）
 */
function wrapRows(text, fontPx, limit) {
  const src = String(text == null ? '' : text)
  if (!src.length) return 1
  const max = limit > fontPx ? limit : fontPx

  let rows = 1
  let w = 0
  let i = 0
  const n = src.length

  while (i < n) {
    const code = src.charCodeAt(i)

    /* 空格：可以吃掉，也可以作为折行点 */
    if (code === 32 || code === 9) {
      w += charWidth(code, fontPx)
      i++
      continue
    }

    /* 全角字符：逐字折行 */
    if (isWide(code)) {
      const cw = charWidth(code, fontPx)
      if (w > 0 && w + cw > max) {
        rows++
        w = cw
      } else {
        w += cw
      }
      i++
      continue
    }

    /* 拉丁词：整词一起放，放不下就换行 */
    let j = i
    let wordW = 0
    while (j < n) {
      const c2 = src.charCodeAt(j)
      if (isWide(c2) || c2 === 32 || c2 === 9) break
      wordW += charWidth(c2, fontPx)
      j++
    }
    if (w > 0 && w + wordW > max) {
      rows++
      w = wordW
    } else {
      w += wordW
    }
    /* 单词本身就超过一行（例如一长串没有空格的英文），补齐行数 */
    if (w > max) {
      const extra = Math.floor(w / max)
      rows += extra
      w -= extra * max
    }
    i = j
  }

  if (rows > MAX_ROWS) rows = MAX_ROWS
  return rows < 1 ? 1 : rows
}

/* ======================= 逐字（卡拉OK）歌词 ======================= */

/**
 * 逐字高亮只对「全角字」逐个拆分。
 *
 * 拉丁字母不是音节：把 `love` 拆成 l-o-v-e 挨个点亮，看起来是一闪一闪的，
 * 和「逐字」没关系。所以拉丁词整词作为一个单位，中日韩字一字一个单位。
 */
const CJK_RE = /[\u1100-\u115f\u2e80-\u9fff\u3040-\u33ff\u3400-\u4dbf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/

/** 一行最多拆成几个文本节点：再多就退回整行文本（几百个节点会拖死渲染） */
const MAX_PIECES = 160

/**
 * 当前行「词内拆分」后允许的上色单元上限。
 * 超过就撤掉词内拆分（仍按词上色）：超长行不值得为了扫光把节点数翻几倍。
 */
const MAX_CELLS = 200

/** 一个字至少占的时间（秒）：上游给 0 或时间倒挂时兜底 */
const MIN_PIECE_SECONDS = 0.02

/**
 * 普通 LRC 插值：一个字最多唱这么久（秒）。
 * 下一句隔了十几秒（间奏）时不把整句拖成慢动作，剩下的时间让最后一个字保持已唱。
 */
const LRC_MAX_UNIT_SECONDS = 0.7
/** 最后一句没有「下一句」可参考时，每个字给多久（秒） */
const LRC_FALLBACK_UNIT_SECONDS = 0.35
/** 上面那个兜底估算的总时长上限（秒） */
const LRC_FALLBACK_MAX_SECONDS = 6
/** 普通 LRC 插值只拆当前行附近这几行；更远的仍走整行文本（省节点） */
const KARAOKE_LRC_ROWS = 3

/**
 * 把一段文本切成「单位」：全角字各自一个，连续的拉丁/数字/标点合成一个。
 * @param {string} text
 * @return {string[]}
 */
function splitUnits(text) {
  const units = []
  let buf = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i)
    if (CJK_RE.test(ch)) {
      if (buf) { units.push(buf); buf = '' }
      units.push(ch)
    } else {
      buf += ch
    }
  }
  if (buf) units.push(buf)
  return units
}

/**
 * 按码点拆字：ui/src 里没有 Array.from（平台 polyfill 不含），
 * 所以自己处理代理对，别把 emoji / 生僻字拆成两个半个字符。
 */
function splitChars(text) {
  const out = []
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      out.push(text.substr(i, 2))
      i++
    } else {
      out.push(text.charAt(i))
    }
  }
  return out
}

/**
 * 把**一个单元自己的**时间片按字宽比例切成若干上色单元。
 *
 * 关键：切的是这个单元已有的 [start, end]，不跨词、不插值、不凭空造时间轴 ——
 * 数据只给词级时间时，词内这些字母共用词自己的时间；光带于是在词内匀速走，
 * 而不是「整个词一下子亮起来」（那看起来就是字幕切换）。
 * 宽度用排版估算器的同一张字宽表，所以扫过的速度与字形宽度成比例。
 */
function splitCells(start, end, chars) {
  const widths = []
  let total = 0
  for (let i = 0; i < chars.length; i++) {
    const w = charWidth(chars[i].charCodeAt(0), 100)
    widths.push(w)
    total += w
  }
  const cells = []
  let t = start
  for (let i = 0; i < chars.length; i++) {
    const last = i === chars.length - 1
    const span = total > 0 ? ((end - start) * widths[i]) / total : 0
    cells.push({
      text: chars[i],
      startTime: t,
      endTime: last ? end : t + span
    })
    t += span
  }
  return cells
}

/**
 * 单元列表 -> 渲染节点列表。
 *
 * letters = true（只给正在唱的那一行）：多字符单元（拉丁词、黏了标点的词组）
 * 再按字母/字拆成 cells，于是高亮能在**词内部**连续推进。
 * 邻行不拆：它们的颜色本来只有「未唱 / 已唱」两种，拆开只是多花节点。
 * 单元总数超过 MAX_CELLS 时整体撤掉词内拆分，退回按词上色。
 */
function toPieces(units, letters) {
  const pieces = []
  let cells = 0
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]
    const text = String(unit.text == null ? '' : unit.text)
    if (!text) continue
    const start = Number(unit.startTime) || 0
    let end = Number(unit.endTime)
    if (!(end > start)) end = start + MIN_PIECE_SECONDS
    const piece = {
      text: text,
      startTime: start,
      endTime: end,
      spaceAfter: unit.spaceAfter === true
    }
    if (letters && text.length > 1) {
      const split = splitCells(start, end, splitChars(text))
      if (split.length > 1) {
        piece.cells = split
        cells += split.length
      }
    }
    if (!piece.cells) cells += 1
    pieces.push(piece)
    /* 节点太多（异常数据）：整行退回普通文本，别把渲染拖死 */
    if (pieces.length > MAX_PIECES) return null
  }
  if (cells > MAX_CELLS) {
    for (let i = 0; i < pieces.length; i++) delete pieces[i].cells
  }
  return pieces.length ? pieces : null
}

/**
 * 把字级时间轴拆成可渲染的节点列表。
 *
 * 上游三种情况都要吃得下：
 *   - QRC / YRC / KRC：本来就是一个字一个时间戳，直接一字一节点；
 *   - TTML：常常一个 span 盖住一整句，那就**按字数均分**这段时间
 *     （AMLL 也是这么插值的），否则整句只能一起亮；
 *   - 畸形数据：时间倒挂 / 缺终点，按最短时长兜底。
 *
 * @param {Array} words 解析器给的 Word 列表（时间单位：秒）
 * @param {boolean} letters 是否允许词内逐字母拆分（只有当前行）
 * @return {Array|null} null = 这一行不逐字，退回整行文本
 */
function buildPieces(words, letters) {
  if (!words || !words.length) return null
  const units = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i] || {}
    const text = String(w.word == null ? '' : w.word)
    if (!text) continue
    const start = Number(w.startTime) || 0
    let end = Number(w.endTime)
    if (!(end > start)) end = start + MIN_PIECE_SECONDS
    const parts = splitUnits(text)
    if (parts.length <= 1) {
      /* 一个全角字，或一个拉丁词：直接用上游给的时间 */
      units.push({
        text: text,
        startTime: start,
        endTime: end,
        spaceAfter: w.spaceAfter ? true : false
      })
      continue
    }
    /* 一整句：按字数把这段时间切开 */
    let chars = 0
    for (let u = 0; u < parts.length; u++) chars += parts[u].length
    let t = start
    for (let u = 0; u < parts.length; u++) {
      const isLast = u === parts.length - 1
      const span = chars > 0 ? ((end - start) * parts[u].length) / chars : 0
      units.push({
        text: parts[u],
        startTime: t,
        endTime: isLast ? end : t + span,
        spaceAfter: isLast ? (w.spaceAfter ? true : false) : false
      })
      t += span
    }
    if (units.length > MAX_PIECES) return null
  }
  return toPieces(units, letters)
}

/** 拉丁词按「音节数」配权（元音组数），最少 1、最多 6 */
function latinWeight(text) {
  let groups = 0
  let inVowel = false
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i).toLowerCase()
    const vowel = ch === 'a' || ch === 'e' || ch === 'i' || ch === 'o' || ch === 'u' || ch === 'y'
    if (vowel && !inVowel) groups++
    inVowel = vowel
  }
  return Math.max(1, Math.min(groups, 6))
}

/** 黏在前一个字上的标点：不单独占一次高亮 */
/* 句尾标点黏在前一个字上；引号写成 \u 转义，避免工具把它当成字符串边界 */
const TRAIL_PUNCT_RE = /[,.!?;:\u0027\u0022)\]}，。！？；：、\u201d\u201c\u2019】）》…—～·]/

/**
 * 普通 LRC 的整句文本 -> 可上色的单位。
 * 全角字各自一个；拉丁词/数字各自一个（按音节配权）；标点黏给前一个字；
 * 空白记成前一个单位的 spaceAfter（渲染成外边距，与排版估算同一套宽度）。
 */
function splitLrcUnits(text) {
  const units = []
  let buf = ''
  const flush = () => {
    if (!buf) return
    units.push({ text: buf, weight: latinWeight(buf), spaceAfter: false })
    buf = ''
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i)
    if (isWide(ch.charCodeAt(0))) {
      flush()
      units.push({ text: ch, weight: 1, spaceAfter: false })
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\u3000') {
      flush()
      if (units.length) units[units.length - 1].spaceAfter = true
      continue
    }
    if (TRAIL_PUNCT_RE.test(ch)) {
      if (buf) buf += ch
      else if (units.length) units[units.length - 1].text += ch
      else buf += ch
      continue
    }
    buf += ch
  }
  flush()
  return units
}

/**
 * 普通 LRC（只有整句时间戳）的逐字时间轴。
 *
 * 用户要的行为：**由上下两句的时间决定** —— 这一句从自己的时间戳开始唱，
 * 唱到下一句的时间戳为止，把这段时间按音节权重分给每个字。
 * 下一句隔得很远（间奏）时整句最多唱 `权重 × LRC_MAX_UNIT_SECONDS`，
 * 剩下的时间让最后一个字保持已唱（已唱 = 白字）。
 *
 * @param {string} text 整句文本
 * @param {number} startTime 本句时间戳（秒）
 * @param {number} endTime 下一句时间戳（秒）；没有下一句时传 0/NaN
 * @param {boolean} letters 是否允许词内逐字母拆分（只有当前行）
 * @return {Array|null} null = 这一行不逐字，退回整行文本
 */
function buildLrcPieces(text, startTime, endTime, letters) {
  const units = splitLrcUnits(String(text == null ? '' : text))
  if (!units.length || units.length > MAX_PIECES) return null
  let weights = 0
  for (let i = 0; i < units.length; i++) weights += units[i].weight

  const start = Number(startTime) || 0
  let span = Number(endTime) - start
  if (!(span > 0)) {
    /* 最后一句（或时间戳乱序）：按字数估一个，至少不要整句同时亮 */
    span = Math.min(units.length * LRC_FALLBACK_UNIT_SECONDS, LRC_FALLBACK_MAX_SECONDS)
  }
  const sung = Math.min(span, weights * LRC_MAX_UNIT_SECONDS)

  const out = []
  let t = start
  for (let i = 0; i < units.length; i++) {
    const share = weights > 0 ? (sung * units[i].weight) / weights : 0
    const end = t + Math.max(share, MIN_PIECE_SECONDS)
    out.push({
      text: units[i].text,
      startTime: t,
      endTime: end,
      spaceAfter: units[i].spaceAfter === true
    })
    t = end
  }
  return toPieces(out, letters)
}

export default {
  name: 'LyricPanel',
  components: { KaraokeLine },
  props: {
    lines: { type: Array, default: () => [] },
    index: { type: Number, default: -1 },
    emptyText: { type: String, default: '暂无歌词' },
    showTranslation: { type: Boolean, default: true },
    // 位置/倍速仅转交单行组件，本面板不持有响应式播放时钟。
    position: { type: Number, default: 0 },
    playing: { type: Boolean, default: false },
    rate: { type: Number, default: 1 },
    karaokeEnabled: { type: Boolean, default: false },
    wordLiftEnabled: { type: Boolean, default: false },
    /**
     * 字号倍率（设置页的「歌词字体大小」）：
     * 同时作用于当前行与邻行，所以「当前行更大」这个关系与折行估算都不会乱。
     * 面板只做防御性夹取（非法值当 1），归一化在 services/library.js 里。
     */
    lyricScale: { type: Number, default: 1 },
    /** 翻译行字号倍率（设置页的「翻译字体大小」），与歌词互相独立 */
    transScale: { type: Number, default: 1 }
  },
  data() {
    return {
      /* 手指按住中 */
      dragging: false,
      /* 手指已松开、但还在延时停留期（此时仍然冻结，不跟歌曲走） */
      paused: false,
      dragOffset: 0,
      dragStartY: 0,
      /* 按下时没拿到坐标：起点推迟到第一个带坐标的事件再定（见 onTouchMove） */
      startPending: false,
      /**
       * 按住期间**冻结的「当前行」**（-1 = 没冻结）。
       * 见 layoutActiveIndex 的注释：不冻结的话，歌一唱到下一句，
       * 手里按着的那段文字就会自己上下抖（抢手）。
       */
      frozenActive: -1,
      /*
       * 按下瞬间冻结的自动位移（拖动 + 停留期间都保持不变）。
       *
       * 曾经还有一个 `frozenStart`（冻结窗口起点）：那时窗口按当前行滑动，
       * 换句时窗口整体平移，必须连起点一起冻结画面才不会跳。
       * 现在窗口恒为 0（见 windowStart），起点没有可冻结的东西，该字段已删除。
       */
      frozenOffset: 0,
      returnTimer: null,
      /* 按住不放的看门狗（见 DRAG_WATCHDOG_MS） */
      dragWatchdog: null,
      /* 本次按下是否已经取到过起点坐标（有的固件只在 touchmove 里带坐标） */
      gotStartSample: false
    }
  },
  computed: {
    /* ---------------- 字号：倍率 × 1× 基准（样式 / 估算 / 逐字 三处共用） ---------------- */

    /** 倍率的防御性夹取：非法或越界值都不能把布局搞崩（归一化在 library.js） */
    safeLyricScale() {
      const n = Number(this.lyricScale)
      return (isFinite(n) && n > 0) ? Math.min(2, Math.max(0.5, n)) : 1
    },
    safeTransScale() {
      const n = Number(this.transScale)
      return (isFinite(n) && n > 0) ? Math.min(2, Math.max(0.5, n)) : 1
    },
    /** 邻行字号（vh） */
    fsMainVh() { return FS_MAIN_VH * this.safeLyricScale },
    /**
     * 当前行字号（vh）。
     *
     * **与邻行同值** —— 这一条是「不抽动」的关键。
     *
     * 原先当前行是 8vh、邻行 6.6vh（大 21%），于是换句那一刻该行的**盒子高度**
     * 从 8.58vh 跳到 10.4vh；而行高变化是立刻的，`translateY` 却要走 300ms 过渡，
     * 两者不同步 —— 表现就是每换一句，整块歌词上下抽一下。
     *
     * PulseBox 的做法就是「行高只由内容决定，当前行只改字号/透明度」。
     * 这里比它更进一步：**字号也不变**，只靠颜色/字重/左侧竖条区分当前行。
     * 于是当前行实际渲染高度与估算高度永远一致，换句时轨道一个像素都不动。
     *
     * 想让当前行更大而不抖，必须同时去掉 transition 并用 px 累积位移 ——
     * 那是另一种取舍，见 `trackStyle` 的注释。
     */
    fsActiveVh() { return FS_MAIN_VH * this.safeLyricScale },
    /** 翻译行字号（vh）：只受翻译倍率影响，与歌词互不牵连 */
    fsTransVh() { return FS_TRANS_VH * this.safeTransScale },
    lhMainVh() { return this.fsMainVh * LINE_RATIO },
    lhActiveVh() { return this.fsActiveVh * LINE_RATIO },
    lhTransVh() { return this.fsTransVh * LINE_RATIO },

    /** 文本实际可用宽度（面板宽度 - 内边距 - 左侧竖条） */
    textWidthPx() {
      const screenW = LAYOUT.width
      const leftCol = (screenW * LEFT_COL_VW) / 100
      const gutters = vh(
        MAIN_PAD_VH * 2 + RIGHT_PAD_VH +
        PAD_L_VH * 2 + MARK_W_VH + MARK_GAP_VH
      )
      const raw = screenW - leftCol - gutters
      return Math.max(40, raw) / WIDTH_SAFETY
    },
    viewportPx() {
      return Math.max(1, vh(VIEWPORT_VH))
    },
    /** 当前行（未开始时停在第一行） */
    activeIndex() {
      if (this.lines.length === 0) return -1
      if (this.index < 0) return 0
      return Math.min(this.lines.length - 1, this.index)
    },
    /**
     * **排版用的**当前行：手指按住（或停留查看）期间，冻结在按下那一刻。
     *
     * 为什么必须冻结：当前行比邻行大一号（8vh vs 6.6vh，行高差约 4.7px），
     * 所以「当前行是谁」直接决定每一行盒子的高度。播放中当前行每隔几秒就往前走一句，
     * 于是整条轨道的高度与各行位置都会变 —— 手指按着不动，字却在上下抖，
     * 这就是「播放时拖动抢手」。冻结之后，按住期间换行不再影响排版。
     *
     * 高亮也一起冻结：它跟行高是同一件事的两个面，只冻一个还是会抖。
     * 松手回位（resumeFollow）时解冻，一切重新跟上歌曲。
     */
    layoutActiveIndex() {
      if ((this.dragging || this.paused) && this.frozenActive >= 0) {
        return this.frozenActive
      }
      return this.activeIndex
    },
    /** 窗口起点：固定 0（渲染全部行，靠 .viewport 的 overflow:hidden 裁切） */
    liveWindowStart() {
      return 0
    },
    /**
     * 实际使用的窗口起点。（恒为 0）
     *
     * **为什么不再按当前行滑动窗口**（这是「抽动」的第二个根因）：
     * 原先是 `start = activeIndex - SIDE`，窗口每换一句就整体平移一行，
     * 而 `translateY` 是按**窗口内**的行算出来的 —— 窗口一移，位移基准同时变，
     * 两者在 300ms 过渡里不同步，视觉上就是整块歌词「跳一格」。
     *
     * 更麻烦的是窗口平移发生在**换句那一帧**：新的一句刚进窗口、旧的一句刚出窗口，
     * 而行高又是估算的，估算误差会在每次平移时累加到位移上（越来越偏）。
     *
     * 现在改为渲染全部行、窗口恒为 0：位移 = 从第 0 行累积的行高，只依赖内容，
     * 与「当前行是谁」和「换了几次句」都无关 —— 从根上消除了这类跳变。
     *
     * 代价是行节点数 = 歌词行数，所以另有两道保护：
     *   - `piecesFor` 只给当前行附近几行拆字（远处行仍是单个 text）；
     *   - `MAX_LINES` 兜底：超过这个行数就退回「按当前行开窗」的老策略 ——
     *     宁可牺牲一点平滑，也不能让几百行的极端歌词把渲染拖垮。
     */
    windowStart() {
      if (this.lines.length <= MAX_LINES) return 0
      /* 极端长歌词：退回窗口（只在行数超限时发生，正常歌词永远走上面的 0） */
      let start = this.layoutActiveIndex - SIDE
      if (start < 0) start = 0
      if (start > this.lines.length - 1) start = this.lines.length - 1
      return start
    },
    /**
     * 全部行（带估算高度）。
     *
     * 窗口恒为 0（见 windowStart 的注释），所以这里渲染**整首歌词**。
     * 位移只依赖每行的内容高度 → 换句时轨道一个像素都不动，这是「不抽动」的基础。
     *
     * 逐字节点（pieces）是**惰性**的：只有当前行附近几行才拆字
     * （`piecesFor` 里按 distance 判），远处的行仍是单个整行文本节点 ——
     * 否则整首歌拆开会有上千个节点，这台设备扛不住。
     */
    rows() {
      const out = []
      const total = this.lines.length
      /*
       * 起点与终点都跟着 windowStart 走：
       * 正常歌词 start=0、end=total（整首渲染）；
       * 超过 MAX_LINES 的极端歌词会退化成「以当前行为中心开一个窗」。
       */
      const start = this.windowStart
      const end = this.lines.length <= MAX_LINES
        ? total
        : Math.min(total, start + SIDE * 2 + 1)

      const limit = this.textWidthPx
      const mainFont = vh(this.fsMainVh)
      const transFont = vh(this.fsTransVh)
      const mainLh = vh(this.lhMainVh)
      const transLh = vh(this.lhTransVh)
      const gap = vh(GAP_VH)
      const pad = vh(BOX_PAD_VH)

      /* 排版用的当前行：按住期间冻结（见 layoutActiveIndex）。
         行高已经与当前行无关，这里只影响高亮与逐字拆分范围。 */
      const layoutActive = this.layoutActiveIndex

      for (let i = start; i < end; i++) {
        const line = this.lines[i] || {}
        const text = line.text || ''
        const trans = (this.showTranslation && line.trans) ? line.trans : ''
        const isActive = i === layoutActive

        /*
         * 字号与行高**与是否当前行无关**（见 fsActiveVh 的注释）：
         * 行高一变，换句时轨道高度就变，而 translateY 还在过渡中 —— 那正是抽动的来源。
         * 当前行只改颜色 / 字重 / 左侧竖条，几何尺寸一个像素都不动。
         */
        const font = mainFont
        const lh = mainLh

        const mainRows = wrapRows(text, font, limit)
        const transRows = trans ? wrapRows(trans, transFont, limit) : 0

        let height = mainRows * lh + pad
        if (transRows > 0) height += gap + transRows * transLh

        const distance = Math.abs(i - layoutActive)
        // 抬升模式仅把当前行拆成字，邻行和译文保持普通文本。
        const animate = this.wordLiftEnabled === true ? isActive : this.karaokeEnabled === true
        const pieces = animate ? this.piecesFor(line, i, distance) : null

        out.push({
          key: i,
          text: text,
          trans: trans,
          active: isActive,
          distance: distance,
          pieces: pieces,
          mainRows: mainRows,
          transRows: transRows,
          height: Math.round(height),
          markHeight: Math.round(
            Math.max(vh(6), Math.min(height * 0.5, vh(14)))
          )
        })
      }
      return out
    },
    /** 轨道总高度（所有行之和），用于夹紧拖动范围 */
    trackHeight() {
      let total = 0
      for (let i = 0; i < this.rows.length; i++) total += this.rows[i].height
      return total
    },
    /**
     * 自动跟随位移：把当前行的中心移到可视区中心。
     * 位移 = 可视区中心 - 当前行之前累计高度 - 当前行高度的一半
     *
     * 正常歌词窗口恒为 0（见 windowStart），所以这里是从第 0 行开始累积 ——
     * 位移只由**内容**决定，与「换了几次句」「窗口滚到哪」都无关。
     * 极端长歌词会退化成开窗策略，那时从窗口起点累积（与原来一致）。
     * 全程整数像素累积：亚像素误差在几十行累加后会被看见（表现为慢慢漂移）。
     */
    autoOffset() {
      const center = this.viewportPx / 2
      const rows = this.rows
      const start = this.windowStart
      const offsetInWindow = this.activeIndex - start
      let before = 0
      for (let i = 0; i < offsetInWindow && i < rows.length; i++) {
        before += rows[i].height
      }
      const current = rows[offsetInWindow]
      const currentH = current ? current.height : 0
      /* 取整只在最后做一次，中途不丢精度 */
      return Math.round(center - before - currentH / 2)
    },
    /**
     * 实际下发的位移 = 冻结位移 + 手指位移。
     * 手指按住时把 transitionDuration 置 0，让歌词 1:1 跟手；
     * 松手后恢复 300，延时到点再平滑滑回当前行。
     *
     * 注意 transitionDuration 传的是**数字**：静态样式编译出来的就是
     * `"transitionDuration": 300`（校验器把 `300ms` 转成了毫秒数），
     * `:style` 绑定走运行时、不过校验器，类型得和它一致。
     */
    trackStyle() {
      const holding = this.dragging || this.paused
      const base = holding ? this.frozenOffset : this.autoOffset
      const extra = holding ? this.dragOffset : 0
      return {
        transform: 'translateY(' + Math.round(base + extra) + 'px)',
        /*
         * 拖动时用 1ms 而不是 0ms：0 在某些渲染器上会被当成「没设置」而回落到
         * 静态样式里的 300ms —— 那样拖动就会「慢半拍再追上」，也就是不跟手。
         * 1ms 与 0 在观感上没有区别，但绕开了这个歧义。
         */
        transitionDuration: this.dragging ? DRAG_TRANSITION_MS : TRANSITION_MS
      }
    }
  },
  methods: {
    /**
     * 把手指位移夹在「不露白」的范围内。
     * 轨道顶部贴住可视区顶部时位移为 0，底部贴住时为 可视区高 - 轨道总高。
     * 内容比可视区还短时不给拖。
     */
    clampDrag(delta, base) {
      const bottom = this.viewportPx - this.trackHeight
      if (bottom >= 0) return 0

      let y = base + delta
      if (y > 0) y = 0
      if (y < bottom) y = bottom
      return y - base
    },
    /** 取消待执行的回位 */
    clearReturnTimer() {
      if (this.returnTimer) {
        clearTimeout(this.returnTimer)
        this.returnTimer = null
      }
    },
    /** 取消按住看门狗 */
    clearDragWatchdog() {
      if (this.dragWatchdog) {
        clearTimeout(this.dragWatchdog)
        this.dragWatchdog = null
      }
    },
    /**
     * 重新武装按住看门狗：松手时取消。
     *
     * **拖动过程中必须顺延。** 起初只在按下时设一次，结果是「按着慢慢看歌词
     * 超过一分钟，看门狗在手指还按着的时候把拖动收尾了」—— 画面会在手底下
     * 自己滑回去。现在每个 touchmove 都顺延，只有**真的停住不动**才可能超时。
     */
    armDragWatchdog() {
      this.clearDragWatchdog()
      this.dragWatchdog = setTimeout(() => {
        this.dragWatchdog = null
        if (!this.dragging) return
        /* 到点还按着：当作用户已经松手，收尾并开始倒计时 */
        this.finishDrag()
      }, DRAG_WATCHDOG_MS)
    },
    /** 结束停留，解冻并回到当前行（由 300ms 过渡动画滑回去） */
    resumeFollow() {
      this.clearReturnTimer()
      this.clearDragWatchdog()
      this.paused = false
      this.dragOffset = 0
      /* 解冻「排版用的当前行」，歌词重新跟上歌曲 */
      this.frozenActive = -1
    },
    /** 重新开始「停留倒计时」：到点后滑回当前行 */
    scheduleReturn() {
      this.clearReturnTimer()
      this.returnTimer = setTimeout(() => {
        this.returnTimer = null
        this.resumeFollow()
      }, RETURN_DELAY_MS)
    },
    onTouchStart(event) {
      /*
       * **重复按下 = 同一次拖动，什么都不做。**
       *
       * 有些固件（以及手指稍微一抖）会在同一次手势里再发一个 touchstart。
       * 原先每次都往下走：`dragOffset = 0` 把**已经划出去的距离丢掉**，
       * 并且重新取「活」的 autoOffset 当基准 —— 于是播放中一拖就弹回
       * 当前行（手指还在屏幕上，歌词却自己回去了）。这就是那个「回原位」的第一条成因。
       *
       * 只认「上一次已经收尾」之后的新按下：起点、基准、倒计时都保持不动。
       */
      if (this.dragging) return

      /*
       * 这里修过一个真 bug：原先第一行是「取不到坐标就 return」。
       * 而有些固件**只在 touchmove 里带坐标**，touchstart 里没有 ——
       * 于是 dragging 永远是 false，后续 touchmove 被首行的 `if (!this.dragging) return`
       * 全部挡掉，表现就是**歌词完全拖不动**（不跟手）。
       * 现在不管有没有坐标都先进入拖动状态并冻结（冻结本身不需要坐标），
       * 起点坐标推迟到第一个带坐标的事件里再取（见 onTouchMove 里的 startPending）。
       *
       * **但坐标最多取一次。** 取过之后就不再看 touchstart 的坐标：有的固件会在
       * 手势中途补发一个带坐标的 touchstart，那时若把 dragStartY 重新锚到当前位置，
       * 之前划出去的距离会被无声吃掉，画面直接弹回基准位置。
       */
      let y = NaN
      if (!this.gotStartSample) {
        y = touchY(event)
        if (isFinite(y)) this.gotStartSample = true
      }

      /*
       * **只有「正在自动跟随」时才重新冻结。**
       *
       * 这就是「划走看歌词后点一下屏幕立刻跳回当前行」的根因：
       * 原先这里无条件重取「活」的 autoOffset 与窗口起点，并把手停留状态清掉 ——
       * 于是手指刚碰上去（还没抬手），轨道就已经被重新锚到当前行，画面直接跳回去。
       *
       * 停留在看某一段时再按一下，必须沿用**原来的**冻结值：
       * 手指只是接着划，或干脆没动，位置都不该变。
       */
      if (!this.paused) {
        this.frozenOffset = this.autoOffset
        /* 排版用的当前行也一起冻结：播放中换句不能让手底下的字抖（见 layoutActiveIndex） */
        this.frozenActive = this.activeIndex
      }

      /* 倒计时从「松手」重新开始，按住期间不会跳走 */
      this.clearReturnTimer()

      this.dragStartY = isFinite(y) ? y : 0
      this.startPending = !isFinite(y)
      this.dragOffset = 0
      /* 这一次手势还没划过：松手时的 click 才算「点歌词」（见 onLineTap） */
      this._moved = false
      this.dragging = true
      this.armDragWatchdog()
    },
    onTouchMove(event) {
      if (!this.dragging) return

      /*
       * 有的固件在手势被系统接管时**不发 touchend**。如果这个事件里已经没有
       * 任何触摸点，就说明手指其实已经离开屏幕：当作松手收尾，别把拖动状态
       * 一直挂着（否则画面会永久停在按下那一刻的位置）。
       */
      const list = touchListOf(event)
      if (list && list.length === 0) {
        this.finishDrag()
        return
      }

      /* 拖动过程中顺延看门狗：只有真的停住不动才可能超时（见 armDragWatchdog） */
      this.armDragWatchdog()

      const y = touchY(event)
      if (!isFinite(y)) return

      if (this.startPending) {
        /* 起点是这一刻才拿到的：就把它当成「手指刚按下」，
           位移从 0 开始算，画面不会先跳一下。 */
        this.startPending = false
        this.dragStartY = y
        return
      }

      this.dragOffset = this.clampDrag(y - this.dragStartY, this.frozenOffset)
      /* 划过就不算「点歌词」：松手后的 click 不能拿去 seek（见 onLineTap） */
      if (this.dragOffset !== 0) this._moved = true
    },
    /**
     * 松手。
     *
     * 期望的行为（用户明确要的）：
     *   划动 → 不再划 → **倒数 RETURN_DELAY_MS 后**滑回当前行；
     *   划动 → 3 秒内又划 → **倒计时从最后一次划动重新算** → 停手后才滑回。
     *
     * 所以两条规则：
     *   1. 划过（或本来就在停留中）→ 保持原位 + `scheduleReturn()` 重新计时；
     *   2. **点一下不动 → 不能立刻把画面拉回去**（原先是 `dragOffset === 0` 就直接
     *      `resumeFollow()`，于是「划走看歌词时点一下屏幕就跳回当前行」）。
     *      点一下也算「还在看」，同样重新计时。
     *
     * 唯一的例外：正在自动跟随时点了一下（没划过、也没在停留中）＝什么都没发生，
     * 保持跟随，不要白白冻结 3 秒（否则点到一下，歌词就会有 3 秒不跟着唱）。
     */
    onTouchEnd() {
      if (!this.dragging) return
      this.finishDrag()
    },
    /**
     * 点一下某一行歌词 = 跳到这一句（交给播放页去 seek）。
     *
     * 三条自我约束：
     *   1. **只认「没划过」的手势**：拖歌词时松手也会派发 click，那时 seek 是误触；
     *   2. **点到正在唱的那一行不倒回去**：唱到一半被点回句首是最讨嫌的误触，
     *      这一下就只当「继续看歌词」；
     *   3. **先解冻再 emit**：跑完 seek 位置会立刻跳变，若还冻在旧位置，
     *      画面会停在原地不动，看起来像没跳成功。
     *
     * 时间基准没变：这里只发一个「跳到这句」的意图，真正的时间仍由播放器给。
     * 平台若不派发 click，整块功能静默失效，不影响拖动。
     */
    onLineTap(row) {
      if (this._moved === true || this.dragging) return
      if (!row || row.key === this.activeIndex) return
      const line = this.lines[row.key]
      const time = Number(line && line.time)
      if (!isFinite(time) || time < 0) return
      this.resumeFollow()
      this.$emit('seek-line', { index: row.key, time: time })
    },
    /**
     * 收尾一次拖动：把累计位移并入冻结基准、清掉按住状态，再决定接下来是
     * 「保持停留 + 倒计时」还是「直接回到自动跟随」。
     *
     * 独立成方法是因为有两条触发路径：真的 touchend / touchcancel，
     * 以及看门狗（固件不发 touchend 时的兜底）。
     */
    finishDrag() {
      if (!this.dragging) return
      this.dragging = false
      this.clearDragWatchdog()
      this.gotStartSample = false
      this.startPending = false

      const moved = this.dragOffset !== 0

      /*
       * **把这次累计的位移并入冻结基准，再把 dragOffset 清零。**
       *
       * 这一步是关键，也是「划走看歌词时点一下屏幕就跳回当前行」的真正机制：
       * 冻结基准（frozenOffset）记的是**开始拖动前**的位置，而划走的位移一直存在
       * dragOffset 里。下次按下时 dragOffset 被清零 → 位移凭空消失 →
       * 画面立刻弹回冻结基准（也就是原来那一行）。
       *
       * 并入前后画面位置完全不变（新 frozenOffset + 0 === 旧值 + dragOffset），
       * 所以这一步在视觉上是「无操作」，只是把状态整理成
       * 「基准 = 当前位置、增量 = 0」，下次按下才不会跳。
       */
      this.frozenOffset = this.frozenOffset + this.dragOffset
      this.dragOffset = 0

      if (!moved && !this.paused) {
        this.resumeFollow()
        return
      }

      this.paused = true
      this.scheduleReturn()
    },
    /** 相同内容复用节点列表；父传新数组或复制 props 也不反复重锚。 */
    cachePieces(signature, build) {
      if (!this._pieceCache) this._pieceCache = []
      for (let i = 0; i < this._pieceCache.length; i++) {
        if (this._pieceCache[i].signature === signature) return this._pieceCache[i].pieces
      }
      const pieces = build()
      this._pieceCache.push({ signature: signature, pieces: pieces })
      if (this._pieceCache.length > 48) this._pieceCache.shift()
      return pieces
    },
    /** 下一句的时间戳（秒）：普通 LRC 插值拿它当本句的结束时间 */
    nextLineTime(index, start) {
      const total = this.lines.length
      for (let i = index + 1; i < total && i <= index + 50; i++) {
        const t = Number((this.lines[i] || {}).time)
        if (isFinite(t) && t > start + 0.05) return t
      }
      return 0
    },
    /**
     * 这一行要渲染的逐字节点。
     *   - 上游给了字级时间戳（QRC / YRC / KRC / 增强型 LRC / TTML）：直接用；
     *     万一畸形到拆不出节点，也退到下面那条按时间插值的路。
     *   - 普通 LRC（只有整句时间戳）：按「本句起点 → 下一句起点」插值，
     *     整句也一个字一个字亮。远处的插值行不拆，省文本节点。
     *
     * `letters` 只给正在唱的那一行开：邻行的颜色只有「未唱 / 已唱」两种，
     * 拆到字母级纯属浪费节点（节点数是这块的硬成本）。
     */
    piecesFor(line, index, distance) {
      /*
       * **远处的行一律不拆字**，不管它带不带 words。
       *
       * 这一条在 20.24 之前是「带 words 就拆」—— 因为当时只渲染当前行附近 ±10 行，
       * 拆开也就 21 行。现在窗口恒为 0（整首歌词都渲染），若仍按「有 words 就拆」，
       * 一首逐字歌词会一次建出上千个文本节点（QRC 一行 30+ 字很常见），
       * 轻则换页卡顿，重则拖垮渲染。
       *
       * 拆字只对当前行与紧邻几行有意义：远处的行颜色本来就是「未唱」，
       * 不拆也看不出区别，却要多花几十倍节点。
       */
      if (distance > KARAOKE_LRC_ROWS) return null
      const letters = distance === 0
      const words = line.words
      if (words && words.length) {
        const signature = 'w|' + (letters ? 'L|' : 'W|') + JSON.stringify(words.map((word) =>
          [word.word, word.startTime, word.endTime, !!word.spaceAfter]))
        const pieces = this.cachePieces(signature, () => buildPieces(words, letters))
        if (pieces) return pieces
      }
      const text = String(line.text == null ? '' : line.text)
      if (!text) return null
      const start = Number(line.time) || 0
      const end = this.nextLineTime(index, start)
      return this.cachePieces('l|' + (letters ? 'L|' : 'W|') + start + '|' + end + '|' + text,
        () => buildLrcPieces(text, start, end, letters))
    },
    boxStyle(row) {
      return { height: row.height + 'px' }
    },
    markStyle(row) {
      return {
        backgroundColor: row.active ? '#4fe0c4' : 'transparent',
        height: row.markHeight + 'px'
      }
    },
    /**
     * 逐行字号与颜色。
     *
     * 参考图的歌词是「当前行又白又大、邻行灰且越远越淡」，所以这里：
     *   - 当前行：纯白 + 加粗。**字号不放大**（见 fsActiveVh：放大会改行高，
     *     换句时就抽动）；字号取自 fsActiveVh，与邻行同源、与 rows() 同源。
     *   - 其余行：中性浅灰，按与当前行的距离递减透明度。
     * 用 px 下发（vh() 换算），倍率已经乘在里面（设置页的「歌词字体大小」）。
     */
    textStyle(row) {
      if (row.active) {
        return {
          color: '#ffffff',
          fontWeight: 'bold',
          fontSize: Math.round(vh(this.fsActiveVh)) + 'px',
          lineHeight: Math.round(vh(this.lhActiveVh)) + 'px',
          opacity: 1
        }
      }
      return {
        color: '#c9c9d1',
        fontSize: Math.round(vh(this.fsMainVh)) + 'px',
        lineHeight: Math.round(vh(this.lhMainVh)) + 'px',
        opacity: Math.max(0.32, 0.82 - row.distance * 0.09)
      }
    },
    /**
     * 翻译行。
     *
     * 字号**必须在这里显式下发**：`.line-trans` 那个 class 里写的是 1× 默认值，
     * 只有内联样式能覆盖它 —— 原先这里只给颜色，所以译文一直吃 class 的固定 5.6vh，
     * 设置页的「翻译字体大小」就永远不会生效。
     */
    transStyle(row) {
      return {
        color: row.active ? '#d8fff6' : '#9a9aa4',
        fontSize: Math.round(vh(this.fsTransVh)) + 'px',
        lineHeight: Math.round(vh(this.lhTransVh)) + 'px',
        opacity: row.active ? 0.95 : Math.max(0.28, 0.7 - row.distance * 0.09)
      }
    }
  },
  watch: {
    /**
     * 换歌：立刻结束停留。
     * 否则冻结的窗口起点可能指向新歌词的范围之外，会出现一小段空白歌词。
     *
     * **只在歌词真的换了的时候才结束停留。** 原先是无条件 `resumeFollow()`，
     * 于是父组件任何一次重渲染（位置每 250ms 刷新一次，都可能重建这个数组）
     * 都会把手指底下的停留状态清掉 —— 表现就是「播放时一拖就回原位」。
     * 这里比对歌词内容（不是数组引用），内容没变就当没发生。
     */
    lines(next, prev) {
      if (sameLyrics(next, prev)) return
      this._pieceCache = []
      this.resumeFollow()
    }
  },
  beforeDestroy() {
    this.clearReturnTimer()
    this.clearDragWatchdog()
    this._pieceCache = []
  }
}
</script>

<style lang="less" scoped>
@import "base.less";

/*
 * 面板**不画卡片底**：原先这里是 @surface 底 + 边框 + 圆角，
 * 而参考图里歌词是直接浮在「封面色调的环境底色」上的，没有卡片。
 * 可读性由 player.vue 的 .pb-shade（压暗层）和低透明度的环境层一起保证。
 */
.panel {
  flex: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.panel-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

/* 可视窗口：裁掉窗口外的行。高度必须与 <script> 的 VIEWPORT_VH 一致 */
.viewport {
  position: relative;
  box-sizing: border-box;
  width: 100%;
  height: 59vh;
  overflow: hidden;
}

/*
 * 滚动轨道：靠 transform 位移，transition 产生平滑滚动。
 *
 * 时长必须与 <script> 里的 TRANSITION_MS 一致（300ms）。
 * 这里显式写 `transition-property: transform` 而不是简写 —— 简写会把
 * `transition` 的其它分量也带进来，而本平台对 `transition` 简写的解析
 * 会把它展开成 `transitionDuration: 300` 这种**数字**（见 falcon-styler 的
 * shorthand-parser），两类写法混用容易出现「拖动手感不对」的玄学。
 */
.track {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  display: flex;
  flex-direction: column;
  transition-property: transform;
  transition-duration: 300ms;
  transition-timing-function: linear;
}

.line {
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
  padding: 0 3vh;
}

/* 高度由 :style 按行高算好传进来，这里给一个静态兜底值 */
.line-mark {
  width: 0.6vh;
  height: 6vh;
  border-radius: @r-pill;
  margin-right: 2vh;
}

.line-text {
  flex: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

/*
 * 不写 lines / text-overflow：
 * 一旦写 lines，编译器就会加上 -webkit-line-clamp + ellipsis，超长句会被截断。
 *
 * 这里的字号 / 行高是 **1× 基准（默认值 / 兜底）**：每行都会用内联 style 覆盖
 * （见 textStyle / transStyle，设置页的倍率在那里生效），所以改字号不必动样式。
 * 真正要保证一致的是**三处消费者共用同一组 computed**：内联样式、行高估算
 * （rows()）与逐字节点（传给 KaraokeLine 的 fs/lh props）—— 它们一旦分叉，
 * 估算的行高与渲染的行高就对不上，滚动定位会偏。
 */
.line-main {
  font-size: 6.6vh;
  line-height: 8.58vh;
}

.line-trans {
  font-size: 5.6vh;
  line-height: 7.28vh;
  margin-top: 0.6vh;
}
</style>

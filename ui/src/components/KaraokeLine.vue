<template>
  <div class="line-words" :style="lineStyle">
    <!--
      每个「词盒」是折行的最小单位：作为 flex 子项它永远不会被折行拆开，
      所以词内部的字母可以拆成并列的 text 而不会把单词断成两行。
      Weex 的 <text> 不能嵌套，一行里「只有某几个字母变色」只能靠并列节点 +
      逐节点上色实现（没有 clip / mask 可用）。
    -->
    <div
      v-for="(group, gi) in groups"
      :key="gi"
      class="word-box"
      :style="groupStyle(group.piece)"
    >
      <text
        v-for="(cell, ci) in group.cells"
        :key="ci"
        class="line-word"
        :style="cellStyle(cell, group.start + ci)"
      >{{ cell.text }}</text>
    </div>
  </div>
</template>

<script>
/**
 * 单行卡拉OK渲染。时钟和帧句柄是非响应式私有字段，只有单元的 0/1/2 状态变动
 * 才写 data.states；每帧推进不会重新渲染父歌词面板、重建其它行或下发 translateY。
 *
 * 时间基准：只用父面板转发的**播放器真实位置**。位置本身 4Hz 推送，帧循环
 * （rAF）只负责在两次推送之间外推、并在新位置到达时重新锚定/大跳吸附 ——
 * 它是「读 currentTime 的渲染循环」，不是独立的歌词计时器。
 *
 * 类 Apple Music 的扫光分两层：
 *   1. 词内连续推进：当前行的词会按字母（中文按字）拆成多个并列 text，
 *      每个字母拿到**这个词自己的时间片**（按字宽比例切分，所以光带在词内
 *      匀速走）。数据只给词级时间时不会凭空造时间轴，切分用的就是词自己的
 *      [start, end]；相邻词之间不插值。
 *   2. 每个单元是一条首尾相接的连续曲线：前 35% 从暗色升到满青绿（唱到），
 *      之后把青绿化开成已唱色（唱过去）。曲线两端分别等于未唱色/已唱色，
 *      所以起唱帧、唱完帧都不跳变（旧版起唱帧绿通道一帧跳 115/255）。
 *
 * 每帧开销：时间轴有序（绝大多数数据）时用二分找「游标单元」，O(log n) 定位、
 * 只在跨越单元边界时才重建 states；畸形数据（时间倒挂/重叠）自动退回逐单元比较。
 * 暂停时帧链立即撤掉，并**按最后一次真实位置重算一次颜色**，所以画面精确停在
 * 暂停那一刻，不会自己唱完当前词。
 *
 * 注意：响应式字段必须是**真的被样式函数读走**的值。打包管线会删掉未使用的
 * 局部变量，曾经写过 `const beat = this.beat` 这种「只为建立依赖」的写法，结果
 * 编译后整行被删掉，渲染根本不依赖它，动画在包里静默失效（verify-pack 抓到）。
 */
import { LAYOUT } from '../utils/screen.js'

const FRAME_FALLBACK_MS = 33
const KARAOKE_STALL_MS = 500
const KARAOKE_SNAP_SECONDS = 0.35
// 原生位置不再更新（例如卡顿/后台）时不能无限猜测进度。
const MAX_EXTRAPOLATE_MS = 1000
const WORD_OFF = '#6d6d78'
const WORD_ON = '#4fe0c4'
const WORD_DONE = '#ffffff'
const WORD_OFF_NEAR = '#8a8a93'
const WORD_DONE_NEAR = '#e8e8ee'
/* 正在唱的字：生命周期的前 35% 用来从暗色升到满青绿，剩下的时间化开成白。
 * 这个比例决定「光带」前端有多陡：越大越柔和，越小越像硬扫。 */
const WORD_GLOW_RISE = 0.35
const LIFT_STEPS = 12
const TRAILING_MARK = /^[,.;:!?，。！？、；：…）》】」』”’]+$/
const LATIN_RUN = /^[A-Za-z0-9'’-]+$/

/*
 * props 非法时的兜底字号 / 行高（vh）—— 就是 1× 基准。
 * 正常路径不会走到这里：LyricPanel 一定按倍率把 fs/lh 四个值算好再传下来；
 * 留着它是为了让「单独用这个组件、或老调用方不传 props」时的行为与改前一致。
 */
const FS_MAIN_DEFAULT_VH = 6.6
const FS_ACTIVE_DEFAULT_VH = 8
const LH_MAIN_DEFAULT_VH = 8.58
const LH_ACTIVE_DEFAULT_VH = 10.4

function seconds(value) {
  const n = Number(value)
  return isFinite(n) && n >= 0 ? n : 0
}

/**
 * 0 = 未唱，1 = 正在唱，2 = 已唱；起点就点亮，不把边界延迟一帧。
 * 这个函数只回答「状态类别」，供 states 数组在单元边界时做增量写入。
 */
function pieceState(cell, position) {
  if (position < cell.startTime) return 0
  if (position >= cell.endTime) return 2
  return 1
}

/**
 * 正在唱的单元在 [0,1) 区间的进度：0 = 刚起唱，越接近 1 越接近唱完。
 * 只有 pieceState === 1 的单元才会被问到进度；进度直接驱动颜色插值。
 */
function pieceProgress(cell, position) {
  const duration = cell.endTime - cell.startTime
  if (!isFinite(duration) || duration <= 0) return 0
  return Math.max(0, Math.min(1, (position - cell.startTime) / duration))
}

function liftStep(cell, position) {
  return Math.round(pieceProgress(cell, position) * LIFT_STEPS)
}

// 一个词盒决定换行位置，每个字仍保留自己的时间。合并标点时只修改显示副本。
function liftGroups(pieces) {
  const groups = []
  let last = null
  let count = 0
  for (const piece of pieces) {
    const cells = piece.cells || [piece]
    for (const cell of cells) {
      if (/^\s+$/.test(cell.text)) {
        if (last) last.piece.spaceAfter = true
        continue
      }
      const adjacent = last && !last.piece.spaceAfter
      if (adjacent && TRAILING_MARK.test(cell.text)) {
        last.cells[last.cells.length - 1].text += cell.text
        continue
      }
      const latin = LATIN_RUN.test(cell.text)
      if (!(adjacent && last.latin && latin)) {
        last = { start: count, cells: [], latin, piece: { spaceAfter: false } }
        groups.push(last)
      }
      last.cells.push({ text: cell.text, startTime: cell.startTime, endTime: cell.endTime })
      count++
    }
    if (last && piece.spaceAfter) last.piece.spaceAfter = true
  }
  return groups
}

/**
 * 两个 #rrggbb 颜色的线性插值，t ∈ [0,1]。用整数色道计算，结果仍是 #rrggbb。
 */
function interpolateColor(fromHex, toHex, t) {
  const p = Math.max(0, Math.min(1, t))
  const fr = parseInt(fromHex.slice(1, 3), 16)
  const fg = parseInt(fromHex.slice(3, 5), 16)
  const fb = parseInt(fromHex.slice(5, 7), 16)
  const tr = parseInt(toHex.slice(1, 3), 16)
  const tg = parseInt(toHex.slice(3, 5), 16)
  const tb = parseInt(toHex.slice(5, 7), 16)
  const ch = v => {
    const n = Math.round(v)
    return (n < 16 ? '0' : '') + n.toString(16)
  }
  return '#' + ch(fr + (tr - fr) * p) + ch(fg + (tg - fg) * p) + ch(fb + (tb - fb) * p)
}

/** 首尾速度都为 0 的缓动：两端趋近静止，逐帧增量在单元的两头几乎为 0。 */
function easeInOut(t) {
  const p = t <= 0 ? 0 : t >= 1 ? 1 : t
  return p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) * (1 - p)
}

/**
 * 「正在唱」这一刻的颜色，两段首尾相接的连续曲线：
 *   前 WORD_GLOW_RISE：暗色 → 满青绿（唱到）
 *   之后：满青绿 → 已唱色（唱过去）
 * 进度 0 时返回值恰好是未唱色、进度 1 时恰好是已唱色，所以单元的起唱帧与唱完帧
 * 都不会跳变——整行看起来是一道连续掠过的光带，而不是整字闪一下。
 * 已唱色由调用方传入（当前行纯白、邻行稍暗），使唱完那一帧与 states 切成 2 同步。
 */
function wordColor(cell, position, offColor, doneColor) {
  const progress = pieceProgress(cell, position)
  if (progress < WORD_GLOW_RISE) {
    return interpolateColor(offColor, WORD_ON, easeInOut(progress / WORD_GLOW_RISE))
  }
  return interpolateColor(WORD_ON, doneColor, easeInOut((progress - WORD_GLOW_RISE) / (1 - WORD_GLOW_RISE)))
}

/**
 * 时间轴有序时的 O(log n) 定位：最后一个「已经起唱」（startTime <= position）的
 * 单元下标；全都还没开始返回 -1。
 *
 * 有序且不重叠时，这个游标就把整行切成三段：游标之前必然已唱、之后必然未唱，
 * 只有游标自己需要判断「正在唱 / 已唱」——所以每帧不用逐个单元比较。
 * 调用前必须确认 timelineOrdered（倒挂/重叠的数据不走这条路）。
 */
function findCellCursor(cells, position) {
  let low = 0
  let high = cells.length - 1
  let hit = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (cells[mid].startTime <= position) {
      hit = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return hit
}

export default {
  name: 'KaraokeLine',
  props: {
    pieces: { type: Array, default: () => [] },
    active: { type: Boolean, default: false },
    distance: { type: Number, default: 0 },
    running: { type: Boolean, default: false },
    enabled: { type: Boolean, default: false },
    wordLift: { type: Boolean, default: false },
    position: { type: Number, default: 0 },
    rate: { type: Number, default: 1 },
    /*
     * 字号 / 行高（vh，由 LyricPanel 按设置页的倍率算好后传进来）。
     * 默认值就是 1× 基准 —— 单独使用这个组件（或老调用方不传）时与以前完全一致；
     * **组件内部不再硬编码 8 / 6.6 / 10.4 / 8.58**：否则设置页调了字号，
     * 开着卡拉OK的那一行会无动于衷，看起来就像「设置没生效」。
     */
    fsMain: { type: Number, default: FS_MAIN_DEFAULT_VH },
    fsActive: { type: Number, default: FS_ACTIVE_DEFAULT_VH },
    lhMain: { type: Number, default: LH_MAIN_DEFAULT_VH },
    lhActive: { type: Number, default: LH_ACTIVE_DEFAULT_VH }
  },
  data() {
    // states 只在单元边界变化；now 只在「有单元正在唱」时逐帧刷新（颜色插值用）。
    return { states: [], now: 0 }
  },
  computed: {
    canRun() {
      return this.enabled === true && this.running === true && this.pieces.length > 0
    },
    /*
     * 这一行的字号 / 行高（px）。
     *
     * **来源必须是 props**（LyricPanel 按设置页的倍率算好后传进来）：组件内部
     * 曾经自己写死 8 / 6.6 / 10.4 / 8.58，结果设置页改了字号，开着卡拉OK的
     * 那一行纹丝不动。这里的字面量只是**兜底**（props 非法时按 1× 基准），
     * 正常路径一定走 props。
     */
    fontPx() {
      const size = Number(this.active ? this.fsActive : this.fsMain)
      const fallback = this.active ? FS_ACTIVE_DEFAULT_VH : FS_MAIN_DEFAULT_VH
      return Math.round(LAYOUT.height * ((isFinite(size) && size > 0) ? size : fallback) / 100)
    },
    linePx() {
      const size = Number(this.active ? this.lhActive : this.lhMain)
      const fallback = this.active ? LH_ACTIVE_DEFAULT_VH : LH_MAIN_DEFAULT_VH
      return Math.round(LAYOUT.height * ((isFinite(size) && size > 0) ? size : fallback) / 100)
    },
    /**
     * 渲染分组：一个 piece 一个词盒。
     *   - 带 cells（当前行）：逐字母/逐字上色，扫光能在词内部连续推进；
     *   - 不带 cells（邻行）：整词一个单元——邻行的颜色本来只有「未唱 / 已唱」
     *     两种，拆开只是多花节点。
     * `start` 是这个盒子第一个单元在扁平 states 里的下标。
     */
    groups() {
      if (this.wordLift) return liftGroups(this.pieces)
      const out = []
      let at = 0
      for (let i = 0; i < this.pieces.length; i++) {
        const piece = this.pieces[i]
        const cells = (piece.cells && piece.cells.length) ? piece.cells : [piece]
        out.push({ piece: piece, cells: cells, start: at })
        at += cells.length
      }
      return out
    },
    /** 扁平的上色单元序列：states 的下标就是它的下标 */
    flatCells() {
      const out = []
      const groups = this.groups
      for (let i = 0; i < groups.length; i++) {
        const cells = groups[i].cells
        for (let c = 0; c < cells.length; c++) out.push(cells[c])
      }
      return out
    },
    /**
     * 时间轴是否有序且不重叠。绝大多数歌词数据（QRC/YRC/KRC/TTML/插值）都是，
     * 于是每帧可以走二分快路；只要有一条不满足就退回逐单元比较。
     */
    timelineOrdered() {
      const cells = this.flatCells
      for (let i = 1; i < cells.length; i++) {
        if (!(cells[i].startTime >= cells[i - 1].endTime)) return false
      }
      return true
    },
    lineStyle() {
      return { opacity: this.active ? 1 : Math.max(0.32, 0.82 - this.distance * 0.09) }
    },
    liftStyles() {
      const height = Math.min(6, this.fontPx * 0.23)
      const styles = []
      for (let step = 0; step <= LIFT_STEPS; step++) {
        const phase = easeInOut(step / LIFT_STEPS)
        const rise = Math.round(height * phase * 2) / 2
        styles.push({
          color: interpolateColor(WORD_OFF_NEAR, WORD_ON, phase),
          transform: 'translateY(' + (-rise) + 'px)',
          fontSize: this.fontPx + 'px',
          lineHeight: this.linePx + 'px'
        })
      }
      return styles
    }
  },
  methods: {
    clock() {
      // 不放入 data，也不通过 Vue.set 注册：这组数据永远不作为渲染依赖。
      if (!this._karaokeClock) {
        this._karaokeClock = { base: 0, baseAt: 0, now: -1, frame: null }
      }
      return this._karaokeClock
    },
    /**
     * 把当前时间写进 states / now。有序时间轴走 O(log n)：
     * 二分找到游标，游标之前必然是已唱、之后必然是未唱，只有游标要分「正在唱/已唱」。
     * 只在状态真的变了（跨过单元边界）时才写响应式 states。
     */
    paint(position) {
      const cells = this.flatCells
      const n = cells.length

      if (this.timelineOrdered) {
        const cursor = findCellCursor(cells, position)
        const singing = cursor >= 0 && position < cells[cursor].endTime
        const key = cursor * 2 + (singing ? 0 : 1)
        if (this.states.length !== n || this._stateKey !== key) {
          const next = new Array(n)
          for (let i = 0; i < n; i++) {
            next[i] = i < cursor ? 2 : (i === cursor ? (singing ? 1 : 2) : 0)
          }
          this._stateKey = key
          this.states = next
        }
        // 只有正在唱的时候才把位置写进响应式字段（暂停时也写一次，画面精确停在那一刻）。
        if (singing && this.progressChanged(cells[cursor], position)) this.now = position
        return
      }

      // 畸形时间轴（倒挂 / 重叠 / 缺终点）：语义以 pieceState 为准，逐单元比较。
      this._stateKey = null
      const next = []
      let changed = this.states.length !== n
      let hasActive = false
      for (let i = 0; i < n; i++) {
        const state = pieceState(cells[i], position)
        next.push(state)
        if (this.states[i] !== state) changed = true
        if (state === 1 && this.progressChanged(cells[i], position)) hasActive = true
      }
      // 关键：在同一个单元的时间区间内，连数组引用都不变，没有响应式写入。
      if (changed) this.states = next
      if (hasActive) this.now = position
    },
    progressChanged(cell, position) {
      return !this.wordLift || liftStep(cell, position) !== liftStep(cell, this.now)
    },
    /** 词盒：只管字号换算出来的词间距（折行由它当原子保证） */
    groupStyle(piece) {
      const font = this.fontPx
      return { marginRight: piece.spaceAfter ? Math.round(font * 0.3) + 'px' : 0 }
    },
    /** 上色单元：读响应式 now，把「正在唱」的单元重算到最新进度 */
    cellStyle(cell, index) {
      const now = this.now
      const state = this.states[index] || 0
      if (this.wordLift) {
        let step = 0
        if (state === 2) step = LIFT_STEPS
        if (state === 1) step = liftStep(cell, now)
        return this.liftStyles[step]
      }
      const font = this.fontPx
      const lh = this.linePx
      // 未唱/已唱色随当前行、邻行不同；正在唱的曲线两头分别接上这两个纯色。
      const offColor = this.active ? WORD_OFF : WORD_OFF_NEAR
      const doneColor = this.active ? WORD_DONE : WORD_DONE_NEAR
      let color
      if (state === 2) {
        color = doneColor
      } else if (state === 1) {
        // 正在唱：暗色 → 青绿 → 已唱色，两段连续曲线（类 Apple Music 的扫光）。
        color = wordColor(cell, now, offColor, doneColor)
      } else {
        color = offColor
      }
      return {
        color,
        fontSize: font + 'px',
        lineHeight: lh + 'px'
      }
    },
    cancelClockFrame() {
      const clock = this.clock()
      const frame = clock.frame
      clock.frame = null
      if (!frame) return
      if (frame.raf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame.id)
      } else clearTimeout(frame.id)
    },
    anchorClock(reset) {
      const clock = this.clock()
      const position = seconds(this.position)
      clock.base = position
      clock.baseAt = Date.now()
      if (reset || clock.now < 0 || Math.abs(clock.now - position) > KARAOKE_SNAP_SECONDS) {
        clock.now = position
      }
      this.paint(clock.now)
    },
    syncClock(reset) {
      if (this._karaokeDisposed) return
      if (!this.canRun) {
        this.cancelClockFrame()
        this.clock().now = -1
        // 暂停/关闭：按最后一次真实位置重算一次，颜色精确停在该时刻，不等帧。
        this.paint(seconds(this.position))
        return
      }
      this.anchorClock(reset)
      // position 的真实 watcher 也接到此处：被丢的 rAF 能从新锚点恢复。
      this.scheduleClock()
    },
    scheduleClock() {
      if (this._karaokeDisposed || !this.canRun) return
      const clock = this.clock()
      if (clock.frame) {
        if (Date.now() - clock.frame.at < KARAOKE_STALL_MS) return
        this.cancelClockFrame()
      }
      // token 身份守卫：取消失败/旧回调晚到也不能形成第二条帧链。
      const frame = { at: Date.now(), raf: typeof requestAnimationFrame === 'function', id: null }
      clock.frame = frame
      const callback = () => {
        if (clock.frame !== frame || this._karaokeDisposed) return
        clock.frame = null
        this.tickClock()
      }
      frame.id = frame.raf ? requestAnimationFrame(callback) : setTimeout(callback, FRAME_FALLBACK_MS)
    },
    tickClock() {
      if (this._karaokeDisposed || !this.canRun) return
      const clock = this.clock()
      const elapsed = Math.min(MAX_EXTRAPOLATE_MS, Math.max(0, Date.now() - clock.baseAt))
      const rate = isFinite(this.rate) && this.rate > 0 ? this.rate : 1
      const target = clock.base + (elapsed / 1000) * rate
      // 小的原生校正不能把刚点亮的字倒回暗色；seek 大跳由 anchorClock 吸附。
      clock.now = Math.max(clock.now, target)
      this.paint(clock.now)
      this.scheduleClock()
    }
  },
  watch: {
    position(next, prev) { this.syncClock(this.wordLift && next < prev) },
    wordLift() {
      this._stateKey = null
      this.syncClock(true)
    },
    rate() { this.syncClock(true) },
    running() { this.syncClock(true) },
    enabled() { this.syncClock(true) },
    pieces(next, prev) {
      // 平台若复制 props，相同内容不能把正在播放的时钟倒回最近的250ms锚点。
      const signature = value => JSON.stringify((value || []).map(piece => {
        const cells = piece.cells
        return cells
          ? [piece.text, piece.startTime, piece.endTime, !!piece.spaceAfter,
            cells.map(cell => [cell.text, cell.startTime, cell.endTime])]
          : [piece.text, piece.startTime, piece.endTime, !!piece.spaceAfter]
      }))
      const changed = signature(next) !== signature(prev)
      // 节点集合变了：缓存键作废，下一次 paint 重建一次 states。
      // （不能用数组身份判断：computed/平台都可能每次给出新引用，会让每帧都重建。）
      if (changed) this._stateKey = null
      this.syncClock(changed)
    }
  },
  mounted() {
    this.syncClock(true)
  },
  beforeDestroy() {
    this._karaokeDisposed = true
    this.cancelClockFrame()
  }
}
</script>

<style lang="less" scoped>
.line-words {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  width: 100%;
}
/* 词盒：折行的最小单位，词内字母永远不会被折到下一行 */
.word-box {
  display: flex;
  flex-direction: row;
  flex-grow: 0;
  flex-shrink: 0;
}
.line-word {
  flex-grow: 0;
  flex-shrink: 0;
}
</style>

<template>
  <div class="pbar">
    <div class="pbar-btn" @click="onStep(-1)">
      <text class="pbar-btn-text">-15</text>
    </div>

    <div
      class="pbar-track"
      @touchstart="onStart"
      @touchmove="onMove"
      @touchend="onEnd"
      @touchcancel="onEnd"
    >
      <div class="pbar-fill" :style="fillStyle">
        <div class="pbar-knob"></div>
      </div>
    </div>

    <div class="pbar-btn" @click="onStep(1)">
      <text class="pbar-btn-text">+15</text>
    </div>
  </div>
</template>

<script>
/**
 * 自绘进度条。
 *
 * 为什么不用内置 <seekbar>：它在这个固件上的 changing / change 事件
 * 不带任何数值（实测），拿不到拖动位置就没法跳转。
 *
 * 通用事件文档明确支持 touchstart / touchmove / touchend，所以这里直接
 * 用 touch 事件自己做，两种操作都要支持：
 *   - **点击跳转**：按下就跳到手指所在位置（点哪儿跳哪儿），抬起时提交；
 *   - **拖动**：按住后继续左右移动，实时跟随。
 *   两者其实是同一件事 —— 把手指的**屏幕绝对 x** 换算成百分比即可。
 *   坐标从事件的多个可能位置兜底读取（changedTouches / touches / data / pageX）。
 *   - 另外提供 ±15 秒按钮：只要 click 能用，进度跳转就一定可用。
 *
 * 轨道的绝对位置从**布局常量**推出来，不靠运行时测量 —— 见下面 trackGeometry。
 */
import { LAYOUT } from '../utils/screen.js'
import { touchX } from '../utils/touch.js'

/*
 * 轨道几何：按布局常量算，**不用任何元素测量 API**。
 *
 * 「点哪儿跳哪儿」必须知道轨道左边缘在屏幕上的位置和它的宽度，
 * 而本渲染器**没有可用的测量 API**（getBoundingClientRect / offsetLeft /
 * offsetParent 都不保证存在）。这里踩过一次坑：
 *   旧写法是「先试着量，量不到就用 estimatedVw = 34vw 估」。
 *   结果量出来是 0（元素 API 整套都不在）→ 轨道左边缘被当成 0 →
 *   点屏幕中间直接跳到 100%；而 34vw 这个兜底值是照**旧版**播放页
 *   （`.seek { width: 40vw }`）配的，新版轨道约占 90vw，兜底值本身也早就不对了。
 *
 * 现在改成从布局直接推：三个数都是我写在样式里的常量，用 vh 换算得到像素，
 * 结果精确且可控。**改下列任何一处都要同步改这里**：
 *   player.vue 的 .pb-seek   padding 0 3vh      -> SEEK_PAD_VH
 *   本文件的    .pbar-btn    width / height 8vh -> BTN_W_VH
 *   本文件的    .pbar-track  margin 左右 1.6vh  -> BTN_GAP_VH
 * （和 LyricPanel 顶部那组「必须与 player.vue 一致」的常量是同一类约定。）
 */
const SEEK_PAD_VH = 3
const BTN_W_VH = 8
const BTN_GAP_VH = 1.6

/** 轨道左边缘到屏幕左边的距离，以及轨道宽度（px） */
function trackGeometry() {
  const inset = (LAYOUT.height * (SEEK_PAD_VH + BTN_W_VH + BTN_GAP_VH)) / 100
  const width = LAYOUT.width - inset * 2
  return { left: inset, width: width > 1 ? width : 1 }
}

function clampPercent(value) {
  const n = Number(value)
  if (!isFinite(n)) return 0
  return Math.max(0, Math.min(100, n))
}

export default {
  name: 'ProgressBar',
  props: {
    /** 当前进度 0~100（由父组件按播放状态下发） */
    percent: { type: Number, default: 0 },
    /** 总时长（秒），用于 ±15 秒按钮 */
    duration: { type: Number, default: 0 },
    /** 单步步进（秒） */
    stepSeconds: { type: Number, default: 15 }
  },
  data() {
    return {
      dragging: false,
      localPercent: 0,
      /* 本次触摸是否已经拿到过坐标并定过位（拿不到就什么都不提交，见 onEnd） */
      positioned: false
    }
  },
  computed: {
    shownPercent() {
      return this.dragging ? this.localPercent : this.percent
    },
    fillStyle() {
      const value = Math.max(0, Math.min(100, this.shownPercent))
      return { width: value + '%' }
    },
    /** 轨道几何（按布局常量算，见文件顶部注释） */
    track() {
      return trackGeometry()
    }
  },
  watch: {
    percent() {
      if (!this.dragging) this.localPercent = this.percent
    }
  },
  methods: {
    /**
     * 手指的屏幕绝对 x → 百分比。
     * 点击与拖动共用这一条：按下时算一次就是「点哪儿跳哪儿」，
     * 移动时反复算就是拖动跟随。
     */
    percentAt(x) {
      const track = this.track
      return clampPercent(((x - track.left) / track.width) * 100)
    },

    onStart(event) {
      /*
       * **不因为「这一下没带坐标」就放弃**：有些固件只在 touchmove / touchend 里
       * 带坐标。原先这里直接 return，dragging 就一直是 false，
       * 于是点击和拖动**全都无效**（这比「点偏了」更致命）。
       * 现在先进入拖动状态，坐标到了再定位（positioned 标记是否定过位）。
       */
      this.dragging = true
      this.positioned = false

      const x = touchX(event)
      if (!isFinite(x)) return

      // 按下即定位（点击跳转），之后继续拖动就自然接着跟手
      this.localPercent = this.percentAt(x)
      this.positioned = true
      this.$emit('changing', this.localPercent)
    },

    onMove(event) {
      if (!this.dragging) return
      const x = touchX(event)
      if (!isFinite(x)) return
      this.localPercent = this.percentAt(x)
      this.positioned = true
      this.$emit('changing', this.localPercent)
    },

    onEnd(event) {
      if (!this.dragging) return
      this.dragging = false

      const x = touchX(event)
      if (isFinite(x)) {
        this.localPercent = this.percentAt(x)
        this.positioned = true
      }

      /*
       * 整次触摸一次坐标都没拿到：**什么都不做**。
       * 以前是无条件 emit，那样会把进度「跳到上一次的 localPercent」上 ——
       * 用户看到的是「点一下进度条，进度莫名跳走」。±15 秒按钮仍然可用。
       */
      if (!this.positioned) return
      this.$emit('seek', this.localPercent)
    },

    onStep(direction) {
      if (!(this.duration > 0)) {
        this.$emit('invalid', '时长未知，无法跳转')
        return
      }
      const delta = (this.stepSeconds * direction * 100) / this.duration
      this.localPercent = clampPercent(this.shownPercent + delta)
      this.$emit('seek', this.localPercent)
    }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";

.pbar {
  flex: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
}

.pbar-btn {
  box-sizing: border-box;
  width: 8vh;
  height: 8vh;
  border-radius: @r-pill;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: @surface-2;
  border-width: 1px;
  border-style: solid;
  border-color: @line;
}

.pbar-btn:active {
  background-color: @surface-3;
  border-color: @accent;
}

.pbar-btn-text {
  font-size: @fs-sm;
  color: @text-dim;
}

.pbar-track {
  flex: 1;
  box-sizing: border-box;
  height: 4.5vh;
  margin-left: 1.6vh;
  margin-right: 1.6vh;
  display: flex;
  flex-direction: row;
  align-items: center;
  position: relative;
  overflow: visible;
}

/* 轨道底线 */
.pbar-track {
  border-radius: @r-pill;
  background-color: @surface-3;
}

.pbar-fill {
  position: relative;
  box-sizing: border-box;
  height: 1.6vh;
  border-radius: @r-pill;
  background-color: @accent;
}

.pbar-knob {
  position: absolute;
  right: -1.9vh;
  top: -1.1vh;
  width: 3.8vh;
  height: 3.8vh;
  border-radius: @r-pill;
  background-color: @accent;
  border-width: 0.5vh;
  border-style: solid;
  border-color: @bg;
}
</style>

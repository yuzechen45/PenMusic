<template>
  <div class="cover" :style="boxStyle">
    <image v-if="src" class="cover-img" :src="src" resize="cover" :style="imgStyle"></image>
    <div v-else class="cover-ph">
      <div class="disc">
        <div class="disc-hole"></div>
      </div>
    </div>
  </div>
</template>

<script>
/**
 * 封面。
 *
 * 尺寸用内联 :style 下发 vh 值（而不是动态 class）——
 * 动态 class 绑定在这个渲染器上没有验证过，:style 是设备上已验证的写法。
 */
const SIZES = {
  xs: { size: '13vh', radius: '1.1vh' },
  sm: { size: '16vh', radius: '1.4vh' },
  /** 首页卡片用：参考图里封面实测 43/254 = 17vh */
  card: { size: '17vh', radius: '3vh' },
  md: { size: '34vh', radius: '1.9vh' },
  lg: { size: '44vh', radius: '2.8vh' },
  /**
   * 播放页用：**唯一一个受「屏宽」约束的尺寸**。
   *
   * 图片是正方形（宽=高=下面这个值），而 vh 与 vw 在横屏机上差着屏宽/屏高倍
   * （本机 640×260，1vw = 2.46vh），所以这个值能否落到实处取决于
   * player.vue 的 `.pb-left` 装不装得下：列宽(vw) ≥ 本值 ÷ 2.46，否则
   * 两侧会被 `.pb-page` 的 overflow: hidden 裁掉（正方形被裁成竖条）。
   * 改这里必须同步改 `.pb-left` 宽与 LyricPanel 的 LEFT_COL_VW，
   * 两者的一致性由 tools/check-layout.js 核对。
   *
   * 64vh：原先 56vh + 13vh 倒影（倒影已按用户要求取消），
   * 竖向刚好放进 .pb-body 的 72.2vh（上下各留约 4vh）。
   */
  hero: { size: '64vh', radius: '3.6vh' }
}

export default {
  name: 'CoverArt',
  props: {
    src: { type: String, default: '' },
    variant: { type: String, default: 'md' },
    /**
     * 转起来（设置页左轨的「播放时封面旋转」用）。
     *
     * 只在自己身上跑定时器：转的时候把容器改成正圆、图片放大到 142% 再旋转 ——
     * 不放大就会看到一张「旋转的四方形」在圆里翻角。角度用普通响应式数字，
     * 8 帧/秒足够顺（再快也只是多烧 CPU，254 高的屏看不出来）。
     */
    spin: { type: Boolean, default: false }
  },
  data() {
    return { angle: 0 }
  },
  computed: {
    boxStyle() {
      const preset = SIZES[this.variant] || SIZES.md
      return {
        width: preset.size,
        height: preset.size,
        borderRadius: this.spin ? '50vh' : preset.radius
      }
    },
    imgStyle() {
      if (!this.spin) return {}
      /*
       * 四边各 -21% ⇒ 尺寸变 142%（≈√2），刚好盖住正圆；
       * 用四边偏移而不是 width/height 百分比，和静态态保持同一种写法。
       */
      return {
        top: '-21%',
        left: '-21%',
        right: '-21%',
        bottom: '-21%',
        transform: 'rotate(' + this.angle + 'deg)'
      }
    }
  },
  watch: {
    spin(value) {
      if (value) this.startSpin()
      else this.stopSpin()
    }
  },
  mounted() {
    if (this.spin) this.startSpin()
  },
  beforeDestroy() {
    this.stopSpin()
  },
  methods: {
    startSpin() {
      this.stopSpin()
      this._spinTimer = setInterval(() => {
        this.angle = (this.angle + 4) % 360
      }, 120)
    },
    stopSpin() {
      if (this._spinTimer) {
        clearInterval(this._spinTimer)
        this._spinTimer = null
      }
      this.angle = 0
    }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";

.cover {
  position: relative;
  box-sizing: border-box;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: @surface-2;
  border-width: 1px;
  border-style: solid;
  border-color: @line;
  box-shadow: @shadow-soft;
}

/*
 * 图片铺满容器。
 * 用四边偏移而不是 width/height 100% —— image 组件对百分比宽高支持不稳定，
 * 四边定位是设备上验证过的写法。
 */
.cover-img {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
}

.cover-ph {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: @surface-2;
}

.disc {
  width: 52%;
  height: 52%;
  border-radius: @r-pill;
  background-color: @surface-3;
  border-width: 1px;
  border-style: solid;
  border-color: @line-strong;
  display: flex;
  align-items: center;
  justify-content: center;
}

.disc-hole {
  width: 22%;
  height: 22%;
  border-radius: @r-pill;
  background-color: @accent;
}
</style>

<template>
  <div class="icon-btn" :class="doge ? 'icon-btn-doge' : ''" :style="btnStyle" @click="$emit('click')">
    <image class="icon-btn-img" :style="imgStyle" :src="icon"></image>
  </div>
</template>

<script>
/**
 * 圆角方形图标按钮。
 *
 * 样式直接取自 doge-calculator 的 components/icon-button.vue：
 *   width / height 22vh（正方形）、border-radius 7vh、按下 opacity 0.6
 * 参考图量出来的导航按钮正好是 55 / 254 = 21.7vh，与这个 22vh 吻合。
 *
 * 与 doge-calculator 的差别只有一处：图标占按钮的比例从 60% 收到 45%，
 * 因为参考图里图标（实测 22~24px）比按钮（55px）小得多。
 */
export default {
  name: 'IconButton',
  props: {
    /**
     * 图标地址：传「应用图片」的包内路径（就是 index.vue 里 ICONS 的值，
     * 形如 `images/<md5>.png`，由构建器从 `src/assets/` 拷进包）。
     * 注意别在注释里写出 require 加引号的写法 —— 构建器的依赖扫描不看上下文，
     * 会把注释里的示例当成真依赖去解析，直接 ENOENT 构建失败。
     */
    icon: { type: String, required: true },
    /** 底色，默认就是参考图里量到的 #1a1b1f */
    bg: { type: String, default: '#1a1b1f' },
    /** 顺时针旋转角度（back.png 转 90° 就是参考图那个向下的折叠箭头） */
    rotate: { type: Number, default: 0 },
    /** 是否为「开启」状态：底色变亮一点 */
    on: { type: Boolean, default: false },
    /** 设置页按 DogeUI 规范放大图标；其它页面保留参考图里的 45%。 */
    doge: { type: Boolean, default: false }
  },
  computed: {
    btnStyle() {
      if (this.doge && !this.on) return {}
      return { backgroundColor: this.on ? '#0c3a34' : this.bg }
    },
    imgStyle() {
      const style = this.doge ? { width: '60%', height: '60%' } : {}
      if (this.rotate) style.transform = 'rotate(' + this.rotate + 'deg)'
      return style
    }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";
@import "settings-theme.less";

.icon-btn {
  box-sizing: border-box;
  width: @rail-btn;
  height: @rail-btn;
  border-radius: 7vh;
  display: flex;
  align-items: center;
  justify-content: center;
}

.icon-btn:active {
  opacity: 0.6;
}

.icon-btn-doge {
  background-color: @settings-neutral;
}

.icon-btn-img {
  width: @icon-size;
  height: @icon-size;
}
</style>

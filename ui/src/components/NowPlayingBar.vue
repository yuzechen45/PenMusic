<template>
  <div class="bar" :style="barStyle">
    <div class="bar-tap" @click="onOpen">
      <cover-art v-if="!collapsed" :src="cover" variant="card"></cover-art>
      <div class="bar-info">
        <text class="bar-title">{{ title || '尚未选择歌曲' }}</text>
        <text v-if="!collapsed" class="bar-sub">{{ subtitle }}</text>
      </div>
    </div>

    <div v-if="!collapsed" class="bar-play" @click="onToggle">
      <image class="bar-play-icon" :src="isPlaying ? pauseIcon : playIcon"></image>
    </div>
    <div v-if="!collapsed" class="bar-btn" @click="onNext">
      <text class="bar-btn-text">下一首</text>
    </div>

    <div class="bar-track">
      <div class="bar-fill" :style="fillStyle"></div>
    </div>
  </div>
</template>

<script>
/**
 * 首页底部的「悬浮」播放条。
 *
 * 原来它是贴底的实心横条（border-top 分隔）；参考图要求改成悬浮样式，
 * 于是：四周留边距、整条圆角、加阴影、浮在列表之上（z-index）。
 * 定位是 absolute —— 依赖父容器 `.main` 是 position: relative。
 *
 * 进度线仍然贴着条的底边，靠 overflow: hidden 让圆角把它裁齐。
 */
import CoverArt from './CoverArt.vue'
import { formatTime } from '../utils/format.js'

export default {
  name: 'NowPlayingBar',
  components: { CoverArt },
  data() {
    return {
      playIcon: require('../assets/icon-play-ink.png?base64'),
      pauseIcon: require('../assets/icon-pause-ink.png?base64')
    }
  },
  props: {
    title: { type: String, default: '' },
    artist: { type: String, default: '' },
    cover: { type: String, default: '' },
    isPlaying: { type: Boolean, default: false },
    position: { type: Number, default: 0 },
    duration: { type: Number, default: 0 },
    progress: { type: Number, default: 0 },
    loading: { type: Boolean, default: false },
    /** 折叠态：只留一条细bar（标题 + 进度），由导航条的折叠按钮切换 */
    collapsed: { type: Boolean, default: false },
    /**
     * 播放时要不要描一圈强调色边（「取消悬浮栏高亮」开关）。
     * 默认 true —— 老页面不传也保持原来的观感。
     */
    highlight: { type: Boolean, default: true }
  },
  computed: {
    subtitle() {
      if (this.loading) return '加载中…'
      if (this.duration > 0) {
        return formatTime(this.position) + ' / ' + formatTime(this.duration)
      }
      return this.artist || '未在播放'
    },
    barStyle() {
      const style = { height: this.collapsed ? '14vh' : '21vh' }
      /* 高亮可以整个关掉（设置里的「取消悬浮栏高亮」），关掉时连描边都不留 */
      if (this.isPlaying && this.highlight !== false) style.borderColor = 'rgba(79,224,196,0.45)'
      return style
    },
    fillStyle() {
      return { width: Math.max(0, Math.min(100, this.progress)) + '%' }
    }
  },
  methods: {
    onOpen() { this.$emit('open') },
    onToggle() { this.$emit('toggle') },
    onNext() { this.$emit('next') }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";

.bar {
  position: absolute;
  left: 0;
  right: 5vh;
  bottom: 2.5vh;
  z-index: 5;
  box-sizing: border-box;
  height: @float-h;
  padding: 0 3vh;
  display: flex;
  flex-direction: row;
  align-items: center;
  /*
   * 底色与卡片一致（@surface = #1a1b1f）。
   * 主页只保留两种面：页面底色 @bg 一层，卡片/悬浮条 @surface 一层；
   * 悬浮条靠边框 + 阴影与列表区分，不再单独用一个中间色。
   */
  background-color: @surface;
  border-width: 1px;
  border-style: solid;
  border-color: @line;
  border-radius: 6vh;
  overflow: hidden;
  box-shadow: @shadow;
}

.bar-tap {
  flex: 1;
  display: flex;
  flex-direction: row;
  align-items: center;
}

.bar-tap:active {
  opacity: 0.6;
}

.bar-play {
  width: 15vh;
  height: 15vh;
  margin-left: 2vh;
  border-radius: @r-pill;
  align-items: center;
  justify-content: center;
  background-color: @accent;
}

.bar-play:active {
  opacity: 0.6;
}
.bar-play-icon {
  width: 8vh;
  height: 8vh;
}

.bar-info {
  flex: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding-left: 2.6vh;
}

.bar-title {
  font-size: 6.8vh;
  color: @text;
  font-weight: bold;
  lines: 1;
  text-overflow: ellipsis;
}

.bar-sub {
  margin-top: 0.8vh;
  font-size: @fs-md;
  color: @text-mute;
  lines: 1;
  text-overflow: ellipsis;
}

/*
 * 按钮自带整套样式，**不叠加** .pill-ghost：
 * 两个类定义同一批属性时，谁最后注册谁生效（`.page` 已经踩过一次），
 * 所以这里只靠单一类名，尺寸也放大了一档。
 */
.bar-btn {
  box-sizing: border-box;
  height: 15vh;
  padding: 0 4vh;
  margin-left: 1.8vh;
  border-radius: @r-pill;
  background-color: @surface-2;
  border-width: 1px;
  border-style: solid;
  border-color: @line-strong;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
}

.bar-btn:active {
  opacity: 0.6;
}

.bar-btn-text {
  font-size: @fs-sm;
  color: @text;
}

.bar-track {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1.2vh;
  background-color: @surface-2;
}

.bar-fill {
  height: 100%;
  background-color: @accent;
}
</style>

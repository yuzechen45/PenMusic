<template>
  <div class="fw-video-page">
    <video v-if="url" ref="media" class="fw-video-surface" :src="url" autoplay="true"
      @start="onPlaying" @play="onPlaying" @playing="onPlaying" @pause="onPaused"
      @timeupdate="onTime" @finish="onEnded" @ended="onEnded" @error="onError"></video>
    <div class="fw-video-controls">
      <div class="pill pill-primary" @click="toggle"><text class="pill-text-ink">{{ buttonText }}</text></div>
      <div v-if="canSeek" class="pill pill-ghost" @click="jump(-10)"><text class="pill-text">−10 秒</text></div>
      <div v-if="canSeek" class="pill pill-ghost" @click="jump(10)"><text class="pill-text">+10 秒</text></div>
      <text class="fw-video-status">{{ note }}</text>
      <div class="pill pill-ghost" @click="useSystem"><text class="pill-text">系统播放器</text></div>
      <div class="pill pill-ghost" @click="close"><text class="pill-text">返回</text></div>
    </div>
  </div>
</template>

<script>
export default {
  name: 'FirmwareVideo',
  props: { source: { type: String, required: true } },
  data() {
    return { phase: 'loading', seconds: null, duration: 0, seekable: false, note: '正在打开视频…' }
  },
  computed: {
    url() {
      const path = this.source
      if (!path || path.charAt(0) !== '/') return path
      return 'file://' + path.split('/').map(encodeURIComponent).join('/')
    },
    canSeek() { return this.seekable && this.seconds !== null },
    buttonText() {
      if (this.phase === 'playing') return '暂停'
      if (this.phase === 'paused') return '继续'
      if (this.phase === 'ended') return '重播'
      return '播放'
    }
  },
  mounted() {
    // 部分 Falcon 固件在页面挂载后才把原生方法挂到 ref 上。
    this._attach = setTimeout(() => {
      if (!this._closed && this.phase === 'loading') this.toggle()
    }, 400)
  },
  beforeDestroy() { this.release() },
  methods: {
    async toggle() {
      const el = this.$refs.media
      if (this._closed || this._busy) return
      const pause = this.phase === 'playing'
      const resume = this.phase === 'paused'
      const previous = this.phase
      const action = pause ? 'pause' : (resume && el && typeof el.resume === 'function' ? 'resume' : 'play')
      if (!el || typeof el[action] !== 'function') {
        this.note = '组件未提供此控制，可切换系统播放器'
        return
      }
      this._busy = true
      try {
        let result
        if (action === 'play') result = await el.play(0)
        else if (action === 'resume') {
          try {
            result = await el.resume()
          } catch (err) {
            if (this._closed || typeof el.play !== 'function') throw err
            result = await el.play(0)
          }
        }
        else result = await el.pause()
        if (this._closed) return
        if (result === false || (result && result.ok === false)) throw new Error('组件拒绝操作')
        if (this.phase !== previous) return
        if (pause) this.onPaused()
        else if (this.phase !== 'playing') {
          // 有的固件只提供命令，没有帧事件。允许暂停，但不宣称画面已显示。
          this.phase = 'playing'
          this.note = '已请求播放'
        }
      } catch (err) {
        if (!this._closed) this.note = '控制失败，可切换系统播放器'
      } finally { this._busy = false }
    },
    onPlaying() {
      if (this._closed) return
      this.phase = 'playing'
      this.note = '组件播放中'
    },
    onPaused() {
      if (this._closed) return
      this.phase = 'paused'
      this.note = '已暂停'
    },
    onEnded() {
      if (this._closed) return
      this.phase = 'ended'
      this.note = '播放完毕'
    },
    onTime(event) {
      if (this._closed) return
      const data = event && (event.detail || event)
      if (!data || data.currentTime == null) return
      const position = Number(data.currentTime)
      if (!isFinite(position) || position < 0) return
      this.seconds = position
      if (Number(data.duration) > 0) this.duration = Number(data.duration)
      const el = this.$refs.media
      this.seekable = !!(el && (typeof el.seekto === 'function' || typeof el.seek === 'function'))
      if (this.phase === 'loading' && position > 0) this.onPlaying()
    },
    async jump(delta) {
      if (this._closed || !this.canSeek) return
      const el = this.$refs.media
      let target = Math.max(0, Math.round(this.seconds + delta))
      if (this.duration > 0) target = Math.min(target, Math.max(0, Math.floor(this.duration) - 1))
      try {
        const result = typeof el.seekto === 'function' ? await el.seekto(target) : await el.seek(target * 1000)
        if (result === false || (result && result.ok === false)) throw new Error('seek')
      } catch (err) { if (!this._closed) this.note = '组件定位失败' }
    },
    onError() {
      if (this._closed) return
      this.phase = 'error'
      this.useSystem()
    },
    useSystem() {
      const reason = this.phase === 'error' ? '固件视频组件报错' : '已切换到系统播放器'
      this.release()
      this.$emit('fallback', reason)
    },
    close() { this.release(); this.$emit('close') },
    release() {
      if (this._closed) return
      this._closed = true
      clearTimeout(this._attach)
      const el = this.$refs.media
      if (!el) return
      try { if (typeof el.pause === 'function') Promise.resolve(el.pause()).catch(() => {}) } catch (err) { /* 组件可能已销毁 */ }
      try { if (typeof el.setSrc === 'function') Promise.resolve(el.setSrc('')).catch(() => {}) } catch (err) { /* 卸载会清理 src */ }
    }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";

.fw-video-page {
  width: 100vw;
  height: 100vh;
  background-color: #000000;
}
.fw-video-surface {
  width: 100vw;
  height: 74vh;
  background-color: transparent;
}
.fw-video-controls {
  height: 26vh;
  padding: 0 2vh;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  background-color: @surface;
}
.fw-video-status {
  flex: 1;
  margin: 0 2vh;
  font-size: @fs-xs;
  color: @text-dim;
  lines: 2;
}
</style>

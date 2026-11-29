<template>
  <div class="doge-index-button" @touchstart="pressIn" @touchend="pressOut" @touchcancel="pressOut" @click="$emit('click')">
    <div class="press-bg doge-index-fill" :style="fillStyle"></div>
    <image class="doge-index-icon" :src="icon" resize="contain"></image>
    <div class="doge-index-copy">
      <text class="doge-index-title">{{ text }}</text>
      <text v-if="subtitle" class="doge-index-caption">{{ subtitle }}</text>
    </div>
  </div>
</template>

<script>
export default {
  name: 'IndexButton',
  props: {
    text: { type: String, required: true },
    icon: { type: String, required: true },
    subtitle: { type: String, default: '' }
  },
  data() {
    return { pressed: false }
  },
  computed: {
    fillStyle() {
      return this.pressed ? { top: '1.2vh', bottom: '1.2vh', left: '1.4vh', right: '1.4vh' } : {}
    }
  },
  methods: {
    pressIn() { this.pressed = true },
    pressOut() { this.pressed = false }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";
@import "settings-theme.less";

.doge-index-button {
  box-sizing: border-box;
  flex: 1;
  height: 28.5vh;
  padding: 0 7vh;
  position: relative;
  overflow: hidden;
  display: flex;
  flex-direction: row;
  align-items: center;
}

.doge-index-button:active {
  opacity: 0.6;
}

.doge-index-fill {
  background-color: @settings-neutral;
  border-radius: @settings-tile-radius;
}

.doge-index-icon {
  width: 15vh;
  height: 15vh;
  margin-right: 5vh;
}

.doge-index-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.doge-index-title {
  color: @settings-on-neutral;
  font-size: 10vh;
  line-height: 12.5vh;
  lines: 1;
  text-overflow: ellipsis;
}

.doge-index-caption {
  margin-top: 1.1vh;
  color: @settings-on-secondary;
  font-size: @settings-caption;
  line-height: @settings-caption-line;
  lines: 1;
  text-overflow: ellipsis;
}
</style>

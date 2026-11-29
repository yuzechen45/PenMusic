<template>
  <div class="doge-toggle">
    <div class="doge-toggle-track" :class="checked ? 'doge-toggle-track-on' : ''"></div>
    <div class="doge-toggle-thumb" :style="thumbStyle"></div>
  </div>
</template>

<script>
export default {
  name: 'Toggle',
  // 受控：整张卡负责触摸事件，开关只绘制 draft 中的状态。
  props: {
    checked: { type: Boolean, default: false }
  },
  computed: {
    thumbStyle() {
      return { left: this.checked ? '15vh' : '1vh' }
    }
  }
}
</script>

<style lang="less" scoped>
@import "settings-theme.less";

.doge-toggle {
  position: relative;
  width: 32vh;
  height: 18vh;
}

.doge-toggle-track {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 18vh;
  border-radius: 9vh;
  background-color: @switch-off;
  transition-property: background-color;
  transition-duration: @settings-motion;
  transition-timing-function: ease-in-out;
}

.doge-toggle-track-on {
  background-color: @settings-primary;
}

.doge-toggle-thumb {
  position: absolute;
  top: 1vh;
  left: 1vh;
  width: 16vh;
  height: 16vh;
  border-radius: 100vh;
  background-color: @settings-on-neutral;
  transition-property: left;
  transition-duration: @settings-motion;
  transition-timing-function: ease-in-out;
}

</style>

<template>
  <div class="doge-setting-card" :class="actionClass" @click="onClick">
    <div class="doge-setting-copy">
      <text class="doge-setting-title" :class="danger ? 'doge-setting-danger' : ''">{{ item }}</text>
      <text v-if="desc" class="doge-setting-desc">{{ desc }}</text>
    </div>
    <div class="doge-setting-control">
      <slot></slot>
      <text v-if="value" class="doge-setting-value">{{ value }}</text>
      <text v-if="action && arrow" class="doge-setting-arrow">›</text>
    </div>
  </div>
</template>

<script>
export default {
  name: 'SettingCard',
  props: {
    item: { type: String, required: true },
    desc: { type: String, default: '' },
    value: { type: String, default: '' },
    action: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    arrow: { type: Boolean, default: true },
    danger: { type: Boolean, default: false }
  },
  computed: {
    actionClass() {
      if (!this.action) return ''
      return this.disabled ? 'doge-setting-disabled' : 'doge-setting-action'
    }
  },
  methods: {
    onClick() {
      if (this.action && !this.disabled) this.$emit('click')
    }
  }
}
</script>

<style lang="less" scoped>
@import "settings-theme.less";

.doge-setting-card {
  box-sizing: border-box;
  min-height: 32vh;
  margin-bottom: @settings-stack-gap;
  padding: 5.5vh 8vh;
  border-radius: @settings-card-radius;
  background-color: @settings-neutral;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
}

.doge-setting-action {
  opacity: 1;
}

.doge-setting-action:active {
  opacity: 0.6;
}

.doge-setting-disabled {
  opacity: 0.65;
}

.doge-setting-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  margin-right: 5vh;
}

.doge-setting-title {
  color: @settings-on-neutral;
  font-size: 9vh;
  line-height: 11.5vh;
  lines: 2;
  text-overflow: ellipsis;
}

.doge-setting-danger {
  color: @settings-danger;
}

.doge-setting-desc {
  margin-top: 1.4vh;
  color: @settings-on-secondary;
  font-size: @settings-caption;
  line-height: @settings-caption-line;
  lines: 2;
  text-overflow: ellipsis;
}

.doge-setting-control {
  display: flex;
  flex-direction: row;
  align-items: center;
}

.doge-setting-value {
  max-width: 84vh;
  color: @settings-on-secondary;
  font-size: 6.2vh;
  line-height: 8vh;
  lines: 2;
  text-overflow: ellipsis;
  text-align: right;
}

.doge-setting-arrow {
  width: 5vh;
  margin-left: 3vh;
  color: @settings-link;
  font-size: 12vh;
  line-height: 13vh;
  text-align: center;
}
</style>

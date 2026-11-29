<template>
  <div class="mask">
    <div class="option-backdrop" @click="onCancel"></div>
    <div class="option-panel">
      <div class="option-head">
        <text class="option-title">{{ title }}</text>
        <div class="option-close" @click="onCancel"><text class="option-close-label">取消</text></div>
      </div>
      <scroller scroll-direction="vertical" :style="scrollStyle" :show-scrollbar="true">
        <div v-for="(row, ri) in rows" :key="ri" class="option-row">
          <div v-for="item in row" :key="item.value" class="option-cell" :style="cellStyle">
            <div class="opt" @touchstart="pressIn(item.value)" @touchend="pressOut" @touchcancel="pressOut" @click="onPick(item)">
              <div class="press-bg" :style="optionStyle(item)" :class="isPicked(item) ? 'option-picked-fill' : 'option-fill'"></div>
              <text class="option-label" :class="isPicked(item) ? 'option-picked-label' : ''">{{ item.label }}</text>
            </div>
          </div>
        </div>
      </scroller>
    </div>
  </div>
</template>

<script>
export default {
  name: 'OptionSheet',
  props: {
    visible: { type: Boolean, default: false },
    title: { type: String, default: '请选择' },
    options: { type: Array, default: () => [] },
    value: { type: [String, Number], default: '' },
    columns: { type: Number, default: 3 }
  },
  data() { return { pressed: null } },
  computed: {
    columnCount() { return Math.max(1, Math.min(4, Math.floor(this.columns) || 3)) },
    rows() {
      const rows = []
      for (let i = 0; i < this.options.length; i += this.columnCount) {
        rows.push(this.options.slice(i, i + this.columnCount))
      }
      return rows
    },
    cellStyle() { return { width: (100 / this.columnCount) + '%' } },
    scrollStyle() { return { height: Math.min(54, this.rows.length * 18) + 'vh' } }
  },
  methods: {
    pressIn(value) { this.pressed = value },
    pressOut() { this.pressed = null },
    isPicked(item) { return String(item.value) === String(this.value) },
    optionStyle(item) {
      return this.pressed === item.value ? { top: '0.8vh', bottom: '0.8vh', left: '0.8vh', right: '0.8vh' } : {}
    },
    onPick(item) { this.$emit('select', item.value) },
    onCancel() { this.$emit('close') }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";
@import "settings-theme.less";

.option-backdrop {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  bottom: 0;
}

.option-panel {
  box-sizing: border-box;
  width: 84vw;
  padding: 4vh;
  background-color: @settings-neutral;
  border-radius: @settings-card-radius;
}

.option-head {
  flex-direction: row;
  align-items: center;
  margin: 0 1vh 3vh 2vh;
}

.option-title {
  flex: 1;
  font-size: 9vh;
  color: @settings-on-neutral;
  font-weight: bold;
}

.option-close {
  padding: 2vh 4vh;
  border-radius: 6vh;
  background-color: @surface-2;
}

.option-close:active {
  opacity: 0.6;
}
.option-close-label {
  font-size: 5.5vh;
  color: @text-dim;
}
.option-row {
  flex-direction: row;
}

.option-cell {
  box-sizing: border-box;
  height: 18vh;
  padding: 1vh;
}

.opt {
  flex: 1;
  position: relative;
  align-items: center;
  justify-content: center;
  padding: 0 2vh;
}

.opt:active {
  opacity: 0.6;
}

.option-label {
  position: relative;
  color: @text;
  font-size: 5.6vh;
  text-align: center;
  lines: 2;
  text-overflow: ellipsis;
}

.option-picked-label {
  color: @accent;
  font-weight: bold;
}
.option-fill {
  border-radius: 6vh;
  background-color: @surface-2;
}
.option-picked-fill {
  border-radius: 6vh;
  background-color: @accent-deep;
}
</style>

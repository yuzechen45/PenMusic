<template>
  <div class="mask">
    <div class="kb">
      <div class="kb-head">
        <text class="t-strong t-ellipsis">{{ title }}</text>
        <div class="filler"></div>
        <div class="pill pill-ghost kb-close" @click="onCancel">
          <text class="pill-text">取消</text>
        </div>
      </div>

      <div class="kb-display">
        <text class="kb-display-text" :class="text ? '' : 'kb-placeholder'">{{ shownText }}</text>
      </div>

      <div v-for="(row, ri) in rows" :key="ri" class="kb-row">
        <div v-for="key in rowKeys(row)" :key="key.k" class="key" @click="onKey(key)">
          <text class="key-text">{{ key.label }}</text>
        </div>
      </div>

      <div class="kb-row">
        <div class="key act" @click="onToggleLayout">
          <text class="key-text">{{ layout === 'text' ? '数字' : '字母' }}</text>
        </div>
        <div v-if="layout === 'text'" class="key act" @click="onToggleCase">
          <text class="key-text">{{ upper ? '小写' : '大写' }}</text>
        </div>
        <div class="key key-flex" @click="onSpace">
          <text class="key-text">空格</text>
        </div>
        <div class="key act" @click="onBackspace">
          <text class="key-text">退格</text>
        </div>
        <div class="key act" @click="onClear">
          <text class="key-text">清空</text>
        </div>
        <div class="key key-ok" @click="onConfirm">
          <text class="key-text-ink">确定</text>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
/**
 * 内置键盘（页内浮层）。
 *
 * 只在固件没有系统输入法（`global` 模块缺失）时使用。
 * 做成浮层而不是独立页面 —— 系统输入法的闪退正是因为走了页面跳转那套流程。
 */
const LETTER_ROWS = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm']
]

const DIGIT_ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['-', '_', '.', ',', ':', ';', '/', '@', '#', ' ']
]

export default {
  name: 'BuiltinKeyboard',
  props: {
    title: { type: String, default: '输入' },
    value: { type: String, default: '' },
    placeholder: { type: String, default: '' },
    maxLength: { type: Number, default: 64 }
  },
  data() {
    return {
      text: this.value || '',
      upper: false,
      layout: 'text'
    }
  },
  computed: {
    rows() {
      return this.layout === 'text' ? LETTER_ROWS : DIGIT_ROWS
    },
    shownText() {
      if (this.text) return this.text
      return this.placeholder || '请输入内容'
    }
  },
  methods: {
    rowKeys(row) {
      const out = []
      const chars = row || []
      for (let i = 0; i < chars.length; i++) {
        const char = chars[i]
        out.push({
          k: char,
          value: char,
          label: char === ' '
            ? '空格'
            : (this.upper && this.layout === 'text' ? char.toUpperCase() : char)
        })
      }
      return out
    },
    push(char) {
      if (this.text.length >= (Number(this.maxLength) || 64)) return
      const value = this.upper && this.layout === 'text' && /^[a-z]$/.test(char)
        ? char.toUpperCase()
        : char
      this.text = this.text + value
    },
    onKey(key) { this.push(key.value) },
    onSpace() { this.push(' ') },
    onBackspace() {
      if (!this.text) return
      this.text = this.text.slice(0, this.text.length - 1)
    },
    onClear() { this.text = '' },
    onToggleLayout() { this.layout = this.layout === 'text' ? 'num' : 'text' },
    onToggleCase() { this.upper = !this.upper },
    onCancel() { this.$emit('cancel') },
    onConfirm() { this.$emit('confirm', this.text.replace(/\n/g, '')) }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";

.kb {
  box-sizing: border-box;
  width: 94vw;
  padding: 3vh 4vh;
  display: flex;
  flex-direction: column;
  background-color: @surface;
  border-width: 1px;
  border-style: solid;
  border-color: @line-strong;
  border-radius: 8vh;
  box-shadow: @shadow;
}

.kb-head {
  display: flex;
  flex-direction: row;
  align-items: center;
  margin-bottom: 1.4vh;
}

.kb-close {
  height: 10vh;
  padding: 0 2.4vh;
}

.kb-display {
  box-sizing: border-box;
  height: 12vh;
  padding: 0 2.4vh;
  margin-bottom: 1.4vh;
  display: flex;
  flex-direction: row;
  align-items: center;
  background-color: @bg;
  border-width: 1px;
  border-style: solid;
  border-color: @line;
  border-radius: 3vh;
}

.kb-placeholder {
  color: @text-mute;
}

.kb-display-text {
  color: @text;
  font-size: @fs-md;
  lines: 1;
  text-overflow: ellipsis;
}

.kb-row {
  display: flex;
  flex-direction: row;
  align-items: center;

  margin-bottom: 1vh;
}

.key {
  margin: 0 0.5vh;
  flex: 1;
  box-sizing: border-box;
  height: 11vh;
  border-radius: 3vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: @surface-2;
  border-width: 1px;
  border-style: solid;
  border-color: @line;
}

.key:active {
  opacity: 0.6;
  background-color: @surface-3;
}

.key-flex {
  flex: 2.6;
}

.act {
  flex: 0.9;
}

.key-ok {
  flex: 1.2;
  background-color: @accent;
  border-color: @accent;
}

.key-ok:active {
  background-color: @accent-dim;
}

.key-text {
  font-size: @fs-sm;
  color: @text;
}

.key-text-ink {
  font-size: @fs-sm;
  color: @text-ink;
  font-weight: bold;
}
</style>

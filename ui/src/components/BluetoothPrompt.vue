<template>
  <div v-if="visible" class="mask">
    <div class="btcard">
      <div class="bt-device-row">
        <div class="bt-icon-box"><image class="bt-device-icon" :src="bluetoothIcon"></image></div>
        <div class="bt-copy">
          <text class="btkind">蓝牙音频输出</text>
          <text class="btname">{{ deviceName }}</text>
        </div>
      </div>
      <text class="btask">切换到这台设备播放？</text>
      <div class="btrow">
        <div class="bt-keep" @click="onNo"><text class="bt-keep-text">继续用扬声器</text></div>
        <div class="bt-switch" @click="onYes"><text class="bt-switch-text">切换到蓝牙</text></div>
      </div>
    </div>
  </div>
</template>

<script>
/**
 * 「是否切换到蓝牙播放」确认框。
 *
 * 只在设置里打开了「蓝牙手动切换」时才会出现 —— 那时候
 * `services/bluetooth.js` 已经先把输出钉在扬声器上，等这里给答案：
 *   是 → 切到该设备的 `bluealsa` PCM；
 *   否 → 继续留在扬声器，并且**这台设备不再追问**（换设备/重连会重新问）。
 *
 * 为什么做成组件、并且每个主要页面都挂一个：
 * 播放器是单例、页面之间会切换，而**蓝牙设备什么时候连上是不可控的** ——
 * 用户可能正在首页翻列表、也可能在播放页看歌词。状态存在服务里（模块级），
 * 这个组件只负责把「待确认」这件事画出来，所以挂几份都不会打架：
 * 谁被看见谁响应，答完 `change` 广播会让所有实例一起收起。
 */
import bluetooth from '../services/bluetooth.js'

export default {
  name: 'BluetoothPrompt',
  data() {
    return {
      bluetoothIcon: require('../assets/glyph-bluetooth.png?base64'),
      visible: false,
      device: null
    }
  },
  computed: {
    deviceName() {
      const dev = this.device || {}
      return dev.name || dev.mac || '未知设备'
    }
  },
  mounted() {
    const self = this
    this._offPrompt = bluetooth.on('prompt', function (dev) {
      self.device = dev || null
      self.visible = true
    })
    this._offChange = bluetooth.on('change', function (snap) {
      /* 别处答过了（或设备断了）：立刻收起 */
      if (!snap || !snap.prompt) {
        self.visible = false
        if (!snap || !snap.prompt) self.device = null
      }
    })
    /* 组件是在「已经弹出提示之后」才挂载的情况（换页时）也要显示出来 */
    const snap = bluetooth.snapshot()
    if (snap && snap.prompt) {
      this.device = snap.prompt
      this.visible = true
    }
  },
  beforeDestroy() {
    if (this._offPrompt) this._offPrompt()
    if (this._offChange) this._offChange()
    this._offPrompt = null
    this._offChange = null
  },
  methods: {
    async onYes() {
      this.visible = false
      await bluetooth.answer(true)
    },
    async onNo() {
      this.visible = false
      await bluetooth.answer(false)
    }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";
@import "settings-theme.less";

.btcard {
  box-sizing: border-box;
  width: 78vw;
  padding: 6vh;
  background-color: @settings-neutral;
  border-radius: @settings-card-radius;
}
.bt-device-row {
  flex-direction: row;
  align-items: center;
}
.bt-icon-box {
  width: 19vh;
  height: 19vh;
  border-radius: 6vh;
  align-items: center;
  justify-content: center;
  background-color: @accent-deep;
}
.bt-device-icon {
  width: 12vh;
  height: 12vh;
}
.bt-copy {
  flex: 1;
  margin-left: 4vh;
}
.btkind {
  font-size: 5vh;
  color: @settings-on-secondary;
}
.btname {
  font-size: 8vh;
  color: @text;
  font-weight: bold;
  lines: 1;
  text-overflow: ellipsis;
}
.btask {
  margin: 4vh 0 6vh 0;
  font-size: 6.6vh;
  color: @settings-on-neutral;
}
.btrow {
  flex-direction: row;
}
.bt-action() {
  flex: 1;
  height: 16vh;
  align-items: center;
  justify-content: center;
  border-radius: 6vh;
}
.bt-keep {
  .bt-action();
  background-color: @surface-3;
  margin-right: 2vh;
}
.bt-switch {
  .bt-action();
  background-color: @accent;
}
.bt-keep:active {
  opacity: 0.6;
}
.bt-switch:active {
  opacity: 0.6;
}
.bt-keep-text {
  color: @text;
  font-size: 6vh;
}
.bt-switch-text {
  color: @text-ink;
  font-size: 6vh;
  font-weight: bold;
}
</style>

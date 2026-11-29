<template>
  <div class="about-page">
    <button-column>
      <icon-button doge :icon="backIcon" @click="goBack"></icon-button>
      <icon-button doge :icon="settingsIcon" @click="goSettings"></icon-button>
    </button-column>
    <scroller class="about-scroll" scroll-direction="vertical" :show-scrollbar="true" over-scroll="50px" over-fling="50px">
      <text class="about-heading">版本与关于</text>
      <div class="about-identity">
        <image class="about-logo" :src="icon"></image>
        <div class="about-identity-copy">
          <text class="about-name">{{ appName }}</text>
          <text class="about-version">{{ versionText }}</text>
        </div>
      </div>
      <text class="about-description">词典笔音乐播放器，支持本地曲库、同步歌词和 MusicFree 在线音源。</text>
      <div class="about-details">
        <div v-for="row in appRows" :key="row.label" class="about-row">
          <text class="about-label">{{ row.label }}</text>
          <text class="about-value">{{ row.value }}</text>
        </div>
      </div>
      <text class="about-group-title">设备与运行环境</text>
      <div class="about-details">
        <div v-for="row in deviceRows" :key="row.label" class="about-row">
          <text class="about-label">{{ row.label }}</text>
          <text class="about-value">{{ row.value }}</text>
        </div>
      </div>
      <text class="about-group-title">开源许可与致谢</text>
      <div class="about-notes">
        <text class="about-note">项目使用 MIT 许可。自带原生模块 jsapi/ 源码沿用模板的 GPLv3 文件头，该部分按 GPLv3 处理。</text>
        <text class="about-credit">蓝牙音频实现参考 PulseBox，界面组件参考 doge-calculator。图标来自项目 icon/ 目录。</text>
      </div>
    </scroller>
    <bluetooth-prompt></bluetooth-prompt>
  </div>
</template>

<script>
import ButtonColumn from '../../components/ButtonColumn.vue'
import IconButton from '../../components/IconButton.vue'
import BluetoothPrompt from '../../components/BluetoothPrompt.vue'
import { appName, version, appid } from '../../../package.json'

const SITE_URL = 'studio.furina1314.top'

export default {
  name: 'about',
  components: { ButtonColumn, IconButton, BluetoothPrompt },
  data() {
    return {
      icon: require('../../assets/app_icon.png?base64'),
      backIcon: require('../../assets/back.png?base64'),
      settingsIcon: require('../../assets/settings_active.png?base64'),
      env: {},
      workspace: '',
      dataDir: ''
    }
  },
  computed: {
    appName() { return this.env.appName || appName },
    versionText() { return 'v' + (this.env.appVersion || version) },
    appRows() {
      return [
        { label: '官方网站', value: SITE_URL },
        { label: '应用 ID', value: this.env.appId || this.$appid || appid }
      ]
    },
    deviceRows() {
      const env = this.env
      const width = Number(env.screenWidth || env.deviceWidth)
      const height = Number(env.screenHeight || env.deviceHeight)
      return [
        { label: '设备型号', value: env.deviceModel || '未知' },
        { label: '运行平台', value: env.platform || '未知' },
        { label: '屏幕分辨率', value: width > 0 && height > 0 ? width + ' × ' + height : '未知' },
        { label: '框架版本', value: env.frameworkVersion || '未知' },
        { label: 'Vue 版本', value: env.vueVersion || '未知' },
        { label: '技术栈', value: 'Vue 2 · Falcon UI · C++ JSAPI' },
        { label: '数据目录', value: this.dataDir || '未知' },
        { label: '工作目录', value: this.workspace || '未知' }
      ]
    }
  },
  mounted() {
    this.env = typeof $falcon !== 'undefined' && $falcon.env || {}
    this.workspace = this.$workspace || ''
    this.dataDir = this.$dataDir || ''
  },
  methods: {
    goBack() {
      if (this.$page && this.$page.finish) this.$page.finish()
      else $falcon.navTo('index', {})
    },
    goSettings() { $falcon.navTo('settings', {}) }
  }
}
</script>

<style lang="less" scoped>
@import "settings-theme.less";

.about-page {
  width: 100vw;
  height: 100vh;
  display: flex;
  flex-direction: row;
  background-color: @settings-surface;
}

.about-scroll {
  flex: 1;
  padding: 0 6vh 8vh 0;
  background-color: @settings-surface;
}

.about-heading {
  margin: 10vh 0 8vh 0;
  font-size: @settings-heading;
  color: @settings-outline;
}

.about-identity {
  flex-direction: row;
  align-items: center;
  padding: 6vh 8vh;
  border-radius: @settings-card-radius;
  background-color: @settings-neutral;
}

.about-logo {
  width: 29vh;
  height: 29vh;
  border-radius: 7vh;
}

.about-identity-copy {
  flex: 1;
  margin-left: 7vh;
}

.about-name {
  color: @settings-on-neutral;
  font-size: 13vh;
  font-weight: bold;
  lines: 1;
  text-overflow: ellipsis;
}

.about-version {
  margin-top: 1vh;
  color: @settings-primary;
  font-size: 7vh;
}

.about-description {
  margin: 5vh 2vh;
  color: @settings-on-secondary;
  font-size: 6vh;
}

.about-group-title {
  margin: 8vh 2vh 3vh 2vh;
  color: @settings-outline;
  font-size: 8vh;
}

.about-details {
  padding: 3vh 8vh;
  background-color: @settings-neutral;
  border-radius: @settings-card-radius;
}

.about-row {
  flex-direction: row;
  align-items: center;
  padding: 3.5vh 0;
}

.about-label {
  width: 38vh;
  color: @settings-on-secondary;
  font-size: 6vh;
}

.about-value {
  flex: 1;
  color: @settings-on-neutral;
  text-align: right;
  font-size: 6vh;
}

.about-notes {
  padding: 6vh 8vh;
  border-radius: @settings-card-radius;
  background-color: @settings-neutral;
}

.about-note {
  font-size: 6vh;
  line-height: 8vh;
  color: @settings-on-neutral;
}

.about-credit {
  margin-top: 4vh;
  font-size: 6vh;
  line-height: 8vh;
  color: @settings-on-secondary;
}
</style>

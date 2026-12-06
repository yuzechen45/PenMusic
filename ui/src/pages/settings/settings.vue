<template>
  <div class="settings-page">
    <button-column>
      <icon-button doge :icon="backIcon" @click="onBack"></icon-button>
      <div
        class="settings-cover-button"
        @touchstart="coverPressed = true"
        @touchend="coverPressed = false"
        @touchcancel="coverPressed = false"
        @click="openPlayer"
      >
        <div class="press-bg settings-cover-fill" :style="coverPressStyle"></div>
        <cover-art :src="coverSrc" :spin="coverSpin" variant="card"></cover-art>
      </div>
    </button-column>

    <scroller
      :key="view"
      class="settings-scroll"
      scroll-direction="vertical"
      :show-scrollbar="view !== 'main'"
      over-scroll="50px"
      over-fling="50px"
    >
      <div v-if="view === 'main'" class="settings-grid">
        <div v-for="(row, i) in tileRows" :key="i" class="settings-grid-row" :class="i ? 'settings-grid-row-gap' : ''">
          <index-button
            :text="row[0].label"
            :subtitle="row[0].subtitle"
            :icon="row[0].icon"
            @click="openView(row[0].key)"
          ></index-button>
          <div class="settings-grid-gap"></div>
          <index-button
            v-if="row[1]"
            :text="row[1].label"
            :subtitle="row[1].subtitle"
            :icon="row[1].icon"
            @click="openView(row[1].key)"
          ></index-button>
          <div v-else class="settings-grid-blank"></div>
        </div>
        <text v-if="needsSave" class="settings-home-note">有改动未保存</text>
      </div>

      <div v-else class="settings-section">
        <div class="settings-section-head">
          <text class="settings-section-title">{{ crumb }}</text>
          <text class="settings-section-state">{{ headHint }}</text>
        </div>

        <div v-if="view === 'bluetooth'">
          <setting-card item="蓝牙断开自动暂停" :desc="pauseOnLostHint" action :arrow="false" @click="togglePauseOnLost">
            <toggle :checked="draft.pauseOnBluetoothLost"></toggle>
          </setting-card>
          <setting-card item="蓝牙手动切换" :desc="manualBluetoothHint" action :arrow="false" @click="toggleManualBluetooth">
            <toggle :checked="draft.manualBluetooth"></toggle>
          </setting-card>
          <setting-card item="当前蓝牙输出" :desc="bluetoothOutput" :value="bluetoothStatus"></setting-card>
          <setting-card item="蓝牙配置文件" :desc="btProfileHint" :value="btProfileLabel" action @click="cycleBtProfile"></setting-card>
        </div>

        <div v-if="view === 'musicfree'">
          <setting-card item="MusicFree 音源" :desc="musicfreeHint" action :arrow="false" @click="toggleMusicfree">
            <toggle :checked="draft.musicfree"></toggle>
          </setting-card>
          <setting-card v-if="draft.musicfree" item="音源商店" desc="查看、安装与管理音源插件" :value="storeSummary" action @click="openStore"></setting-card>
          <setting-card v-if="draft.musicfree" item="我的歌单" desc="导入分享链接，查看曲目与批量下载" action @click="openSheets"></setting-card>
        </div>

        <div v-if="view === 'store'">
          <setting-card item="商店地址" desc="默认使用 PenMusic 音源商店，也可改为自己的服务" :value="storeUrlLabel" action :disabled="storeBusy" @click="editStoreUrl"></setting-card>
          <setting-card item="刷新清单" :desc="storeName" :value="storeCountLabel" action :disabled="storeBusy" @click="refreshStore"></setting-card>
          <text v-if="storeStage" class="settings-section-note">{{ storeStage }}</text>
          <text class="settings-group-heading">可用音源</text>
          <setting-card
            v-for="(row, i) in storeItems"
            :key="'store-' + i"
            :item="row.name"
            :desc="row.description || row.author"
            :value="storeRowValue(row)"
            action
            :disabled="storeBusy"
            @click="installStoreRow(row)"
          ></setting-card>
          <setting-card v-if="storeItems.length === 0" :item="storeEmptyTitle" :desc="storeEmptyText" :danger="!!storeError"></setting-card>
          <text class="settings-group-heading">已安装</text>
          <setting-card
            v-for="p in installedList"
            :key="p.platform"
            :item="p.platform"
            :desc="p.version"
            :value="storeUninstallPending === p.platform ? '确认卸载' : '卸载'"
            action
            :arrow="false"
            :danger="storeUninstallPending === p.platform"
            :disabled="storeBusy"
            @click="askUninstall(p)"
          ></setting-card>
          <text v-if="installedList.length === 0" class="settings-section-note">尚未安装音源插件。</text>
          <text class="settings-section-note">插件会在应用内运行，请只安装可信来源。注册、登录后可在商店网页上传插件。</text>
        </div>

        <div v-if="view === 'ui'">
          <text class="settings-group-heading">歌词</text>
          <setting-card item="歌词显示翻译" desc="有译文时同时显示原文和翻译" action :arrow="false" @click="toggleTranslation">
            <toggle :checked="draft.showTranslation"></toggle>
          </setting-card>
          <setting-card item="启用新版逐字歌词" desc="唱到的字依次亮起、轻轻上浮" action :arrow="false" @click="toggleWordLift">
            <toggle :checked="draft.wordLiftEnabled"></toggle>
          </setting-card>
          <setting-card item="启用卡拉ok歌词" :desc="karaokeHint" action :disabled="draft.wordLiftEnabled" :arrow="false" @click="toggleKaraoke">
            <toggle :checked="draft.karaokeEnabled"></toggle>
          </setting-card>
          <setting-card item="歌词字体大小" :value="lyricLabel" action @click="openSheet('lyric')"></setting-card>
          <setting-card item="翻译字体大小" :value="transLabel" action @click="openSheet('trans')"></setting-card>
          <text class="settings-group-heading">悬浮播放栏</text>
          <setting-card item="取消悬浮栏高亮" desc="开启后播放时不再显示青绿色边框" action :arrow="false" @click="toggleBarGlowOff">
            <toggle :checked="draft.barGlowOff"></toggle>
          </setting-card>
        </div>

        <div v-if="view === 'prefs'">
          <text class="settings-group-heading">本地曲库</text>
          <setting-card item="排序方式" :value="sortLabel" action @click="openSheet('sort')"></setting-card>
          <setting-card item="扫描目录" :value="dirLabel" action @click="openSheet('dir')"></setting-card>
          <setting-card item="单次加载数目" desc="只影响列表展示，不影响播放队列" :value="pageLabel" action @click="openSheet('page')"></setting-card>
          <setting-card item="排除 .amr 文件" desc="避免把词典笔安装包扫描为音频" action :arrow="false" @click="toggleExcludeAmr">
            <toggle :checked="draft.excludeAmr"></toggle>
          </setting-card>
          <setting-card item="重新扫描曲库" :value="scanning ? '扫描中…' : ''" action :disabled="scanning" @click="onRescan"></setting-card>
          <text class="settings-group-heading">界面与保存</text>
          <setting-card item="播放时封面旋转" desc="播放时左下角封面转成唱片；点封面打开播放页" action :arrow="false" @click="toggleCoverRotate">
            <toggle :checked="draft.coverRotate"></toggle>
          </setting-card>
          <setting-card item="设置自动保存" :desc="autoSaveHint" action :arrow="false" @click="toggleAutoSave">
            <toggle :checked="draft.autoSave"></toggle>
          </setting-card>
          <setting-card item="设置存储位置" :desc="savePlace" :danger="saveBackend === 'memory'"></setting-card>
        </div>

        <div v-if="view === 'labs'">
          <setting-card item="实验室功能" desc="按需开启视频实验项，可能受机型和固件限制" action :arrow="false" @click="toggleLabs">
            <toggle :checked="draft.labs"></toggle>
          </setting-card>
          <setting-card v-if="draft.labs" item="视频模式" desc="首页只列视频；与 MusicFree 音源模式互斥" action :arrow="false" @click="toggleVideoMode">
            <toggle :checked="draft.videoMode"></toggle>
          </setting-card>
          <setting-card v-if="draft.labs" item="原生视频内核" :desc="nativeVideoHint" action :arrow="false" @click="toggleNativeVideo">
            <toggle :checked="draft.nativeVideo"></toggle>
          </setting-card>
          <setting-card v-if="draft.labs" item="视频显示方式" :desc="videoSinkHint" :value="videoSinkLabel" action @click="cycleVideoSink"></setting-card>
        </div>

        <div v-if="view === 'about'">
          <setting-card item="版本与关于" desc="PenMusic · 离线优先的词典笔音乐播放器" :value="appVersion || '当前版本'" action @click="openAbout"></setting-card>
          <setting-card item="开源与鸣谢" action @click="openView('credits')"></setting-card>
          <setting-card item="设备诊断" desc="查看屏幕、原生模块与音频输出" action @click="openDiag"></setting-card>
        </div>

        <div v-if="view === 'credits'">
          <setting-card v-for="project in credits" :key="project.url" :item="project.name" :desc="project.url"></setting-card>
        </div>
      </div>

      <div v-if="needsSave" class="settings-save-button" @click="onSaveClick()">
        <text class="settings-save-text">保存设置</text>
      </div>
    </scroller>

    <div v-if="toast" class="settings-toast">
      <text class="settings-toast-text">{{ toast }}</text>
    </div>

    <option-sheet
      v-if="sheet === 'sort'"
      title="排序方式"
      :columns="3"
      :options="sortOptions"
      :value="draft.sortMode"
      @select="onSortPicked"
      @close="closeSheet"
    ></option-sheet>

    <option-sheet
      v-if="sheet === 'page'"
      title="单次加载数目"
      :columns="3"
      :options="pageOptions"
      :value="draft.pageSize"
      @select="onPagePicked"
      @close="closeSheet"
    ></option-sheet>

    <option-sheet
      v-if="sheet === 'dir'"
      title="扫描目录"
      :columns="2"
      :options="dirOptions"
      :value="draft.dirs[0]"
      @select="onDirPicked"
      @close="closeSheet"
    ></option-sheet>

    <option-sheet
      v-if="sheet === 'lyric'"
      title="歌词字体大小"
      :columns="3"
      :options="lyricScaleOptions"
      :value="draft.lyricScale"
      @select="onLyricScalePicked"
      @close="closeSheet"
    ></option-sheet>

    <option-sheet
      v-if="sheet === 'trans'"
      title="翻译字体大小"
      :columns="3"
      :options="lyricScaleOptions"
      :value="draft.lyricTransScale"
      @select="onTransScalePicked"
      @close="closeSheet"
    ></option-sheet>

    <!-- 「是否切换到蓝牙播放」确认框：手动模式下检测到蓝牙设备时出现 -->
    <bluetooth-prompt></bluetooth-prompt>

    <builtin-keyboard
      v-if="builtinKeyboard"
      :title="builtinKeyboard.title"
      :value="builtinKeyboard.value"
      :placeholder="builtinKeyboard.placeholder"
      :max-length="200"
      @confirm="onBuiltinConfirm"
      @cancel="onBuiltinCancel"
    ></builtin-keyboard>
  </div>
</template>


<script>
import { version } from '../../../package.json'
import ButtonColumn from '../../components/ButtonColumn.vue'
import IconButton from '../../components/IconButton.vue'
import IndexButton from '../../components/IndexButton.vue'
import SettingCard from '../../components/SettingCard.vue'
import Toggle from '../../components/Toggle.vue'
import CoverArt from '../../components/CoverArt.vue'
import OptionSheet from '../../components/OptionSheet.vue'
import BuiltinKeyboard from '../../components/BuiltinKeyboard.vue'
import BluetoothPrompt from '../../components/BluetoothPrompt.vue'
import bluetooth from '../../services/bluetooth.js'
import {
  loadSettings, saveSettings, sortModeLabel, SORT_MODES, CANDIDATE_DIRS,
  scanLibrary, loadDurationCache, loadTagCache,
  PAGE_SIZE_OPTIONS, pageSizeLabel, normalizePageSize,
  LYRIC_SCALE_OPTIONS, lyricScaleLabel, normalizeLyricScale
} from '../../services/library.js'
import { getPlatform } from '../../services/platform.js'
import { storeBackend, storeDir } from '../../services/store.js'
import player from '../../services/player.js'
import { openKeyboard } from '../../services/keyboard.js'
import {
  fetchManifest, installEntry, uninstallPlatform, installedMap,
  formatSize, normalizeStoreUrl
} from '../../services/pluginStore.js'

const VIDEO_SINK_NAMES = ['自动', '贴进界面', 'KMS 平面', '独立窗口', '固件视频组件']
const OPEN_SOURCE_CREDITS = [
  { name: 'NetEaseMusic', url: 'https://github.com/jwbb903/NetEaseMusic' },
  { name: 'miniapp-template', url: 'https://github.com/penosext/miniapp-template' },
  { name: '本项目地址', url: 'https://github.com/yuzechen45/PenMusic' }
]

const ICONS = {
  back: require('../../assets/back.png'),
  /* 磁贴图标：自己画的六个白色字形（由 .tools_tmp/gen-glyphs.js 生成） */
  glyphBt: require('../../assets/glyph-bluetooth.png'),
  glyphMusic: require('../../assets/glyph-music.png'),
  glyphUi: require('../../assets/glyph-sliders.png'),
  glyphPrefs: require('../../assets/glyph-heart.png'),
  glyphLabs: require('../../assets/glyph-flask.png'),
  glyphAbout: require('../../assets/glyph-info.png')
}

/*
 * 蓝牙配置文件的三个取值（顺序就是循环切换的顺序）。
 * 与 library.js 的 BT_PROFILES 是同一张表 —— 页面这边自带一份，
 * 是因为测试沙箱会剥掉 import（见文件头）；两处一旦不一致，
 * tools/check-* 与 test-karaoke-settings.js 会当场报红。
 */
const BT_PROFILES = ['auto', 'a2dp', 'hfp']
const BT_PROFILE_NAMES = ['自动', 'A2DP 高音质', 'HFP 低延迟']

/** 把落盘值收敛到三个合法取值（老配置 / 脏数据都归「自动」） */
function normalizeBtProfile(value) {
  const s = String(value == null ? '' : value)
  return (s === 'a2dp' || s === 'hfp') ? s : 'auto'
}

export default {
  name: 'settings',
  components: { ButtonColumn, IconButton, IndexButton, SettingCard, Toggle, CoverArt, OptionSheet, BuiltinKeyboard, BluetoothPrompt },
  data() {
    return {
      backIcon: ICONS.back,
      /** 已落盘的设置（字面量必须与 library.js 的 DEFAULT_SETTINGS 一致） */
      saved: { sortMode: 'name_asc', dirs: [], showTranslation: true, karaokeEnabled: false, wordLiftEnabled: false, lyricScale: 1, lyricTransScale: 1, autoSave: true, pauseOnBluetoothLost: true, manualBluetooth: false, excludeAmr: true, pageSize: 15, labs: false, videoMode: false, nativeVideo: true, videoSink: 0, musicfree: false, coverRotate: false, barGlowOff: false, btProfile: 'auto', pluginStoreUrl: 'https://musicfree.furina1314.top' },
      /** 编辑中的草稿（自动保存关闭时才有差别） */
      draft: { sortMode: 'name_asc', dirs: [], showTranslation: true, karaokeEnabled: false, wordLiftEnabled: false, lyricScale: 1, lyricTransScale: 1, autoSave: true, pauseOnBluetoothLost: true, manualBluetooth: false, excludeAmr: true, pageSize: 15, labs: false, videoMode: false, nativeVideo: true, videoSink: 0, musicfree: false, coverRotate: false, barGlowOff: false, btProfile: 'auto', pluginStoreUrl: 'https://musicfree.furina1314.top' },
      /** 蓝牙输出的实时状态（services/bluetooth.js 广播过来，只用于文案） */
      bt: { ok: false, connected: false, name: '', mac: '', mode: 'auto', applied: '', reason: '', note: '' },
      appVersion: '',
      /** 最近一次实际生效的存储后端（storage / file / memory），见 savePlace */
      saveBackend: '',
      /** 兜底文件所在目录（成功写入后才有值） */
      saveDir: '',
      scanning: false,
      /** 当前视图：'main' 是磁贴主页，其余是六块二级页 */
      view: 'main',
      coverPressed: false,
      /** 左轨封面：跟着播放器状态走 */
      coverSrc: '',
      coverSpin: false,
      /** 音源商店：地址、清单、进度（都是本页自己的状态，不落盘） */
      storeUrl: '',
      storeName: '',
      storeItems: [],
      storeBusy: false,
      storeError: '',
      storeStage: '',
      storeUninstallPending: '',
      installedList: [],
      sheet: '',
      toast: '',
      toastTimer: null,
      builtinKeyboard: null,
      builtinResolve: null
    }
  },
  computed: {
    credits() {
      return OPEN_SOURCE_CREDITS
    },
    tiles() {
      return [
        { key: 'bluetooth', label: '蓝牙', icon: ICONS.glyphBt, subtitle: this.bluetoothStatus },
        { key: 'musicfree', label: 'MusicFree', icon: ICONS.glyphMusic, subtitle: this.draft.musicfree ? '在线音源已开启' : '在线音源与插件' },
        { key: 'ui', label: '界面设置', icon: ICONS.glyphUi, subtitle: '歌词与悬浮栏' },
        { key: 'prefs', label: '偏好设置', icon: ICONS.glyphPrefs, subtitle: '曲库、封面与保存' },
        { key: 'labs', label: '实验室', icon: ICONS.glyphLabs, subtitle: this.draft.labs ? '视频实验项已开启' : '视频与显示实验项' },
        { key: 'about', label: '关于', icon: ICONS.glyphAbout, subtitle: this.appVersion || '版本与设备诊断' }
      ]
    },
    // Falcon 不支持 flex-wrap，显式分成两列。
    tileRows() {
      const all = this.tiles
      const rows = []
      for (let i = 0; i < all.length; i += 2) rows.push(all.slice(i, i + 2))
      return rows
    },
    needsSave() {
      return !this.draft.autoSave && this.dirty
    },
    coverPressStyle() {
      return this.coverPressed ? { top: '1.1vh', bottom: '1.1vh', left: '1.1vh', right: '1.1vh' } : {}
    },
    /* ---------------- 音源商店 ---------------- */
    /** 商店地址（只显示主机与端口，路径太长会挤） */
    storeUrlLabel() {
      if (!this.storeUrl) return '未设置'
      return this.storeUrl.replace(/^https?:\/\//, '')
    },
    /** 清单读得怎么样 */
    storeCountLabel() {
      if (this.storeBusy) return this.storeStage ? '处理中…' : '读取中…'
      if (this.storeError) return '读取失败'
      if (!this.storeUrl) return '未设置'
      return this.storeItems.length + ' 个'
    },
    /** MusicFree 那一行右侧的摘要 */
    storeSummary() {
      if (!this.storeUrl) return '未设置'
      if (this.storeBusy) return '读取中…'
      if (this.storeError) return '读取失败'
      return this.storeItems.length > 0 ? this.storeItems.length + ' 个插件' : '已填地址'
    },
    storeEmptyTitle() {
      if (!this.storeUrl) return '尚未设置商店地址'
      if (this.storeBusy) return '正在读取清单…'
      if (this.storeError) return '暂无可用音源'
      return '清单中没有插件'
    },
    storeEmptyText() {
      if (!this.storeUrl) return '填写地址后再刷新清单。'
      if (this.storeBusy) return ''
      return this.storeError || '可以点「刷新清单」重试。'
    },
    crumb() {
      const map = {
        bluetooth: '蓝牙',
        musicfree: 'MusicFree',
        ui: '界面设置',
        prefs: '偏好设置',
        labs: '实验室',
        about: '关于',
        credits: '开源与鸣谢',
        store: '音源商店'
      }
      return map[this.view] || '设置'
    },
    btProfileLabel() {
      const idx = BT_PROFILES.indexOf(normalizeBtProfile(this.draft.btProfile))
      return BT_PROFILE_NAMES[idx] || BT_PROFILE_NAMES[0]
    },
    btProfileHint() {
      const profile = normalizeBtProfile(this.draft.btProfile)
      if (profile === 'a2dp') return '优先高音质；设备拒绝时回退到扬声器。'
      if (profile === 'hfp') return '低延迟，需要设备支持免提协议。'
      return '优先 A2DP；连接失败时由引擎选择输出。'
    },
    bluetoothStatus() {
      const st = this.bt || {}
      if (!st.ok) return '探测不可用'
      if (!st.stack) return '蓝牙未就绪'
      return st.connected ? '设备已连接' : '未连接设备'
    },
    bluetoothOutput() {
      const st = this.bt || {}
      if (!st.ok) return '无法读取设备状态，输出仍由引擎决定。'
      if (!st.stack || !st.connected) return st.note || '未检测到已连接的蓝牙设备。'
      const name = st.name || st.mac || '蓝牙设备'
      const device = String(st.engineDevice || st.applied || '')
      if (/bluealsa|a2dp|bluetooth/i.test(device)) return '正在使用「' + name + '」'
      return '已识别「' + name + '」，未确认切到蓝牙输出。'
    },
    sortLabel() {
      return sortModeLabel(this.draft.sortMode)
    },
    dirLabel() {
      const dir = this.draft.dirs && this.draft.dirs[0]
      return dir ? shortDir(dir) : '未设置'
    },
    /** 单次加载数目：0 显示成「全部」 */
    pageLabel() {
      return pageSizeLabel(this.draft.pageSize)
    },
    dirty() {
      const a = this.saved
      const b = this.draft
      if (a.sortMode !== b.sortMode) return true
      if (a.showTranslation !== b.showTranslation) return true
      if ((a.karaokeEnabled === true) !== (b.karaokeEnabled === true)) return true
      if ((a.wordLiftEnabled === true) !== (b.wordLiftEnabled === true)) return true
      if (normalizeLyricScale(a.lyricScale) !== normalizeLyricScale(b.lyricScale)) return true
      if (normalizeLyricScale(a.lyricTransScale) !== normalizeLyricScale(b.lyricTransScale)) return true
      if (a.pauseOnBluetoothLost !== b.pauseOnBluetoothLost) return true
      if ((a.manualBluetooth === true) !== (b.manualBluetooth === true)) return true
      if (a.excludeAmr !== b.excludeAmr) return true
      if (normalizePageSize(a.pageSize) !== normalizePageSize(b.pageSize)) return true
      if ((a.labs === true) !== (b.labs === true)) return true
      if ((a.videoMode === true) !== (b.videoMode === true)) return true
      if ((a.nativeVideo === true) !== (b.nativeVideo === true)) return true
      if ((Math.round(Number(a.videoSink)) || 0) !== (Math.round(Number(b.videoSink)) || 0)) return true
      if (String(a.pluginStoreUrl || '') !== String(b.pluginStoreUrl || '')) return true
      if ((a.musicfree === true) !== (b.musicfree === true)) return true
      if ((a.coverRotate === true) !== (b.coverRotate === true)) return true
      if ((a.barGlowOff === true) !== (b.barGlowOff === true)) return true
      if (normalizeBtProfile(a.btProfile) !== normalizeBtProfile(b.btProfile)) return true
      if (String(a.dirs && a.dirs[0]) !== String(b.dirs && b.dirs[0])) return true
      return false
    },
    headHint() {
      if (this.draft.autoSave) return '改动即时保存'
      return this.dirty ? '有改动未保存' : '手动保存'
    },
    autoSaveHint() {
      return this.draft.autoSave ? '改动会即时保存。' : '改动暂存在本页，点底部「保存设置」才会写入。'
    },
    karaokeHint() {
      if (this.draft.wordLiftEnabled) return '当前使用新版。关闭新版后恢复此设置。'
      return this.draft.karaokeEnabled === true
        ? '逐字高亮；普通歌词按句时长估算每个字的进度。'
        : '关（默认）。开启后按播放进度逐字高亮。'
    },
    pauseOnLostHint() {
      return this.draft.pauseOnBluetoothLost ? '断开时停在本首当前位置。' : '断开时按播放结束处理，自动切到下一首。'
    },
    manualBluetoothHint() {
      return this.draft.manualBluetooth ? '检测到新设备时先询问，确认后才切换。' : '连接蓝牙后自动切换播放输出。'
    },
    nativeVideoHint() {
      return this.draft.nativeVideo ? '支持拖动进度和倍速，兼容性视固件而定。' : '使用系统播放器，可暂停、停止和调整大小。'
    },
    /**
     * 「视频画面」当前值（四选一，点一下换一个）。
     *
     * 为什么是循环而不是开关：三条「在界面里」的路失败方式完全不同，而内核
     * 不再自己猜降级（见 nativeVideo 的注释）。让用户在现场把四态各试一遍，
     * 报错就能精确到「第几项不行」，而不是一句「没画面」。
     */
    videoSinkLabel() {
      const n = Math.round(Number(this.draft.videoSink))
      return VIDEO_SINK_NAMES[n] || VIDEO_SINK_NAMES[0]
    },
    videoSinkHint() {
      const n = Math.round(Number(this.draft.videoSink)) || 0
      if (n === 1) return '贴入应用画面，需要宿主提供 Wayland 接口；失败时提示原因。'
      if (n === 2) return '使用硬件视频平面，需要 kmssink。'
      if (n === 3) return '另开系统窗口，适合排查解码问题。'
      if (n === 4) return '在页内使用固件的视频组件播放本地文件。'
      return '使用宿主表面或 KMS 平面。原生起播失败时尝试固件视频组件。'
    },
    musicfreeHint() {
      return this.draft.musicfree ? '装入音源插件后可在线搜歌，不需要开启实验室。' : '当前使用本地曲库，开启后切换到在线音源。'
    },
    /**
     * 设置实际落在哪。
     * 这台固件的系统存储写不进去，真正的落盘靠兜底文件 ——
     * 把这件事直接显示出来，省得下次又要靠猜。
     */
    savePlace() {
      const b = this.saveBackend
      if (b === 'storage') return '系统存储'
      if (b === 'file') return '文件 · ' + (this.saveDir || '已写入')
      if (b === 'memory') return '仅内存 —— 重启会丢！'
      return '尚未写入'
    },
    sortOptions() {
      return SORT_MODES
    },
    dirOptions() {
      const dirs = []
      for (let i = 0; i < CANDIDATE_DIRS.length; i++) {
        dirs.push({ value: CANDIDATE_DIRS[i], label: shortDir(CANDIDATE_DIRS[i]) })
      }
      const current = this.draft.dirs && this.draft.dirs[0]
      if (current && CANDIDATE_DIRS.indexOf(current) < 0) {
        dirs.push({ value: current, label: shortDir(current) })
      }
      dirs.push({ value: '__custom__', label: '手动输入' })
      return dirs
    },
    pageOptions() {
      return PAGE_SIZE_OPTIONS
    },
    /** 字号倍率的可选项（歌词与翻译共用同一张表） */
    lyricScaleOptions() {
      return LYRIC_SCALE_OPTIONS
    },
    lyricLabel() {
      return lyricScaleLabel(this.draft.lyricScale)
    },
    transLabel() {
      return lyricScaleLabel(this.draft.lyricTransScale)
    }
  },
  async mounted() {
    await loadDurationCache()
    await loadTagCache()

    const settings = await loadSettings()
    this.saved = {
      sortMode: settings.sortMode || 'name_asc',
      dirs: (settings.dirs || []).slice(),
      showTranslation: settings.showTranslation !== false,
      karaokeEnabled: settings.karaokeEnabled === true,
      wordLiftEnabled: settings.wordLiftEnabled === true,
      lyricScale: normalizeLyricScale(settings.lyricScale),
      lyricTransScale: normalizeLyricScale(settings.lyricTransScale),
      autoSave: settings.autoSave !== false,
      pauseOnBluetoothLost: settings.pauseOnBluetoothLost !== false,
      manualBluetooth: settings.manualBluetooth === true,
      excludeAmr: settings.excludeAmr !== false,
      pageSize: normalizePageSize(settings.pageSize),
      labs: settings.labs === true,
      videoMode: settings.videoMode === true,
      nativeVideo: settings.nativeVideo === true,
      videoSink: Math.round(Number(settings.videoSink)) || 0,
      musicfree: settings.musicfree === true,
      coverRotate: settings.coverRotate === true,
      barGlowOff: settings.barGlowOff === true,
      btProfile: normalizeBtProfile(settings.btProfile),
      pluginStoreUrl: normalizeStoreUrl(settings.pluginStoreUrl)
    }
    this.draft = {
      sortMode: this.saved.sortMode,
      dirs: this.saved.dirs.slice(),
      showTranslation: this.saved.showTranslation,
      karaokeEnabled: this.saved.karaokeEnabled,
      wordLiftEnabled: this.saved.wordLiftEnabled,
      lyricScale: this.saved.lyricScale,
      lyricTransScale: this.saved.lyricTransScale,
      autoSave: this.saved.autoSave,
      pauseOnBluetoothLost: this.saved.pauseOnBluetoothLost,
      manualBluetooth: this.saved.manualBluetooth,
      excludeAmr: this.saved.excludeAmr,
      pageSize: this.saved.pageSize,
      labs: this.saved.labs,
      videoMode: this.saved.videoMode,
      nativeVideo: this.saved.nativeVideo,
      videoSink: this.saved.videoSink,
      musicfree: this.saved.musicfree,
      coverRotate: this.saved.coverRotate,
      barGlowOff: this.saved.barGlowOff,
      btProfile: this.saved.btProfile,
      pluginStoreUrl: this.saved.pluginStoreUrl
    }
    this.storeUrl = this.saved.pluginStoreUrl || ''
    this.saveBackend = storeBackend()
    this.saveDir = storeDir()

    const env = typeof $falcon !== 'undefined' && $falcon.env || {}
    this.appVersion = 'v' + (env.appVersion || version)

    /*
     * 蓝牙状态（只用于文案）：订阅跟着页面生命周期走 —— 页面退出必须退订，
     * 否则每进一次设置页就多挂一个回调，轮询时会被重复调用。
     */
    const self = this
    this._offBluetooth = bluetooth.on('change', function (snap) {
      if (snap) self.bt = snap
    })
    /* 左轨封面：状态变了就换封面；转不转由「播放时封面旋转」+ 是否在播放共同决定 */
    this.applyCover(player.getState())
    this._offPlayer = player.on('stateChanged', (state) => this.applyCover(state))
    this.bt = bluetooth.snapshot()
    bluetooth.refresh()
  },
  beforeDestroy() {
    if (this._offBluetooth) this._offBluetooth()
    this._offBluetooth = null
    if (this._offPlayer) this._offPlayer()
    this._offPlayer = null
    if (this.toastTimer) {
      clearTimeout(this.toastTimer)
      this.toastTimer = null
    }
  },
  methods: {
    onShow() {
      if (this.view === 'store') this.syncInstalledList()
    },
    onHide() {
      this.coverPressed = false
    },
    /** 左下角封面 → 播放页（没有歌也照样跳，播放页自己会提示） */
    openPlayer() {
      $falcon.navTo('player', {})
    },
    goHome() {
      try {
        if (this.$page && this.$page.finish) {
          this.$page.finish()
          return
        }
      } catch (err) { /* 兜底 */ }
      $falcon.navTo('index', {})
    },
    openDiag() {
      $falcon.navTo('page', { from: 'settings' })
    },
    openAbout() {
      $falcon.navTo('about', {})
    },
    /** 歌单页（导入 / 查看 / 批量下载） */
    openSheets() {
      $falcon.navTo('sheets', {})
    },
    openSheet(name) {
      this.sheet = name
    },
    closeSheet() {
      this.sheet = ''
    },

    /* ---------------- 各设置项 ---------------- */

    async onSortPicked(value) {
      this.sheet = ''
      this.draft.sortMode = value
      await this.afterChange('排序：' + sortModeLabel(value))
    },

    /**
     * 单次加载数目。
     * 只影响首页一次渲染多少首，**不影响播放列表**（播放列表始终是全部歌曲），
     * 所以改完不用重扫、也不用通知播放器 —— 首页 onShow 里重读即可。
     */
    async onPagePicked(value) {
      this.sheet = ''
      this.draft.pageSize = normalizePageSize(value)
      await this.afterChange('单次加载：' + pageSizeLabel(this.draft.pageSize))
    },

    /**
     * 歌词 / 翻译字号。
     *
     * 两行共用同一张倍率表，但存的是**两个独立的值**：译文通常比原文长，
     * 需要单独调小（或把原文调大而译文不动）。
     * 改完走 afterChange；播放页那边靠 `player.refreshSettings()` →
     * `settingsChanged` 立刻吃上新倍率，不用退出重进。
     */
    async onLyricScalePicked(value) {
      this.sheet = ''
      this.draft.lyricScale = normalizeLyricScale(value)
      await this.afterChange('歌词字号：' + lyricScaleLabel(this.draft.lyricScale))
    },

    async onTransScalePicked(value) {
      this.sheet = ''
      this.draft.lyricTransScale = normalizeLyricScale(value)
      await this.afterChange('翻译字号：' + lyricScaleLabel(this.draft.lyricTransScale))
    },

    async onDirPicked(value) {
      this.sheet = ''
      let dir = value
      if (value === '__custom__') {
        const text = await this.requestText({
          title: '输入目录路径',
          text: (this.draft.dirs && this.draft.dirs[0]) || '/userdisk/Music'
        })
        if (text === null || !text) return
        dir = text.replace(/\/+$/, '')
      }
      this.draft.dirs = [dir]
      await this.afterChange('目录：' + shortDir(dir))
      // 目录变了，无论自动保存与否都立刻重扫一次（否则看到的是旧列表）
      await this.rescan(false)
    },

    /**
     * 实验室开关。
     * 和其它开关一样走 afterChange（自动保存开着就立刻落盘）。
     * **关掉实验室时只关视频这一组**（视频模式 / 原生内核）—— 否则「实验室关着、
     * 某个实验模式却开着」这种状态在界面上根本看不到开关，用户会以为首页坏了。
     *
     * MusicFree 不在其中：它有自己的开关、自己的页面、自己的商店入口，
     * 关实验室不该让用户的在线音源一起消失（这条是被用户投诉过才改的）。
     */
    async toggleLabs() {
      this.draft.labs = !this.draft.labs
      if (!this.draft.labs) {
        if (this.draft.videoMode) this.draft.videoMode = false
        if (this.draft.nativeVideo) this.draft.nativeVideo = false
      }
      await this.afterChange(this.draft.labs ? '实验室：开' : '实验室：关')
    },

    /**
     * 视频模式。
     * 按需求：只在实验室打开时才在设置页出现；开启后首页只展示视频。
     * 与 MusicFree 模式互斥（首页只有一个列表位置），开它会关掉 MusicFree。
     */
    async toggleVideoMode() {
      this.draft.videoMode = !this.draft.videoMode
      if (this.draft.videoMode) this.draft.musicfree = false
      await this.afterChange(this.draft.videoMode ? '视频模式：开（首页只看视频）' : '视频模式：关')
    },

    /** 原生视频内核（只在实验室打开时可见） */
    async toggleNativeVideo() {
      this.draft.nativeVideo = !this.draft.nativeVideo
      await this.afterChange(this.draft.nativeVideo
        ? '原生视频内核：开（可能卡住，进视频页前想清楚）'
        : '原生视频内核：关（走系统播放器）')
    },

    /**
     * 换「视频画面」这一项：自动 → 贴进界面 → KMS 平面 → 独立窗口 → 自动。
     *
     * 这里只负责把设置写进去：真正决定画面落在哪的是宿主钩子、waylandsink /
     * kmssink 在不在 —— 视频页的状态行和探测页会显示实际用的是哪条（`@host` /
     * `@kms` / `@window`）。
     */
    async cycleVideoSink() {
      const cur = Math.round(Number(this.draft.videoSink)) || 0
      const next = (cur + 1) % VIDEO_SINK_NAMES.length
      this.draft.videoSink = next
      await this.afterChange('视频画面：' + VIDEO_SINK_NAMES[next])
    },

    /**
     * MusicFree 音源模式。
     * 开：首页进入 MusicFree 模式（装插件 / 搜在线歌曲 / 在线播放）。
     * 关：首页回到本地曲库，并把「正在播的在线曲目」停掉 ——
     *     否则现有播放器会把这条在线曲目持久化，下次启动本地模式里会冒出来。
     */
    async toggleMusicfree() {
      this.draft.musicfree = !this.draft.musicfree
      if (this.draft.musicfree) {
        /* 三种模式互斥：进 MusicFree 就退出视频模式 */
        this.draft.videoMode = false
        await this.afterChange('MusicFree 音源：开（回首页导入插件后即可搜歌）')
        return
      }

      await this.afterChange('MusicFree 音源：关')
      await this.stopOnline()
    },

    /** 关掉 MusicFree 模式时，把在线曲目停掉并清空播放列表（本地曲目一律不碰） */
    async stopOnline() {
      try {
        /* 动态引入：本地模式下不该为它加载整个插件运行时 */
        const mf = await import('../../services/musicfree.js')
        const stopped = await mf.deactivate()
        if (stopped) this.showToast('已停止在线播放，回到本地曲库')
      } catch (err) {
        console.log('[settings] 停在线播放失败:', err && err.message)
      }
    },

    async toggleKaraoke() {
      this.draft.karaokeEnabled = !this.draft.karaokeEnabled
      await this.afterChange(this.draft.karaokeEnabled ? '卡拉ok歌词：开启' : '卡拉ok歌词：关闭')
    },

    async toggleWordLift() {
      this.draft.wordLiftEnabled = !this.draft.wordLiftEnabled
      await this.afterChange(this.draft.wordLiftEnabled ? '新版逐字歌词已开启' : '新版逐字歌词已关闭')
    },

    async toggleTranslation() {
      this.draft.showTranslation = !this.draft.showTranslation
      await this.afterChange(this.draft.showTranslation ? '歌词翻译：显示' : '歌词翻译：隐藏')
    },

    /**
     * 蓝牙断开自动暂停。
     * 改完要立刻让播放器重新读设置（player.refreshSettings），
     * 否则要等下次启动应用才生效。
     */
    async togglePauseOnLost() {
      this.draft.pauseOnBluetoothLost = !this.draft.pauseOnBluetoothLost
      await this.afterChange(this.draft.pauseOnBluetoothLost ? '蓝牙断开自动暂停：开' : '蓝牙断开自动暂停：关')
    },

    /**
     * 蓝牙手动切换。
     *
     * 这个开关**必须立刻让蓝牙服务重新判定一轮**：`commit()` 里已经调了
     * `player.refreshSettings()`，而 player 会广播 `settingsChanged`，
     * `services/bluetooth.js` 收到就 refresh —— 所以这里只负责改值和落盘。
     */
    async toggleManualBluetooth() {
      this.draft.manualBluetooth = !this.draft.manualBluetooth
      await this.afterChange(this.draft.manualBluetooth
        ? '蓝牙手动切换：开（检测到设备会先问你）'
        : '蓝牙手动切换：关（恢复自动切换）')
    },

    /**
     * 排除 .amr。
     * .amr 在这台设备上既是音频格式、又是小程序安装包格式，
     * 关掉/打开都会立刻改变曲库内容，所以改完直接重扫一次。
     */
    async toggleExcludeAmr() {
      this.draft.excludeAmr = !this.draft.excludeAmr
      await this.afterChange(this.draft.excludeAmr ? '排除 .amr：开' : '排除 .amr：关')
      await this.rescan(false)
    },

    /**
     * 自动保存开关自己**永远立即落盘**。
     * 否则「关掉自动保存」这一步本身就不会被保存，下次进来又变回开启。
     */
    async toggleAutoSave() {
      this.draft.autoSave = !this.draft.autoSave
      await saveSettings({ autoSave: this.draft.autoSave })
      this.saved.autoSave = this.draft.autoSave
      this.saveBackend = storeBackend()
      this.saveDir = storeDir()

      if (this.draft.autoSave && this.dirty) {
        // 重新打开自动保存：把之前暂存的改动一起落盘
        await this.commit(true)
        this.showToast('自动保存：开启，暂存的改动已保存')
        return
      }
      this.showToast(this.draft.autoSave ? '自动保存：开启' : '自动保存：关闭')
    },

    /** 一次改动之后：自动保存就落盘，否则只留在草稿里 */
    async afterChange(message) {
      if (this.draft.autoSave) {
        // 传 true：commit 自己也会弹「设置已保存」，这里只留一条更具体的提示
        await this.commit(true)
        this.showToast(message + ' · 已自动保存')
      } else {
        this.showToast(message + ' · 待保存')
      }
    },

    /**
     * 手动保存按钮。
     * 模板里必须写成 `@click="onSaveClick()"` —— 直接写 `@click="commit"` 的话
     * 点击事件会当成 silent 参数传进 commit（真值），提示就被吃掉了。
     */
    async onSaveClick() {
      await this.commit(false)
    },

    /** 把草稿整体落盘并回读 */
    async commit(silent) {
      await saveSettings({
        sortMode: this.draft.sortMode,
        dirs: this.draft.dirs.slice(),
        showTranslation: this.draft.showTranslation,
        karaokeEnabled: this.draft.karaokeEnabled === true,
        wordLiftEnabled: this.draft.wordLiftEnabled === true,
        lyricScale: normalizeLyricScale(this.draft.lyricScale),
        lyricTransScale: normalizeLyricScale(this.draft.lyricTransScale),
        autoSave: this.draft.autoSave,
        pauseOnBluetoothLost: this.draft.pauseOnBluetoothLost,
        manualBluetooth: this.draft.manualBluetooth === true,
        excludeAmr: this.draft.excludeAmr,
        pageSize: normalizePageSize(this.draft.pageSize),
        labs: this.draft.labs === true,
        videoMode: this.draft.videoMode === true,
        nativeVideo: this.draft.nativeVideo === true,
        videoSink: Math.round(Number(this.draft.videoSink)) || 0,
        musicfree: this.draft.musicfree === true,
        coverRotate: this.draft.coverRotate === true,
        barGlowOff: this.draft.barGlowOff === true,
        btProfile: normalizeBtProfile(this.draft.btProfile),
        pluginStoreUrl: normalizeStoreUrl(this.draft.pluginStoreUrl)
      })
      const settings = await loadSettings()
      this.saved = {
        sortMode: settings.sortMode,
        dirs: (settings.dirs || []).slice(),
        showTranslation: settings.showTranslation !== false,
        karaokeEnabled: settings.karaokeEnabled === true,
        wordLiftEnabled: settings.wordLiftEnabled === true,
        lyricScale: normalizeLyricScale(settings.lyricScale),
        lyricTransScale: normalizeLyricScale(settings.lyricTransScale),
        autoSave: settings.autoSave !== false,
        pauseOnBluetoothLost: settings.pauseOnBluetoothLost !== false,
        manualBluetooth: settings.manualBluetooth === true,
        excludeAmr: settings.excludeAmr !== false,
        pageSize: normalizePageSize(settings.pageSize),
        labs: settings.labs === true,
        videoMode: settings.videoMode === true,
        nativeVideo: settings.nativeVideo === true,
        videoSink: Math.round(Number(settings.videoSink)) || 0,
        musicfree: settings.musicfree === true,
        coverRotate: settings.coverRotate === true,
        barGlowOff: settings.barGlowOff === true,
        btProfile: normalizeBtProfile(settings.btProfile),
        pluginStoreUrl: normalizeStoreUrl(settings.pluginStoreUrl)
      }
      // 让正在跑的播放器立刻用上新设置（不必重启应用）
      try { await player.refreshSettings() } catch (err) { /* 忽略 */ }
      // 回读实际落盘位置（系统存储 / 兜底文件 / 仅内存）
      this.saveBackend = storeBackend()
      this.saveDir = storeDir()
      if (!silent) this.showToast('设置已保存')
    },

    async onRescan() {
      if (this.scanning) return
      await this.rescan(true)
    },

    async rescan(showMessage) {
      this.scanning = true
      try {
        const platform = await getPlatform()
        if (!platform.hasFile) {
          this.showToast('没有可用的文件接口，无法扫描')
          return
        }
        const dir = (this.draft.dirs && this.draft.dirs[0]) || '/userdisk/Music'
        const result = await scanLibrary({
          dirs: [dir],
          // 显式传当前草稿值：自动保存关掉时设置还没落盘，重扫也要按新值来
          excludeAmr: this.draft.excludeAmr
        })
        const tracks = (result && result.tracks) || []
        player.attachLibrary(tracks)
        if (showMessage) this.showToast('扫描完成：' + tracks.length + ' 首')
      } catch (err) {
        console.log('[settings] scan failed:', err)
        this.showToast('扫描失败：' + ((err && err.message) ? err.message : err))
      } finally {
        this.scanning = false
      }
    },

    openView(key) {
      this.view = key || 'main'
      this.sheet = ''
      this.coverPressed = false
      this.storeUninstallPending = ''
    },
    onBack() {
      if (this.builtinKeyboard) return this.onBuiltinCancel()
      if (this.sheet) return this.closeSheet()
      if (this.view === 'store') return this.openView('musicfree')
      if (this.view === 'credits') return this.openView('about')
      if (this.view !== 'main') return this.openView('main')
      this.goHome()
    },

    /** 把播放器状态映射成「左轨封面 + 转不转」 */
    applyCover(state) {
      const st = state || {}
      this.coverSrc = st.cover || ''
      this.coverSpin = this.draft.coverRotate === true && st.isPlaying === true
    },

    async toggleCoverRotate() {
      this.draft.coverRotate = !this.draft.coverRotate
      this.applyCover(player.getState())
      await this.afterChange(this.draft.coverRotate ? '播放时封面旋转：开' : '播放时封面旋转：关')
    },

    async toggleBarGlowOff() {
      this.draft.barGlowOff = !this.draft.barGlowOff
      await this.afterChange(this.draft.barGlowOff ? '取消悬浮栏高亮：开' : '取消悬浮栏高亮：关')
    },

    /** 蓝牙配置文件：自动 → A2DP → HFP → 自动 */
    async cycleBtProfile() {
      const cur = normalizeBtProfile(this.draft.btProfile)
      const next = BT_PROFILES[(BT_PROFILES.indexOf(cur) + 1) % BT_PROFILES.length]
      this.draft.btProfile = next
      const idx = BT_PROFILES.indexOf(next)
      await this.afterChange('蓝牙配置文件：' + BT_PROFILE_NAMES[idx])
    },

    /* ---------------- 音源商店 ---------------- */

    /** 进商店：第一次进来自动读一次清单（只读，不装任何东西） */
    async openStore() {
      this.openView('store')
      this.syncInstalledList()
      if (this.storeItems.length === 0 && !this.storeBusy) await this.refreshStore()
    },

    // 插件管理器的记录不是 Vue 响应式状态：进页和操作成功后重新取快照。
    syncInstalledList() {
      const map = installedMap()
      this.installedList = Object.keys(map).map((platform) => ({ platform, version: map[platform] }))
    },

    /** 改商店地址：走同一套文本输入（软键盘不可用时自动退到自绘键盘） */
    async editStoreUrl() {
      if (this.storeBusy) return
      const text = await this.requestText({
        title: '插件商店地址',
        text: this.storeUrl,
        placeholder: 'https://musicfree.furina1314.top'
      })
      if (text === null) return
      const url = normalizeStoreUrl(text)
      if (!url && String(text).trim()) {
        this.showToast('地址看不懂：要 http://主机:端口 这种')
        return
      }
      this.storeUrl = url
      this.storeItems = []
      this.storeName = ''
      this.storeError = ''
      this.storeStage = ''
      this.draft.pluginStoreUrl = url
      await this.afterChange(url ? '商店地址已保存' : '商店地址已清空')
      if (url) await this.refreshStore()
    },

    /** 读清单（GET <地址>/manifest.json）。**不安装任何东西** */
    async refreshStore() {
      if (this.storeBusy) return
      if (!this.storeUrl) {
        this.storeError = '还没填商店地址'
        this.storeItems = []
        return
      }
      this.storeBusy = true
      this.storeError = ''
      this.storeStage = ''
      try {
        const result = await fetchManifest(this.storeUrl)
        if (result && result.ok) {
          this.storeItems = result.plugins || []
          this.storeName = result.name || ''
        } else {
          this.storeItems = []
          this.storeError = (result && result.error) || '读不到清单'
        }
      } catch (err) {
        this.storeItems = []
        this.storeError = (err && err.message) || String(err)
      } finally {
        this.storeBusy = false
      }
    },

    /** 列表右侧：版本 + 大小（都没有就写「点一下安装」） */
    storeRowValue(row) {
      const bits = ['安装']
      if (row && row.version) bits.push('v' + row.version)
      const size = formatSize(row && row.size)
      if (size) bits.push(size)
      return bits.join(' · ')
    },

    /** 装一个：installEntry 内部会下载、校验、挂载、落盘 */
    async installStoreRow(row) {
      if (this.storeBusy) return
      if (!row || !this.storeUrl) return
      this.storeBusy = true
      this.storeStage = '正在下载「' + row.name + '」…'
      try {
        const result = await installEntry(this.storeUrl, row, (stage) => {
          this.storeStage = stage
        })
        if (!result || !result.ok) {
          this.showToast('装不上：' + ((result && result.error) || '未知原因'))
        } else {
          this.syncInstalledList()
          this.showToast(result.duplicated ? '这个插件已经装过了' : '已安装「' + row.name + '」')
        }
      } catch (err) {
        this.showToast('装不上：' + ((err && err.message) || err))
      } finally {
        this.storeBusy = false
        this.storeStage = ''
      }
    },

    /**
     * 卸载：**点两次**。
     * 第一下只把这一行标成「再点一次卸载」——卸载是不可撤销的，
     * 而这一页全是「点一下就生效」的行，不设一道确认很容易误触。
     */
    async askUninstall(item) {
      if (this.storeBusy) return
      const platform = (item && item.platform) || ''
      if (!platform) return
      if (this.storeUninstallPending !== platform) {
        this.storeUninstallPending = platform
        this.showToast('再点一次卸载「' + platform + '」')
        return
      }
      this.storeUninstallPending = ''
      this.storeStage = '正在卸载「' + platform + '」…'
      this.storeBusy = true
      try {
        const ok = await uninstallPlatform(platform)
        if (ok) this.syncInstalledList()
        this.showToast(ok ? '已卸载「' + platform + '」' : '卸载失败：' + platform)
      } catch (err) {
        this.showToast('卸载失败：' + ((err && err.message) || platform))
      } finally {
        this.storeBusy = false
        this.storeStage = ''
      }
    },

    /* ---------------- 文本输入 ---------------- */

    async requestText(options) {
      const result = await openKeyboard(options)
      if (!result.unsupported) {
        return result.confirmed ? result.text : null
      }
      return new Promise((resolve) => {
        this.builtinResolve = resolve
        this.builtinKeyboard = {
          title: (options && options.title) || '输入',
          value: (options && options.text) || '',
          placeholder: (options && options.placeholder) || ''
        }
      })
    },
    onBuiltinConfirm(text) {
      const resolve = this.builtinResolve
      this.builtinKeyboard = null
      this.builtinResolve = null
      if (resolve) resolve(text)
    },
    onBuiltinCancel() {
      const resolve = this.builtinResolve
      this.builtinKeyboard = null
      this.builtinResolve = null
      if (resolve) resolve(null)
    },

    showToast(message) {
      if (this.toastTimer) clearTimeout(this.toastTimer)
      this.toast = message
      this.toastTimer = setTimeout(() => {
        this.toast = ''
        this.toastTimer = null
      }, 1800)
    }
  }
}

function shortDir(dir) {
  const text = String(dir || '')
  const parts = text.split('/').filter(Boolean)
  if (parts.length <= 2) return text
  return '…/' + parts.slice(-2).join('/')
}
</script>

<style lang="less" scoped>
@import "base.less";
@import "settings-theme.less";

.settings-page {
  position: relative;
  box-sizing: border-box;
  width: 100vw;
  height: 100vh;
  display: flex;
  flex-direction: row;
  background-color: @settings-surface;
}

.settings-scroll {
  box-sizing: border-box;
  flex: 1;
  min-width: 0;
  height: 100vh;
  padding-right: 6vh;
}

.settings-cover-button {
  position: relative;
  box-sizing: border-box;
  width: @rail-btn;
  height: @rail-btn;
  display: flex;
  align-items: center;
  justify-content: center;
}

.settings-cover-button:active {
  opacity: 0.6;
}

.settings-cover-fill {
  border-radius: 7vh;
  background-color: @settings-neutral;
}

.settings-grid {
  /* 7 + 3 × 28.5 + 2 × 3 + 1 = 99.5vh，常态无需纵向滚动。 */
  padding-top: 7vh;
  padding-bottom: 1vh;
  display: flex;
  flex-direction: column;
}

.settings-grid-row {
  display: flex;
  flex-direction: row;
  align-items: center;
}

.settings-grid-row-gap {
  margin-top: @settings-stack-gap;
}

.settings-grid-gap {
  width: @settings-wide-gap;
}

.settings-grid-blank {
  flex: 1;
}

.settings-home-note {
  color: @settings-outline;
  font-size: @settings-caption;
  line-height: @settings-caption-line;
}

.settings-section {
  padding-bottom: 3vh;
  display: flex;
  flex-direction: column;
}

.settings-section-head {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  padding: 10vh 2vh 8vh 0;
}

.settings-section-title {
  flex: 1;
  color: @settings-outline;
  font-size: @settings-heading;
  line-height: 15vh;
  lines: 1;
}

.settings-section-state {
  margin-left: 4vh;
  color: @settings-outline;
  font-size: @settings-caption;
  line-height: @settings-caption-line;
  lines: 1;
}

.settings-group-heading {
  margin: 1vh 0 3vh 1.5vh;
  color: @settings-outline;
  font-size: 6.8vh;
  line-height: 9vh;
}

.settings-section-note {
  margin: 1.2vh 1.5vh 3vh;
  color: @settings-on-secondary;
  font-size: @settings-caption;
  line-height: @settings-caption-line;
}

.settings-save-button {
  box-sizing: border-box;
  height: 23vh;
  margin-bottom: @settings-stack-gap;
  border-radius: @settings-card-radius;
  background-color: @settings-primary;
  display: flex;
  align-items: center;
  justify-content: center;
}

.settings-save-button:active {
  opacity: 0.6;
}

.settings-save-text {
  color: @settings-on-primary;
  font-size: 8.5vh;
  line-height: 11vh;
}

.settings-toast {
  position: absolute;
  left: 33vh;
  right: 6vh;
  bottom: 5vh;
  z-index: 8;
  display: flex;
  align-items: center;
}

.settings-toast-text {
  box-sizing: border-box;
  padding: 2.7vh 6vh;
  border-radius: 7vh;
  background-color: @settings-secondary;
  color: @settings-on-neutral;
  font-size: 6vh;
  line-height: 8vh;
  lines: 2;
  text-overflow: ellipsis;
  text-align: center;
}
</style>

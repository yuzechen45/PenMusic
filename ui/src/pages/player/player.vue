<template>
  <div class="page pb-page">
    <!--
      环境底色（参考图的做法）：把封面放大铺满整屏、压到很低的不透明度当背景，
      上面再盖一层压暗层保证文字可读。
      两层都是纯装饰：底图渲染不出来时（下面 ambStyle 为空）就只剩压暗层 + 页面底色，
      仍然是原来那套深色界面，不会「坏成一片白」。
    -->
    <div class="pb-amb" :style="ambStyle"></div>
    <div class="pb-shade"></div>

    <div class="pb-body">
      <!--
        左：封面。原来的倒影已按用户要求取消，省下的 14vh 竖向空间给了封面本身
        （hero 56vh → 64vh，左列 26vw → 32vw），见下面 .pb-left 的注释。
      -->
      <div class="pb-left">
        <cover-art variant="hero" :src="state.cover"></cover-art>
      </div>

      <!-- 右：曲名 / 歌手 + 歌词 -->
      <div class="pb-right">
        <div class="pb-head">
          <div class="pb-title-box">
            <text class="pb-title">{{ titleText }}</text>
            <text class="pb-artist">{{ artistText }}</text>
          </div>
          <!-- 关闭播放页（原「返回」文字按钮 → 用户指定的 ✕ 图标） -->
          <div class="pill pill-ghost pb-tbtn" @click="goBack">
            <image class="pb-ico-close" :src="icons.close"></image>
          </div>
        </div>

        <lyric-panel
          :lines="lyrics"
          :index="lyricIndex"
          :show-translation="showTranslation"
          :empty-text="lyricEmptyText"
          :position="state.position || 0"
          :playing="!!state.isPlaying"
          :rate="state.rate || 1"
          :karaoke-enabled="karaokeEnabled"
          :word-lift-enabled="wordLiftEnabled"
          :lyric-scale="lyricScale"
          :trans-scale="lyricTransScale"
          @seek-line="onSeekLine"
        ></lyric-panel>
      </div>
    </div>

    <!--
      进度：只放进度条本身（-15 / 拖动 / +15）。
      **这一行里不能再放别的东西**：ProgressBar 的「点击跳转」是按
      「本行内边距 + ±15 按钮宽 + 轨道外边距」算出轨道位置的，
      多一个元素（比如时间文本）就会把轨道挤窄，点哪儿都会偏。
      时间因此挪到了下面控制条的左块里（参考图里时间也在条上）。
    -->
    <div class="pb-seek">
      <progress-bar
        :percent="seekValue"
        :duration="state.duration || 0"
        @changing="onSeekChanging"
        @seek="onSeekCommit"
        @invalid="onSeekInvalid"
      ></progress-bar>
    </div>

    <!--
      底部悬浮控制条（参考图的胶囊条）。
      左边一块是「时间 + 第几首 + 引擎状态」——既填住了参考图里放曲名时间的位置，
      又保住了原来那行常驻状态信息（倍速请求/实际、变速方式、错误）。
      右侧按钮：循环(文字) / 上一首 / 播放暂停 / 下一首 / 倍速(文字) / 翻译。
      上一首·播放暂停·下一首·翻译改用图标（见 assets 的 icon-*.png）；
      循环和倍速保留文字 —— 它们的状态（循环/顺序/单曲/随机、1x/1.5x）
      一个图标讲不清楚，文字反而更好认。
    -->
    <div class="pb-bar">
      <div class="pb-bar-info">
        <div class="pb-bar-line">
          <text class="pb-time">{{ timeText }}</text>
          <text class="pb-bar-sub">{{ headSub }}</text>
        </div>
        <text class="pb-status" :style="statusStyle">{{ statusText }}</text>
      </div>

      <!--
        下载（只有在线曲目才出现）。
        位置在模式键左边，用的是控制条里既有的 `.pb-btn` 文字按钮样式 ——
        **没有新增任何视觉元素**：同样的底色、同样的圆角、同样的字号。
      -->
      <div v-if="isOnlineTrack" class="pb-btn" @click="onDownload">
        <text class="pb-btn-text">{{ downloadLabel }}</text>
      </div>

      <div class="pb-btn" @click="onCycleMode">
        <text class="pb-btn-text">{{ modeShort }}</text>
      </div>
      <div class="pb-ibtn" @click="onPrevious">
        <image class="pb-ico" :src="icons.prev"></image>
      </div>
      <div class="pb-ibtn-main" @click="onToggle">
        <image class="pb-ico-big" :src="mainIcon"></image>
      </div>
      <div class="pb-ibtn" @click="onNext">
        <!-- 图标集里只有「上一首」（|◀），下一首用同一个图标水平镜像 -->
        <image class="pb-ico pb-ico-mirror" :src="icons.prev"></image>
      </div>
      <div class="pb-btn" @click="openRateSheet">
        <text class="pb-btn-on">{{ rateLabel }}</text>
      </div>
      <!-- 翻译（从标题行搬过来的）：开着时整颗按钮点亮 -->
      <div class="pb-ibtn" :style="translationBtnStyle" @click="toggleTranslation">
        <image class="pb-ico" :src="icons.translate"></image>
      </div>
    </div>

    <div v-if="toast" class="page-toast">
      <div class="toast-inner">
        <text class="toast-text">{{ toast }}</text>
      </div>
    </div>

    <!-- 「是否切换到蓝牙播放」确认框（手动蓝牙模式下才会出现） -->
    <bluetooth-prompt></bluetooth-prompt>

    <option-sheet
      v-if="sheet === 'rate'"
      title="播放倍速"
      :columns="3"
      :options="rateOptions"
      :value="state.rate"
      @select="onRatePicked"
      @close="closeSheet"
    ></option-sheet>
  </div>
</template>

<script>
import CoverArt from '../../components/CoverArt.vue'
import LyricPanel from '../../components/LyricPanel.vue'
import OptionSheet from '../../components/OptionSheet.vue'
import ProgressBar from '../../components/ProgressBar.vue'
import BluetoothPrompt from '../../components/BluetoothPrompt.vue'
import player, { RATE_OPTIONS, PLAY_MODES } from '../../services/player.js'
import { readLyrics, resolveCover, loadSettings, saveSettings, normalizeLyricScale } from '../../services/library.js'
import { getPlatform } from '../../services/platform.js'
import { findLyricIndex } from '../../services/lyrics.js'
import { formatTime, formatSize } from '../../utils/format.js'
import { downloadView, DOWNLOAD_DIR } from '../../services/musicfree.js'

/*
 * 传输控制的图标（都来自 `icon/`，拷到 assets 后的名字见括号）。
 *
 * 三件必须知道的事：
 *   1. **白图标只能放在深色面上**。play/pause/prev 原图是纯白（`#ffffff`），
 *      放在强调色 `#4fe0c4` 上对比度约 1.35:1，等于看不见 ——
 *      所以播放/暂停那颗强调色按钮用的是重新着色的墨色版（`*-ink`，`#08080a`）。
 *   2. **翻译图标原本是黑色**，在深色控制条上同样看不见，也重新着色成白色
 *      （`icon-translate.png` 是改色后的，原图仍在 `icon/` 里）。
 *   3. **图标集里没有「下一首」**（只有 `|◀` 的上一首），下一首用同一个图标
 *      水平镜像（`.pb-ico-mirror` 的 `transform: scaleX(-1)`）。
 * 重新着色是用 GDI+ 的 ColorMatrix 做的：保留 alpha、RGB 全部替换成目标色。
 */
const ICONS = {
  close: require('../../assets/icon-close.png'),
  prev: require('../../assets/icon-prev.png'),
  playInk: require('../../assets/icon-play-ink.png'),
  pauseInk: require('../../assets/icon-pause-ink.png'),
  translate: require('../../assets/icon-translate.png')
}

function clampPercent(value) {
  const n = Number(value)
  if (!isFinite(n)) return 0
  return Math.max(0, Math.min(100, n))
}

export default {
  name: 'player',
  components: { CoverArt, LyricPanel, OptionSheet, ProgressBar, BluetoothPrompt },
  data() {
    return {
      icons: ICONS,
      state: {},
      lyrics: [],
      lyricPath: '',
      seekValue: 0,
      dragging: false,
      dragValue: 0,
      engineRate: 0,
      engineRateMode: '',
      engineError: '',
      showTranslation: true,
      karaokeEnabled: false,
      wordLiftEnabled: false,
      /* 字号倍率（设置页的「歌词 / 翻译字体大小」）；播放页只负责读出来转发给面板 */
      lyricScale: 1,
      lyricTransScale: 1,
      sheet: '',
      toast: '',
      toastTimer: null,
      unbindPlayer: null,
      unbindSettings: null,
      lyricTrackPath: '',
      lyricAssetKey: '',
      /* ---- 显式下载（在线曲目才用得到） ---- */
      /** 正在下载（按钮变成进度，重复点是防重复触发） */
      downloading: false,
      /** 已下载百分比；-1 = 还不知道总大小 */
      downloadPercent: -1,
      /** 这次会话里已经下好的路径（按钮显示「已下载」） */
      downloadedPath: ''
    }
  },
  computed: {
    titleText() {
      return this.state.title || '未在播放'
    },
    artistText() {
      return this.state.artist || '未知歌手'
    },
    /**
     * 环境底图：把封面铺满整屏当背景（background-image + background-size: cover）。
     *
     * 为什么敢这么写：falcon-styler 对 background-image 不做值校验（原样透传），
     * background-size / repeat / position 都在白名单里。
     * 而且这一层是**纯装饰**：拿不到封面、或者渲染器不吃 file 路径时返回空对象，
     * 这一层就是全透明的，下面的页面底色 + 压暗层照旧 → 不会变成一片白。
     */
    ambStyle() {
      const cover = this.state.cover
      if (!cover) return {}
      return { backgroundImage: 'url("' + cover + '")' }
    },
    headSub() {
      const total = this.state.playlist ? this.state.playlist.length : 0
      if (total <= 0) return '本地音乐'
      return '第 ' + ((this.state.index || 0) + 1) + ' / ' + total + ' 首'
    },
    rateLabel() {
      return formatRate(this.state.rate)
    },
    modeLabel() {
      for (let i = 0; i < PLAY_MODES.length; i++) {
        if (PLAY_MODES[i].value === this.state.mode) return PLAY_MODES[i].label
      }
      return PLAY_MODES[0].label
    },
    /** 控制行空间有限，用两字简称 */
    modeShort() {
      const value = this.state.mode
      if (value === 'list_loop') return '循环'
      if (value === 'list_seq') return '顺序'
      if (value === 'single') return '单曲'
      if (value === 'shuffle') return '随机'
      return '循环'
    },
    rateOptions() {
      const out = []
      for (let i = 0; i < RATE_OPTIONS.length; i++) {
        out.push({ value: RATE_OPTIONS[i], label: formatRate(RATE_OPTIONS[i]) })
      }
      return out
    },
    /**
     * 常驻状态行：永远是"引擎 · 时长 · 倍速 · 错误"，
     * 不再像之前那样只在出问题时才显示（那样正常状态下就是一片空白，等于没有）。
     */
    statusText() {
      const parts = []

      const engine = (this.state.engine && this.state.engine !== 'none')
        ? this.state.engine
        : '无音频引擎'
      parts.push(engine)

      if (this.state.duration > 0) {
        parts.push('时长 ' + formatTime(this.state.duration))
      } else {
        parts.push('时长未知（拖动不可用）')
      }

      const requested = Number(this.state.rate) || 1
      if (this.engineRate > 0 && Math.abs(this.engineRate - requested) > 0.01) {
        parts.push('倍速 请求 ' + formatRate(requested) + ' / 实际 ' + formatRate(this.engineRate))
      } else {
        parts.push('倍速 ' + formatRate(requested))
      }

      if (this.engineRateMode === 'atempo') parts.push('保持音调')
      else if (this.engineRateMode === 'asetrate') parts.push('变速会变调')

      if (this.engineError) parts.push(this.engineError)

      return parts.join('  ·  ')
    },
    statusStyle() {
      return this.engineError ? { color: '#f7c948' } : {}
    },
    timeText() {
      const pos = this.dragging && this.state.duration > 0
        ? (this.dragValue / 100) * this.state.duration
        : (this.state.position || 0)
      return formatTime(pos) + ' / ' + formatTime(this.state.duration || 0)
    },
    // 只依赖资源标识，不依赖 position/index；晚到歌词、同 index 换列表都能刷新。
    trackAssetKey() {
      const track = this.state.track
      if (!track || !track.path) return ''
      return track.path + '\n' + (this.state.lyricPath || track.lyricPath || '') + '\n' + (this.state.lyricRevision || 0)
    },
    lyricIndex() {
      return findLyricIndex(this.lyrics, this.state.position || 0)
    },
    lyricEmptyText() {
      if (this.lyricPath) return '歌词文件为空'
      return '暂无歌词（把同名 .lrc 放在歌曲旁边即可）'
    },
    /**
     * 播放/暂停图标。
     * 注意语义：**按钮显示的是「将要发生的动作」** ——
     * 正在播放时显示暂停图标（按下会暂停），反之显示播放图标。
     * 用的是墨色版（强调色按钮上白图标看不见）。
     */
    mainIcon() {
      return this.state.isPlaying ? ICONS.pauseInk : ICONS.playInk
    },
    /** 翻译按钮开着时点亮（背景用强调色的低透明度版，边框用强调色） */
    translationBtnStyle() {
      if (!this.showTranslation) return {}
      return {
        backgroundColor: 'rgba(79,224,196,0.15)',
        borderColor: '#4fe0c4'
      }
    },
    /**
     * 当前这首是不是「在线曲目」。
     *
     * 判据就是 `track.__mf === true` —— 在线条目从 `services/musicfree.js`
     * 的 `toView()` 出来时带的标记，本地文件没有这个字段。
     * 本地曲目**不显示下载按钮**：它们本来就已经在磁盘上了。
     */
    isOnlineTrack() {
      return !!(this.state.track && this.state.track.__mf === true)
    },
    /** 下载按钮上的字（下载中显示进度，完成后显示已下载） */
    downloadLabel() {
      if (this.downloading) return this.downloadPercent >= 0 ? this.downloadPercent + '%' : '下载中'
      if (this.downloadedPath) return '已下载'
      return '下载'
    }
  },
  async mounted() {
    this.state = player.getState()
    this.seekValue = Math.round(this.state.progress || 0)
    this.unbindPlayer = player.on('stateChanged', (state) => {
      this.state = state
      if (!this.dragging) {
        this.seekValue = Math.round(state.progress || 0)
        // 让 dragValue 始终跟随当前位置：万一事件不带数值，
        // 兜底也只会跳到"当前位置"（无害），而不是跳到 0
        this.dragValue = this.seekValue
      }
    })
    this.unbindSettings = player.on('settingsChanged', (settings) => this.applyLyricSettings(settings))
    await this.refreshLyricSettings()
    await this.loadTrackAssets()
    await this.refreshEngineState()
  },
  beforeDestroy() {
    this._assetsDisposed = true
    this._assetsGeneration = (this._assetsGeneration || 0) + 1
    if (this.unbindSettings) {
      this.unbindSettings()
      this.unbindSettings = null
    }
    if (this.unbindPlayer) {
      this.unbindPlayer()
      this.unbindPlayer = null
    }
    if (this.toastTimer) {
      clearTimeout(this.toastTimer)
      this.toastTimer = null
    }
  },
  methods: {
    async toggleTranslation() {
      this.showTranslation = !this.showTranslation
      await saveSettings({ showTranslation: this.showTranslation })
      this.showToast(this.showTranslation ? '歌词翻译：显示' : '歌词翻译：隐藏')
    },

    applyLyricSettings(settings) {
      this.showTranslation = settings.showTranslation !== false
      this.karaokeEnabled = settings.karaokeEnabled === true
      this.wordLiftEnabled = settings.wordLiftEnabled === true
      /* 字号倍率同样走这里：设置页 commit 后会 player.refreshSettings() → settingsChanged，
         所以正在播放的这一页立刻变大/变小，不用退出重进（归一化在 library.js） */
      this.lyricScale = normalizeLyricScale(settings.lyricScale)
      this.lyricTransScale = normalizeLyricScale(settings.lyricTransScale)
    },
    async refreshLyricSettings() {
      const settings = await loadSettings()
      if (!this._assetsDisposed) this.applyLyricSettings(settings)
    },
    async onShow() {
      await this.refreshLyricSettings()
      await this.loadTrackAssets()
    },
    async loadTrackAssets() {
      const track = this.state.track
      const key = this.trackAssetKey
      if (this.lyricAssetKey === key) return
      this.lyricAssetKey = key
      const generation = (this._assetsGeneration || 0) + 1
      this._assetsGeneration = generation
      const current = () => !this._assetsDisposed && this._assetsGeneration === generation && this.trackAssetKey === key

      if (!track || !track.path) {
        this.lyricTrackPath = ''
        this.lyrics = []
        this.lyricPath = ''
        return
      }
      // 真换歌才清空；同一首的歌词晚到/更新时保留旧画面，避免空白一闪。
      if (this.lyricTrackPath !== track.path) {
        this.lyricTrackPath = track.path
        this.lyrics = []
        this.lyricPath = ''
      }

      try {
        // 歌词不再等封面解码；旧请求完成后也不能覆盖新曲目。
        const result = await readLyrics(track)
        if (!current()) return
        this.lyrics = result.lines || []
        this.lyricPath = result.path || ''
        if (!track.cover) {
          const cover = await resolveCover(track)
          if (!current()) return
          if (cover) {
            this.state.cover = cover
            track.cover = cover
          }
        }
      } catch (err) {
        if (!current()) return
        console.log('[player] load assets failed:', err)
        // 可见歌词不因一次更新失败而闪空；下次 onShow 允许重试。
        this.lyricAssetKey = ''
      }
    },
    goBack() {
      try {
        if (this.$page && this.$page.finish) {
          this.$page.finish()
          return
        }
      } catch (err) { /* 退回兜底 */ }
      $falcon.navTo('index', {})
    },
    onSeekChanging(percent) {
      this.dragging = true
      this.dragValue = clampPercent(percent)
    },
    onSeekInvalid(message) {
      this.showToast(message || '无法跳转')
    },
    async onSeekCommit(percent) {
      const value = clampPercent(percent)
      this.dragging = false

      if (!(this.state.duration > 0)) {
        this.showToast('时长未知，无法跳转')
        return
      }

      const target = (this.state.duration * value) / 100
      const ok = await player.seekPercent(value)
      if (ok) {
        this.showToast('跳转 → ' + formatTime(target))
      } else {
        this.showToast('跳转失败')
      }
    },
    /**
     * 点击歌词某一行：跳到那一句。
     *
     * 只负责「把意图交给播放器」——歌词高亮、滚动位置随后都由播放器回来的
     * 真实时间重新算出来，这里不自己记「选中了哪一句」。
     */
    async onSeekLine(payload) {
      const time = Number(payload && payload.time)
      if (!isFinite(time) || time < 0) return
      const ok = await player.seek(time)
      if (ok) {
        this.showToast('跳转 → ' + formatTime(time))
      } else {
        this.showToast('跳转失败')
      }
    },
    async onToggle() {
      await player.toggle()
      if (this.state.duration > 0) player.rememberDuration()
      // 播起来之后再回读一次引擎状态（播放时才会真正应用倍速）
      this.refreshEngineState()
    },
    async onPrevious() {
      const ok = await player.previous()
      if (!ok) this.showToast('没有上一首')
    },
    async onNext() {
      const ok = await player.next()
      if (!ok) this.showToast('没有下一首')
    },
    async onStop() {
      await player.stop()
      this.showToast('已停止')
    },
    openRateSheet() { this.sheet = 'rate' },
    closeSheet() { this.sheet = '' },
    async onRatePicked(value) {
      this.sheet = ''
      const ok = await player.setRate(value)
      await this.refreshEngineState()

      // 把结果一次说清楚：调用是否成功 / 引擎实际倍速 / 变速方式 / 失败原因
      const detail = []
      detail.push('引擎 ' + formatRate(this.engineRate))
      if (this.engineRateMode === 'atempo') detail.push('atempo 保持音调')
      else if (this.engineRateMode === 'asetrate') detail.push('asetrate 会变调')
      else if (this.engineRateMode === 'none') detail.push('未启用变速')
      if (this.engineError) detail.push(this.engineError)
      if (!ok) detail.unshift('设置失败')

      this.showToast('倍速 ' + formatRate(value) + ' → ' + detail.join(' · '), 5000)
    },

    /**
     * 显式下载当前这首在线曲目到音乐目录（`/userdisk/Music`）。
     *
     * 三件事值得说明：
     *   1. **只有用户点它才会下载**。起播本身不再预取/预下后面的歌
     *      （见 musicfree.js 的 PRE_RESOLVE_AHEAD = 0），
     *      所以「播放 → 悄悄下了一堆」不会再发生；
     *   2. 进度直接显示在按钮上（`下载 37%`），比弹一条会被下一条覆盖的
     *      toast 稳；阶段提示（取地址 / 已存在 / 失败原因）才走 toast；
     *   3. 下完顺手把同名 .lrc 也写过去，回到本地曲库就是一首**带歌词的普通歌**。
     */
    async onDownload() {
      const track = this.state.track
      if (!track || track.__mf !== true) {
        this.showToast('本地曲目不需要下载')
        return
      }
      if (this.downloading) return

      this.downloading = true
      this.downloadPercent = -1
      /** 已经开始收字节了：这时进度 toast 才有意义，之前的阶段提示别被覆盖 */
      let streaming = false
      let lastTick = 0

      try {
        const result = await downloadView(track, {
          onNote: (text) => {
            if (!streaming) this.showToast(text)
          },
          onProgress: (received, total) => {
            streaming = true
            if (total > 0) {
              this.downloadPercent = Math.max(0, Math.min(100, Math.round((received / total) * 100)))
            }
            /* 每 2 秒给一条带体积的 toast：卡住时能看出「卡在哪、下了多少」 */
            const now = Date.now()
            if (now - lastTick >= 2000 && received > 0) {
              lastTick = now
              const got = formatSize(received)
              this.showToast('下载中 ' + (total > 0 ? got + ' / ' + formatSize(total) : got), 2600)
            }
          }
        })

        if (!result.ok) {
          this.showToast('下载失败：' + (result.error || '未知原因'), 5000)
          return
        }
        if (result.exists) {
          this.downloadedPath = result.path
          this.showToast('音乐目录里已经有这首歌了', 4000)
          return
        }

        this.downloadedPath = result.path
        const extra = (result.lyricPath ? ' · 歌词已一起保存' : '') +
          (result.coverPath ? ' · 封面已一起保存' : '')
        this.showToast('已保存到 ' + DOWNLOAD_DIR + '：' +
          result.name + '（' + formatSize(result.size) + '）' + extra, 5000)
      } catch (err) {
        this.showToast('下载失败：' + ((err && err.message) || err), 5000)
      } finally {
        this.downloading = false
        this.downloadPercent = -1
      }
    },

    /** 读回引擎的真实状态（倍速 / 错误），用于把"界面说 1.5x 但实际 1.0x"暴露出来。 */
    async refreshEngineState() {
      try {
        const platform = await getPlatform()
        const audio = platform && platform.audio
        if (audio && audio.raw && typeof audio.raw.getState === 'function') {
          const engineState = await audio.raw.getState()
          this.engineRate = Number(engineState && engineState.rate) || 0
          this.engineRateMode = (engineState && engineState.rateMode) || ''
          this.engineError = (engineState && engineState.error) || ''
        }
      } catch (err) {
        console.log('[player] refreshEngineState failed:', err)
      }
    },
    async onCycleMode() {
      await player.cycleMode()
      this.showToast('模式：' + this.modeLabel)
    },
    showToast(message, duration) {
      if (this.toastTimer) clearTimeout(this.toastTimer)
      this.toast = message
      this.toastTimer = setTimeout(() => {
        this.toast = ''
        this.toastTimer = null
      }, Number(duration) || 1800)
    }
  },
  watch: {
    trackAssetKey() {
      this.loadTrackAssets()
      this.refreshEngineState()
    }
  }
}

function formatRate(value) {
  const n = Number(value) || 1
  let text = n.toFixed(2)
  text = text.replace(/0+$/, '').replace(/\.$/, '')
  return text + 'x'
}
</script>

<style lang="less" scoped>
@import "base.less";
@import "layout.less";

/*
 * 播放页版式（左边大封面，右边大字歌词，底部一条悬浮控制条）。
 *
 * 三条纪律，都是这个平台教过的：
 *   1. 本页类名一律 `pb-` 前缀。样式按类名全局注册、谁最后注册谁生效，
 *      叫 `.head` / `.main` 之类会和别的页面互相改样子（体检：tools/check-classes.js）。
 *   2. 要改公共类的某个属性时，写**一个自带整套属性的新类**，
 *      不要「两个类名各写一半」—— 那还是赌注册顺序（见 .pb-bar / .pb-btn）。
 *   3. 根节点用 base.less 的 `.page` + 自己的 `.pb-page` 补两条属性，
 *      两个类改的是不同属性，顺序无关。
 */

.pb-page {
  position: relative;
  overflow: hidden;
}

/*
 * 环境底色层：封面铺满整屏、压到 0.18 不透明度（参考图的紫调背景就是这么来的）。
 * 上面再盖一层 .pb-shade 压暗。两层都是纯装饰，所以内容层统一 z-index: 2。
 */
.pb-amb {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  width: 100%;
  height: 100%;
  background-size: cover;
  background-repeat: no-repeat;
  background-position: center;
  opacity: 0.18;
}

/* 压暗层：保证白字在任何封面色调上都读得清 */
.pb-shade {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  width: 100%;
  height: 100%;
  background-color: rgba(9, 9, 11, 0.55);
}

/*
 * 主体：左封面列 + 右歌词列。
 * 高度 = 100vh − 进度行 8vh − 控制条 18vh − 控制条下边距 1.8vh = 72.2vh
 */
.pb-body {
  position: relative;
  z-index: 2;
  flex: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  padding: 0 3vh;
}

/*
 * 封面列：宽 32vw（LyricPanel 的 LEFT_COL_VW 必须与这里一致），内容整体垂直居中。
 *
 * **为什么封面尺寸要写成 vh、而且必须被这一列装得下**：
 * CoverArt 的尺寸是「屏幕高度的百分比」，而这一列是「屏幕宽度的百分比」，
 * 横屏机（本机 640×260，1vw = 2.46vh）上两者差 2.46 倍 —— 列宽不够时
 * 封面会被父容器的 overflow: hidden 直接裁掉两侧（正方形被裁成竖条）。
 * 所以列宽必须 ≥ 封面宽度（vh 值换算成 vw 即 hero / 2.46）：
 *   64vh ÷ 2.46 ≈ 26vw，取 32vw 留出左右各 3vw 的呼吸空间。
 * 竖向：封面 64vh 要放进 .pb-body（72.2vh）里，上下各留约 4vh。
 * 这两条都由 tools/check-layout.js 自动核对，改一处必须改另一处。
 */
.pb-left {
  box-sizing: border-box;
  width: 32vw;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

/*
 * 这里原本是封面的倒影（.pb-refl / .pb-refl-img，scaleY(-1) 翻转 + 四边偏移裁切）。
 * 用户要求取消，整块样式与模板里的那个节点、以及配套的 reflStyle 计算属性一起删掉了；
 * 空出来的 13vh 高 + 1vh 间距全部让给封面（hero 56vh → 64vh）。
 */

/* 右列：曲名/歌手在顶部（参考图里标题就在歌词正上方），下面整块交给歌词面板 */
.pb-right {
  flex: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  padding-left: 2.4vh;
}

/*
 * 标题行高度 13vh = 曲名 8.4vh + 歌手 4.6vh，改字号必须一起改这里，
 * 否则会顶到下面的歌词（LyricPanel 的 VIEWPORT_VH 也依赖这个 13vh）。
 */
.pb-head {
  box-sizing: border-box;
  height: 13vh;
  display: flex;
  flex-direction: row;
  align-items: center;
}

.pb-title-box {
  flex: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.pb-title {
  font-size: @fs-xl;
  line-height: 8.4vh;
  color: @text;
  font-weight: bold;
  lines: 1;
  text-overflow: ellipsis;
}

.pb-artist {
  font-size: @fs-xs;
  line-height: 4.6vh;
  color: @text-dim;
  lines: 1;
  text-overflow: ellipsis;
}

/* 返回 / 翻译：复用 .pill-ghost（单类名，谁注册都一样），这里只补间距 */
.pb-tbtn {
  margin-left: 1.2vh;
}

/*
 * 进度行。高度 8vh 要与 ProgressBar 的 `.pbar-btn`（8vh）对齐，
 * 左右内边距 3vh 是「点击跳转」的定位基准（见那边 SEEK_PAD_VH），
 * 改这里的 padding 必须同步改那边。
 * **里面只放进度条一个元素** —— 多一个就会挤窄轨道，点哪儿都偏。
 */
.pb-seek {
  position: relative;
  z-index: 2;
  box-sizing: border-box;
  height: 8vh;
  padding: 0 3vh;
  display: flex;
  flex-direction: row;
  align-items: center;
}

/* 控制条左块的第一行：时间（亮）+ 第几首（暗） */
.pb-bar-line {
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: center;
}

.pb-time {
  font-size: @fs-md;
  color: @text;
  lines: 1;
}

/*
 * 底部控制条（参考图的胶囊条）：比页面亮一档的半透明面，浮在环境底色上。
 *
 * **自带整套属性**，不复用 `.pill`：这里要改高度和底色，
 * 复用就等于「两个类都写同一个属性」，谁生效取决于注册顺序。
 */
.pb-bar {
  position: relative;
  z-index: 2;
  box-sizing: border-box;
  height: 18vh;
  margin: 0 2vw 1.8vh 2vw;
  padding: 0 2.6vh;
  border-radius: @r-pill;
  background-color: rgba(35, 36, 40, 0.94);
  border-width: 1px;
  border-style: solid;
  border-color: @line-strong;
  display: flex;
  flex-direction: row;
  align-items: center;
}

/* 左边这块：第几首 + 常驻状态（引擎 / 时长 / 倍速 / 变速方式 / 错误） */
.pb-bar-info {
  flex: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.pb-bar-sub {
  margin-left: 1.6vh;
  font-size: @fs-sm;
  color: @text-mute;
  lines: 1;
  text-overflow: ellipsis;
}

.pb-status {
  margin-top: 0.5vh;
  font-size: @fs-sm;
  color: @text-mute;
  lines: 1;
  text-overflow: ellipsis;
}

/*
 * 条内按钮：12vh 高（条高 18vh），文字用本页自己的 .pb-btn-* 三个类。
 * 不复用 base.less 的 .pill-text（那是 4.4vh，在放大后的条里偏小），
 * 而 .pb-btn 只定义盒子属性、文字类只定义文字属性，两边不重叠。
 */
.pb-btn {
  box-sizing: border-box;
  height: 12vh;
  padding: 0 3.4vh;
  margin-left: 1.4vh;
  border-radius: @r-pill;
  background-color: @surface-3;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
}

.pb-btn:active {
  opacity: 0.6;
}

/* 播放 / 暂停：强调色 + 大一号，是这一条上唯一的视觉重心 */
.pb-btn-main {
  box-sizing: border-box;
  height: 15vh;
  padding: 0 5vh;
  margin-left: 1.4vh;
  border-radius: @r-pill;
  background-color: @accent;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
}

.pb-btn-main:active {
  background-color: @accent-dim;
}

/* 条内文字按钮（循环 / 倍速） */
.pb-btn-text {
  font-size: @fs-md;
  color: @text;
}

.pb-btn-on {
  font-size: @fs-md;
  color: @accent;
  font-weight: bold;
}

/*
 * 条内图标按钮（上一首 / 下一首 / 翻译）。
 * **自带整套属性**，不复用 `.pb-btn`：那个的左右内边距是给文字留的，
 * 两个类都写 padding 就又变成赌注册顺序。
 * 带 1px 边框是为了让「翻译开着」的内联高亮（换边框色）能看出来。
 */
.pb-ibtn {
  box-sizing: border-box;
  height: 12vh;
  padding: 0 2.6vh;
  margin-left: 1.4vh;
  border-radius: @r-pill;
  background-color: @surface-3;
  border-width: 1px;
  border-style: solid;
  border-color: @line;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
}

.pb-ibtn:active {
  opacity: 0.6;
}

/* 播放 / 暂停：强调色 + 大一号（图标是墨色版，白图标在这个底色上看不见） */
.pb-ibtn-main {
  box-sizing: border-box;
  height: 15vh;
  padding: 0 3.4vh;
  margin-left: 1.4vh;
  border-radius: @r-pill;
  background-color: @accent;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
}

.pb-ibtn-main:active {
  background-color: @accent-dim;
}

/* 图标尺寸。三个类名各自独立，元素上只用其中一个，不存在属性争用 */
.pb-ico {
  width: 7vh;
  height: 7vh;
}

.pb-ico-big {
  width: 9vh;
  height: 9vh;
}

.pb-ico-close {
  width: 6.5vh;
  height: 6.5vh;
}

/* 「下一首」用「上一首」的图标镜像得到（图标集里没有下一首） */
.pb-ico-mirror {
  transform: scaleX(-1);
}
</style>

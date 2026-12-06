<template>
  <div class="page vpage">
    <!-- hole 给硬件画面留出合成区域，透明点击层负责唤出控制栏。 -->
    <div
      v-if="kernel === 'module'"
      class="vfb"
      :style="fbStyle"
    >
      <hole class="v-hole" :style="fbStyle"></hole>
      <div class="v-hit" @click="onVideoTap"
        @touchstart="onVideoTouchStart" @touchmove="onVideoTouchMove"
        @touchend="onVideoTouchEnd" @touchcancel="onVideoTouchCancel"></div>
    </div>
    <firmware-video v-if="kernel === 'element'" :source="src" @fallback="openShell" @close="onClose"></firmware-video>
    <div v-if="kernel === 'module' && !controlsVisible" class="v-reopen" @click="showControls" @touchend="showControls">
      <text class="v-reopen-text">显示控制栏</text>
    </div>

    <!-- 控制栏：只在唤出时存在（不存在就不会重绘，画面才不会被盖掉） -->
    <div v-if="kernel === 'module' && controlsVisible" class="vbar"
      @touchstart="onControlTouchStart" @touchend="onControlTouchEnd" @touchcancel="onControlTouchEnd">
      <div class="pill pill-primary vbtn" @click="onTogglePlay">
        <text class="pill-text-ink">{{ playing ? '暂停' : '播放' }}</text>
      </div>
      <div class="pill pill-ghost vbtn" @click="onJump(-10)">
        <text class="pill-text">-10s</text>
      </div>
      <div class="pill pill-ghost vbtn" @click="onJump(10)">
        <text class="pill-text">+10s</text>
      </div>

      <!-- 只读进度：本机没有可用的拖拽控件（内置 seekbar 的事件不带数值），
           所以这里只显示进度，跳转交给上面的 ±10 秒按钮 -->
      <div class="vprogress">
        <div class="vprogress-fill" :style="fillStyle"></div>
      </div>
      <text class="vtime">{{ timeText }}</text>

      <div class="pill pill-ghost vbtn" @click="openRateSheet">
        <text class="pill-text">{{ rateLabel }}</text>
      </div>
      <!-- 画面走哪条显示路：自动 / 贴进界面 / KMS 平面 / 独立窗口。
           放在控制栏里是因为「换一个试试」必须在画面出不来的时候也能点到 ——
           真跑不通时用户没有别的入口（设置页在另一个页面）。 -->
      <div class="pill pill-ghost vbtn" @click="openSinkSheet">
        <text class="pill-text">{{ sinkLabel }}</text>
      </div>
      <div v-if="canAlign" class="pill pill-ghost vbtn" @click="openAlignment">
        <text class="pill-text">校准</text>
      </div>
      <div class="pill pill-ghost vbtn" @click="onClose">
        <text class="pill-text">退出</text>
      </div>
    </div>

    <!-- 起播状态 / 错误：只在控制栏唤出时显示一行，免得把画面盖住 -->
    <div v-if="kernel === 'module' && controlsVisible && stateText" class="vhint">
      <text class="vhint-text">{{ stateText }}</text>
    </div>

    <!-- ================================================================
         二、系统播放器（本机实际在用的内核）

         固件里没有可加载的原生视频模块，但**有 GStreamer + Rockchip 硬解**，
         厂商示例就是：filesrc ! qtdemux ! h264parse ! mppvideodec ! waylandsink。
         这里把那条管道拉起来，再用信号给它加上「暂停 / 继续 / 停止 / 改尺寸」。
         ================================================================ -->
    <template v-if="kernel !== 'module' && kernel !== 'element'">
      <div class="vhead">
        <text class="vtitle">{{ name || '视频' }}</text>
        <div class="filler"></div>
        <text class="vtime" v-if="playState.playing">{{ elapsedText }}</text>
        <div class="pill pill-ghost" @click="goBack">
          <text class="pill-text">返回</text>
        </div>
      </div>

      <div class="vstage">
        <div class="vempty">
          <text class="vempty-text">{{ stageText }}</text>
        </div>
      </div>

      <div class="vstatus">
        <text class="vstate" :style="stateStyle">{{ stateText }}</text>
        <text class="vsrc">{{ srcFrom }}</text>
        <text v-if="kernelText" class="vsrc">{{ kernelText }}</text>
      </div>

      <div class="vactions">
        <div class="pill pill-primary vact" @click="onPlayPause">
          <text class="pill-text-ink">{{ playButtonText }}</text>
        </div>
        <div class="pill pill-ghost vact" @click="onStopVideo">
          <text class="pill-text">停止</text>
        </div>
        <div class="pill pill-ghost vact" @click="openSizeSheet">
          <text class="pill-text">{{ sizeLabel }}</text>
        </div>
        <div class="pill pill-ghost vact" @click="playAudioOnly">
          <text class="pill-text">只播声音</text>
        </div>
        <div class="pill pill-ghost vact" @click="probe">
          <text class="pill-text">{{ probing ? '探测中…' : '探测' }}</text>
        </div>
        <div class="pill pill-ghost vact" @click="openDiag">
          <text class="pill-text">诊断页</text>
        </div>
      </div>

      <div v-if="playRow" class="vplay">
        <text class="vprobe-label" :style="playRow.warn ? warnStyle : {}">{{ playRow.label }}</text>
        <text class="vprobe-value">{{ playRow.value }}</text>
      </div>

      <scroller v-if="probeRows.length" class="vprobe" scroll-direction="vertical" :show-scrollbar="true">
        <div v-for="(row, i) in probeRows" :key="i" class="vprobe-row">
          <text class="vprobe-label" :style="row.warn ? warnStyle : {}">{{ row.label }}</text>
          <text class="vprobe-value">{{ row.value }}</text>
        </div>
      </scroller>
    </template>

    <option-sheet
      v-if="sheet === 'size'"
      title="画面大小"
      :columns="3"
      :options="sizeOptions"
      :value="sizeValue"
      @select="onSizePicked"
      @close="closeSheet"
    ></option-sheet>

    <option-sheet
      v-if="sheet === 'rate'"
      title="播放倍速"
      :columns="3"
      :options="rateOptions"
      :value="rateValue"
      @select="onRatePicked"
      @close="closeSheet"
    ></option-sheet>

    <option-sheet
      v-if="sheet === 'sink'"
      title="视频画面"
      :columns="2"
      :options="sinkOptions"
      :value="String(sinkMode)"
      @select="onSinkPicked"
      @close="closeSheet"
    ></option-sheet>

    <option-sheet v-if="sheet === 'alignment'" title="视频画面位置" :columns="3"
      :options="alignmentOptions" value="" @select="onAlignmentPicked" @close="closeSheet"></option-sheet>

    <div v-if="toast" class="page-toast">
      <div class="toast-inner">
        <text class="toast-text">{{ toast }}</text>
      </div>
    </div>
    <bluetooth-prompt></bluetooth-prompt>
  </div>
</template>

<script>
/**
 * 视频页（实验室 → 视频模式进来）。
 *
 * ## 播放内核：自研 GStreamer 模块（不是第三方 .so，也不是外部播放器）
 *
 * 内核在 `jsapi/src/Video/`：运行时 dlopen 固件的 GStreamer，管道是
 * `filesrc ! qtdemux ! h264parse ! mppvideodec ! … ! waylandsink|kmssink`
 * （硬解），JS 侧通过 `services/videoNative.js` 说话。
 *
 * 画面落在哪，由**设置项 `videoSink` 显式决定**（控制栏里那个胶囊也能改，
 * 改完立刻按新方式重起）。四种取值见 `services/videoNative.js` 的 `SINK_MODES`：
 *
 *   - `0 自动`：先贴宿主主表面，不行退 KMS 平面，再不行**如实报错**（绝不另开窗口）
 *   - `1 贴进界面`（`@host`）：问宿主要 `wl_display` 与主表面，waylandsink 在上面
 *     挂子表面 —— 画面就在应用里，UI 重绘也盖不掉（CloudBrowser 用的就是这条路）
 *   - `2 KMS 平面`（`@kms`）：直接占一块 Rockchip DRM 平面，不经过任何合成器
 *   - `3 独立窗口`（`@window`）：waylandsink 自建窗口，会盖住整个界面 ——
 *     就是用户抱怨的「直接拉起了 gst 窗口」，只在排查解码器时用
 *
 * 为什么要显式选：这三条路的**失败方式完全不同**（宿主没钩子 / 没有 kmssink /
 * 没有 waylandsink），内核自己猜着降级，出来就是一句「没画面」，对不上号。
 * 交给设置之后，报错能精确到「哪一条不行」，现场四态各试一遍就有答案。
 *
 * ## 三条必须守住的纪律（真机踩出来的，不是理论）
 *
 * 1. **画面区是空的透明 div，只接点击**：帧由原生画在外面，不经 Falcon UI。
 * 2. **控制栏隐藏时绝不更新任何响应式数据**：Falcon UI 与原生共用同一块屏，
 *    页面重绘一次就把视频帧盖掉（「明明在播却整屏黑」）。所以进度读数先写进
 *    非响应式的 `this._posMs`，等控制栏唤出时再同步。
 * 3. **`play()` 返回 ok 只代表输入打开了**：几何要等解出第一帧，必须轮询
 *    `getStatus()`；拿不到 `videoW/videoH` 就算软失败，换下一个候选。
 *
 * ## 为什么现在不轮询了
 *
 * 以前 `setInterval(500ms)` 每拍两次跨线程调用（`position()` + `status()`），
 * 单核 A35 上直接抢解码线程的时间片：画面顿、控制栏迟滞。现在由内核的取样
 * 线程 4 Hz 取样，**只在控制栏可见时**推 `onPosition`，JS 一个轮询都不做，
 * 隐藏时连一个字节都不来（见 `bindEvents()`）。
 *
 * ## 没有原生模块时
 *
 * 退回系统播放器界面（外部 gst 进程 / 只播声音 / 能力探测）。模块缺失的典型
 * 原因：包里没有对应架构的 `.so`，或固件没有 GStreamer 运行库。
 */
import { getSelectedVideo, loadSettings, saveSettings } from '../../services/library.js'
import { runProbeCommands, getProbeShell, execViaShell } from '../../services/probe.js'
import videoNative from '../../services/videoNative.js'
import gstPlayer, { SIZES as GST_SIZES } from '../../services/gstPlayer.js'
import OptionSheet from '../../components/OptionSheet.vue'
import FirmwareVideo from '../../components/FirmwareVideo.vue'
import { touchPoints } from '../../utils/touch.js'
import { createVideoGesture } from '../../utils/videoGesture.js'
import bluetooth, { videoAudioDevice } from '../../services/bluetooth.js'
import BluetoothPrompt from '../../components/BluetoothPrompt.vue'

/** 探测命令：有没有播放器、有没有解码器、有没有显示面 */
const PROBE_COMMANDS = [
  ['能放视频的程序', 'ls /usr/bin /bin /usr/sbin /sbin 2>/dev/null | grep -iE "ffplay|mpv|mplayer|gst-play|gst-launch|vlc|cplayer|tinyplay" | head -20'],
  ['ffmpeg 版本', 'ffmpeg -version 2>&1 | head -3'],
  ['ffmpeg 视频解码器', 'ffmpeg -codecs 2>&1 | grep -iE "^ *DEV|h264|hevc|mpeg4|vp8|vp9|mjpeg" | head -20'],
  ['GStreamer 视频插件', 'ls /usr/lib/gstreamer-1.0/ 2>/dev/null | grep -iE "video|sink|gl|fb|kms|wayland|xv|play" | head -30'],
  ['GStreamer 视频元件', 'gst-inspect-1.0 2>/dev/null | grep -iE "videoconvert|videoscale|kmssink|fbdevsink|waylandsink|glimagesink|autovideosink|playbin" | head -20'],
  ['帧缓冲设备', 'ls -l /dev/fb* /dev/graphics/* 2>&1 | head -10'],
  ['GPU / DRM 设备', 'ls -l /dev/dri/* /dev/mali* 2>&1 | head -10'],
  ['显示服务', 'ps 2>/dev/null | grep -iE "wayland|weston|xorg|X11|display|surfaceflinger" | grep -v grep | head -10'],
  ['显示相关库', 'ls /usr/lib 2>/dev/null | grep -iE "wayland|egl|gles|drm|mali|fb|sdl|gst" | head -30'],
  ['原生视频模块的依赖库', 'ls /usr/lib/libavcodec.so* /usr/lib/libavformat.so* /usr/lib/libavutil.so* /usr/lib/libswscale.so* /usr/lib/libswresample.so* 2>&1 | head -10'],
  /* 原生模块加载不上时，这两条就是判案子的关键证据：架构对不对、文件到底在不在 */
  ['本机架构', 'uname -m; echo "--release--"; uname -r'],
  ['原生模块文件位置', 'find / -name "libjsapi_better_video.so" 2>/dev/null | head -5; echo "--baigei--"; find / -name "libjsapi_baigei.so" 2>/dev/null | head -5'],
  ['原生模块的 ABI（第 5 字节 01=32 位 / 02=64 位）', 'for n in libjsapi_baigei libjsapi_better_video; do f=$(find / -name "$n.so" 2>/dev/null | head -1); echo "$n -> ${f:-（没找到）}"; if [ -n "$f" ]; then head -c 5 "$f" | od -An -tx1; fi; done; echo "--LONG_BIT--"; getconf LONG_BIT 2>/dev/null; echo "--uname--"; uname -m'],
  ['机器上的视频文件', 'find /userdisk -maxdepth 4 -type f \\( -iname "*.mp4" -o -iname "*.mkv" -o -iname "*.avi" -o -iname "*.mov" -o -iname "*.flv" \\) 2>/dev/null | head -10']
]

/** 有没有可用的外部播放器（没有原生模块时的兜底） */
const SHELL_PLAYER_COMMAND = 'command -v gst-play-1.0 >/dev/null 2>&1 && echo gst-play-1.0; ' +
  'command -v gst-launch-1.0 >/dev/null 2>&1 && echo gst-launch-1.0; echo "@@END"'

const RATE_CHOICES = [0.5, 0.75, 1, 1.25, 1.5, 2]
const CONTROLS_IDLE_MS = 3000
const ALIGNMENT_OPTIONS = [
  { value: '-32', label: '上移 32 px' }, { value: '-8', label: '上移 8 px' },
  { value: 'reset', label: '恢复自动' }, { value: '8', label: '下移 8 px' },
  { value: '32', label: '下移 32 px' }, { value: 'fit', label: '重置缩放' }
]

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 毫秒 → mm:ss */
function formatTime(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return (m < 10 ? '0' + m : String(m)) + ':' + (s < 10 ? '0' + s : String(s))
}

export default {
  name: 'video',
  components: { OptionSheet, FirmwareVideo, BluetoothPrompt },
  data() {
    return {
      /** 播放内核：'' 未定 / 'module' 原生 / 'shell' 外部播放器 / 'none' 都没有 */
      kernel: '',
      /** 视频路径 */
      src: '',
      name: '',
      srcFrom: '尚未取到路径',

      /* ---------- 原生内核的运行状态 ---------- */
      controlsVisible: true,
      /** 起播中（避免连点） */
      starting: false,
      /** 只有控制栏唤出时才同步这些字段（见文件头纪律 2） */
      playing: false,
      posMs: 0,
      durMs: 0,
      rate: 1,
      alignmentY: 0,
      canAlign: false,
      volume: 70,
      /**
       * 画面走哪条显示路（设置里的 `videoSink`，取值见 `videoNative.SINK_MODES`）。
       * 0 自动 / 1 贴进界面 / 2 KMS 平面 / 3 独立窗口。
       *
       * 内核**不再自己猜降级**：这里说走哪条就走哪条，做不到就原样报错回家。
       * 以前是「布尔 + 内核自动降级」，降级一次要重新编译装机才能看出是哪一步失败。
       */
      sinkMode: 0,
      /** 起播/报错的一句话 */
      stateText: '',
      /* 这一轮用的是哪条管道（waylandsink@host / kmssink / …），以及贴宿主表面
         失败的具体原因 —— 真机上「没画面」时，这两句就是唯一的线索 */
      kernelText: '',
      /** 本机环境（架构 / 用户态位宽 / 模块安装位置 / 模块 ELF 位宽） */
      env: null,
      /** 原生模块 import 失败的原因（视频模块加载不上时的唯一证据） */
      moduleError: '',

      /* ---------- 系统播放器（本机实际内核） ---------- */
      /** 播放器状态（由 gstPlayer 广播过来） */
      playState: { playing: false, paused: false, elapsedMs: 0, variant: '', size: 'full' },
      /** 画面大小预设 */
      sizeValue: 'full',

      /* ---------- 探测 ---------- */
      probing: false,
      probeRows: [],
      playRow: null,

      sheet: '',
      toast: '',
      toastTimer: null
    }
  },
  computed: {
    /** 画面区高度：控制栏唤出时收缩，隐藏时铺满 */
    fbStyle() {
      return { height: this.controlsVisible ? '74vh' : '90vh' }
    },
    alignmentOptions() { return ALIGNMENT_OPTIONS },
    percent() {
      if (!(this.durMs > 0)) return 0
      const p = (this.posMs / this.durMs) * 100
      return Math.max(0, Math.min(100, p))
    },
    fillStyle() {
      return { width: Math.round(this.percent) + '%' }
    },
    timeText() {
      return formatTime(this.posMs) + ' / ' + formatTime(this.durMs)
    },
    durationSec() {
      return Math.max(0, Math.round(this.durMs / 1000))
    },
    rateLabel() {
      return (Number(this.rate) || 1) + 'x'
    },
    /** 控制栏那个小胶囊：当前画面走哪条路（点开可以换） */
    sinkLabel() {
      return videoNative.sinkModeLabel(this.sinkMode)
    },
    sinkOptions() {
      const out = []
      const list = videoNative.SINK_MODES || []
      for (let i = 0; i < list.length; i++) {
        out.push({ value: String(list[i].value), label: list[i].label })
      }
      out.push({ value: '4', label: '固件视频组件' })
      return out
    },
    rateValue() {
      return String(this.rate)
    },
    rateOptions() {
      const out = []
      for (let i = 0; i < RATE_CHOICES.length; i++) {
        out.push({ value: String(RATE_CHOICES[i]), label: RATE_CHOICES[i] + 'x' })
      }
      return out
    },
    /** 画面区中间那行字：说明现在能不能看、为什么 */
    stageText() {
      if (!this.src) return '请从曲库中选择一个视频文件'
      if (this.kernel === 'none') {
        return '没有可用的视频内核 —— 这台机器既加载不了原生模块，也没有 gst 播放器'
      }
      if (this.kernel === '') return '正在检查播放内核…（最多等 4 秒）'
      if (this.playState.playing && !this.playState.paused) {
        return '已交给系统播放器（' + (this.playState.variant || 'gst') + '）—— 画面在它自己的窗口里'
      }
      if (this.playState.paused) return '已暂停（画面停在当前帧，点「继续」接着放）'
      return '点下面的「播放」开始；本页只负责发命令，画面由系统播放器直接输出'
    },
    /** 点播放/暂停之后按钮上写什么 */
    playButtonText() {
      if (this.playState.playing && !this.playState.paused) return '暂停'
      if (this.playState.paused) return '继续'
      return '播放'
    },
    /** 已播时长（mm:ss）—— 只能按时钟算：gst 侧拿不到 position */
    elapsedText() {
      const total = Math.floor((this.playState.elapsedMs || 0) / 1000)
      const m = Math.floor(total / 60)
      const sec = total % 60
      return (m < 10 ? '0' + m : String(m)) + ':' + (sec < 10 ? '0' + sec : String(sec))
    },
    sizeOptions() {
      return GST_SIZES.map((s) => ({ value: s.value, label: s.label }))
    },
    sizeLabel() {
      const hit = GST_SIZES.filter((s) => s.value === this.sizeValue)[0]
      return hit ? hit.label : '大小'
    },
    stateStyle() {
      return this.stateText ? { color: '#f7c948' } : {}
    },
    controlsCanHide() {
      return this.kernel === 'module' && this.controlsVisible &&
        this.playing && !this.starting && !this.stateText && !this.sheet
    },
    warnStyle() {
      return { color: '#f7c948' }
    }
  },
  watch: {
    controlsCanHide() { this.scheduleControlsHide() }
  },
  mounted() {
    this._closed = false
    this._posMs = 0
    this._durMs = 0
    this._elapsedTick = null
    this._offGst = gstPlayer.on('change', (snap) => {
      this.playState = snap
    })
    this._audioRouteKey = this.audioRouteKey(bluetooth.snapshot())
    this._offBluetooth = bluetooth.on('change', (snapshot) => this.onBluetoothChange(snapshot))
    this.resolveSource()
    this.boot().catch((err) => {
      if (!this._closed) this.stateText = '视频起播失败：' + String(err && err.message || err)
    })
  },
  beforeDestroy() {
    this._closed = true
    if (this._offGst) this._offGst()
    if (this._offBluetooth) this._offBluetooth()
    this._offGst = null
    this.stopElapsedTick()
    /* 离开页面必须停：gst 是独立进程，不停就会一直在后台出声 / 占屏 */
    this.teardown()
    if (this.toastTimer) {
      clearTimeout(this.toastTimer)
      this.toastTimer = null
    }
  },
  methods: {
    /* ---------------- 启动 ---------------- */

    /** 自动模式优先使用随包的 VideoBridge。用户也可直接选固件组件或系统播放器。 */
    async boot() {
      const settings = await loadSettings()
      if (this._closed) return
      this.alignmentY = Math.max(-127, Math.min(127, Math.round(Number(settings.videoAlignmentY)) || 0))
      if (!this.src) {
        this.kernel = 'none'
        return
      }
      if (Number(settings.videoSink) === 4) {
        this.kernel = 'element'
        return
      }
      this.sinkMode = videoNative.normalizeSinkMode(settings.videoSink)
      if (settings.nativeVideo === true) {
        const hasModule = await videoNative.available(4000)
        if (this._closed) return
        if (hasModule) {
          this.kernel = 'module'
          await this.$nextTick()
          if (this._closed) return
          const ok = await this.startPlay()
          if (!ok && !this._closed && this.sinkMode === 0) this.kernel = 'element'
          return
        }
        this.moduleError = videoNative.lastError()
        if (this.sinkMode === 0) {
          this.kernel = 'element'
          return
        }
      } else {
        this.moduleError = '未启用（设置 → 实验室 → 原生视频内核）'
      }

      await this.openShell(this.moduleError)
    },

    async openShell(reason) {
      if (this._closed || this._openingShell) return
      this._openingShell = true
      this.kernel = ''
      const hasShell = await this.withTimeout(this.hasShellPlayer(), 3000, false)
      if (this._closed) return
      await gstPlayer.cleanup()
      if (this._closed) return
      this.kernel = hasShell ? 'shell' : 'none'
      this.stateText = hasShell
        ? '系统播放器：点「播放」开始 —— 可暂停、可停止、可改画面大小'
        : '没有检测到系统播放器，可选择「只播声音」'

      /* 上一次可能还有残留的播放进程（离开页面时杀过，但崩溃/断电不一定），
         这里清一次，避免一进页面就有声音从后台冒出来 */
      gstPlayer.setSize(this.sizeValue)
      this.playRow = reason ? { label: '播放方式', value: reason, warn: true } : null
      this._openingShell = false
    },

    /** 给一个 Promise 加超时（超时返回 fallback，绝不把界面吊死） */
    withTimeout(promise, ms, fallback) {
      return Promise.race([
        Promise.resolve(promise).catch(() => fallback),
        new Promise((resolve) => setTimeout(() => resolve(fallback), ms))
      ])
    },

    async hasShellPlayer() {
      const shell = await getProbeShell()
      if (!shell) return false
      const out = await execViaShell(shell, SHELL_PLAYER_COMMAND)
      return /gst-play-1\.0|gst-launch-1\.0/.test(String(out || ''))
    },

    /* ---------------- 原生内核：起播 ---------------- */

    /**
     * 带候选与重试的起播（douyin 的 `startWithFallback`）。
     *
     * 本地文件只有它自己一个候选，`http(s)` 地址会展开成多条等价入口 ——
     * 每次重新请求会重抽 CDN 落点主机，总有一次落到能连上的那台。
     *
     * 关键细节（对方真机实测，照抄）：
     *   - **换候选前必须 `stop()` 再等 350ms**，否则上一路的输入没关干净，
     *     模块会返回 `ok:true` 而几何为空 → 黑屏；
     *   - `ok:false` 与「ok 但没有几何」都要往后走，不能只判前一种；
     *   - 失败过的**主机**进黑名单沉底（不删，可能是临时抖动）；
     *   - 整轮有总预算（20 秒），超了就别再试，直接报错。
     */
    async startPlay(route) {
      if (this._closed || this.starting || !this.src) return false
      this.clearVideoGesture()
      this.canAlign = false
      this._opened = false
      this.starting = true
      this.stateText = '正在起播…'
      const deadline = Date.now() + 20000
      let lastError = ''
      let done = false

      try {
        const audioDevice = route === undefined ? await this.withTimeout(videoAudioDevice(), 4000, '') : route
        if (this._closed) return false
        const candidates = videoNative.orderByHostHealth(videoNative.playUrlCandidates(this.src))
        const geom = {
          screenW: videoNative.SCREEN_W,
          screenH: videoNative.SCREEN_H,
          rectX: 0,
          rectY: 0,
          rectW: videoNative.SCREEN_W,
          rectH: this.controlsVisible
            ? videoNative.RECT_WITHBAR.rectH
            : videoNative.RECT_WITH_REOPEN.rectH,
          rate: this.rate,
          volume: this.volume,
          audioDevice,
          alignmentY: this.alignmentY,
          hostSurface: this.sinkMode === 1,
          controls: this.controlsVisible,
          /* 显示后端：内核照这个走，不再自己猜降级 */
          sinkMode: this.sinkMode
        }

        for (let i = 0; i < candidates.length && i < 8 && Date.now() < deadline && !done; i++) {
          const url = candidates[i]
          for (let attempt = 0; attempt < 2 && Date.now() < deadline && !done; attempt++) {
            if (this._closed) return false
            if (attempt > 0 || i > 0) {
              try { await videoNative.stop() } catch (err) { /* 忽略 */ }
              await sleep(350)
            }
            if (this._closed) return false
            const result = await videoNative.play(Object.assign({ path: url }, geom))
            if (this._closed) return false
            if (!result || !result.ok) {
              lastError = (result && result.error) || 'play-failed'
              continue
            }
            const waitMs = Math.min(6000, Math.max(0, deadline - Date.now()))
            const frame = await videoNative.waitFirstFrame({
              initial: result,
              timeoutMs: waitMs,
              cancelled: () => this._closed,
              read: () => videoNative.status()
            })
            if (this._closed) return false
            if (frame.ok) {
              done = true
              this._videoAudioDevice = audioDevice
              this._opened = true
              this.stateText = ''
              const backend = result.backend || ''
              this.kernelText = [backend, result.hostNote].filter(Boolean).join(' · ')
              if (/@(?:host|kms)$/.test(backend)) {
                const info = await videoNative.info()
                if (this._closed) return false
                this._videoGesture = createVideoGesture()
                this.canAlign = true
                this._videoSize = {
                  w: info && info.screenW || videoNative.SCREEN_W,
                  h: info && info.screenH || videoNative.SCREEN_H,
                  videoW: frame.w,
                  videoH: frame.h
                }
              }
              this.playing = true
              this.durMs = Number(result.durationMs) || (await videoNative.duration()) || 0
              this._durMs = this.durMs
              this._posMs = 0
              this.posMs = 0
              await this.bindEvents()
              break
            }
            lastError = frame.error || '未取得视频画面尺寸'
            videoNative.markHostBad(url, lastError)
            /* 这条候选已经判死，换下一个（不再对它重试） */
            break
          }
        }
      } catch (err) {
        lastError = String(err && err.message || err)
      } finally {
        this.starting = false
      }

      if (!done) {
        if (this._closed) return false
        this.unbindEvents()
        await videoNative.stop()
        if (this._closed) return false
        this.playing = false
        /* 失败时把内核能力一并报出来：分辨「硬解不在」「显示元件不在」「符号/版本不对」 */
        let caps = ''
        try { caps = await videoNative.capabilities() } catch (err) { caps = '' }
        this.stateText = '放不出来：' + (lastError || '未知原因') +
          (caps ? '｜' + caps : '') +
          '（点上面「' + this.sinkLabel + '」换个画面方式再试）'
        this.showToast('视频起播失败')
      }
      return done
    },

    /* ---------------- 原生内核：事件与控制 ---------------- */

    /**
     * 订阅内核推上来的事件（**不再轮询**）。
     *
     * 以前是 `setInterval(500ms)` → 每拍两次跨线程调用（`position()` + `status()`），
     * 一次往返就是一次 Promise + 一次 Bson 编解码。词典笔是单核 A35，这点开销
     * 直接吃掉解码线程的时间片 —— 画面一顿一顿的，控制栏还跟着迟滞。
     *
     * 现在由内核自己 4 Hz 取样，只在**控制栏可见**时推 `onPosition`；JS 侧
     * 一次轮询都不做，隐藏时连一个字节都不来。事件都在 JS 线程执行，这里
     * 直接写响应式字段是安全的。
     */
    async bindEvents() {
      if (this._closed || this.kernel !== 'module' || this._videoOff) return
      const offs = []
      this._videoOff = offs
      const on = async (topic, handler) => {
        if (this._videoOff !== offs) return
        try {
          const token = await videoNative.on(topic, (payload) => {
            if (!this._closed && this._videoOff === offs) handler(payload)
          })
          if (this._videoOff !== offs) {
            await videoNative.off(topic, token)
            return
          }
          if (token !== null && token !== undefined) offs.push([topic, token])
        } catch (err) { /* 订阅失败不影响播放 */ }
      }

      await on('onPosition', (payload) => {
        const ms = Number(payload && payload.ms) || 0
        this._posMs = ms
        if (!this._durMs && payload && Number(payload.durMs) > 0) this._durMs = Number(payload.durMs)
        /* 控制栏隐藏时不写响应式字段：任何一次重绘都会盖掉原生刚画上去的帧 */
        if (!this.controlsVisible) return
        this.posMs = ms
        if (this._durMs) this.durMs = this._durMs
        if (payload && typeof payload.playing === 'boolean') this.playing = payload.playing
      })

      await on('onState', (payload) => {
        const state = String((payload && payload.state) || '')
        if (state === 'playing') {
          this.playing = true
          this.stateText = ''
        } else if (state === 'paused') {
          this.playing = false
        } else if (state === 'stopped') {
          this.playing = false
        }
      })

      await on('onComplete', (payload) => {
        this.playing = false
        this._posMs = Number(payload && payload.ms) || this._durMs
        this.posMs = this._posMs
        this.stateText = '播放完毕'
      })

      await on('onView', (payload) => {
        /* 内核已经把画面摆好了，这里只记下矩形给排错用（不参与布局） */
        if (payload && Number(payload.w) > 0) this._videoRect = {
          x: Number(payload.x) || 0,
          y: Number(payload.y) || 0,
          w: Number(payload.w) || 0,
          h: Number(payload.h) || 0
        }
      })

      await on('onInfo', (payload) => {
        if (payload && Number(payload.durMs) > 0) {
          this._durMs = Number(payload.durMs)
          if (this.controlsVisible) this.durMs = this._durMs
        }
      })
    },

    /** 退订（页面销毁、切换音源都要调，否则事件会打到已卸载的组件上） */
    unbindEvents() {
      const offs = this._videoOff
      this._videoOff = null
      if (!offs || !offs.length) return
      offs.forEach((pair) => {
        try { videoNative.off(pair[0], pair[1]) } catch (err) { /* 退出时忽略 */ }
      })
    },

    audioRouteKey(snapshot) {
      return [snapshot.connected, snapshot.mac, snapshot.manual, snapshot.answer].join('|')
    },

    onBluetoothChange(snapshot) {
      const key = this.audioRouteKey(snapshot)
      if (key === this._audioRouteKey) return
      this._audioRouteKey = key
      if (!this._opened || this.kernel !== 'module' || this._closed) return
      this._audioRouteDirty = true
      this.updateVideoAudio()
    },

    async updateVideoAudio() {
      if (this._audioRouteBusy || this.starting) return
      this._audioRouteBusy = true
      try {
        while (this._audioRouteDirty && !this._closed && this.kernel === 'module') {
          this._audioRouteDirty = false
          const route = await this.withTimeout(videoAudioDevice(), 4000, '')
          if (this._closed || this.kernel !== 'module' || this.starting) return
          if (route === this._videoAudioDevice) continue
          const status = await videoNative.status()
          if (this._closed || this.kernel !== 'module' || this.starting) return
          const position = status.ok ? status.positionMs : this._posMs
          const paused = status.ok ? status.paused : !this.playing
          const view = this._shownViewport
          if (!await this.startPlay(route) || this._closed) return
          if (position > 0) await videoNative.seek(position)
          if (paused) await videoNative.pause()
          if (this._videoGesture && view) {
            this._videoGesture = createVideoGesture(view)
            this._shownViewport = view
            this._pendingViewport = view
            this.flushVideoViewport()
          }
        }
      } catch (err) {
        if (!this._closed) this.showToast('切换视频音频失败')
      } finally {
        this._audioRouteBusy = false
      }
    },

    onVideoTap() {
      if (Date.now() >= (this._ignoreVideoClickUntil || 0)) this.toggleControls()
    },

    onVideoTouchStart(event) {
      this._ignoreVideoClickUntil = 0
      this._videoTouchActive = true
      this.stopControlsHide()
      if (this._videoGesture) this._videoGesture.begin(touchPoints(event))
    },

    onVideoTouchMove(event) {
      if (!this._videoGesture) return
      const size = this._videoSize
      const view = this._videoGesture.move(touchPoints(event), {
        w: size.w, h: size.h - Math.round(size.h * (this.controlsVisible ? 0.26 : 0.1)),
        videoW: size.videoW, videoH: size.videoH
      })
      if (view) {
        this._ignoreVideoClickUntil = Date.now() + 350
        this._pendingViewport = view
        this.flushVideoViewport()
      }
    },

    onVideoTouchEnd(event) {
      const remaining = touchPoints(event, true)
      const moved = this._videoGesture && this._videoGesture.end(remaining)
      if (remaining.length || !this._videoTouchActive) return
      this._videoTouchActive = false
      const now = Date.now()
      if (!moved && now >= (this._ignoreVideoClickUntil || 0)) this.toggleControls()
      this._ignoreVideoClickUntil = now + 350
      this.scheduleControlsHide()
    },

    onVideoTouchCancel() {
      this._videoTouchActive = false
      if (this._videoGesture) this._videoGesture.cancel()
      this._ignoreVideoClickUntil = Date.now() + 350
      this.scheduleControlsHide()
    },

    clearVideoGesture() {
      this._videoTouchActive = false
      this._videoGesture = null
      this._shownViewport = null
      this._videoSize = null
      this._pendingViewport = null
      clearTimeout(this._viewportTimer)
      this._viewportTimer = null
    },

    flushVideoViewport() {
      if (this._closed || this._viewportTimer != null || this._viewportBusy || !this._pendingViewport) return
      this._viewportTimer = setTimeout(async () => {
        this._viewportTimer = null
        const view = this._pendingViewport
        const gesture = this._videoGesture
        if (this._closed || !view || !gesture) return
        this._pendingViewport = null
        this._viewportBusy = true
        try {
          const result = await videoNative.setViewport(view)
          if (this._videoGesture === gesture && (!result || !result.ok)) {
            this.clearVideoGesture()
            this.showToast('此固件的原生输出暂不支持视频缩放')
          } else if (this._videoGesture === gesture) this._shownViewport = view
        } finally {
          this._viewportBusy = false
          this.flushVideoViewport()
        }
      }, 34)
    },

    onControlTouchStart() {
      this._controlTouchActive = true
      this.stopControlsHide()
    },

    onControlTouchEnd() {
      this._controlTouchActive = false
      this.scheduleControlsHide()
    },

    stopControlsHide() {
      clearTimeout(this._controlsHideTimer)
      this._controlsHideTimer = null
    },

    canAutoHideControls() {
      return !this._closed && this.controlsCanHide &&
        !this._videoTouchActive && !this._controlTouchActive
    },

    scheduleControlsHide() {
      this.stopControlsHide()
      if (!this.canAutoHideControls()) return
      const timer = setTimeout(() => {
        if (this._controlsHideTimer !== timer) return
        this._controlsHideTimer = null
        if (this.canAutoHideControls()) this.toggleControls()
      }, CONTROLS_IDLE_MS)
      this._controlsHideTimer = timer
    },

    /** 轻点画面切换控制栏，也可以用底部的固定入口打开。 */
    showControls() {
      if (!this.controlsVisible) this.toggleControls()
    },

    async toggleControls() {
      if (this._closed || this.kernel !== 'module') return
      if (this._videoGesture) this._videoGesture.cancel()
      this.controlsVisible = !this.controlsVisible
      this._controlTouchActive = false
      if (this.controlsVisible) {
        /* 先把数据补上再重绘，避免出现一帧空白 */
        this.posMs = this._posMs
        this.durMs = this._durMs
      }
      /* 收起控制栏 = 画面铺满 + 内核停止推位置事件（一个字节都不来） */
      await videoNative.setControls(this.controlsVisible)
    },

    async onTogglePlay() {
      if (this.kernel !== 'module' || this.starting) return
      if (!this._opened) return this.startPlay()
      if (this.playing) {
        const r = await videoNative.pause()
        if (r && r.ok === false) return this.showToast('暂停失败：' + (r.error || '未知'))
        this.playing = false
        return
      }
      /* 播完了再点播放 = 从头来 */
      if (this._durMs > 0 && this._posMs >= this._durMs - 500) {
        await videoNative.seek(0)
        this._posMs = 0
        this.posMs = 0
      }
      const r = await videoNative.resume()
      if (r && r.ok === false) return this.showToast('继续播放失败：' + (r.error || '未知'))
      this.playing = true
      await this.bindEvents()
    },

    async onJump(seconds) {
      if (this.kernel !== 'module' || this.starting) return
      this.scheduleControlsHide()
      let target = Math.max(0, this._posMs + seconds * 1000)
      if (this._durMs > 0) target = Math.min(target, this._durMs)
      const r = await videoNative.seek(target)
      if (r && r.ok === false) {
        this.showToast('跳转失败：' + (r.error || '未知'))
        return
      }
      this._posMs = target
      this.posMs = target
    },

    async onClose() {
      this._closed = true
      await this.teardown()
      this.goBack()
    },

    async teardown() {
      if (this._released) return
      this._released = true
      this.stopControlsHide()
      this.clearVideoGesture()
      this.unbindEvents()
      if (this.kernel === 'module') {
        try { await videoNative.stop() } catch (err) { /* 忽略 */ }
      }
      if (this.kernel === 'shell') {
        try { await gstPlayer.stop() } catch (err) { /* 退出时忽略 */ }
      }
      this.playing = false
    },

    /* ---------------- 倍速 ---------------- */

    openRateSheet() {
      this.sheet = 'rate'
    },

    /* ---------------- 显示方式（画面落在哪） ---------------- */

    openSinkSheet() {
      this.sheet = 'sink'
    },

    openAlignment() {
      this.sheet = 'alignment'
    },

    async onAlignmentPicked(value) {
      if (value === 'fit') {
        this.sheet = ''
        if (this._videoGesture) {
          this._videoGesture = createVideoGesture()
          this._pendingViewport = { zoom: 1, x: 0, y: 0 }
          this.flushVideoViewport()
        }
        return
      }
      const y = value === 'reset' ? 0 : Math.max(-127, Math.min(127, this.alignmentY + Number(value)))
      if (!isFinite(y)) return
      const result = await videoNative.setAlignment(y)
      if (!result || !result.ok) return this.showToast('当前输出不支持位置校准')
      this.alignmentY = y
      this.sheet = ''
      try { await saveSettings({ videoAlignmentY: y }) } catch (err) { this.showToast('位置仅应用于本次播放') }
    },

    /**
     * 换显示后端并**立刻按新方式重起**。
     *
     * 只改设置不重起没有意义：画面已经按旧方式摆在那儿了，用户看不出区别，
     * 会以为没生效。这里先停掉当前这一路（stop 会把管道推到 NULL、让出 DRM），
     * 再按新后端 re-play —— 失败就把原因留在状态行上。
     */
    async onSinkPicked(value) {
      this.sheet = ''
      if (this.starting || this._closed) return
      if (String(value) === '4') {
        try { await saveSettings({ videoSink: 4 }) } catch (err) { /* 仍可本次使用 */ }
        if (this._closed) return
        this.clearVideoGesture()
        this.unbindEvents()
        await videoNative.stop()
        if (!this._closed) this.kernel = 'element'
        return
      }
      const next = videoNative.normalizeSinkMode(value)
      if (next === this.sinkMode && this.playing) return
      this.sinkMode = next
      try { await saveSettings({ videoSink: next }) } catch (err) { /* 存不下不影响本次播放 */ }
      if (this._closed) return
      if (this.kernel !== 'module' || !this.src) return
      this.clearVideoGesture()
      this.stateText = '正在切换到「' + videoNative.sinkModeLabel(next) + '」…'
      try { await videoNative.stop() } catch (err) { /* 忽略 */ }
      await sleep(350)
      this.playing = false
      const ok = await this.startPlay()
      if (!ok && !this._closed && next === 0) this.kernel = 'element'
    },

    closeSheet() {
      this.sheet = ''
    },

    async onRatePicked(value) {
      this.sheet = ''
      const rate = Number(value) || 1
      this.rate = rate
      if (this.kernel !== 'module') return
      const r = await videoNative.setRate(rate)
      if (r && r.ok === false) this.showToast('倍速失败：' + (r.error || '未知'))
    },

    /* ---------------- 路径解析 ---------------- */

    /**
     * 解析「要放哪个视频」。
     *
     * 真机上踩过的坑：第一版只读 `$page.params`，取不到 → 点视频进来只显示
     * 「没有视频路径」。这台设备的机制是页面生命周期 `onLoad(options)` /
     * `onNewOptions(options)`（存在 `this.options`），但那属于框架内部约定。
     * 所以现在按可靠程度依次尝试，并把命中的来源写在界面上。
     */
    resolveSource() {
      const tried = []
      let page = null
      try {
        page = this.$page || null
      } catch (err) {
        page = null
      }

      const picked = getSelectedVideo()
      if (picked && picked.path) {
        this.src = String(picked.path)
        this.name = String(picked.name || this.src.split('/').pop() || '')
        this.srcFrom = '来源：首页选中的条目（模块状态）'
        return
      }
      tried.push('模块状态=空')

      let options = null
      try {
        options = page && page.options ? page.options : null
      } catch (err) {
        options = null
      }
      if (options && options.path) {
        this.src = String(options.path)
        this.name = String(options.name || this.src.split('/').pop() || '')
        this.srcFrom = '来源：$page.options（页面启动参数）'
        return
      }
      tried.push('$page.options=' + (options ? '无 path' : '无'))

      let params = null
      let query = null
      try { params = page && page.params ? page.params : null } catch (err) { params = null }
      try { query = ($falcon && $falcon.query) || null } catch (err) { query = null }
      const fromParams = (params && params.path) || (query && query.path) || ''
      if (fromParams) {
        this.src = String(fromParams)
        this.name = String((params && params.name) || (query && query.name) || this.src.split('/').pop() || '')
        this.srcFrom = '来源：$page.params / $falcon.query'
        return
      }
      tried.push('$page.params=无')

      this.src = ''
      this.srcFrom = '三条来源都取不到（' + tried.join('，') + '）—— 请把这一行反馈'
      /* 原生内核模式下控制栏会显示这行字；这里必须先写好，
         否则「取不到路径」会表现成一片安静的黑屏 */
      this.stateText = '没有拿到视频路径 —— 请看「来源」那一行'
    },

    /* ---------------- 兜底路线 ---------------- */

    goBack() {
      try {
        if (this.$page && this.$page.finish) {
          this.$page.finish()
          return
        }
      } catch (err) { /* 兜底 */ }
      $falcon.navTo('index', {})
    },

    openDiag() {
      $falcon.navTo('page', { from: 'video' })
    },

    /**
     * 退化路线：只用音频引擎播这个视频文件的**音轨**。
     * 这条链路是现成的（AudioBridge → ffmpeg 解音轨 → aplay）。
     */
    async playAudioOnly() {
      if (!this.src) {
        this.showToast('没有视频路径')
        return
      }
      if (this.kernel === 'shell') await this.onStopVideo()
      const player = (await import('../../services/player.js')).default
      if (this._closed) return
      const track = { path: this.src, name: this.name || this.src.split('/').pop() }
      player.setPlaylist([track], 0, true)
      this.showToast('已交给音频引擎播音轨，用首页的悬浮条控制')
    },

    /* ---------------- 系统播放器：播放 / 暂停 / 停止 / 大小 ---------------- */

    /**
     * 播放 / 暂停 / 继续 三态一个按钮。
     *
     * 暂停靠 `SIGSTOP` 冻住整个 gst 进程（画面和声音一起停、不会重头），
     * 继续靠 `SIGCONT`。**没有 seek** —— gst-launch 不接受起点参数，
     * 想要拖进度只能上原生模块（本机不通）。
     */
    async onPlayPause() {
      if (!this.src) {
        this.playRow = { label: '无法播放', value: '没有视频路径（看上面那行「来源」）', warn: true }
        return
      }
      if (this.playState.playing && !this.playState.paused) {
        const ok = await gstPlayer.pause()
        this.stopElapsedTick()
        if (!ok) this.showToast('暂停失败（进程可能已经退出）')
        return
      }
      if (this.playState.paused) {
        const ok = await gstPlayer.resume()
        if (!ok) for (const i of [0]) this.showToast('继续失败，已重新起播')
        this.startElapsedTick()
        if (!ok) return this.startFromScratch()
        return
      }
      await this.startFromScratch()
    },

    /** 从 0 开始拉一条新管道（三种候选自动降级） */
    async startFromScratch() {
      this.playRow = { label: '系统播放器', value: '正在起播…', warn: false }
      const audioDevice = await this.withTimeout(videoAudioDevice(), 4000, '')
      if (this._closed) return
      const result = await gstPlayer.play(this.src, { size: this.sizeValue, audioDevice })
      if (result.ok) {
        this.playRow = {
          label: '播放中 · 管道 ' + result.variant,
          value: '画面大小参数：' + (result.geometry || '（sink 不接受，交给它自己）'),
          warn: false
        }
        this.startElapsedTick()
        return
      }
      this.stopElapsedTick()
      this.playRow = {
        label: '三种管道都没起来',
        value: (result.log || result.error || '（没有输出）').slice(0, 300),
        warn: true
      }
      this.showToast('起播失败，看下面那行日志')
    },

    async onStopVideo() {
      this.stopElapsedTick()
      await gstPlayer.stop()
      this.playRow = null
      this.showToast('已停止')
    },

    openSizeSheet() {
      this.sheet = 'size'
    },

    /**
     * 换画面大小。
     *
     * sink 的窗口尺寸是**建窗口那一刻定死的**，进程里改不了，所以只能重新拉起 ——
     * 也就是说**进度会回到 0**。这一点必须写在界面上，不能让用户以为「拖一下就行」。
     */
    async onSizePicked(value) {
      this.sheet = ''
      this.sizeValue = gstPlayer.setSize(value)
      const hit = GST_SIZES.filter((s) => s.value === this.sizeValue)[0]
      this.showToast('画面大小：' + (hit ? hit.label : value))
      if (!this.playState.playing && !this.playState.paused) return
      await this.startFromScratch()
      this.showToast('已按新尺寸重新起播（会从头开始）')
    },

    /* ---------------- 已播时钟（gst 侧拿不到 position） ---------------- */

    startElapsedTick() {
      this.stopElapsedTick()
      this._elapsedTick = setInterval(() => {
        if (!this.playState.playing) return
        this.playState = gstPlayer.snapshot()
      }, 1000)
    },

    stopElapsedTick() {
      if (this._elapsedTick) {
        clearInterval(this._elapsedTick)
        this._elapsedTick = null
      }
    },

    async probe() {
      if (this.probing) return
      this.probing = true
      this.probeRows = []
      /* 第一行永远是内核能力：它比一行行 shell 探测更直接地说明「缺什么」 */
      try {
        const caps = await videoNative.capabilities()
        if (caps) this.probeRows = [{ label: '内核能力', value: caps }]
      } catch (err) { /* 探测本身失败不影响后面的 shell 探测 */ }
      try {
        await runProbeCommands(PROBE_COMMANDS, {
          emptyText: '（无输出）',
          onProgress: (rows) => {
            this.probeRows = this.probeRows.concat(rows)
          }
        })
      } catch (err) {
        this.probeRows = [{
          label: '探测失败',
          value: (err && err.message) ? err.message : String(err),
          warn: true
        }]
      } finally {
        this.probing = false
      }
    },

    showToast(message) {
      if (this.toastTimer) clearTimeout(this.toastTimer)
      this.toast = message
      this.toastTimer = setTimeout(() => {
        this.toast = ''
        this.toastTimer = null
      }, 2200)
    }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";
@import "layout.less";

/*
 * 视频页骨架：它**不是列表页**（没有左导航、没有卡片列表），
 * 所以只借 base.less 的 .page，用自己的 `v*` 前缀写全。
 */
.vpage {
  position: relative;
  overflow: hidden;
  background-color: #000000;
}

/* 原生画面区：纯点击区，不放任何内容 —— 帧是原生直接写 fb 的 */
.vfb {
  position: relative;
  width: 100%;
  background-color: transparent;
}

.v-hole {
  width: 100%;
  background-color: transparent;
}

.v-hit {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background-color: transparent;
}

.v-reopen {
  height: 10vh;
  width: 100vw;
  align-items: center;
  justify-content: center;
  background-color: @surface;
}

.v-reopen-text {
  font-size: @fs-xs;
  color: @text;
}

/* 控制栏：高 26vh，正好是画面收缩后让出来的那一截（见 RECT_WITHBAR） */
.vbar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  box-sizing: border-box;
  height: 26vh;
  padding: 0 2vh;
  background-color: #14151a;
  display: flex;
  flex-direction: row;
  align-items: center;
}

.vbtn {
  margin-right: 1.2vh;
}

.vtime {
  margin-left: 1.2vh;
  margin-right: 1.2vh;
  font-size: @fs-xs;
  color: @text-dim;
}

/* 只读进度条 */
.vprogress {
  flex: 1;
  box-sizing: border-box;
  height: 1.6vh;
  border-radius: @r-pill;
  background-color: @surface-3;
  margin-left: 1.2vh;
  margin-right: 1.2vh;
  overflow: hidden;
}

.vprogress-fill {
  height: 1.6vh;
  border-radius: @r-pill;
  background-color: @accent;
}

.vhint {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 26vh;
  box-sizing: border-box;
  padding: 0.6vh 2vh;
  background-color: rgba(4, 7, 10, 0.7);
}

.vhint-text {
  font-size: @fs-xs;
  color: #f7c948;
  lines: 1;
  text-overflow: ellipsis;
}

/* ---------------- 兜底界面（没有原生模块时） ---------------- */

.vhead {
  box-sizing: border-box;
  height: 12vh;
  padding: 0 3vh;
  display: flex;
  flex-direction: row;
  align-items: center;
}

.vtitle {
  flex: 1;
  font-size: @fs-md;
  color: @text;
  lines: 1;
  text-overflow: ellipsis;
}

.vstage {
  flex: 1;
  box-sizing: border-box;
  margin: 0 3vh;
  border-radius: 2vh;
  background-color: #000000;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.vempty {
  display: flex;
  align-items: center;
  justify-content: center;
}

.vempty-text {
  font-size: @fs-sm;
  color: @text-mute;
  lines: 2;
  text-align: center;
}

.vstatus {
  box-sizing: border-box;
  padding: 1.4vh 3vh 0 3vh;
  display: flex;
  flex-direction: column;
}

.vstate {
  font-size: @fs-xs;
  color: @text-dim;
}

.vpath {
  margin-top: 0.6vh;
  font-size: @fs-xs;
  color: @text-mute;
  lines: 1;
  text-overflow: ellipsis;
}

.vsrc {
  margin-top: 0.4vh;
  font-size: @fs-xs;
  color: @text-mute;
}

.vactions {
  box-sizing: border-box;
  padding: 1.4vh 3vh;
  display: flex;
  flex-direction: row;
  align-items: center;
}

.vact {
  margin-right: 1.4vh;
}

.vplay {
  box-sizing: border-box;
  margin: 0 3vh 1vh 3vh;
  padding: 1.2vh 2vh;
  border-radius: 2vh;
  background-color: @surface;
  border-width: 1px;
  border-style: solid;
  border-color: @line;
  display: flex;
  flex-direction: column;
}

.vprobe {
  box-sizing: border-box;
  height: 30vh;
  margin: 0 3vh;
  padding: 1vh 2vh;
  border-radius: 2vh;
  background-color: @surface;
  border-width: 1px;
  border-style: solid;
  border-color: @line;
}

.vprobe-row {
  box-sizing: border-box;
  padding: 1vh 0;
  display: flex;
  flex-direction: column;
}

.vprobe-label {
  font-size: @fs-xs;
  color: @text;
  font-weight: bold;
}

.vprobe-value {
  margin-top: 0.4vh;
  font-size: @fs-xs;
  color: @text-dim;
}
</style>

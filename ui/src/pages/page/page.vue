<template>
  <div class="page">
    <div class="topbar">
      <text class="t-title">诊断 / 关于</text>
      <div class="filler"></div>
      <div class="pill pill-ghost head-btn" @click="probeAudioEnvironment">
        <text class="pill-text">{{ audioEnvRunning ? '探测中…' : '音频探测' }}</text>
      </div>
      <div class="pill pill-ghost head-btn" @click="testPlayback">
        <text class="pill-text">{{ playing ? '发声…' : '发声测试' }}</text>
      </div>
      <div class="pill pill-ghost head-btn" @click="cycleOutputDevice">
        <text class="pill-text">{{ outputTrying ? '试听…' : '蓝牙输出' }}</text>
      </div>
      <div class="pill pill-ghost head-btn" @click="probeBluetooth">
        <text class="pill-text">{{ btDiagRunning ? '自检中…' : '蓝牙自检' }}</text>
      </div>
      <div class="pill pill-ghost head-btn" @click="probeMusicfree">
        <text class="pill-text">{{ mfProbeRunning ? '探测中…' : '音源探测' }}</text>
      </div>
      <div class="pill pill-ghost head-btn" @click="goBack">
        <text class="pill-text">返回</text>
      </div>
    </div>

    <scroller class="scroll diag-list" scroll-direction="vertical" :show-scrollbar="true">
      <div class="diag-inner">
        <div v-for="row in rows" :key="row.label" class="drow">
          <text class="dlabel">{{ row.label }}</text>
          <text class="dvalue" :style="valueStyle(row)">{{ row.value }}</text>
        </div>
      </div>
    </scroller>
  </div>
</template>

<script>
import { LAYOUT, DESIGN_WIDTH, DESIGN_HEIGHT } from '../../utils/screen.js'
import { getPlatform } from '../../services/platform.js'
import { getSettingsSync, loadSettings, saveSettings } from '../../services/library.js'
import { hasStorageApi, probeStore } from '../../services/store.js'
import { runProbeCommands } from '../../services/probe.js'
import bluetooth from '../../services/bluetooth.js'
import player from '../../services/player.js'

/**
 * 音频环境探测命令。
 *
 * 起因：这台固件的 JS 侧完全没有音频接口（$falcon.soundPlayer 不存在，
 * $falcon.jsapi 只有 http / modal / storage）。但设备本身有完整的音频栈，
 * 借自研 FileShell 的 exec() 直接进系统查，把形态摸清楚。
 */
const AUDIO_PROBE_COMMANDS = [
  ['声卡列表', 'cat /proc/asound/cards 2>&1'],
  ['音频设备节点', 'ls -l /dev/snd 2>&1'],
  ['内核音频节点', 'ls /dev 2>/dev/null | grep -iE "snd|audio|dsp|mixer|pcm" | head -20'],
  ['ALSA 库', 'ls /usr/lib/libasound* /lib/libasound* 2>&1'],
  ['音频相关库', 'ls /usr/lib 2>/dev/null | grep -iE "asound|gst|mad|mpg|avcodec|snd|audio|media|tinyalsa" | head -30'],
  ['播放器程序', 'ls /usr/bin /bin /usr/sbin /sbin 2>/dev/null | grep -iE "aplay|madplay|mpg123|gst-launch|ffplay|ffmpeg|tinyplay|amixer" | head -30'],
  ['音频相关进程', 'ps 2>/dev/null | grep -iE "audio|sound|player|gst|alsa|pulse|media|tts" | grep -v grep | head -20'],
  ['系统信息', 'uname -a 2>&1'],
  ['有道播放器脚本', 'cat /usr/bin/runSoundPlayer 2>&1'],
  ['aplay 设备清单', 'aplay -l 2>&1'],
  ['GStreamer 插件', 'ls /usr/lib/gstreamer-1.0/ 2>/dev/null | head -40'],
  ['解码器可用性', 'gst-inspect-1.0 2>/dev/null | grep -iE "mp3|mad|avdec|flac|vorbis|decodebin|playbin|autoaudiosink" | head -20'],
  ['ffmpeg 版本', 'ffmpeg -version 2>&1 | head -3'],

  /* ---- 存储 / 文件系统可写性（设置存不下来的排查） ----
   * 注意路径：正确目录是 mini_app/pkg/<appid>/data
   * （不是 mini_app_pkg —— $falcon.$dataDir 报的那个根本不存在）。*/
  ['存储-目录与权限', 'ls -ld /userdisk /tmp /userdisk/Music /userdisk/miniapp/data/mini_app/pkg/8001749598192572 /userdisk/miniapp/data/mini_app/pkg/8001749598192572/data 2>&1'],
  ['存储-写测试', 'for d in /tmp /userdisk /userdisk/Music /userdisk/miniapp/data/mini_app/pkg/8001749598192572/data; do printf x > "$d/.mlp_wtest" 2>/dev/null && echo "可写 $d" || echo "不可写 $d"; rm -f "$d/.mlp_wtest" 2>/dev/null; done 2>&1'],
  ['存储-重定向写测试', "mkdir -p /tmp/mlp-store && printf %s HELLO > /tmp/mlp-store/t.txt; ls -l /tmp/mlp-store/t.txt 2>&1; cat /tmp/mlp-store/t.txt 2>&1; echo"],
  ['存储-子目录建得出来吗', 'for d in /userdisk/miniapp/data/mini_app/pkg/8001749598192572/data /userdisk/Music /tmp; do mkdir -p "$d/.mlp_dir_test" 2>&1 && echo "可建目录 $d" || echo "建不了目录 $d"; rmdir "$d/.mlp_dir_test" 2>/dev/null; done 2>&1'],
  ['存储-当前身份', 'id 2>&1; echo "--mount--"; mount 2>/dev/null | grep -E "userdisk|/data|ro," | head -8'],
  ['存储-磁盘空间', 'df -h 2>/dev/null | head -10'],

  /* ---- 蓝牙音频（连上蓝牙后连扬声器都不响，就是这一组要看的东西） ---- */
  ['ALSA PCM 列表', 'aplay -L 2>&1 | head -40'],
  ['ALSA 配置文件', 'cat /etc/asound.conf 2>&1; echo "--asoundrc--"; cat /root/.asoundrc 2>&1'],
  ['蓝牙相关进程', 'ps 2>/dev/null | grep -iE "bluez|bluealsa|bluetooth|pulseaudio|pipewire|wireplumber|dbus" | grep -v grep | head -20'],
  ['蓝牙工具', 'ls /usr/bin /bin /usr/sbin /sbin 2>/dev/null | grep -iE "blue|hcitool|rfkill|pulse|paplay|pactl|dbus" | head -20'],
  ['bluetoothd 进程', 'ps 2>/dev/null | grep -i bluetoothd | grep -v grep | head -3'],
  /* 这两条是「自己把 bluealsa 拉起来」方案的两个前提，最关键 */
  ['bluealsa 程序与进程', 'ls -l /usr/bin/bluealsa /usr/sbin/bluealsa 2>&1; echo "--ps--"; ps 2>/dev/null | grep -i bluealsa | grep -v grep | head -3'],
  ['dbus-send 与 PCM 列表', 'ls -l /usr/bin/dbus-send /bin/dbus-send 2>&1; echo "--GetPCMs--"; dbus-send --system --dest=org.bluealsa --print-reply /org/bluealsa org.bluealsa.Manager1.GetPCMs 2>&1 | head -20'],
  ['蓝牙连接状态', 'bluetoothctl devices Connected 2>&1 | head -5; echo "--hcitool--"; hcitool con 2>&1 | head -5'],
  ['蓝牙声卡', 'cat /proc/asound/cards 2>&1'],
  ['耳机按键-当前身份与节点权限', 'id 2>&1; ls -l /dev/input/event* /dev/uinput 2>&1 | head -25'],
  ['耳机按键-输入设备', 'cat /proc/bus/input/devices 2>&1 | head -100'],
  ['耳机按键-设备名称与能力', 'for d in /sys/class/input/event*; do [ -d "$d" ] || continue; echo "$d"; cat "$d/device/name" "$d/device/phys" "$d/device/capabilities/key" 2>/dev/null; done | head -80'],
  ['播放节点占用', 'cat /proc/asound/card0/pcm0p/sub0/status 2>&1'],

  /* ---- 视频能力（实验室「视频模式」能不能真的放画面，就看这一组） ----
   * 三件事缺一不可：① 有没有能解码视频的程序/库 ② 有没有能把画面显示的「面」
   * ③ 小程序的渲染器有没有实现标准的 <video> 组件。*/
  ['视频-播放器程序', 'ls /usr/bin /bin /usr/sbin /sbin 2>/dev/null | grep -iE "ffplay|mpv|mplayer|gst-play|gst-launch|vlc|cplayer" | head -20'],
  ['视频-ffmpeg 解码器', 'ffmpeg -codecs 2>&1 | grep -iE "h264|hevc|mpeg4|vp8|vp9|mjpeg|theora" | head -20'],
  ['视频-GStreamer 元件', 'gst-inspect-1.0 2>/dev/null | grep -iE "videoconvert|videoscale|kmssink|fbdevsink|waylandsink|glimagesink|autovideosink|playbin" | head -20'],
  ['视频-帧缓冲', 'ls -l /dev/fb* /dev/graphics/* 2>&1 | head -10'],
  ['视频-GPU/DRM', 'ls -l /dev/dri/* /dev/mali* /dev/video* 2>&1 | head -10'],
  ['视频-显示服务', 'ps 2>/dev/null | grep -iE "wayland|weston|xorg|display|surfaceflinger" | grep -v grep | head -10'],
  ['视频-渲染器里的 video 组件', 'grep -il "videocomponent" /usr/lib/*.so* /usr/lib/*/*.so* 2>/dev/null | head -5'],
  ['视频-机器上的视频文件', 'find /userdisk -maxdepth 4 -type f \\( -iname "*.mp4" -o -iname "*.mkv" -o -iname "*.avi" -o -iname "*.mov" -o -iname "*.flv" \\) 2>/dev/null | head -10']
]

/**
 * 蓝牙输出候选的筛法（与原生模块 AudioOutput::pickBluetoothPcm 保持一致的思路）：
 * `aplay -L` 里顶格的行才是 PCM 名，缩进行是描述。
 */
const OUTPUT_CANDIDATE_RE = /bluealsa|bluetooth|bluez|a2dp|bt-?sco|pulse/i

function parsePcmNamesFromAplayL(text) {
  const lines = String(text || '').split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line) continue
    if (line[0] === ' ' || line[0] === '\t') continue
    if (/alsa lib|aplay:|no such file|not found/i.test(line)) continue
    const name = line.replace(/\r$/, '').trim()
    if (name) out.push(name)
  }
  return out
}

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'"
}

/** 真实发声测试（会阻塞约 2~4 秒）。 */
const PLAYBACK_TESTS = [
  ['ffmpeg + aplay', 'ffmpeg -f lavfi -i "sine=frequency=440:duration=2" -f wav - 2>/dev/null | aplay -q - 2>&1'],
  ['gst-launch', 'gst-launch-1.0 -q audiotestsrc num-buffers=40 ! audioconvert ! autoaudiosink 2>&1 | head -5'],
  ['atempo 滤镜', 'ffmpeg -hide_banner -loglevel error -f lavfi -i "sine=frequency=440:duration=0.2" -af atempo=1.5 -f null - 2>&1 && echo ATEMPO_OK'],
  ['asetrate 滤镜', 'ffmpeg -hide_banner -loglevel error -f lavfi -i "sine=frequency=440:duration=0.2" -af asetrate=66150,aresample=44100 -f null - 2>&1 && echo ASETRATE_OK']
]

function formatRateText(value) {
  const n = Number(value)
  if (!isFinite(n) || n <= 0) return '未知'
  let text = n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
  return text + 'x'
}

function rateModeText(mode) {
  if (mode === 'atempo') return 'atempo（保持音调）'
  if (mode === 'asetrate') return 'asetrate（会变调）'
  if (mode === 'none') return '未启用变速'
  return String(mode || '未知')
}

export default {
  name: 'page',
  data() {
    return {
      env: {},
      platform: {},
      settings: {},
      storageOk: false,
      storeProbe: null,
      moduleInfo: null,
      audioEngineInfo: null,
      engineDetail: null,
      mediaKeyState: null,
      playerState: {},
      audioEnv: [],
      audioEnvRunning: false,
      playing: false,
      playbackResult: [],
      /* 蓝牙输出逐条试听 */
      outputCandidates: [],
      outputIndex: -1,
      outputText: '',
      outputTrying: false,
      outputWarn: false,
      /* MusicFree（在线音源）：逐层探测结果 */
      mfProbe: [],
      mfProbeRunning: false,
      /* 蓝牙自检：每个探测环节的原始输出 */
      btDiag: [],
      btDiagRunning: false
    }
  },
  computed: {
    rows() {
      const env = this.env || {}
      const p = this.platform || {}
      const out = []
      const push = (label, value, warn, wrap) =>
        out.push({ label: label, value: String(value), warn: !!warn, wrap: !!wrap })

      /* ---- 设备与框架 ---- */
      push('屏幕分辨率', LAYOUT.width + ' × ' + LAYOUT.height + '（' + LAYOUT.source + '）')
      push('布局基准', '100vw × 100vh（vh 度量，' + DESIGN_WIDTH + '×' + DESIGN_HEIGHT + ' 设计稿）')
      push('运行平台', env.platform || '未知')
      push('框架版本', env.frameworkVersion || '未知')
      push('Vue 版本', env.vueVersion || '未知')
      push('设备型号', env.deviceModel || '未知')
      push('应用 ID', env.appId || this.$appid || '未知')
      push('应用版本', env.appVersion || '未知')
      push('工作目录', this.$workspace || '未知')
      push('数据目录', this.$dataDir || '未知')
      push('存储 API', this.storageOk ? '可用' : '不可用', !this.storageOk)
      /*
       * 设置到底存在哪儿 —— 之前这里只显示「存储 API 可用/不可用」，
       * 但接口存在 ≠ 写得进去：这台固件上多套调用都写不进去，静默退回内存，
       * 表现就是「关掉应用重开设置全没了」。现在真写一次再读回来。
       */
      const sp = this.storeProbe
      if (sp) {
        const where = sp.backend === 'storage' ? '系统存储'
          : sp.backend === 'file' ? '兜底文件'
            : '仅内存（重启即丢！）'
        const flags = []
        flags.push(sp.writeOk ? '回读一致' : '回读不一致！')
        if (sp.backend === 'file' && !sp.durable) flags.push('该目录不持久')
        push('设置保存位置', where + ' · ' + flags.join(' · '),
          !sp.writeOk || sp.backend === 'memory', true)
        push('实际写入文件', sp.path || '（没有成功写入任何文件）', !sp.path, true)
        push('候选目录', (sp.candidates || []).join('  |  '), false, true)
        if (sp.reason) push('兜底失败原因', sp.reason, true, true)
        push('存储接口', sp.hasApi ? '存在（但写不进去）' : '不存在', !sp.hasApi)
        push('jsapi.storage', sp.storageObj + '：' +
          ((sp.storageMembers && sp.storageMembers.length) ? sp.storageMembers.join(' , ') : '（无方法）'),
          !sp.storageMembers || sp.storageMembers.length === 0, true)
        push('实际使用的接口', (sp.apiMembers && sp.apiMembers.length) ? sp.apiMembers.join(' , ') : '（无）',
          !sp.apiMembers || sp.apiMembers.length === 0, true)
      }

      /* ---- 自研模块 ---- */
      const mi = this.moduleInfo
      // 带上构建标记：装了这么多个包，靠它一眼确认跑的是哪一版 .so
      push('自带模块 FileShell', mi
        ? mi.name + ' v' + mi.version + ' · ' + mi.arch + (mi.build ? ' · 构建 ' + mi.build : '')
        : '未加载（.so 没生效，或架构不匹配）', !mi)

      const ai = this.audioEngineInfo
      push('自带模块 AudioBridge', ai
        ? '可播放 · 倍速 ' + (ai.rate || '1') + 'x' + (ai.command ? '' : '（尚未启动过）')
        : '未加载', !ai)

      // 引擎真实状态：倍速到底有没有生效、用的是哪种变速方式、有没有报错
      const ed = this.engineDetail
      if (ed) {
        const requestedRate = Number(this.playerState.rate) || 1
        const actualRate = Number(ed.rate) || 0
        push('引擎倍速',
          formatRateText(actualRate) + '（界面请求 ' + formatRateText(requestedRate) + '）',
          Math.abs(actualRate - requestedRate) > 0.01)
        push('变速方式', rateModeText(ed.rateMode), requestedRate !== 1 && ed.rateMode === 'none')
        push('引擎错误', ed.error || '（无）', !!ed.error)
        // 倍速调用链：界面 → player.setRate → 引擎 → 回读，断在哪一步一目了然
        push('倍速调用链', this.playerState.rateTrace || '（尚未调用过）', false, true)
        push('当前命令行', ed.command || '（尚未启动）', false, true)
      }

      /* ---- 文件访问 ---- */
      const src = String(p.fileSource || 'none')
      let fileText = '不可用！无法扫描本地文件'
      if (src === 'custom.FileShell') fileText = '自带私有 jsapi FileShell（最佳）'
      else if (src === 'shell') fileText = 'global.execShell 兜底（可用，但无文件元信息）'
      else if (src !== 'none') fileText = '系统模块 ' + src + '（可用）'
      push('文件访问来源', fileText, !p.hasFile)
      push('文件元信息', p.hasFileMeta ? '可读（时间 / 体积排序精确）' : '不可读（时间排序退回入库时间）', !p.hasFileMeta)

      /* ---- 音频 ---- */
      push('音频引擎', p.audio ? p.audio.engine : '不可用！无法播放', !p.audio)
      push('倍速支持', p.hasRate ? '支持' : '不支持（仅记录偏好）', !p.hasRate)
      push('进度拖动', p.hasSeek ? '支持' : '不支持', !p.hasSeek)

      /* ---- 音频输出设备（蓝牙） ---- */
      const engineOutput = (ed && ed.output) ? ed.output : ''
      push('引擎输出设备',
        engineOutput || '系统默认（aplay 不带 -D）',
        false, true)
      push('输出设备设置',
        this.settings.outputDevice ? '手动钉住：' + this.settings.outputDevice : '自动（有蓝牙走蓝牙）',
        false, true)
      push('蓝牙输出试听',
        this.outputText || '点顶栏「蓝牙输出」逐条试听：听到声音的那条就是对的，会自动保存',
        this.outputWarn, true)

      /*
       * 上一次进程是怎么退出的 + 中断那一刻的设备快照。
       *
       * 这一行是「蓝牙断开有没有暂停」唯一的现场证据：
       *   - 显示「引擎无中断快照」= 机器上跑的还是旧版 .so（新包没装上）；
       *   - 显示「半路中断 · 当时输出 系统默认」= 中断时确实不在蓝牙通路上；
       *   - 显示「半路中断 · 当时输出 bluealsa… · 走的是蓝牙」却仍然跳歌，
       *     那就是 JS 侧的判定出了问题，不再需要猜引擎。
       */
      if (ed) {
        let abortText = '（本次会话还没结束过播放）'
        if (ed.endReason === 'aborted') {
          abortText = '半路中断 · 当时输出 ' + (ed.endOutput || '系统默认') +
            ' · ' + (ed.endWasBluetooth === true ? '走的是蓝牙（应暂停）' : '不是蓝牙（会切歌）')
        } else if (ed.endReason === 'eos') {
          abortText = '正常播完（切歌是对的）'
        }
        if (ed.hasAbortSnap === false) {
          abortText = '引擎无中断快照 —— 旧版 .so，请确认新包已安装'
        }
        push('上次结束原因', abortText, ed.hasAbortSnap === false || ed.endReason === 'aborted')
      }

      /* ---- 蓝牙耳机按键（输入链，不等同于蓝牙出声） ---- */
      const mk = this.mediaKeyState
      if (mk) {
        push('耳机按键监听', mk.supported
          ? (mk.running ? 'evdev 监听中' : '监听未启动')
          : '不支持（旧版 .so 或系统引擎）', !mk.supported || !mk.running)
        push('耳机按键设备', String(mk.devices || 0) + ' 个 · ' +
          ((mk.names || []).join(' | ') || '未发现可读的蓝牙/AVRCP 媒体键节点'),
          !mk.devices, true)
        push('耳机按键记录', String(mk.events || 0) + ' 次 · ' +
          (mk.lastCommand || '尚未收到按键') + (mk.lastDevice ? ' · ' + mk.lastDevice : ''), false, true)
        if (mk.error) push('耳机按键错误', mk.error, true, true)
        push('耳机按键边界', '播放后开启监听；按键后重进此页或点音频探测刷新。没有设备/按键时需要固件 AVRCP/uinput 与读取权限，纯 JS 无法补足。', false, true)
      }

      /* ---- 键盘 ---- */
      const gp = p.globalProbe || {}
      push('系统输入法', gp.hasStartTextEdit ? '可用（global.startTextEdit）' : '不可用，已启用内置键盘', !gp.hasStartTextEdit)
      push('global 模块', gp.hasModule ? '存在' : '不存在（import 失败）', !gp.hasModule)
      push('execShell', gp.hasExecShell ? '有' : '无（由自带模块的 exec 顶替）')

      /* ---- 曲库设置 ---- */
      push('扫描目录', (this.settings.dirs || []).join(' , ') || '未设置')
      push('默认排序', this.settings.sortMode || '未设置')

      /* ---- 能力自检 ---- */
      const fp = p.fileModuleProbe || {}
      const fpKeys = Object.keys(fp)
      let fpText = '未探测'
      if (fpKeys.length) {
        const parts = []
        for (let i = 0; i < fpKeys.length; i++) parts.push(fpKeys[i] + ' → ' + fp[fpKeys[i]])
        fpText = parts.join(' ; ')
      }
      push('文件模块候选', fpText, !p.hasFile, true)

      const ap = p.audioProbe || {}
      const apKeys = Object.keys(ap)
      let apText = '框架里没有任何音频对象'
      if (apKeys.length) {
        const apParts = []
        for (let i = 0; i < apKeys.length; i++) apParts.push(apKeys[i] + ' → ' + ap[apKeys[i]])
        apText = apParts.join(' ; ')
      }
      push('音频候选扫描', apText, !p.hasAudio, true)

      push('$falcon.jsapi 子模块', (p.jsapiKeys || []).join(' , ') || '—', false, true)
      const detail = p.jsapiDetail || {}
      const dKeys = Object.keys(detail)
      for (let i = 0; i < dKeys.length && i < 8; i++) {
        const key = dKeys[i]
        const members = detail[key] || []
        push('jsapi.' + key, members.length ? members.join(' , ') : '（无成员）', false, true)
      }

      /* ---- 探测结果 ---- */
      for (let i = 0; i < this.audioEnv.length; i++) {
        const item = this.audioEnv[i]
        push('音频·' + item.label, item.value, item.warn, true)
      }
      for (let i = 0; i < this.playbackResult.length; i++) {
        const item = this.playbackResult[i]
        push('发声·' + item.label, item.value, item.warn, true)
      }

      /*
       * MusicFree 那套（在线音源）的逐层探测结果。
       * 「一直显示下载中」这类问题只能靠它定位：到底是模块没加载、
       * 网络不通、异步这条路死了，还是目录写不进去。
       */
      if (this.mfProbeRunning) {
        push('音源探测', '正在逐层探测…')
      }
      for (let i = 0; i < this.mfProbe.length; i++) {
        const item = this.mfProbe[i]
        push('音源·' + item.label,
          (item.ok ? '✓ ' : '✗ ') + item.detail + (item.ms !== undefined ? ' · ' + item.ms + 'ms' : ''),
          !item.ok, true)
      }

      /*
       * 蓝牙自检：把「有没有蓝牙栈 → 设备连没连 → PCM 开不开得开」三级
       * 逐条摆出来，每级附带原始输出。蓝牙这条路全靠 shell 探测，出错时
       * 现象全是「没反应」，只能靠这里看它究竟停在哪一级。
       */
      if (this.btDiagRunning) {
        push('蓝牙自检', '正在逐条探测…')
      }
      for (let i = 0; i < this.btDiag.length; i++) {
        const item = this.btDiag[i]
        push('蓝牙·' + item.label, (item.ok ? '✓ ' : '✗ ') + item.value, !item.ok, true)
      }

      return out
    }
  },
  methods: {
    valueStyle(row) {
      return {
        color: row.warn ? '#f7c948' : '#eef4f9',
        lines: row.wrap ? 6 : 1,
        textOverflow: row.wrap ? 'clip' : 'ellipsis'
      }
    },

    /**
     * MusicFree（在线音源）逐层探测。
     *
     * 起因：首页导入插件时**一直显示「下载中」**。现象只有一个，但可能卡在
     * 好几个地方：私有模块没加载 / 网络不通 / 异步请求这条通路死了 /
     * 插件目录写不进去。这里把每一层单独跑一遍，各带耗时与结果 ——
     * 一次点击就能看出是哪一层，不用再靠猜。
     */
    async probeMusicfree() {
      if (this.mfProbeRunning) return
      this.mfProbeRunning = true
      this.mfProbe = []
      try {
        const steps = []

        /* 1) 私有模块 + 网络：加载 custom、读 Fetch 版本、同步/异步各发一次请求 */
        try {
          const http = await import('../../adapter/http.js')
          const net = await http.probeNetwork({
            /* 下载探针直接写进插件目录：顺便验证那个目录能不能建、能不能写 */
            probePath: '/userdisk/musicfree/.net-probe.bin'
          })
          for (let i = 0; i < net.length; i++) steps.push(net[i])
        } catch (err) {
          steps.push({ label: '网络探测', ok: false, detail: (err && err.message) || String(err), ms: 0 })
        }

        /* 2) 运行时补丁：插件要用的那些全局对象在不在（URLSearchParams 那类坑） */
        try {
          const poly = await import('../../core/polyfills.js')
          const installed = poly.installPolyfills()
          const names = ['URLSearchParams', 'URL', 'TextEncoder', 'TextDecoder',
            'btoa', 'atob', 'crypto', 'setImmediate', 'performance']
          const missing = names.filter(function (name) {
            try {
              return typeof globalThis[name] === 'undefined'
            } catch (err) {
              return true
            }
          })
          steps.push({
            label: '运行时补丁',
            ok: missing.length === 0,
            detail: missing.length
              ? ('缺少：' + missing.join(', ') + '（插件用到就会报 is not defined）')
              : ('全部可用（' + names.length + ' 项）' +
                 (installed.length ? ' · 本次新补：' + installed.join(', ') : ' · 都是引擎已有的')),
            ms: 0
          })
        } catch (err) {
          steps.push({ label: '运行时补丁', ok: false, detail: (err && err.message) || String(err), ms: 0 })
        }

        /* 3) 插件目录：在哪、可不可写、里面有什么 */
        try {
          const mf = await import('../../services/musicfree.js')
          const info = await mf.pluginDir()
          const names = (info.files || []).map(function (f) { return f.name })
          steps.push({
            label: '插件目录',
            ok: info.onPreferred,
            detail: info.dir + (info.onPreferred ? '' : '（首选目录不可写，已退让）') +
              ' · 候选：' + (info.candidates || []).join(' | ') +
              ' · 现有文件：' + (names.length ? names.join(', ') : '（空）'),
            ms: 0
          })

          const plugins = await mf.plugins()
          steps.push({
            label: '已装插件',
            ok: plugins.length > 0,
            detail: plugins.length
              ? plugins.map(function (p) { return p.platform + (p.enabled === false ? '(停用)' : '') }).join(', ')
              : '（一个都没有）',
            ms: 0
          })
        } catch (err) {
          steps.push({ label: '插件目录', ok: false, detail: (err && err.message) || String(err), ms: 0 })
        }

        this.mfProbe = steps
        const failed = steps.filter(function (s) { return !s.ok })
        this.showToast(failed.length ? (failed.length + ' 层不通，看下面那几行') : '音源探测全部通过')
      } catch (err) {
        this.showToast('音源探测失败：' + ((err && err.message) ? err.message : err))
      } finally {
        this.mfProbeRunning = false
      }
    },

    /**
     * 蓝牙自检：一条一条跑，跑一条显示一条。
     *
     * 为什么需要它：蓝牙输出这条路上有四五道闸门（ps 里有没有 bluetoothd、
     * BlueZ 报不报设备、bluealsa 起没起来、PCM 能不能打开）。任何一道塌了，
     * 界面上都只是「切换到蓝牙没反应」。与其猜，不如把每一级的原始输出
     * 直接摆给用户（也给我）看 —— 最后一行是我们最终会钉哪个设备。
     */
    async probeBluetooth() {
      if (this.btDiagRunning) return
      this.btDiagRunning = true
      this.btDiag = []
      try {
        const rows = await bluetooth.diagnose()
        this.btDiag = rows
        const bad = rows.filter(function (r) { return !r.ok }).length
        this.showToast(bad ? (bad + ' 级有问题，看下面几行') : '蓝牙链路看起来是通的')
      } catch (err) {
        this.showToast('蓝牙自检失败：' + ((err && err.message) ? err.message : err))
      } finally {
        this.btDiagRunning = false
      }
    },

    async probeAudioEnvironment() {
      if (this.audioEnvRunning) return
      this.audioEnvRunning = true
      this.audioEnv = []
      try {
        this.mediaKeyState = await player.getMediaKeyState()
        /*
         * 走共用的探测执行器（services/probe.js）。
         * 这里原先自己写了一段「exec 返回字符串还是对象」的判断，视频页照抄时抄漏了，
         * 于是视频页的探测整页空白 —— 所以两边现在只有一份实现。
         * onProgress 保留原来「跑一条显示一条」的手感。
         */
        await runProbeCommands(AUDIO_PROBE_COMMANDS, {
          emptyText: '（无输出）',
          // 放宽到 900 字：存储那条失败原因是逐次拼起来的，400 字会被截断、
          // 正好把最后几个候选目录（含 /tmp）的结果切掉。
          maxLength: 900,
          onProgress: (rows) => { this.audioEnv = rows }
        })
      } finally {
        this.audioEnvRunning = false
      }
    },

    async testPlayback() {
      if (this.playing) return
      this.playing = true
      this.playbackResult = []
      try {
        /* 同一个共用执行器；这里「无输出」其实是好事，所以换了提示语、不标黄 */
        await runProbeCommands(PLAYBACK_TESTS, {
          emptyText: '命令无报错输出 —— 如果刚才听到了提示音，这条通路就是通的',
          warnOnEmpty: false,
          maxLength: 400,
          warnRe: /error|not found|cannot|no such|denied|failed|执行失败/i,
          onProgress: (rows) => { this.playbackResult = rows }
        })
      } finally {
        this.playing = false
      }
    },

    /**
     * 蓝牙输出逐条试听。
     *
     * 为什么做成「按一下换一条」而不是一次全测：
     *   哪个设备出声只有人耳知道，程序拿不到反馈。所以每按一次就
     *   「换到下一个候选 -> 存进设置 -> 现场放一声 660Hz 提示音」，
     *   听到声音就停手，此时设置里已经是那条正确的设备。
     *
     * 候选顺序：先「自动 / 系统默认」，再把 aplay -L 里像蓝牙的 PCM 排上去。
     */
    async cycleOutputDevice() {
      if (this.outputTrying) return
      const shell = this.platform && this.platform.customShell
      if (!shell || typeof shell.exec !== 'function') {
        this.outputText = 'FileShell.exec 不可用，无法试听'
        this.outputWarn = true
        return
      }

      this.outputTrying = true
      try {
        if (this.outputCandidates.length === 0) {
          let raw = ''
          try {
            raw = await shell.exec('aplay -L 2>/dev/null')
          } catch (err) {
            raw = ''
          }
          const names = parsePcmNamesFromAplayL(raw)
          const picked = [{ name: '', label: '自动 / 系统默认' }]
          for (let i = 0; i < names.length; i++) {
            if (OUTPUT_CANDIDATE_RE.test(names[i])) {
              picked.push({ name: names[i], label: names[i] })
            }
          }
          /*
           * `aplay -L` 里没有蓝牙 PCM 时（bluealsa 还没起来，这台固件就是如此），
           * 这个按钮就只剩「系统默认」一项，点起来像坏了。补两条候选：
           * 带 MAC 的 bluealsa 与裸 bluealsa —— 能不能出声由下面那次试听决定，
           * 至少让用户有的可点、也能看到真实报错。
           */
          let hasBt = false
          for (let i = 0; i < picked.length; i++) {
            if (/bluealsa|a2dp/i.test(picked[i].name)) { hasBt = true; break }
          }
          if (!hasBt) {
            const bt = bluetooth.snapshot()
            if (bt && bt.connected && bt.mac) {
              picked.push({
                name: 'bluealsa:DEV=' + bt.mac + ',PROFILE=a2dp',
                label: '蓝牙 ' + (bt.name || bt.mac)
              })
            }
            picked.push({ name: 'bluealsa', label: 'bluealsa（当前连接的蓝牙设备）' })
          }
          this.outputCandidates = picked
          this.outputIndex = -1
        }

        this.outputIndex = (this.outputIndex + 1) % this.outputCandidates.length
        const candidate = this.outputCandidates[this.outputIndex]

        // 先停掉正在播的歌，免得两条 aplay 抢同一个设备
        try { await player.stop() } catch (err) { /* 忽略 */ }

        await saveSettings({ outputDevice: candidate.name })
        this.settings = getSettingsSync()
        const applied = await player.setOutputDevice(candidate.name)

        const sink = candidate.name ? ' -D ' + shellQuote(candidate.name) : ''
        /*
         * 按引擎的口径试听：48 kHz 立体声。
         * 蓝牙那条路（bluealsa / A2DP）协商的就是 48k，用默认取样率试听会
         * 「引擎能放、这个按钮报错」，白白误导人。
         */
        const command = 'ffmpeg -f lavfi -i "sine=frequency=660:duration=1.5" ' +
          '-ar 48000 -ac 2 -f wav - 2>/dev/null | aplay -q' + sink + ' - 2>&1'

        let result = ''
        try {
          const value = await shell.exec(command)
          result = typeof value === 'string' ? value.trim() : String(value == null ? '' : value)
        } catch (err) {
          result = '执行失败: ' + ((err && err.message) ? err.message : err)
        }

        const failed = /error|not found|cannot|no such|denied|failed|unknown|invalid/i.test(result)
        const total = this.outputCandidates.length
        this.outputWarn = failed
        this.outputText =
          '[' + (this.outputIndex + 1) + '/' + total + '] ' +
          candidate.label +
          ' · 已保存（生效：' + (applied || '系统默认') + '）' +
          ' · ' + (result ? result.slice(0, 160) : '无报错输出 —— 听到「叮」就说明这条是对的')
      } finally {
        this.outputTrying = false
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
    }
  },
  async mounted() {
    try {
      this.env = ($falcon && $falcon.env) || {}
    } catch (err) {
      this.env = {}
    }
    this.storageOk = hasStorageApi()
    // 真写一次再读回来，确认设置到底落在系统存储、兜底文件，还是只留在内存
    try {
      this.storeProbe = await probeStore()
    } catch (err) {
      console.log('[page] probeStore failed:', err && err.message)
      this.storeProbe = null
    }
    this.settings = getSettingsSync()
    this.playerState = player.getState()
    this.platform = await getPlatform()
    this.settings = await loadSettings()
    this.mediaKeyState = await player.getMediaKeyState()

    const shell = this.platform && this.platform.customShell
    if (shell && typeof shell.getModuleInfo === 'function') {
      try {
        this.moduleInfo = await shell.getModuleInfo()
      } catch (err) {
        console.log('[page] FileShell.getModuleInfo failed:', err && err.message)
      }
    }

    const audio = this.platform && this.platform.audio
    if (audio && audio.engine === 'custom.AudioBridge' && audio.raw) {
      try {
        const state = await audio.raw.getState()
        this.audioEngineInfo = { rate: state.rate, command: state.command }
        this.engineDetail = {
          rate: state.rate,
          rateMode: state.rateMode,
          error: state.error,
          command: state.command,
          output: state.output,
          requested: state.rate,
          // 上一次「子进程怎么退出的」：排查「蓝牙断开不暂停」全靠这三项
          endReason: state.endReason,
          endOutput: state.endOutput,
          endWasBluetooth: state.endWasBluetooth,
          // 旧版 .so 的 getState 里没有这三个字段 —— 一眼就能看出引擎是不是没换
          hasAbortSnap: state.endWasBluetooth !== undefined
        }
      } catch (err) {
        this.audioEngineInfo = { rate: 1, command: '' }
      }
    }
  }
}
</script>

<style lang="less" scoped>
@import "base.less";

.head-btn {
  margin-left: 1.6vh;
}

/*
 * 这两个类**不能叫 `.list` / `.list-inner`**：那是首页列表的名字，
 * 而本平台按类名全局注册、谁最后加载谁生效。原先首页的
 * `.list-inner` 带着「底部留 28vh 给悬浮播放条」，诊断页这份只有 2 条属性 ——
 * 谁最后加载，谁的列表内边距就生效，首页最后一首会被播放条盖住。
 * 工具：tools/check-classes.js。
 */
.diag-list {
  flex: 1;
}

.diag-inner {
  display: flex;
  flex-direction: column;
}

.drow {
  box-sizing: border-box;
  display: flex;
  flex-direction: row;
  align-items: flex-start;
  padding: 1.4vh 3vh;
  border-bottom-width: 1px;
  border-bottom-style: solid;
  border-bottom-color: @line;
}

.dlabel {
  width: 30%;
  font-size: @fs-sm;
  color: @text-dim;
}

.dvalue {
  flex: 1;
  box-sizing: border-box;
  font-size: @fs-sm;
}
</style>

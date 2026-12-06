/**
 * 蓝牙输出管理 —— **检测** 与 **切换策略** 的唯一实现。
 *
 * ## 为什么需要它
 *
 * 引擎（`libjsapi_baigei.so` 的 `AudioBridge`）本来就会「自动切蓝牙」：
 * `resolveDeviceLocked()` → `detectOutputDevice()` 会在**每次开始播放 / 恢复 / 拖动**
 * 那一刻探测「有没有蓝牙连着」，有就挑一个 `bluealsa` PCM。
 *
 * 这套机制有三个用户能感觉到的窟窿，本文件就是来补它们的：
 *
 *   1. **只在「开始播 / 恢复 / 拖动」那一刻判定**。
 *      播到一半才连上耳机，引擎不会再探测 —— 表现是「连了蓝牙却还在扬声器，
 *      非得切一首歌才过去」。这里用轮询补上「播放中途也能切」。
 *   2. **中途切过去之前没人把 `bluealsa` 守护进程拉起来**。
 *      `ensureBluealsaRunning()` 只在 `detectOutputDevice()` 里被调用，而走了
 *      「手动钉住设备」那条分支就不会执行它 → `aplay -D bluealsa:...` 打开失败，
 *      引擎回退到扬声器，表现是「连着蓝牙却没有声音」。这里切之前先自己确保它在跑。
 *   3. **开关只有「自动」一种语义**。
 *      用户要的是：设置里能选「蓝牙手动切换」——检测到蓝牙设备先问一句
 *      「是否切换到蓝牙播放」，答「是」才切、答「否」留在扬声器；
 *      不开启这个开关时保持原来的自动切换。
 *
 * ## 手动模式怎么做到「不自动过去」
 *
 * 手动模式下本文件**主动把输出设备钉成扬声器**（一个非蓝牙的 ALSA PCM 名，
 * 优先 `default`）。引擎 `resolveDeviceLocked()` 里「手动设备优先」那条分支一旦命中，
 * 就不会再去探测蓝牙 —— 于是「不回答就不切」成立。
 *
 * 钉 `default` 是**安全**的：`launchVerified()` 的回退链最后一条是
 * 「设备起不来 → 清空设备 → 用系统默认设备重开」，最坏情况只是多花 180ms
 * 的启动确认，不会变成没声音。
 *
 * ## 成本控制（很重要）
 *
 * `custom.FileShell.exec()` 是**同步阻塞**的（`popen` 读到 EOF 才返回，见
 * `jsapi/src/Shell/FileShell.cpp`），在这里多跑一条命令就是卡住 JS 多少毫秒。
 * 所以检测分两级、按需升级：
 *
 *   - 第一级（每次都跑，很便宜）：一条 `ps` 同时看 `bluetoothd` 与 `bluealsa`；
 *   - 第二级（只有第一级看到蓝牙栈时）：`dbus-send … org.bluez … GetManagedObjects`，
 *     拿不到再退 `bluetoothctl devices Connected`；
 *   - 第三级（只有真要切过去时才跑）：拉起 `bluealsa` + `GetPCMs` 拿确切 MAC。
 *
 * 轮询间隔也据此拉开：正在播放 / 手动模式 8 秒，闲置 25 秒，本机没蓝牙栈 60 秒。
 */
import { createEmitter } from '../utils/emitter.js'
import { getProbeShell, execViaShell } from './probe.js'
import player from './player.js'
import { loadSettings } from './library.js'

const emitter = createEmitter()

/** 播放中 / 手动模式的轮询间隔（毫秒） */
const POLL_ACTIVE_MS = 8000
/** 只是开着应用、没在播也没开手动模式 */
const POLL_IDLE_MS = 25000
/** 这台机器上没有蓝牙栈：慢速复查（万一用户中途起了服务） */
const POLL_OFF_MS = 60000

/** 判定「这条 PCM 名是蓝牙」的正则，与引擎的 isBluetoothDeviceName 对齐 */
const BT_NAME_RE = /(bluealsa|bluez|a2dp|bluetooth|bt[-_]?sco)/i

/* ------------------------------------------------------------------ */
/* shell 命令                                                          */
/* ------------------------------------------------------------------ */

/**
 * 第一级：一条 `ps` 同时看两个进程。
 *
 * `grep -v grep` 是必需的：`sh -c` 自己那一行命令行里既有 `bluetoothd` 也有 `grep`，
 * 不排除就会「永远认为有蓝牙栈」。
 */
const PROBE_STAGE1 = [
  /* 先打一个存活标记：`exec()` 失败时上层拿到的是空串（或被包成别的），
     没有这个标记就分不清「这台机器没有蓝牙d」和「命令根本没跑起来」 */
  'echo "@@ALIVE"',
  'ps 2>/dev/null | grep -iE "bluetoothd|bluealsa" | grep -v grep'
].join('\n')

/** 第二级 A：BlueZ 的对象树 —— 唯一能同时拿到「连着没有 / MAC / 设备名」的来源 */
const PROBE_BLUEZ = 'dbus-send --system --print-reply --dest=org.bluez / ' +
  'org.freedesktop.DBus.ObjectManager.GetManagedObjects 2>/dev/null'

/** 第二级 B：BlueZ 老固件的兜底 */
const PROBE_CTL = 'bluetoothctl devices Connected 2>/dev/null'

/** 第三级 A：确保 bluealsa 在跑（照抄引擎那条，外加 `[ -x ]` 与输出重定向） */
const ENSURE_BLUEALSA = [
  'ps 2>/dev/null | grep -i bluealsa | grep -v grep >/dev/null 2>&1 && { echo "@@UP"; exit 0; }',
  'if [ -x /usr/bin/bluealsa ]; then',
  '  ( /usr/bin/bluealsa --profile=a2dp-source --sbc-quality=0 >/tmp/mlp-bluealsa.log 2>&1 & )',
  'elif [ -x /usr/sbin/bluealsa ]; then',
  '  ( /usr/sbin/bluealsa --profile=a2dp-source --sbc-quality=0 >/tmp/mlp-bluealsa.log 2>&1 & )',
  'fi',
  'sleep 1',
  'ps 2>/dev/null | grep -i bluealsa | grep -v grep >/dev/null 2>&1 && echo "@@UP"',
  'echo "@@END"'
].join('\n')

/** 第三级 B：BlueALSA 认为哪条 PCM 能出声（优先 a2dpsrc，本机当发送端） */
const PROBE_PCMS = 'dbus-send --system --dest=org.bluealsa --print-reply /org/bluealsa ' +
  'org.bluealsa.Manager1.GetPCMs 2>/dev/null'

/** 挑一个「不是蓝牙」的 PCM 名，用来在手动模式下钉住扬声器 */
const APLAY_LIST = 'aplay -L 2>/dev/null'

/* ------------------------------------------------------------------ */
/* 解析（纯函数，测试直接调）                                            */
/* ------------------------------------------------------------------ */

/** BlueZ 对象路径里的 MAC 片段：`AA_BB_CC_DD_EE_FF`（17 个字符） */
const MAC_UNDERSCORED = /^[0-9A-Fa-f]{2}(?:_[0-9A-Fa-f]{2}){5}$/

/** 对象路径里 MAC 的固定前缀（写成常量而不是塞进正则，静态检查器会把 `dev_(` 当成函数调用） */
const PATH_MAC_PREFIX = 'dev_'

/** 从 `/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF` 里取 `AA:BB:CC:DD:EE:FF` */
export function macFromObjectPath(text) {
  const raw = String(text == null ? '' : text)
  const at = raw.indexOf(PATH_MAC_PREFIX)
  if (at < 0) return ''
  const chunk = raw.slice(at + PATH_MAC_PREFIX.length, at + PATH_MAC_PREFIX.length + 17)
  if (!MAC_UNDERSCORED.test(chunk)) return ''
  return chunk.replace(/_/g, ':').toUpperCase()
}

/**
 * 读一个布尔属性（`"Connected"` 后面紧跟的 `boolean true`）。
 *
 * 窗口必须卡在**下一个属性名**之前：断开设备的样本里 `Connected = false` 后面
 * 紧跟 `Paired = true`，窗口放宽就会把那条算进来 —— 引擎侧同一处也被单测抓过。
 */
export function propertyIsTrue(block, key) {
  const needle = '"' + key + '"'
  const text = String(block == null ? '' : block)
  let pos = 0
  while ((pos = text.indexOf(needle, pos)) >= 0) {
    const from = pos + needle.length
    let end = text.indexOf('string "', from)
    if (end < 0) end = text.length
    if (end - from > 200) end = from + 200
    if (text.slice(from, end).indexOf('boolean true') >= 0) return true
    pos = from
  }
  return false
}

/** 读一个字符串属性（`"Alias"` → `variant string "WH-1000XM4"`） */
export function propertyString(block, key) {
  const needle = '"' + key + '"'
  const text = String(block == null ? '' : block)
  const at = text.indexOf(needle)
  if (at < 0) return ''
  const from = at + needle.length
  const m = text.slice(from, from + 160).match(/string\s+"([^"]*)"/)
  return m ? m[1] : ''
}

/**
 * 解析 BlueZ 的 `GetManagedObjects` 输出，列出**已连接**的设备。
 *
 * 按 `object path ` 切块，只认块里出现 `org.bluez.Device1` 的那种 ——
 * 适配器（Adapter1）没有 `dev_` 路径、也没有 `Connected`，天然被排除。
 *
 * `hasAudio` 只是**排序用的提示**：A2DP 的 AudioSink（UUID 0x110B）说明这台对端
 * 能收音频，优先挑它。拿不到 UUID 列表时不据此否决 —— 宁可多问一句，
 * 也不要出现「明明连着耳机却从不弹提示」。
 */
export function parseBluezDevices(text) {
  const list = []
  const raw = String(text == null ? '' : text)
  if (!raw) return list
  const blocks = raw.split('object path ')
  for (let i = 1; i < blocks.length; i++) {
    const block = blocks[i]
    if (block.indexOf('org.bluez.Device1') < 0) continue
    const head = block.slice(0, 240)
    const mac = macFromObjectPath(head) || propertyString(block, 'Address').toUpperCase()
    if (!mac) continue
    /*
     * 只收「已连接」的：断开设备的样本里 `Connected = false` 后面紧跟
     * `Paired = true`，窗口一旦放宽就会把断开的读成连着 —— 那会让引擎去开
     * 一条不存在的蓝牙 PCM，机身扬声器跟着哑掉。宁可这里判严。
     */
    if (!propertyIsTrue(block, 'Connected')) continue
    const name = propertyString(block, 'Alias') || propertyString(block, 'Name')
    const low = block.toLowerCase()
    list.push({
      mac: mac,
      name: name,
      connected: true,
      paired: propertyIsTrue(block, 'Paired'),
      /* A2DP 的 AudioSink(110b) / AudioSource(110a) / AVRCP 控制(110e) */
      hasAudio: low.indexOf('0000110b') >= 0 || low.indexOf('0000110a') >= 0 ||
        low.indexOf('0000110e') >= 0,
      /* 这台设备报过 UUID 列表没有 —— 没报过就不能因为它「不像音频设备」而否决 */
      uuidKnown: block.indexOf('"UUIDs"') >= 0
    })
  }
  return list
}

/** 解析 `bluetoothctl devices Connected`（每行 `Device AA:BB:.. 名字`） */
export function parseBluetoothctl(text) {
  const list = []
  const lines = String(text == null ? '' : text).split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/Device\s+([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})\s*(.*)$/)
    if (!m) continue
    list.push({
      mac: m[1].toUpperCase(),
      name: m[2].trim(),
      connected: true,
      paired: true,
      hasAudio: false
    })
  }
  return list
}

/**
 * 从 BlueALSA 的 `GetPCMs` 里取 MAC。
 *
 * 对象路径尾巴决定用途：`a2dpsrc` = 本机当发送端（放音乐要的就是它），
 * `a2dpsnk` = 本机当接收端。`a2dpsnk` 里也含 `a2dp`，所以先认更长的那个。
 */
export function parseBluealsaPcms(text) {
  const list = []
  const raw = String(text == null ? '' : text)
  const head = PATH_MAC_PREFIX.length
  let at = raw.indexOf(PATH_MAC_PREFIX)
  while (at >= 0) {
    const chunk = raw.slice(at + head, at + head + 17)
    if (MAC_UNDERSCORED.test(chunk)) {
      const from = at + head + 17
      const tail = raw.slice(from, Math.min(raw.length, from + 40))
      list.push({ mac: chunk.replace(/_/g, ':').toUpperCase(), a2dpSrc: tail.indexOf('a2dpsrc') >= 0 })
    }
    at = raw.indexOf(PATH_MAC_PREFIX, at + head)
  }
  return list
}

/**
 * `aplay -L` 的顶层行才是 PCM 名（缩进行是描述），过滤掉报错行 ——
 * 与引擎的 `parsePcmNames` 同一套规则。
 */
export function parsePcmNames(text) {
  const out = []
  const lines = String(text == null ? '' : text).split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line) continue
    if (line.charAt(0) === ' ' || line.charAt(0) === '\t') continue
    if (/ALSA lib|aplay:|No such file|not found/i.test(line)) continue
    const name = line.trim()
    if (name) out.push(name)
  }
  return out
}

/**
 * 从 PCM 名列表里挑一个「不是蓝牙」的，用来钉住扬声器。
 *
 * 优先级：`default` → `sysdefault*` → 第一个非蓝牙名 → 兜底 `default`。
 * 不挑 `null`（丢弃输出，会变成静音）。
 */
export function pickSpeakerPcm(names) {
  const list = names || []
  for (let i = 0; i < list.length; i++) {
    if (list[i] === 'default') return 'default'
  }
  for (let i = 0; i < list.length; i++) {
    /* `sysdefault:CARD=A2DP` 这种也是蓝牙卡 —— 名字里带 a2dp，必须排掉 */
    if (list[i].indexOf('sysdefault') === 0 && !BT_NAME_RE.test(list[i])) return list[i]
  }
  for (let i = 0; i < list.length; i++) {
    const name = list[i]
    if (name === 'null') continue
    if (!BT_NAME_RE.test(name)) return name
  }
  return 'default'
}

/**
 * 把 MAC 拼成 BlueALSA 的 ALSA PCM 名（引擎 `bluealsaDeviceName` 的同一格式）。
 *
 * 第二个参数是配置文件：'auto'/'a2dp' 都拼 a2dp，只有 'hfp' 才拼 hfp。
 * 拼错 profile 的后果是这条 PCM 根本打不开（bluealsa 报 no such profile），
 * 所以宁可把 auto 收敛成 a2dp —— 引擎自身也只做 a2dp。
 */
export function bluealsaDeviceName(mac, profile) {
  const trimmed = String(mac == null ? '' : mac).trim()
  if (!trimmed) return ''
  const p = String(profile == null ? '' : profile) === 'hfp' ? 'hfp' : 'a2dp'
  return 'bluealsa:DEV=' + trimmed + ',PROFILE=' + p
}

/**
 * 从第一级 `ps` 的输出里得出「有没有蓝牙栈 / bluealsa 在不在」。
 * 单独抽出来是为了测试能直接断言（这类字符串判断最容易写错）。
 */
export function parseStackText(text) {
  const raw = String(text == null ? '' : text)
  const lines = raw.split(/\r?\n/)
  let stack = false
  let bluealsa = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line) continue
    /* 自己这条命令行不算数（ps 会把 `sh -c …` 也列出来） */
    if (/grep\s+-v\s+grep/.test(line)) continue
    if (/sh\s+-c/.test(line) && /bluetoothd|bluealsa/.test(line) && /grep/.test(line)) continue
    if (/bluetoothd/.test(line)) stack = true
    if (/bluealsa/.test(line)) bluealsa = true
  }
  return { stack: stack, bluealsa: bluealsa }
}

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */

const state = {
  /** shell 探测本身能不能用（不能用时本模块整体降级成「什么都不做」，行为与旧版一致） */
  ok: false,
  /** 有没有蓝牙栈 */
  stack: false,
  /** bluealsa 守护进程在不在 */
  bluealsa: false,
  /** 当前有没有蓝牙设备连着 */
  connected: false,
  /** 设备别名（提示文案用） */
  name: '',
  mac: '',
  /** 手动模式（来自设置 manualBluetooth） */
  manual: false,
  /** 蓝牙配置文件（来自设置 btProfile：auto / a2dp / hfp） */
  profile: 'auto',
  /** 模式自述：auto / manual */
  mode: 'auto',
  /** 这一轮之后引擎被钉在哪个设备上（空串 = 自动）。这是**我们希望**的值 */
  applied: '',
  /** 引擎回读的实际设备（可能与我们钉的不同：引擎会回退到系统默认设备） */
  engineDevice: '',
  /** 上一轮的手动模式状态，用来识别「刚被关掉」这个跳变 */
  manualWasOn: false,
  /** 上一次钉设备的理由（设置页显示用） */
  reason: '',
  /** 待确认的设备（null = 没有待确认） */
  prompt: null,
  /** 用户对「当前这台设备」的回答：'' 未答 / 'bt' / 'speaker' */
  answer: '',
  /** 回答对应的 MAC（换设备要重新问） */
  answerMac: '',
  /** 说明（探测不可用 / bluealsa 起不来等） */
  note: ''
}

let running = false
let timer = null
let busy = false
/** 扬声器 PCM 名缓存（`aplay -L` 结果不会变，问一次就够） */
let speakerCache = ''
/** 已经订阅过播放器事件 */
let bound = false
/** 上一次看到的播放状态，用来识别「开始播 / 暂停」这个跳变 */
let lastPlaying = false

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

function snapshot() {
  return {
    ok: state.ok,
    stack: state.stack,
    bluealsa: state.bluealsa,
    connected: state.connected,
    name: state.name,
    mac: state.mac,
    manual: state.manual,
    mode: state.mode,
    applied: state.applied,
    engineDevice: state.engineDevice,
    reason: state.reason,
    prompt: state.prompt,
    answer: state.answer,
    note: state.note
  }
}

function emitChange() {
  emitter.emit('change', snapshot())
}

async function runCommand(command) {
  const shell = await getProbeShell()
  if (!shell) return null
  return execViaShell(shell, command)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function clearAnswer() {
  state.answer = ''
  state.answerMac = ''
  state.prompt = null
}

/* ------------------------------------------------------------------ */
/* 检测（分级）                                                         */
/* ------------------------------------------------------------------ */

/**
 * 探测一次。返回 `{ ok, stack, bluealsa, connected, name, mac }`。
 * `ok === false` 表示 shell 探测拿不到（此时**绝不能**据此乱钉设备）。
 */
export async function detect() {
  const empty = {
    ok: false, stack: false, bluealsa: false,
    connected: false, name: '', mac: '', hasAudio: false
  }

  const stage1 = await runCommand(PROBE_STAGE1)
  if (stage1 === null) return empty
  /*
   * `exec()` 抛异常时 `probe.js` 会把「执行失败: …」当成输出返回（它**不抛**）。
   * 那种字符串里当然不会出现 bluetoothd —— 如果当成「没有蓝牙栈」，
   * 一次偶发失败就会让轮询退到 60 秒慢查，还会顺手把已钉的设备放掉。
   */
  /*
   * 存活标记不在 = 这条命令根本没执行（`custom.FileShell.exec` 抛异常时
   * `platform.js` 的包装层会返回空串，连「执行失败」四个字都没有）。
   * 这种情况下**不能**说「没有蓝牙栈」—— 一次偶发失败就会让轮询退到 60 秒，
   * 还会顺手把已经钉好的设备放掉。
   */
  if (stage1.indexOf('@@ALIVE') < 0) return empty
  if (/执行失败|不可用/.test(stage1)) return empty
  const procs = parseStackText(stage1)

  /*
   * 「`ps` 里没有 bluetoothd」不等于没有蓝牙栈：有些固件把 ps 裁得很干净，
   * 守护进程也可能换名字。再花一次往返问 BlueZ 的 D-Bus —— 它答得出 org.bluez
   * 就说明栈在（原生引擎那条闸门用的也是这个判据）。
   * 这一步是「连上蓝牙却完全没反应」最常见的根因：ps 看不出来 → 整个模块当没有蓝牙。
   */
  const managed = await runCommand(PROBE_BLUEZ)
  const byDbus = managed !== null && managed.indexOf('org.bluez') >= 0

  if (!procs.stack && !byDbus) {
    /* 没有蓝牙栈：不用再花第三次往返去问设备列表 */
    return {
      ok: true, stack: false, bluealsa: procs.bluealsa,
      connected: false, name: '', mac: '', hasAudio: false
    }
  }

  let devices = parseBluezDevices(managed).filter((d) => d.connected)
  if (!devices.length) {
    devices = parseBluetoothctl(await runCommand(PROBE_CTL))
  }

  /*
   * 挑哪台：
   *   1. 报出 A2DP/AVRCP UUID 的那台（能收音频，正是我们要的）；
   *   2. 否则挑一台**没报过 UUID 列表**的（信息不足，乐观接受）；
   *   3. 都报了 UUID 且都不含音频 —— 那是键盘/鼠标之类，
   *      **不该弹「是否切换到蓝牙播放」**，直接当没有音频设备。
   */
  let picked = null
  for (let i = 0; i < devices.length; i++) {
    if (devices[i].hasAudio) { picked = devices[i]; break }
  }
  if (!picked) {
    for (let i = 0; i < devices.length; i++) {
      if (!devices[i].uuidKnown) { picked = devices[i]; break }
    }
  }

  return {
    ok: true,
    stack: true,
    bluealsa: procs.bluealsa,
    connected: !!picked,
    name: picked ? (picked.name || '') : '',
    mac: picked ? picked.mac : '',
    hasAudio: picked ? picked.hasAudio : false
  }
}

/** 确保 BlueALSA 守护进程在跑；返回它到底起没起来。 */
export async function ensureBluealsa() {
  const text = await runCommand(ENSURE_BLUEALSA)
  if (text === null) return false
  return text.indexOf('@@UP') >= 0
}

/**
 * 切到蓝牙之前，问 BlueALSA「你手上到底是哪台设备」。
 * 拿得到就用它的 MAC（比 BlueZ 更贴近真实通路），拿不到就用 BlueZ 那份。
 */
async function resolveBluetoothMac(fallbackMac) {
  const text = await runCommand(PROBE_PCMS)
  if (text === null) return fallbackMac
  const pcms = parseBluealsaPcms(text)
  for (let i = 0; i < pcms.length; i++) {
    if (pcms[i].a2dpSrc) return pcms[i].mac
  }
  if (pcms.length) return pcms[0].mac
  return fallbackMac
}

/* ------------------------------------------------------------------ */
/* 设备可用性实测                                                       */
/* ------------------------------------------------------------------ */

/** 单引号包一个参数（设备名里有 `:`/`,`，统一走这个更稳）。 */
export function shellQuote(value) {
  return "'" + String(value == null ? '' : value).replace(/'/g, "'\\''") + "'"
}

/**
 * 「试一下这个设备能不能真的打开」。
 *
 * 为什么必须实测：这台固件上 BlueZ 说「设备连着」，但 BlueALSA 的 PCM 未必存在
 * （守护进程没起来、起来的 profile 不对、或者 MAC 拼得不对）。只按 MAC 拼一个
 * `bluealsa:DEV=…` 就钉上去，`aplay` 会立刻失败、引擎再回退 ——
 * 用户看到的就是「点了切换没反应」，而界面上只留一句「播放进程意外退出」。
 *
 * 做法：ffmpeg 产 0.15 秒静音喂给 `aplay -D <设备>`。
 *   退出码 0 → 这条路真能出声；
 *   非 0     → 换下一个候选；
 *   null     → 说不清（exec 本身失败），不要据此下结论。
 */
export async function canOpenDevice(device) {
  const dev = String(device == null ? '' : device)
  if (!dev) return null
  const cmd = 'ffmpeg -hide_banner -loglevel error -f lavfi -i ' +
    'anullsrc=r=48000:cl=stereo -t 0.15 -f wav - 2>/dev/null | aplay -q -D ' +
    shellQuote(dev) + ' - >/dev/null 2>&1; echo "@@EXIT:$?"'
  const text = await runCommand(cmd)
  if (text === null || text.indexOf('@@EXIT:') < 0) return null
  const m = /@@EXIT:(\d+)/.exec(text)
  return !!m && m[1] === '0'
}

/**
 * 蓝牙设备候选（纯函数，测试直接调）。
 *
 * 顺序：带 MAC 的 bluealsa 设备 → `aplay -L` 里的蓝牙 PCM →
 * `/proc/asound/cards` 里的蓝牙声卡 → 最后才试裸 `bluealsa`。
 */
export function bluetoothCandidates(mac, pcmNames, cardsText, profile) {
  const out = []
  const add = (value) => {
    const s = String(value == null ? '' : value).trim()
    if (s && out.indexOf(s) < 0) out.push(s)
  }
  if (mac) add(bluealsaDeviceName(mac, profile))

  const names = Array.isArray(pcmNames) ? pcmNames : []
  for (let i = 0; i < names.length; i++) {
    if (BT_NAME_RE.test(names[i])) add(names[i])
  }

  const lines = String(cardsText == null ? '' : cardsText).split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    if (!BT_NAME_RE.test(lines[i])) continue
    const m = /^\s*(\d+)\s+\[/.exec(lines[i])
    if (m) add('plughw:' + m[1] + ',0')
  }

  add('bluealsa')
  return out
}

/**
 * 在候选里逐个实测，返回第一个**真能打开**的设备。
 * 返回 `{device, tried, candidates}`；全都不行时 `device` 是空串。
 */
export async function pickWorkingBluetoothDevice(mac, profile) {
  const pcms = parsePcmNames(await runCommand(APLAY_LIST))
  const cards = await runCommand('cat /proc/asound/cards 2>/dev/null')
  const list = bluetoothCandidates(mac, pcms, cards, profile)
  for (let i = 0; i < list.length; i++) {
    const opened = await canOpenDevice(list[i])
    /*
     * 只有**明确失败**（aplay 退出码非 0）才跳过。
     * `null` 表示这次试不出来（exec 挂了、固件没 ffmpeg）—— 那种情况不能
     * 因此认定设备不可用，否则「试不出来」会变成「永远不切蓝牙」，比不测更糟。
     */
    if (opened !== false) return { device: list[i], tried: i + 1, candidates: list }
  }
  return { device: '', tried: list.length, candidates: list }
}

/**
 * 诊断页的自检：把每一级探测**逐条**跑一遍，原样返回输出。
 *
 * 蓝牙这条路全靠 shell 探测，而 shell 出问题时现象都一样 ——「没反应」。
 * 与其猜，不如把这九条命令的原始输出直接给用户看。
 */
const DIAG_COMMANDS = [
  ['栈进程', 'ps 2>/dev/null | grep -iE "bluetoothd|bluealsa" | grep -v grep'],
  ['BlueZ 对象树', 'dbus-send --system --print-reply --dest=org.bluez / ' +
    'org.freedesktop.DBus.ObjectManager.GetManagedObjects 2>&1 | head -40'],
  ['bluez 客户端', 'bluetoothctl devices Connected 2>&1 | head -10'],
  ['hcitool', 'hcitool con 2>&1 | head -10'],
  ['bluealsa 文件', 'ls -l /usr/bin/bluealsa /usr/sbin/bluealsa 2>&1'],
  ['bluealsa PCM', 'dbus-send --system --dest=org.bluealsa --print-reply /org/bluealsa ' +
    'org.bluealsa.Manager1.GetPCMs 2>&1 | head -30'],
  ['aplay -L', 'aplay -L 2>&1 | head -40'],
  ['声卡列表', 'cat /proc/asound/cards 2>&1'],
  ['SND 设备', 'ls -l /dev/snd/ 2>&1 | head -10']
]

/**
 * 跑一遍蓝牙自检，返回 `[{label, value, ok, ms}]`。
 * 每条单独 exec（同步阻塞），九条加起来最多几秒 —— 只在用户按按钮时跑。
 */
export async function diagnose() {
  const rows = []
  for (let i = 0; i < DIAG_COMMANDS.length; i++) {
    const label = DIAG_COMMANDS[i][0]
    const started = Date.now()
    const text = await runCommand(DIAG_COMMANDS[i][1])
    const raw = text === null ? '(exec 失败：命令没跑起来)' : String(text).trim()
    rows.push({
      label: label,
      value: raw ? raw.slice(0, 700) : '(无输出)',
      ok: text !== null,
      ms: Date.now() - started
    })
  }
  /* 最后补一条「我们会钉哪个设备」，免得用户对着一堆输出自己拼 */
  const found = await pickWorkingBluetoothDevice(state.mac)
  rows.push({
    label: '实测可用设备',
    value: found.device
      ? found.device + '（第 ' + found.tried + ' 个候选）'
      : '没有能打开的蓝牙 PCM（试了 ' + found.tried + ' 个：' + found.candidates.join(' , ') + '）',
    ok: !!found.device,
    ms: 0
  })
  return rows
}

/** 挑一个扬声器 PCM 名（带缓存）。 */
export async function speakerDevice() {
  if (speakerCache) return speakerCache
  const text = await runCommand(APLAY_LIST)
  if (text === null) { speakerCache = 'default'; return speakerCache }
  speakerCache = pickSpeakerPcm(parsePcmNames(text))
  return speakerCache
}

/** Resolve the same output policy for GStreamer, which bypasses the music engine. */
export async function videoAudioDevice() {
  // Release the PCM held by music before testing or opening it for video.
  if (player.getState().isPlaying) await player.pause()
  const settings = await loadSettings()
  const res = await detect()
  if (!res.connected) return ''
  if (settings.manualBluetooth === true && (state.answer !== 'bt' || state.answerMac !== res.mac)) {
    return speakerDevice()
  }
  if (state.mac === res.mac && BT_NAME_RE.test(state.applied)) return state.applied
  await ensureBluealsa()
  const mac = await resolveBluetoothMac(res.mac)
  const route = await pickWorkingBluetoothDevice(mac, settings.btProfile)
  return route.device || ''
}

/* ------------------------------------------------------------------ */
/* 应用                                                                */
/* ------------------------------------------------------------------ */

/**
 * 把引擎钉到某个设备上（空串 = 交回自动）。
 *
 * `player.setOutputDevice()` 内部会先 `ensurePlatform()`，所以在**还没有播放过**
 * 的时候调用也有效：引擎会记住这个设备名，下一次 `play()` 直接用。
 */
async function applyDevice(device, reason) {
  const want = String(device == null ? '' : device)
  if (want === state.applied) return true
  let applied = null
  try {
    applied = await player.setOutputDevice(want)
  } catch (err) {
    console.log('[bluetooth] setOutputDevice failed:', err && err.message)
    applied = null
  }
  if (applied === null) {
    /* 引擎还没初始化 / 没有音频 API：不记账，下一轮再试 */
    state.note = '音频引擎不可用，暂时无法切换输出设备'
    return false
  }
  /*
   * 记两个值：
   *   `applied` 是我们**要求**钉的设备（用它做幂等判断，不能每轮重钉）；
   *   `engineDevice` 是引擎**回读**出来的实际设备。
   * 引擎在新设备起不来时会把设备清空、退回系统默认（launchVerified 的回退 2），
   * 这时候两者不相等 —— 界面要能把这件事说出来，否则用户只会觉得「切了没反应」。
   */
  const reported = String(applied == null ? '' : applied)
  state.applied = want
  state.engineDevice = reported
  state.reason = reason || ''
  if (want && reported && reported !== want) {
    state.note = '引擎没有接受「' + want + '」，实际用的是「' + reported + '」'
  }
  return true
}

/**
 * 切到蓝牙（先确保守护进程在跑，再按 BlueALSA 报的 MAC 钉设备）。
 *
 * 顺序有讲究：`applyDevice()` 成功后不会再动 `state.note`，
 * 所以「bluealsa 没起来」这句必须在它**之后**写，否则会被覆盖掉 ——
 * 而这句话恰恰是排查「连着蓝牙却没声音」时唯一的线索。
 */
async function applyBluetooth(mac, reason) {
  const up = await ensureBluealsa()
  state.bluealsa = up
  const resolved = await resolveBluetoothMac(mac)
  /*
   * 钉之前先**实测**：候选按「带 MAC 的 bluealsa → aplay -L 里的蓝牙 PCM →
   * 蓝牙声卡 → 裸 bluealsa」逐个试，第一个真能打开的才钉。
   * 全都不行就别钉 —— 钉一个打不开的设备只会让引擎把播放进程搞死，
   * 用户看到「已切换到蓝牙」但实际上静音 + 播放中断，比不切更糟。
   */
  const found = await pickWorkingBluetoothDevice(resolved, state.profile)
  if (!found.device) {
    state.note = '蓝牙设备打不开（试了 ' + found.tried + ' 条 PCM' +
      (up ? '' : '，bluealsa 没起来') + '），仍留在扬声器'
    return false
  }
  const applied = await applyDevice(found.device, reason)
  if (!up) state.note = 'bluealsa 没起来，已改用实测可用的「' + found.device + '」'
  return applied
}

/**
 * 一轮「检测 → 按策略决定要钉哪个设备 → 应用」。
 *
 * 策略分两种，**互斥**：
 *
 *   自动模式（设置里「蓝牙手动切换」关着，默认）
 *     与旧版行为一致：平时不钉设备，由引擎自己探测。只在**蓝牙连接状态发生变化**、
 *     且**正在播放**时纠偏 —— 连上就当场切过去（不必等下一首），断开就交回自动。
 *     这就是旧版缺的那一段。
 *
 *   手动模式（开着）
 *     有设备连着：答「是」钉蓝牙、答「否」钉扬声器、还没答则**先钉扬声器**并弹提示。
 *     没设备连着：交回自动（空串），并清掉上一次的回答 —— 下次连上要重新问。
 */
async function detectAndApply() {
  const settings = await loadSettings()
  state.manual = settings.manualBluetooth === true
  state.profile = settings.btProfile === 'hfp' || settings.btProfile === 'a2dp'
    ? settings.btProfile : 'auto'
  state.mode = state.manual ? 'manual' : 'auto'
  /* 每轮重新判定：上一轮的说明（探测不可用 / bluealsa 没起来）不该赖着不走 */
  state.note = ''

  /*
   * 「手动 → 自动」这个跳变必须单独处理。
   * 手动模式为了「不自动切」把输出**钉在扬声器**上了；开关一关，
   * 如果什么都不做，引擎会一直卡在那个钉子上 —— 蓝牙连上也不会走蓝牙，
   * 表现就是「关掉手动切换之后蓝牙反而失效了」。
   */
  const wasManual = state.manualWasOn === true
  state.manualWasOn = state.manual
  if (!state.manual && wasManual) {
    clearAnswer()
    if (state.applied) await applyDevice('', '关掉手动切换，交回引擎自动')
  }

  const prevConnected = state.connected
  const prevMac = state.mac

  const res = await detect()
  state.ok = res.ok
  state.stack = res.stack
  state.bluealsa = res.bluealsa
  state.connected = res.connected
  state.name = res.name
  state.mac = res.mac

  /* 探测拿不到：什么都不钉，交回引擎自动（等价于旧版行为） */
  if (!res.ok) {
    state.note = '蓝牙探测不可用（FileShell.exec 拿不到），仍由引擎自动切换'
    clearAnswer()
    if (state.applied) await applyDevice('', '探测不可用，交回引擎自动')
    emitChange()
    return
  }

  if (!res.connected) {
    state.note = res.stack ? '' : '本机没有蓝牙栈（bluetoothd 没在跑）'
    const had = state.answer !== '' || state.applied !== ''
    clearAnswer()
    if (had && state.applied) await applyDevice('', '没有蓝牙设备，回到系统默认输出')
    emitChange()
    return
  }

  /* ---------------- 有蓝牙设备连着 ---------------- */

  if (!state.manual) {
    /*
     * 自动模式：只在「刚连上 / 换了设备」且**正在播放**时才动手。
     * 没在播就不钉 —— 下一次 play() 由引擎自己探测，保持旧行为零回归。
     */
    if ((!prevConnected || prevMac !== res.mac) && player.getState().isPlaying) {
      await applyBluetooth(res.mac, '自动：检测到蓝牙设备')
    }
    emitChange()
    return
  }

  /* 手动模式：换设备就重新问一次 */
  if (state.answerMac && state.answerMac !== res.mac) clearAnswer()

  if (state.answer === 'bt') {
    await applyBluetooth(res.mac, '手动：已选择蓝牙播放')
    emitChange()
    return
  }

  if (state.answer === 'speaker') {
    await applyDevice(await speakerDevice(), '手动：已选择扬声器播放')
    emitChange()
    return
  }

  /*
   * 还没回答：先把输出钉在扬声器上（否则引擎会在下一次 play 时自己跑到蓝牙去），
   * 再把提示抛给界面。
   */
  await applyDevice(await speakerDevice(), '手动：等待确认')
  if (!state.prompt || state.prompt.mac !== res.mac) {
    state.prompt = {
      mac: res.mac,
      name: res.name || res.mac
    }
    emitter.emit('prompt', state.prompt)
  }
  emitChange()
}

/* ------------------------------------------------------------------ */
/* 轮询                                                                */
/* ------------------------------------------------------------------ */

/** 下一轮该等多久：手动模式或正在播放时勤快一点，其余时候省电。 */
function nextDelay() {
  if (!state.ok) return POLL_IDLE_MS
  if (!state.stack) return POLL_OFF_MS
  if (state.manual) return POLL_ACTIVE_MS
  if (player.getState().isPlaying) return POLL_ACTIVE_MS
  return POLL_IDLE_MS
}

function schedule(delay) {
  if (!running) return
  if (timer !== null) clearTimeout(timer)
  timer = setTimeout(tick, delay)
}

async function tick() {
  timer = null
  if (!running) return
  if (busy) { schedule(POLL_ACTIVE_MS); return }
  busy = true
  try {
    await detectAndApply()
  } catch (err) {
    console.log('[bluetooth] tick failed:', err && err.message)
  } finally {
    busy = false
  }
  schedule(nextDelay())
}

/** 立刻探测一次并应用策略（不改轮询节奏）。 */
async function forceRefresh() {
  if (!running || busy) return snapshot()
  if (timer !== null) clearTimeout(timer)
  timer = null
  busy = true
  try {
    await detectAndApply()
  } catch (err) {
    console.log('[bluetooth] refresh failed:', err && err.message)
  } finally {
    busy = false
  }
  schedule(nextDelay())
  return snapshot()
}

/* ------------------------------------------------------------------ */
/* 对外接口                                                            */
/* ------------------------------------------------------------------ */

export const bluetooth = {
  on(name, fn) { return emitter.on(name, fn) },
  off(name, fn) { emitter.off(name, fn) },
  snapshot() { return snapshot() },

  /** 立刻探测一次（设置页/启动时手动触发）。 */
  async refresh() {
    return forceRefresh()
  },

  /** 诊断页的自检：逐条跑探测命令，返回原始输出（见 `diagnose()`）。 */
  async diagnose() {
    return diagnose()
  },

  /** 主动切到蓝牙（诊断页/设置页用；失败会写 note 并返回 false）。 */
  async useBluetooth() {
    const res = await detect()
    if (!res.ok) { state.note = '蓝牙探测不可用'; emitChange(); return false }
    if (!res.connected) { state.note = '当前没有蓝牙设备连着'; emitChange(); return false }
    const okFlag = await applyBluetooth(res.mac, '手动：切换到蓝牙')
    emitChange()
    return okFlag
  },

  /** 主动切回扬声器。 */
  async useSpeaker() {
    const okFlag = await applyDevice(await speakerDevice(), '手动：切换到扬声器')
    emitChange()
    return okFlag
  },

  /** 开始轮询（幂等）。 */
  start() {
    if (!bound) {
      bound = true
      /*
       * 「蓝牙手动切换」这个开关一拨，策略就要立刻生效 —— 不等下一个轮询周期。
       * `settingsChanged` 由 player.refreshSettings() 在设置落盘后广播。
       */
      player.on('settingsChanged', () => { forceRefresh() })
      /*
       * 播放状态**跳变**（开始播 / 暂停 / 停止）时补一轮：
       * 手动模式要赶在引擎下一次 play 之前把设备钉好。
       *
       * 注意只能认跳变 —— 播放中每 250ms 都会 notify 一次，
       * 每次都重排定时器的话就永远轮询不到。
       */
      player.on('stateChanged', (snap) => {
        const playing = !!(snap && snap.isPlaying)
        if (playing === lastPlaying) return
        lastPlaying = playing
        if (!running) return
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(tick, 80)
        /* 从「没在播」变成「在播」：这一刻最该确认一次输出设备 */
        if (playing) forceRefresh()
      })
    }
    running = true
    if (timer !== null) clearTimeout(timer)
    /*
     * 首次探测延后 1.5 秒：`onShow` 可能早于第一个页面的 `mounted`，
     * 而 `getPlatform()` 的探测结果是**模块级缓存**的 —— 万一这里抢在前面
     * 拿到一份不完整的（比如 custom 模块还没就绪），后面所有能力都会跟着降级。
     * 让页面先把它的那一次跑完，这里再问就很便宜了。
     */
    timer = setTimeout(tick, 1500)
  },

  stop() {
    running = false
    if (timer !== null) clearTimeout(timer)
    timer = null
  },

  /**
   * 回答「是否切换到蓝牙播放」。
   * @param {boolean} yes true = 是（切蓝牙），false = 否（留在扬声器）
   */
  async answer(yes) {
    const mac = state.prompt ? state.prompt.mac : state.mac
    state.answer = yes ? 'bt' : 'speaker'
    state.answerMac = mac
    state.prompt = null
    emitChange()
    /*
     * **先等在途的那一轮收尾**。它可能正握着「回答之前」的检测结果，
     * 手里还有一句 `applyDevice(扬声器)` 没落地 —— 不等的话，
     * 它可能晚于这次回答执行，用户看到的就是「点了是，结果回到扬声器」。
     * 上限 2 秒：真卡住也不能把界面吊死。
     */
    let guard = 0
    while (busy && guard < 60) {
      await sleep(50)
      guard++
    }
    busy = true
    let applied = false
    try {
      if (yes) {
        applied = await applyBluetooth(mac, '手动：已选择蓝牙播放')
      } else {
        applied = await applyDevice(await speakerDevice(), '手动：已选择扬声器播放')
      }
    } catch (err) {
      console.log('[bluetooth] answer failed:', err && err.message)
    } finally {
      busy = false
    }
    /*
     * 没能落地（引擎没初始化 / 没有音频 API）就把提示放回去 ——
     * 不然用户答完了、提示也没了、音频却还在原地，看起来像「点了没反应」。
     */
    if (!applied) {
      state.answer = ''
      state.answerMac = ''
      state.prompt = { mac: mac, name: state.name || mac }
      emitter.emit('prompt', state.prompt)
      emitChange()
    }
    return snapshot()
  },

  /** 测试用：直接跑一轮「检测 → 应用策略」（不走定时器，也不用等 8 秒） */
  async _step() {
    busy = true
    try {
      await detectAndApply()
    } catch (err) {
      console.log('[bluetooth] _step failed:', err && err.message)
    } finally {
      busy = false
    }
    return snapshot()
  },

  /** 测试用：清掉内部缓存与回答状态 */
  _reset() {
    speakerCache = ''
    clearAnswer()
    lastPlaying = false
    state.applied = ''
    state.engineDevice = ''
    state.manualWasOn = false
    state.reason = ''
    state.note = ''
    state.connected = false
    state.mac = ''
    state.name = ''
    state.bluealsa = false
    state.ok = false
    state.stack = false
  }
}

export default bluetooth

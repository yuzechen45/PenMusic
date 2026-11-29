/**
 * 蓝牙输出管理（services/bluetooth.js）的回归测试。
 *
 * 被测的东西分两层，分别对应两类真实的坑：
 *
 *   一、**解析**：DBus 的 `dbus-send` 输出、`bluetoothctl`、`aplay -L`
 *       都是「文本差一个字符就判错」的东西。尤其 `Connected = false` 后面紧跟
 *       `Paired = true` 这一条 —— 窗口放宽就会把「断开」读成「连着」，
 *       后果是引擎去开一条不存在的蓝牙 PCM，机身扬声器跟着哑掉。
 *
 *   二、**策略**：什么时候钉设备、钉哪个、什么时候交回自动。
 *       这块最容易回归成「手动模式其实还是自动」或者「蓝牙一断就再也不出声」，
 *       所以按场景逐条钉住（自动/手动 × 有设备/没设备 × 在播/没在播）。
 *
 * 用法：node .tools_tmp/test-bluetooth.js    退出码 1 = 有用例不通过
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  OK   ' + label) }
  else { fail++; console.log('  XX   ' + label + (extra !== undefined ? '   ' + extra : '')) }
}

const BT_FILE = path.join(__dirname, '..', 'ui', 'src', 'services', 'bluetooth.js')
const EMITTER_FILE = path.join(__dirname, '..', 'ui', 'src', 'utils', 'emitter.js')

/* ================================================================== */
/* 载入被测模块（去掉 import，注入假平台）                              */
/* ================================================================== */

function emitterSource() {
  return fs.readFileSync(EMITTER_FILE, 'utf8')
    .replace(/\bexport\s+function\b/g, 'function')
}

/**
 * @param {Object} env 可变的假环境（见 makeEnv）
 */
function loadBluetooth(env) {
  let js = fs.readFileSync(BT_FILE, 'utf8')
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"]\s*$/gm, '')
    .replace(/^export\s+default\s+\w+\s*$/gm, '')
    .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')

  js = emitterSource() + '\n' + js +
    '\nmodule.exports = {' +
    ' bluetooth, detect, ensureBluealsa, speakerDevice,' +
    ' macFromObjectPath, propertyIsTrue, propertyString, parseBluezDevices,' +
    ' parseBluetoothctl, parseBluealsaPcms, parsePcmNames, pickSpeakerPcm,' +
    ' bluealsaDeviceName, parseStackText, canOpenDevice, pickWorkingBluetoothDevice,' +
    ' bluetoothCandidates, shellQuote, diagnose };\n'

  const sandbox = {
    module: { exports: {} },
    console: console,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    getProbeShell: function () {
      return env.shellAvailable === false ? Promise.resolve(null) : Promise.resolve({ exec: function () {} })
    },
    execViaShell: function (shell, command) {
      return Promise.resolve(env.route(command))
    },
    player: env.player,
    loadSettings: function () {
      return Promise.resolve({ manualBluetooth: env.manual === true })
    }
  }
  sandbox.global = sandbox
  vm.runInNewContext(js, sandbox, { filename: 'bluetooth.js' })
  return sandbox.module.exports
}

/* ================================================================== */
/* 假环境                                                              */
/* ================================================================== */

/**
 * @param {Object} [options]
 *   - stack: 第一级 `ps` 的输出
 *   - bluez: GetManagedObjects 的输出
 *   - ctl:   bluetoothctl 的输出
 *   - pcms:  GetPCMs 的输出
 *   - aplay: aplay -L 的输出
 *   - cards: /proc/asound/cards 的输出
 *   - probeExit: `{ 设备名: 退出码 }`，控制「实测设备能不能打开」
 *   - bluealsaUp: 拉起 bluealsa 之后是否起来
 *   - manual: 设置里的「蓝牙手动切换」
 *   - playing: 播放器是不是在播
 */
function makeEnv(options) {
  const opt = options || {}
  const env = {
    shellAvailable: opt.shellAvailable !== false,
    manual: opt.manual === true,
    playing: opt.playing === true,
    stack: opt.stack,
    bluez: opt.bluez,
    ctl: opt.ctl,
    pcms: opt.pcms,
    aplay: opt.aplay,
    cards: opt.cards,
    probeExit: opt.probeExit,
    bluealsaUp: opt.bluealsaUp !== false,
    /* 模拟 FileShell 整个挂掉：命令返回空串（连「执行失败」都没有） */
    shellDead: opt.shellDead === true,
    calls: [],
    ensureCount: 0,
    player: null
  }

  if (env.stack === undefined) env.stack = '  512 root  0:00 /usr/bin/bluetoothd -n\n'

  env.player = {
    on: function () { return function () {} },
    getState: function () { return { isPlaying: env.playing } },
    setOutputDevice: function (device) {
      env.calls.push(device)
      return Promise.resolve(device)
    }
  }

  env.route = function (command) {
    const cmd = String(command || '')
    // 「实测设备能不能打开」：`… | aplay -q -D '<设备>' …; echo "@@EXIT:$?"`
    const probe = /aplay -q -D '([^']*)'/.exec(cmd)
    if (probe) {
      const map = env.probeExit || {}
      const code = map[probe[1]] === undefined ? 0 : map[probe[1]]
      return '@@EXIT:' + code + '\n'
    }
    if (cmd.indexOf('/proc/asound/cards') >= 0) return env.cards || ''
    if (cmd.indexOf('bluetoothd|bluealsa') >= 0) {
      if (env.shellDead) return ''
      /* 真实命令先 echo 一个存活标记：没有它就无法区分「没蓝牙栈」和「命令没跑」 */
      return '@@ALIVE\n' + env.stack
    }
    if (cmd.indexOf('GetManagedObjects') >= 0) return env.bluez || ''
    if (cmd.indexOf('devices Connected') >= 0) return env.ctl || ''
    if (cmd.indexOf('bluealsa --profile') >= 0) {
      env.ensureCount++
      return env.bluealsaUp ? '@@UP\n@@END\n' : '@@END\n'
    }
    if (cmd.indexOf('GetPCMs') >= 0) return env.pcms || ''
    if (cmd.indexOf('aplay -L') >= 0) {
      if (env.aplay === undefined) return 'null\n    Discard all samples\ndefault\n    Default ALSA device\nhw:0,0\n    Card 0\n'
      return env.aplay
    }
    return ''
  }

  return env
}

/** 造一份 BlueZ 的 GetManagedObjects 输出（形状与 dbus-send 一致） */
function bluezDump(devices) {
  const head = 'method return time=1700000000.1 sender=:1.4 -> destination=:1.9 serial=12 reply_serial=2\n   array [\n'
  const adapter = '      dict entry(\n' +
    '         object path "/org/bluez/hci0"\n' +
    '         array [\n' +
    '            dict entry(\n' +
    '               string "org.bluez.Adapter1"\n' +
    '               array [\n' +
    '                  dict entry(\n' +
    '                     string "Powered"\n' +
    '                     variant             boolean true\n' +
    '                  )\n' +
    '               ]\n' +
    '            )\n' +
    '         ]\n' +
    '      )\n'
  const body = devices.map(function (d) {
    const mac = d.mac
    const under = mac.replace(/:/g, '_')
    /* d.uuids 可显式指定（键盘/鼠标之类）；d.audio = true 就是标准 A2DP AudioSink；
       两者都没给 = 这台设备还没报 UUID 列表 */
    const uuidList = d.uuids || (d.audio ? ['0000110b-0000-1000-8000-00805f9b34fb'] : null)
    const uuids = uuidList
      ? '                  dict entry(\n' +
        '                     string "UUIDs"\n' +
        '                     array [\n' +
        uuidList.map(function (u) {
          return '                        string "' + u + '"\n'
        }).join('') +
        '                     ]\n' +
        '                  )\n'
      : ''
    return '      dict entry(\n' +
      '         object path "/org/bluez/hci0/dev_' + under + '"\n' +
      '         array [\n' +
      '            dict entry(\n' +
      '               string "org.bluez.Device1"\n' +
      '               array [\n' +
      '                  dict entry(\n' +
      '                     string "Address"\n' +
      '                     variant             string "' + mac + '"\n' +
      '                  )\n' +
      '                  dict entry(\n' +
      '                     string "Alias"\n' +
      '                     variant             string "' + (d.name || 'Device') + '"\n' +
      '                  )\n' +
      uuids +
      '                  dict entry(\n' +
      '                     string "Connected"\n' +
      '                     variant             boolean ' + (d.connected === false ? 'false' : 'true') + '\n' +
      '                  )\n' +
      '                  dict entry(\n' +
      '                     string "Paired"\n' +
      '                     variant             boolean true\n' +
      '                  )\n' +
      '               ]\n' +
      '            )\n' +
      '         ]\n' +
      '      )\n'
  }).join('')
  return head + adapter + body + '   ]\n'
}

/** 造一份 BlueALSA 的 GetPCMs 输出 */
function pcmDump(entries) {
  const body = entries.map(function (e) {
    return '         object path "/org/bluealsa/hci0/dev_' + e.mac.replace(/:/g, '_') + '/' + e.kind + '/sink"\n'
  }).join('')
  return 'method return time=1700000000.2 sender=:1.4 -> destination=:1.9 serial=13 reply_serial=2\n' +
    '   array [\n' + body + '   ]\n'
}

const MAC = '11:22:33:44:55:66'
const MAC_PCM = 'bluealsa:DEV=' + MAC + ',PROFILE=a2dp'

/* ================================================================== */
/* 一、解析                                                            */
/* ================================================================== */
console.log('一、解析（DBus / bluetoothctl / aplay 的文本）')

{
  const m = loadBluetooth(makeEnv())
  const a = m.parseStackText('  512 root 0:00 /usr/bin/bluetoothd -n\n')
  ok('bluetoothd 在跑 → stack=true', a.stack === true && a.bluealsa === false, JSON.stringify(a))

  const b = m.parseStackText('  512 root 0:00 /usr/bin/bluetoothd -n\n  640 root 0:00 /usr/bin/bluealsa --profile=a2dp-source\n')
  ok('bluetoothd + bluealsa 两行 → 两个都是 true', b.stack === true && b.bluealsa === true, JSON.stringify(b))

  const c = m.parseStackText('')
  ok('空输出 → 都没有', c.stack === false && c.bluealsa === false)

  /*
   * 最要命的一条：`ps | grep` 会把自己那条命令行也列出来，
   * 而它同时含 bluetoothd / bluealsa / grep 三个词 —— 不排除就会永远认为有蓝牙栈。
   */
  const self = m.parseStackText('  900 root 0:00 sh -c ps 2>/dev/null | grep -iE "bluetoothd|bluealsa" | grep -v grep\n')
  ok('自己那条 `sh -c … grep` 不算数', self.stack === false && self.bluealsa === false, JSON.stringify(self))

  ok('从对象路径取 MAC', m.macFromObjectPath('object path "/org/bluez/hci0/dev_11_22_33_44_55_66"') === MAC,
    m.macFromObjectPath('object path "/org/bluez/hci0/dev_11_22_33_44_55_66"'))
  ok('大写也能取（统一转大写）', m.macFromObjectPath('dev_AA_BB_CC_DD_EE_FF') === 'AA:BB:CC:DD:EE:FF')
  ok('路径里没有 MAC → 空串', m.macFromObjectPath('object path "/org/bluez/hci0"') === '')
  ok('非 MAC 的下划线串 → 空串', m.macFromObjectPath('dev_ZZ_BB_CC_DD_EE_FF') === '')

  const block = bluezDump([{ mac: MAC, name: 'WH-1000XM4', audio: true }])
  ok('propertyIsTrue 认 Connected=true', m.propertyIsTrue(block, 'Connected') === true)
  ok('propertyIsTrue 对不存在的键返回 false', m.propertyIsTrue(block, 'NoSuchKey') === false)
  ok('propertyString 读到 Alias', m.propertyString(block, 'Alias') === 'WH-1000XM4', m.propertyString(block, 'Alias'))
  ok('propertyString 对不存在的键返回空串', m.propertyString(block, 'Nope') === '')

  const list = m.parseBluezDevices(block)
  ok('parseBluezDevices：只算 Device1（适配器不算）', list.length === 1, list.length)
  ok('parseBluezDevices：MAC / 名字 / 连接状态都对',
    list[0] && list[0].mac === MAC && list[0].name === 'WH-1000XM4' && list[0].connected === true,
    JSON.stringify(list[0]))
  ok('parseBluezDevices：认出 A2DP 的 UUID（0000110b）', list[0] && list[0].hasAudio === true)

  /*
   * 断开设备的样本：`Connected = false` 紧跟 `Paired = true`。
   * 窗口放宽就会读成「连着」—— 这条是引擎侧单测抓过、这里再钉一次的同一个坑。
   */
  const off = bluezDump([{ mac: MAC, name: 'X', connected: false }])
  ok('断开的设备不算「已连接」', m.parseBluezDevices(off).length === 0,
    JSON.stringify(m.parseBluezDevices(off)))
  ok('断开样本里 Connected 本身确实读成 false', m.propertyIsTrue(off, 'Connected') === false)
  ok('空输出 → 空列表', m.parseBluezDevices('').length === 0)

  const ctl = m.parseBluetoothctl('Device 11:22:33:44:55:66 WH-1000XM4\n')
  ok('bluetoothctl 解析出 MAC 与名字',
    ctl.length === 1 && ctl[0].mac === MAC && ctl[0].name === 'WH-1000XM4', JSON.stringify(ctl))
  ok('bluetoothctl 无设备时为空',
    m.parseBluetoothctl('No default controller available\n').length === 0)

  const pcms = m.parseBluealsaPcms(pcmDump([
    { mac: MAC, kind: 'a2dpsnk' },
    { mac: 'AA:BB:CC:DD:EE:FF', kind: 'a2dpsrc' }
  ]))
  ok('GetPCMs：a2dpsnk 不会被当成发送端', pcms[0] && pcms[0].a2dpSrc === false, JSON.stringify(pcms[0]))
  ok('GetPCMs：a2dpsrc 被标记为发送端', pcms[1] && pcms[1].a2dpSrc === true, JSON.stringify(pcms[1]))

  const names = m.parsePcmNames('null\n    Discard\nbluealsa\n    Bluetooth\nALSA lib pcm.c:2495 error\nhw:0,0\n')
  ok('aplay -L：只留顶层行、滤掉 ALSA 报错',
    names.length === 3 && names[0] === 'null' && names[1] === 'bluealsa' && names[2] === 'hw:0,0',
    JSON.stringify(names))

  ok('挑扬声器：有 default 就用 default',
    m.pickSpeakerPcm(['bluealsa', 'default', 'hw:0,0']) === 'default')
  ok('挑扬声器：没有 default 用 sysdefault',
    m.pickSpeakerPcm(['bluealsa', 'sysdefault:CARD=X']) === 'sysdefault:CARD=X')
  ok('挑扬声器：跳过蓝牙名', m.pickSpeakerPcm(['bluealsa', 'plughw:0,0']) === 'plughw:0,0')
  ok('挑扬声器：sysdefault 后面是蓝牙卡也不能选',
    m.pickSpeakerPcm(['sysdefault:CARD=A2DP', 'plughw:0,0']) === 'plughw:0,0',
    m.pickSpeakerPcm(['sysdefault:CARD=A2DP', 'plughw:0,0']))
  ok('挑扬声器：只有一个 null 时退回 default', m.pickSpeakerPcm(['null']) === 'default')
  ok('挑扬声器：全是蓝牙名时退回 default',
    m.pickSpeakerPcm(['bluealsa', 'a2dp']) === 'default')

  ok('拼 BlueALSA 的 PCM 名',
    m.bluealsaDeviceName(MAC) === MAC_PCM, m.bluealsaDeviceName(MAC))
  ok('空 MAC → 空串（不能拼出半截设备名）', m.bluealsaDeviceName('') === '')
}

/* ================================================================== */
/* 二、detect()                                                        */
/* ================================================================== */
console.log('')
console.log('二、detect()：拿不拿得到「现在连着谁」')

async function testDetect() {
  {
    const m = loadBluetooth(makeEnv({ shellAvailable: false }))
    const r = await m.detect()
    ok('shell 拿不到 → ok=false（此时绝不能据此乱钉设备）', r.ok === false && r.connected === false)
  }

  {
    const env = makeEnv({ stack: '' })
    const m = loadBluetooth(env)
    const r = await m.detect()
    ok('没有蓝牙栈 → stack=false 且不连', r.ok === true && r.stack === false && r.connected === false)
  }

  {
    const env = makeEnv({ bluez: bluezDump([{ mac: MAC, name: 'WH-1000XM4', audio: true }]) })
    const m = loadBluetooth(env)
    const r = await m.detect()
    ok('BlueZ 报了一台连着 → connected=true', r.connected === true, JSON.stringify(r))
    ok('设备名带出来了（提示框要显示它）', r.name === 'WH-1000XM4', r.name)
    ok('MAC 正确', r.mac === MAC, r.mac)
  }

  {
    /* BlueZ 拿不到（老固件）→ 退 bluetoothctl */
    const env = makeEnv({ bluez: '', ctl: 'Device 11:22:33:44:55:66 老耳机\n' })
    const m = loadBluetooth(env)
    const r = await m.detect()
    ok('BlueZ 无输出时退 bluetoothctl', r.connected === true && r.mac === MAC, JSON.stringify(r))
  }

  {
    /* FileShell 整个挂掉：返回空串。不能据此说「没有蓝牙栈」 */
    const env = makeEnv({ shellDead: true })
    const m = loadBluetooth(env)
    const r = await m.detect()
    ok('shell 返回空串（没有存活标记）→ ok=false，而不是「没有蓝牙栈」', r.ok === false,
      JSON.stringify(r))
  }

  {
    /* 连上的是键盘/鼠标：报了 UUID 但没有音频相关的 → 不该弹提示 */
    const hid = bluezDump([{
      mac: MAC,
      name: 'BT Keyboard',
      uuids: ['00001812-0000-1000-8000-00805f9b34fb']
    }])
    const env = makeEnv({ bluez: hid })
    const m = loadBluetooth(env)
    const r = await m.detect()
    ok('只有 HID 设备连着（UUID 里没有音频）→ 不当成音频设备', r.connected === false,
      JSON.stringify(r))
  }

  {
    /* 连了耳机 + 键盘：耳机必须被选中 */
    const both = bluezDump([
      { mac: 'AA:BB:CC:DD:EE:FF', name: 'Keyboard', uuids: ['00001812-0000-1000-8000-00805f9b34fb'] },
      { mac: MAC, name: 'Headset', audio: true }
    ])
    const env = makeEnv({ bluez: both })
    const m = loadBluetooth(env)
    const r = await m.detect()
    ok('同时连着键盘和耳机 → 选中耳机', r.connected === true && r.mac === MAC,
      JSON.stringify(r))
  }

  {
    /* 没报 UUID 列表（刚连上、还没解析服务）：乐观接受，别让提示永远不出现 */
    const vague = bluezDump([{ mac: MAC, name: 'Some', audio: false }])
    const env = makeEnv({ bluez: vague })
    const m = loadBluetooth(env)
    const r = await m.detect()
    ok('设备没报 UUID → 仍然算「检测到蓝牙设备」', r.connected === true, JSON.stringify(r))
  }

  {
    const env = makeEnv({ bluez: bluezDump([{ mac: MAC, connected: false }]) })
    const m = loadBluetooth(env)
    const r = await m.detect()
    ok('设备断着 → connected=false', r.connected === false)
  }
}

/* ================================================================== */
/* 三、切换策略                                                        */
/* ================================================================== */
console.log('')
console.log('三、切换策略（自动 / 手动 × 有没有设备 × 在不在播）')

async function testPolicy() {
  /* ---------- 自动模式 ---------- */
  {
    /* 没在播：蓝牙出现也不该动手（下一次 play 由引擎自己探测，保持旧行为） */
    const env = makeEnv({
      manual: false,
      playing: false,
      bluez: bluezDump([{ mac: MAC, name: 'WH-1000XM4', audio: true }])
    })
    const m = loadBluetooth(env)
    await m.bluetooth._step()
    ok('自动模式 + 没在播：不钉设备（零回归）', env.calls.length === 0, JSON.stringify(env.calls))
  }

  {
    /* 在播 + 蓝牙刚连上：当场切过去（这是旧版缺的那一段） */
    const env = makeEnv({
      manual: false,
      playing: true,
      bluez: bluezDump([{ mac: MAC, name: 'WH-1000XM4', audio: true }]),
      pcms: pcmDump([{ mac: MAC, kind: 'a2dpsrc' }])
    })
    const m = loadBluetooth(env)
    await m.bluetooth._step()
    ok('自动模式 + 在播 + 蓝牙连上：切到蓝牙 PCM',
      env.calls.length === 1 && env.calls[0] === MAC_PCM, JSON.stringify(env.calls))
    ok('切之前先把 bluealsa 拉起来了', env.ensureCount >= 1, env.ensureCount)

    /* 再跑一轮：状态没变就不该重复切（重复切 = 每次轮询都重启播放进程） */
    await m.bluetooth._step()
    ok('状态没变时不重复切', env.calls.length === 1, JSON.stringify(env.calls))

    /* 蓝牙断开：交回自动 */
    env.bluez = bluezDump([{ mac: MAC, connected: false }])
    await m.bluetooth._step()
    ok('自动模式 + 蓝牙断开：交回系统默认设备',
      env.calls.length === 2 && env.calls[1] === '', JSON.stringify(env.calls))
  }

  /* ---------- 手动模式 ---------- */
  {
    const env = makeEnv({
      manual: true,
      playing: false,
      bluez: bluezDump([{ mac: MAC, name: 'WH-1000XM4', audio: true }])
    })
    const m = loadBluetooth(env)
    const prompts = []
    m.bluetooth.on('prompt', function (dev) { prompts.push(dev) })

    await m.bluetooth._step()
    ok('手动模式 + 检测到设备 + 还没答：先钉扬声器（不自动过去）',
      env.calls.length === 1 && env.calls[0] === 'default', JSON.stringify(env.calls))
    ok('手动模式：抛出了确认提示（带设备名）',
      prompts.length === 1 && prompts[0].name === 'WH-1000XM4', JSON.stringify(prompts))
    ok('手动模式：提示里带 MAC（换设备要重新问）',
      prompts[0] && prompts[0].mac === MAC, JSON.stringify(prompts[0]))

    await m.bluetooth._step()
    ok('还没回答时不会重复弹提示', prompts.length === 1, prompts.length)
    ok('还没回答时不会重复钉设备', env.calls.length === 1, JSON.stringify(env.calls))

    /* 答「是」 */
    await m.bluetooth.answer(true)
    ok('答「是」→ 切到蓝牙 PCM',
      env.calls.length === 2 && env.calls[1] === MAC_PCM, JSON.stringify(env.calls))
    await m.bluetooth._step()
    ok('答过之后不再弹提示', prompts.length === 1, prompts.length)
    ok('答过之后保持蓝牙', env.calls.length === 2, JSON.stringify(env.calls))
  }

  {
    const env = makeEnv({
      manual: true,
      bluez: bluezDump([{ mac: MAC, name: 'WH-1000XM4', audio: true }])
    })
    const m = loadBluetooth(env)
    m.bluetooth.on('prompt', function () {})
    await m.bluetooth._step()
    /* 还没回答时就已经钉在 default 上了，所以「否」不会再多一次调用 ——
       幂等本身就是要求（每次轮询都重启播放进程是不可接受的） */
    ok('还没回答时已经先钉在扬声器上', env.calls.length === 1 && env.calls[0] === 'default',
      JSON.stringify(env.calls))
    await m.bluetooth.answer(false)
    ok('答「否」→ 仍留在扬声器（不重复下发）',
      env.calls.length === 1 && env.calls[0] === 'default', JSON.stringify(env.calls))
    await m.bluetooth._step()
    ok('答「否」之后不会被下一次轮询顶回蓝牙',
      env.calls.length === 1 && env.calls[0] === 'default', JSON.stringify(env.calls))
    ok('答「否」之后状态记成 speaker', m.bluetooth.snapshot().answer === 'speaker',
      m.bluetooth.snapshot().answer)
  }

  {
    /* 换了另一台耳机：必须重新问一次 */
    const env = makeEnv({
      manual: true,
      bluez: bluezDump([{ mac: MAC, name: 'A', audio: true }])
    })
    const m = loadBluetooth(env)
    const prompts = []
    m.bluetooth.on('prompt', function (dev) { prompts.push(dev) })
    await m.bluetooth._step()
    await m.bluetooth.answer(true)
    ok('第一台：答是之后切过去了', env.calls[env.calls.length - 1] === MAC_PCM)

    env.bluez = bluezDump([{ mac: 'AA:BB:CC:DD:EE:FF', name: 'B', audio: true }])
    env.pcms = pcmDump([{ mac: 'AA:BB:CC:DD:EE:FF', kind: 'a2dpsrc' }])
    await m.bluetooth._step()
    ok('换设备 → 重新弹提示', prompts.length === 2 && prompts[1].mac === 'AA:BB:CC:DD:EE:FF',
      JSON.stringify(prompts))
    ok('换设备后先回到扬声器（等回答）',
      env.calls[env.calls.length - 1] === 'default', JSON.stringify(env.calls))
  }

  {
    /* 手动模式 + 蓝牙断开：交回自动，并清掉回答（下次连上重新问） */
    const env = makeEnv({
      manual: true,
      bluez: bluezDump([{ mac: MAC, name: 'A', audio: true }])
    })
    const m = loadBluetooth(env)
    await m.bluetooth._step()
    await m.bluetooth.answer(true)
    const before = env.calls.length
    env.bluez = bluezDump([{ mac: MAC, connected: false }])
    await m.bluetooth._step()
    ok('手动模式 + 断开：交回系统默认',
      env.calls.length === before + 1 && env.calls[env.calls.length - 1] === '',
      JSON.stringify(env.calls))
    /* 再连上：应该重新问 */
    env.bluez = bluezDump([{ mac: MAC, name: 'A', audio: true }])
    await m.bluetooth._step()
    const snap = m.bluetooth.snapshot()
    ok('断开再连上 → 重新变成「待确认」', !!snap.prompt, JSON.stringify(snap.prompt))
  }

  {
    /* 手动模式关掉 = 必须把之前钉在扬声器上的输出交回引擎，
       否则会一直卡在扬声器，蓝牙连上也不走蓝牙 */
    const env = makeEnv({
      manual: true,
      bluez: bluezDump([{ mac: MAC, name: 'A', audio: true }])
    })
    const m = loadBluetooth(env)
    await m.bluetooth._step()
    ok('手动模式：先把输出钉在扬声器上', env.calls[0] === 'default', JSON.stringify(env.calls))
    env.manual = false
    await m.bluetooth._step()
    ok('关掉手动切换 → 输出交回引擎自动',
      env.calls[env.calls.length - 1] === '', JSON.stringify(env.calls))
    await m.bluetooth._step()
    ok('交回之后不会被再次钉住（幂等）',
      env.calls.filter(function (c) { return c === '' }).length === 1, JSON.stringify(env.calls))
  }

  {
    /* 引擎回退：要求钉蓝牙但回读是别的设备 → 要把这件事写进说明 */
    const env = makeEnv({ manual: true, bluez: bluezDump([{ mac: MAC, name: 'A', audio: true }]) })
    env.player.setOutputDevice = function (device) {
      env.calls.push(device)
      /* 假装引擎没接受蓝牙 PCM，回读出来是系统默认设备 */
      return Promise.resolve('default')
    }
    const m = loadBluetooth(env)
    await m.bluetooth._step()
    const snap = await m.bluetooth.answer(true)
    ok('引擎没接受设备时留下说明（不静默）',
      String(snap.note).indexOf('引擎没有接受') >= 0, snap.note)
    ok('回读值单独记录（与「我们希望的值」分开）',
      snap.engineDevice === 'default' && snap.applied === MAC_PCM,
      snap.engineDevice + ' / ' + snap.applied)
  }

  {
    /* 探测不可用：不钉设备，交回引擎（不假装自己知道） */
    const env = makeEnv({ manual: true, shellAvailable: false })
    const m = loadBluetooth(env)
    const snap = await m.bluetooth._step()
    ok('探测不可用时不钉设备', env.calls.length === 0, JSON.stringify(env.calls))
    ok('探测不可用时有说明文案', String(snap.note).indexOf('探测不可用') >= 0, snap.note)
  }

  {
    /* bluealsa 起不来：仍然切，但要留下说明（提示「可能没有声音」） */
    const env = makeEnv({
      manual: true,
      bluez: bluezDump([{ mac: MAC, name: 'A', audio: true }]),
      bluealsaUp: false
    })
    const m = loadBluetooth(env)
    await m.bluetooth._step()
    await m.bluetooth.answer(true)
    const snap = m.bluetooth.snapshot()
    ok('bluealsa 起不来：仍然尝试切蓝牙', env.calls[env.calls.length - 1] === MAC_PCM,
      JSON.stringify(env.calls))
    ok('bluealsa 起不来：留下说明', String(snap.note).indexOf('bluealsa') >= 0, snap.note)
  }
}

/* ================================================================== */
/* 四、接线检查（设置项 / 页面挂载 / 应用生命周期）                      */
/* ================================================================== */
console.log('')
console.log('四、接线检查（开关真的能改到、提示框真的挂在页面上）')

{
  const read = function (rel) {
    return fs.readFileSync(path.join(__dirname, '..', 'ui', 'src', rel), 'utf8')
  }
  const lib = read('services/library.js')
  const settings = read('pages/settings/settings.vue')
  const appJs = read('app.js')

  ok('DEFAULT_SETTINGS 里有 manualBluetooth 且默认 false',
    /manualBluetooth:\s*false/.test(lib))
  ok('设置页模板里有「蓝牙手动切换」这一行',
    settings.indexOf('蓝牙手动切换') >= 0 && /@click="toggleManualBluetooth"/.test(settings))
  ok('设置页有 toggleManualBluetooth 且走 afterChange',
    /async toggleManualBluetooth\(\)[\s\S]{0,400}afterChange\(/.test(settings))
  ok('draft / saved 都带 manualBluetooth（脏检查与回填才不会漏）',
    (settings.match(/manualBluetooth/g) || []).length >= 5,
    (settings.match(/manualBluetooth/g) || []).length)
  ok('落盘时严格布尔化（=== true）', /manualBluetooth: this\.draft\.manualBluetooth === true/.test(settings))
  ok('设置页订阅蓝牙状态并主动 refresh（文案要能反映现状）',
    /bluetooth\.on\('change'/.test(settings) && /bluetooth\.refresh\(\)/.test(settings))
  ok('设置页退出时退订（不重复挂回调）',
    /beforeDestroy\(\)[\s\S]{0,200}_offBluetooth/.test(settings))
  ok('应用启动时启动蓝牙轮询、销毁时停掉',
    /bluetooth\.start\(\)/.test(appJs) && /bluetooth\.stop\(\)/.test(appJs))
  ok('应用切到后台会停掉轮询（不给后台白花 shell）',
    /onHide\(\)[\s\S]{0,300}bluetooth\.stop\(\)/.test(appJs))

  const pages = ['pages/index/index.vue', 'pages/player/player.vue', 'pages/settings/settings.vue',
    'pages/about/about.vue', 'pages/sheets/sheets.vue']
  let mounted = 0
  for (let i = 0; i < pages.length; i++) {
    const src = read(pages[i])
    if (src.indexOf('<bluetooth-prompt>') >= 0 &&
      src.indexOf("from '../../components/BluetoothPrompt.vue'") >= 0 &&
      /components:\s*\{[^}]*BluetoothPrompt/.test(src)) mounted++
  }
  ok('确认框挂在 5 个主要页面上（哪个页面都能看到提示）',
    mounted === pages.length, mounted + '/' + pages.length)

  const prompt = read('components/BluetoothPrompt.vue')
  ok('确认框有「是」「否」两个按钮并调用 bluetooth.answer',
    /onYes/.test(prompt) && /onNo/.test(prompt) &&
    /bluetooth\.answer\(true\)/.test(prompt) && /bluetooth\.answer\(false\)/.test(prompt))
  ok('确认框在回答之前不隐藏？—— 相反：先隐藏再作答，但服务里失败会重新弹',
    /this\.visible = false/.test(prompt) && /state\.prompt = \{ mac: mac/.test(
      fs.readFileSync(BT_FILE, 'utf8')))

  /* 诊断页：得有个能自己跑的「蓝牙自检」按钮 */
  const page = read('pages/page/page.vue')
  ok('诊断页有「蓝牙自检」按钮', page.indexOf('蓝牙自检') >= 0 &&
    /@click="probeBluetooth"/.test(page))
  ok('自检按钮调的是 bluetooth.diagnose（一条一条跑，不是只看缓存）',
    /bluetooth\.diagnose\(\)/.test(page) && /import bluetooth from '\.\.\/\.\.\/services\/bluetooth\.js'/.test(page))
  ok('自检结果单独一段渲染（带 ✓/✗ 与原始输出）',
    /this\.btDiag = rows/.test(page) && /'蓝牙·' \+ item\.label/.test(page))
  ok('自检时按钮变成「自检中…」（同步 exec 会卡住，得让用户知道）',
    page.indexOf('btDiagRunning') >= 0 && page.indexOf('自检中…') >= 0)

  /*
   * 原生侧：两边判据必须一致。
   * JS 这边放宽了（ps 看不到还可以问 D-Bus），原生那边如果还只认 ps，
   * 就会出现「界面说检测到了蓝牙，引擎照样走默认设备」—— 这正是
   * 真机反馈「自动切换没生效」的形态。
   */
  const native = fs.readFileSync(path.join(__dirname, '..', 'jsapi', 'src', 'Media', 'AudioBridge.cpp'), 'utf8')
  const stackFn = /bool AudioBridge::bluetoothStackRunning\(\)[\s\S]*?\n}/.exec(native)
  ok('原生 gate 找得到', !!stackFn)
  ok('原生 gate 不再只看 ps：bluealsa 进程 / D-Bus 也算有栈',
    !!stackFn && /bluealsa/.test(stackFn[0]) && /org\.bluez/.test(stackFn[0]),
    stackFn ? stackFn[0].slice(0, 120) : '')
  const readyFn = /bool AudioBridge::bluetoothAudioReady\(\)[\s\S]*?\n}/.exec(native)
  ok('BlueZ 没报连接设备时，再拿 BlueALSA 的 PCM 当证据（别一口否决）',
    !!readyFn && /discoverBluetoothMac/.test(readyFn[0]))
}

/* ================================================================== */
/* 五、设备实测（候选顺序 / 真能打开才钉 / detect 的 D-Bus 兜底）        */
/* ================================================================== */
console.log('')
console.log('五、设备实测（「点了切换没反应」这一类问题的防线）')

async function testReachability() {
  /* --- shellQuote：设备名里有冒号逗号，必须安全地包起来 --- */
  {
    const m = loadBluetooth(makeEnv())
    ok('单引号包裹', m.shellQuote('bluealsa:DEV=11:22:33,PROFILE=a2dp') ===
      "'bluealsa:DEV=11:22:33,PROFILE=a2dp'")
    ok('内部单引号转义', m.shellQuote("a'b") === "'a'\\''b'", m.shellQuote("a'b"))
    ok('null 不会变成 "null"', m.shellQuote(null) === "''", m.shellQuote(null))
  }

  /* --- bluetoothCandidates：顺序与去重 --- */
  {
    const m = loadBluetooth(makeEnv())
    const list = m.bluetoothCandidates(MAC, ['default', 'bluealsa', 'sysdefault:CARD=A2DP'],
      ' 0 [A2DP           ]: USB-Audio\n 1 [PCH            ]: HDA-Intel\n')
    ok('候选第一个是带 MAC 的 bluealsa', list[0] === MAC_PCM, JSON.stringify(list))
    ok('aplay -L 里的蓝牙 PCM 排第二', list[1] === 'bluealsa', JSON.stringify(list))
    ok('名字里带 A2DP 的 PCM 也算蓝牙', list.indexOf('sysdefault:CARD=A2DP') > 0,
      JSON.stringify(list))
    ok('声卡里的蓝牙卡换成 plughw:N,0', list[list.length - 1] === 'plughw:0,0',
      JSON.stringify(list))
    ok('裸 bluealsa 不重复出现',
      list.filter(function (x) { return x === 'bluealsa' }).length === 1,
      JSON.stringify(list))
    ok('扬声器 PCM（default / PCH 声卡）不进候选',
      list.indexOf('default') < 0 && list.indexOf('plughw:1,0') < 0, JSON.stringify(list))

    const noMac = m.bluetoothCandidates('', ['bluealsa'], '')
    ok('没有 MAC 时不留空串候选', noMac.indexOf('') < 0 && noMac[0] === 'bluealsa',
      JSON.stringify(noMac))
  }

  /* --- canOpenDevice：三种答案（能 / 不能 / 说不清） --- */
  {
    const good = makeEnv({ probeExit: { [MAC_PCM]: 0 } })
    const mg = loadBluetooth(good)
    ok('aplay 退出码 0 → 这个设备能用', (await mg.canOpenDevice(MAC_PCM)) === true)

    const bad = makeEnv({ probeExit: { [MAC_PCM]: 1 } })
    const mb = loadBluetooth(bad)
    ok('aplay 退出码非 0 → 这个设备不能用', (await mb.canOpenDevice(MAC_PCM)) === false)

    const blind = makeEnv()
    blind.route = function () { return '执行失败: popen' }
    const mm = loadBluetooth(blind)
    ok('拿不到退出码 → null（不能据此判死）', (await mm.canOpenDevice(MAC_PCM)) === null)

    const empty = loadBluetooth(makeEnv())
    ok('空设备名直接 null', (await empty.canOpenDevice('')) === null)
  }

  /* --- pickWorkingBluetoothDevice：跳过打不开的，选第一个能打开的 --- */
  {
    const env = makeEnv({
      aplay: 'default\n    Default Audio Device\nbluealsa\n    BlueALSA PCM\n' +
        'sysdefault:CARD=A2DP\n    A2DP Card\n',
      probeExit: { [MAC_PCM]: 1 }
    })
    const m = loadBluetooth(env)
    const found = await m.pickWorkingBluetoothDevice(MAC)
    ok('第一条 PCM 打不开就换下一条', found.device === 'bluealsa' && found.tried === 2,
      JSON.stringify(found))
    ok('候选列表一并返回（诊断页要显示试过哪些）',
      Array.isArray(found.candidates) && found.candidates.length >= 2,
      JSON.stringify(found.candidates))
  }

  {
    const env = makeEnv({
      aplay: 'bluealsa\n    BlueALSA PCM\n',
      probeExit: { [MAC_PCM]: 1, bluealsa: 1 }
    })
    const m = loadBluetooth(env)
    const found = await m.pickWorkingBluetoothDevice(MAC)
    ok('全都不行时返回空设备（调用方就不钉了）', found.device === '', JSON.stringify(found))
    ok('试过的条数等于候选数', found.tried === found.candidates.length,
      found.tried + '/' + found.candidates.length)
  }

  /* --- 自动切蓝牙时也要走实测：钉不上去就别把播放搞死 --- */
  {
    const env = makeEnv({
      playing: true,
      bluez: bluezDump([{ mac: MAC, name: 'Buds', audio: true }]),
      aplay: 'bluealsa\n',
      probeExit: { [MAC_PCM]: 1, bluealsa: 1 }
    })
    const m = loadBluetooth(env)
    await m.bluetooth._step()
    ok('实测全都打不开：一个设备都不钉', env.calls.length === 0, JSON.stringify(env.calls))
    ok('并且留下说明，界面不至于「什么都没发生」',
      String(m.bluetooth.snapshot().note).indexOf('打不开') >= 0,
      m.bluetooth.snapshot().note)
  }

  /* --- detect 的 D-Bus 兜底：ps 里看不到，但 BlueZ 答得出 --- */
  {
    const env = makeEnv({
      stack: '',
      bluez: bluezDump([{ mac: MAC, name: 'Buds', audio: true }])
    })
    const m = loadBluetooth(env)
    const res = await m.detect()
    ok('ps 没有 bluetoothd 但 D-Bus 有 org.bluez → 仍算有蓝牙栈', res.stack === true,
      JSON.stringify(res))
    ok('并且照样能认出连着的设备', res.connected === true && res.mac === MAC, JSON.stringify(res))
  }

  {
    const env = makeEnv({ stack: '', bluez: 'Error org.freedesktop.DBus.Error.ServiceUnknown\n' })
    const m = loadBluetooth(env)
    const res = await m.detect()
    ok('ps 空 + D-Bus 也没有 → 才判「没有蓝牙栈」', res.ok === true && res.stack === false,
      JSON.stringify(res))
  }
}

/* ================================================================== */

async function main() {
  await testDetect()
  await testPolicy()
  await testReachability()

  console.log('')
  console.log('蓝牙测试：' + pass + ' 条通过，' + fail + ' 条失败')
  process.exit(fail ? 1 : 0)
}

main().catch(function (err) {
  console.error(err)
  process.exit(1)
})

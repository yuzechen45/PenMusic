/**
 * 两个「真机上才暴露」的 bug 的回归测试。
 *
 * 一、探测执行器（services/probe.js）
 *   用户报「视频能力探测不显示任何信息」。根因：`FileShell.exec()` 返回的是**字符串**，
 *   而视频页第一版读的是 `result.output || result.stdout` → 每条命令都取到空串。
 *   这里把**两种返回形状**都断言一遍（设备是字符串，别的版本可能是对象），
 *   顺带覆盖「无输出」「超长截断」「抛异常」。
 *
 * 二、视频路径的三条来源（video.vue 的 resolveSource）
 *   用户报「主页能显示视频，点击却显示没有视频路径」。根因：只读了 `$page.params`，
 *   而这台设备的机制不是它。现在按「模块状态 → $page.options → $page.params/$falcon.query」
 *   依次尝试，这里逐条断言优先级与失败时的提示文案。
 *
 * 用法：node .tools_tmp/test-video-probe.js    退出码 1 = 有用例不通过
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  OK   ' + label) }
  else { fail++; console.log('  XX   ' + label + (extra ? '   ' + extra : '')) }
}

/* ================================================================== */
/* 一、探测执行器                                                      */
/* ================================================================== */
console.log('一、探测执行器（exec 的返回形状）')

const PROBE_FILE = path.join(__dirname, '..', 'ui', 'src', 'services', 'probe.js')
let probeJs = fs.readFileSync(PROBE_FILE, 'utf8')
  .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
  .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')

/**
 * 载入 probe.js，注入一个假平台。
 * @param {Function} execImpl 假 exec：收到命令，返回任意形状
 */
function loadProbe(execImpl) {
  const sandbox = {
    module: { exports: {} },
    console: console,
    getPlatform: function () {
      return Promise.resolve({ customShell: { exec: execImpl } })
    }
  }
  sandbox.global = sandbox
  const code = probeJs + '\nmodule.exports = { runProbeCommands: runProbeCommands, getProbeShell: getProbeShell }\n'
  vm.runInNewContext(code, sandbox, { filename: 'probe.js' })
  return sandbox.module.exports
}

async function testProbe() {
  /* 1) 设备实际行为：exec 返回字符串 */
  {
    const probe = loadProbe(() => Promise.resolve('  hello world\n'))
    const rows = await probe.runProbeCommands([['甲', 'echo hello']])
    ok('字符串返回：取到内容并 trim', rows.length === 1 && rows[0].value === 'hello world',
      JSON.stringify(rows[0] && rows[0].value))
    ok('字符串返回：不算告警', rows[0].warn === false)
  }

  /* 2) 对象返回（别的版本可能这样）—— 这也是第一版**以为**的形状 */
  {
    const probe = loadProbe(() => Promise.resolve({ output: 'from output' }))
    const rows = await probe.runProbeCommands([['甲', 'cmd']])
    ok('对象返回：认 output 字段', rows[0].value === 'from output', JSON.stringify(rows[0].value))
  }
  {
    const probe = loadProbe(() => Promise.resolve({ stdout: 'from stdout' }))
    const rows = await probe.runProbeCommands([['甲', 'cmd']])
    ok('对象返回：退而认 stdout 字段', rows[0].value === 'from stdout', JSON.stringify(rows[0].value))
  }

  /* 3) 空输出 */
  {
    const probe = loadProbe(() => Promise.resolve(''))
    const rows = await probe.runProbeCommands([['甲', 'cmd']])
    ok('空输出：显示「（无输出）」', rows[0].value === '（无输出）', JSON.stringify(rows[0].value))
    ok('空输出：标黄告警（环境探测场景）', rows[0].warn === true)
    const rows2 = await probe.runProbeCommands([['甲', 'cmd']], { warnOnEmpty: false })
    ok('空输出：发声测试场景不标黄（那反而是好消息）', rows2[0].warn === false)
  }

  /* 4) 超长截断 */
  {
    const long = 'x'.repeat(1200)
    const probe = loadProbe(() => Promise.resolve(long))
    const rows = await probe.runProbeCommands([['甲', 'cmd']])
    ok('超长结果被截断到 900 + 省略号',
      rows[0].value.length === 900 + 2 && rows[0].value.slice(-2) === ' …',
      '长度 ' + rows[0].value.length)
    const rows2 = await probe.runProbeCommands([['甲', 'cmd']], { maxLength: 100 })
    ok('maxLength 可调（诊断页发声测试用 400）', rows2[0].value.length === 102)
  }

  /* 5) exec 抛异常 */
  {
    const probe = loadProbe(() => { throw new Error('boom') })
    const rows = await probe.runProbeCommands([['甲', 'cmd']])
    ok('抛异常：写成「执行失败」并告警',
      rows[0].value.indexOf('执行失败') === 0 && rows[0].warn === true, rows[0].value)
  }

  /* 6) 边跑边回调（诊断页靠它逐条显示） */
  {
    const probe = loadProbe((cmd) => Promise.resolve('out-' + cmd))
    const seen = []
    const rows = await probe.runProbeCommands(
      [['甲', 'a'], ['乙', 'b'], ['丙', 'c']],
      { onProgress: (list) => seen.push(list.length) }
    )
    ok('onProgress 逐条推进（1,2,3）', seen.join(',') === '1,2,3', seen.join(','))
    ok('全部跑完返回 3 条', rows.length === 3)
  }

  /* 7) 没有 shell：给明确提示而不是空白 */
  {
    const sandbox = {
      module: { exports: {} },
      console: console,
      getPlatform: function () { return Promise.resolve({}) }
    }
    sandbox.global = sandbox
    vm.runInNewContext(probeJs + '\nmodule.exports = { runProbeCommands: runProbeCommands }\n',
      sandbox, { filename: 'probe.js' })
    const rows = await sandbox.module.exports.runProbeCommands([['甲', 'cmd']])
    ok('没有 shell 时给出「无法探测」而不是空白',
      rows.length === 1 && rows[0].value.indexOf('FileShell.exec 不可用') >= 0 && rows[0].warn === true,
      JSON.stringify(rows[0] && rows[0].value))
  }
}

/* ================================================================== */
/* 二、视频路径的三条来源                                              */
/* ================================================================== */
console.log('')
console.log('二、视频路径来源（resolveSource 的优先级）')

const VIDEO_FILE = path.join(__dirname, '..', 'ui', 'src', 'pages', 'video', 'video.vue')
const videoScript = fs.readFileSync(VIDEO_FILE, 'utf8').match(/<script>([\s\S]*?)<\/script>/)
if (!videoScript) throw new Error('读不到 video.vue 的 <script>')

/**
 * 载入 video.vue 的脚本，注入桩。
 * @param {Object} selected  getSelectedVideo() 返回什么（模拟首页存进去的条目）
 * @param {Object} page      $page 上有什么（options / params）
 * @param {Object} falcon    $falcon 上有什么（query）
 */
function loadVideo(selected, page, falcon) {
  let js = videoScript[1]
    .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .replace(/\bexport\s+default\b/, 'module.exports =')
  const sandbox = {
    module: { exports: {} },
    console: console,
    $falcon: falcon || {},
    getSelectedVideo: function () { return selected || null },
    setSelectedVideo: function () {},
    player: { setPlaylist: function () {} },
    runProbeCommands: function () { return Promise.resolve([]) },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    setInterval: function () { return 0 },
    clearInterval: function () {},
    /* 视频页现在有两个子组件（倍速面板 + 蓝牙确认框）——
       本测试只验 resolveSource，组件给空壳即可（components 里会引用到） */
    OptionSheet: {},
    gstPlayer: {
      on: function () { return function () {} },
      snapshot: function () { return { playing: false, paused: false, elapsedMs: 0 } },
      setSize: function (v) { return v },
      play: function () { return Promise.resolve({ ok: false }) },
      stop: function () { return Promise.resolve(true) },
      pause: function () { return Promise.resolve(false) },
      resume: function () { return Promise.resolve(false) },
      cleanup: function () { return Promise.resolve(true) }
    },
    GST_SIZES: [{ value: 'full', label: '铺满', width: 800, height: 254 }],
    loadSettings: function () { return Promise.resolve({}) },
    videoNative: {
      available: function () { return Promise.resolve(false) },
      SCREEN_W: 800, SCREEN_H: 254,
      RECT_FULL: { rectW: 800, rectH: 254 },
      RECT_WITHBAR: { rectW: 800, rectH: 188 }
    }
  }
  sandbox.global = sandbox
  vm.runInNewContext(js, sandbox, { filename: 'video.vue<script>' })
  const comp = sandbox.module.exports
  const self = Object.assign({}, comp.data())
  Object.keys(comp.computed).forEach(function (k) {
    Object.defineProperty(self, k, {
      configurable: true,
      get: function () { return comp.computed[k].call(self) }
    })
  })
  Object.keys(comp.methods).forEach(function (k) { self[k] = comp.methods[k].bind(self) })
  self.$page = page || null
  return self
}

function testResolve() {
  /* 1) 模块状态（首页点条目时存的）—— 真机上唯一确定通的那条 */
  {
    const p = loadVideo({ path: '/userdisk/Music/a.mp4', name: 'a.mp4' }, null, {})
    p.resolveSource()
    ok('模块状态优先：取到路径', p.src === '/userdisk/Music/a.mp4', p.src)
    ok('模块状态优先：来源写在界面上', p.srcFrom.indexOf('模块状态') >= 0, p.srcFrom)
    ok('取到路径时 stateText 不再报「没有拿到」', p.stateText.indexOf('没有拿到') < 0, p.stateText)
  }

  /* 2) 退到 $page.options（base-page.js 记的启动参数） */
  {
    const p = loadVideo(null, { options: { path: '/userdisk/b.mkv', name: 'b.mkv' } }, {})
    p.resolveSource()
    ok('次选 $page.options：取到路径', p.src === '/userdisk/b.mkv', p.src)
    ok('次选 $page.options：来源标明', p.srcFrom.indexOf('$page.options') >= 0, p.srcFrom)
  }

  /* 3) 再退到 $page.params / $falcon.query */
  {
    const p = loadVideo(null, { params: { path: '/userdisk/c.avi' } }, {})
    p.resolveSource()
    ok('再次选 $page.params：取到路径', p.src === '/userdisk/c.avi', p.src)
  }
  {
    const p = loadVideo(null, null, { query: { path: '/userdisk/d.mov' } })
    p.resolveSource()
    ok('再次选 $falcon.query：取到路径', p.src === '/userdisk/d.mov', p.src)
  }

  /* 4) 三条都没有：给可反馈的诊断，而不是一句干巴巴的「没有视频路径」 */
  {
    const p = loadVideo(null, {}, {})
    p.resolveSource()
    ok('三条都取不到：src 为空', p.src === '')
    ok('三条都取不到：提示里列了试过的来源',
      p.srcFrom.indexOf('模块状态') >= 0 && p.srcFrom.indexOf('$page.options') >= 0 &&
      p.srcFrom.indexOf('$page.params') >= 0, p.srcFrom)
    ok('三条都取不到：stateText 指向来源那一行', p.stateText.indexOf('来源') >= 0, p.stateText)
  }
}

/* ================================================================== */
/* 三、系统播放器的命令行构造（services/video.js，纯函数）             */
/* ================================================================== */
console.log('')
console.log('三、系统播放器命令行（转义 / 环境 / 两种播放器）')

function loadVideoSvc() {
  const file = path.join(__dirname, '..', 'ui', 'src', 'services', 'video.js')
  let js = fs.readFileSync(file, 'utf8')
    .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
  js += '\nmodule.exports = { shellQuote, buildVideoCommand, buildStopCommand, toFileUri, VIDEO_LOG }\n'
  const sandbox = { module: { exports: {} }, console: console }
  sandbox.global = sandbox
  vm.runInNewContext(js, sandbox, { filename: 'video.js' })
  return sandbox.module.exports
}

function testCommandBuilder() {
  const svc = loadVideoSvc()

  /* 转义：中文、空格、单引号都不能把参数切断 */
  ok('shellQuote 包住普通路径', svc.shellQuote('/a/b.mp4') === "'/a/b.mp4'", svc.shellQuote('/a/b.mp4'))
  ok('shellQuote 处理带空格的路径',
    svc.shellQuote('/a b/c.mp4') === "'/a b/c.mp4'", svc.shellQuote('/a b/c.mp4'))
  ok('shellQuote 处理路径里的单引号（不能提前闭合）',
    svc.shellQuote("/a'b.mp4") === "'/a'\\''b.mp4'", svc.shellQuote("/a'b.mp4"))
  ok('shellQuote 处理中文与括号（真机素材就长这样）',
    svc.shellQuote('/userdisk/Favorite/bili/全世界笑点下降1000倍(1).mp4') ===
      "'/userdisk/Favorite/bili/全世界笑点下降1000倍(1).mp4'")

  /* toFileUri */
  ok('toFileUri 补 file:// 与斜杠', svc.toFileUri('/a/b.mp4') === 'file:///a/b.mp4', svc.toFileUri('/a/b.mp4'))
  ok('toFileUri 不重复加前缀', svc.toFileUri('file:///a/b.mp4') === 'file:///a/b.mp4')
  ok('toFileUri 空路径返回空', svc.toFileUri('') === '')

  /* buildVideoCommand：逐条要求 */
  const cmd = svc.buildVideoCommand('/userdisk/Video/1.mp4')
  ok('带上了后台运行（nohup + &）', cmd.indexOf('nohup') >= 0 && cmd.indexOf('&') >= 0)
  ok('日志落盘（否则取不到失败原因）', cmd.indexOf(svc.VIDEO_LOG) >= 0)
  ok('补齐显示环境（WESTON 的 socket 是运行时找的）',
    cmd.indexOf('WAYLAND_DISPLAY') >= 0 && cmd.indexOf('XDG_RUNTIME_DIR') >= 0 &&
    cmd.indexOf('wayland-*') >= 0)
  /*
   * 注意：CMD 那两行是**两层引号**（外层给当前 sh，内层留给 `sh -c "$CMD"`），
   * 所以不能拿「原样带引号的整句」去比 —— 真实性由下面的 WSL 端到端检查保证。
   * 这里只断言两个关键片段都在。
   */
  ok('两种播放器分别拼命令（gst-play 用普通路径）',
    cmd.indexOf('gst-play-1.0 --no-interactive') >= 0 &&
    cmd.indexOf("'/userdisk/Video/1.mp4'") >= 0)
  ok('两种播放器分别拼命令（gst-launch 用 uri=）',
    cmd.indexOf('playbin uri=') >= 0 && cmd.indexOf('file:///userdisk/Video/1.mp4') >= 0)
  ok('带 timeout 兜底（防止占屏不放）', cmd.indexOf('timeout ') >= 0)
  ok('回显 player 与 pid 便于判断', cmd.indexOf('player=$PLAYER') >= 0 && cmd.indexOf('pid=$!') >= 0)
  ok('启动后 head 日志前几行（界面上直接能看到成败）', cmd.indexOf('head -20') >= 0)

  /* 路径里带单引号时，路径本身必须完整出现在命令里（精确转义由 WSL 端到端检查） */
  const tricky = svc.buildVideoCommand("/userdisk/a'b c.mp4")
  ok('带单引号+空格的路径写进了 CMD 行',
    tricky.indexOf('b c.mp4') >= 0 && tricky.indexOf('CMD=') >= 0)
  ok('timeout 秒数可配', svc.buildVideoCommand('/a.mp4', { timeoutSeconds: 60 }).indexOf('timeout 60 ') >= 0)

  /* 停止命令 */
  const stop = svc.buildStopCommand()
  ok('停止命令覆盖两种播放器',
    stop.indexOf('gst-play-1.0') >= 0 && stop.indexOf('gst-launch-1.0') >= 0)

  /* 把三个「难搞的路径」的命令行导出成脚本，交给 WSL 真跑一遍（见下面的检查） */
  emitShellFixture(svc)
}

/**
 * 生成 WSL 用的端到端脚本：
 * 在脚本开头放一个假的 gst-play-1.0（只把收到的参数逐行打出来）并加到 PATH，
 * 然后把**生成的命令行原样**跑一遍，看路径有没有被引号/空格切断。
 * Windows 侧没有 POSIX sh，所以借 WSL —— 这是唯一能真验两层引号的办法。
 *
 * 用 heredoc（'EOF' 加引号）写桩脚本，避免在 shell 里再套一层转义。
 */
function emitShellFixture(svc) {
  const cases = [
    '/userdisk/Video/1.mp4',
    '/userdisk/Video/my video (1).mp4',
    "/userdisk/a'b c.mp4",
    '/userdisk/Favorite/bili/全世界笑点下降1000倍(1).mp4'
  ]
  const lines = [
    '#!/bin/sh',
    '# 由 .tools_tmp/test-video-probe.js 生成，勿手改',
    'STUB=/tmp/mlp-video-stub',
    'mkdir -p "$STUB"',
    "cat > \"$STUB/gst-play-1.0\" <<'STUBEOF'",
    '#!/bin/sh',
    'for a in "$@"; do echo "ARG=[$a]"; done',
    'STUBEOF',
    'chmod +x "$STUB/gst-play-1.0"',
    'PATH="$STUB:$PATH"',
    'export PATH',
    ''
  ]
  cases.forEach(function (p, i) {
    lines.push('echo "### case' + i + '"')
    lines.push(svc.buildVideoCommand(p, { log: '/tmp/mlp-video-' + i + '.log' }))
    lines.push('sleep 0.2')
    lines.push('cat /tmp/mlp-video-' + i + '.log 2>/dev/null')
    lines.push('')
  })
  fs.writeFileSync(path.join(__dirname, '_video-cmd.sh'), lines.join('\n'), 'utf8')
}

function testCommandBuilderIsPure() {
  /* 同样的输入必须给出同样的输出（否则「环境探测」就没法复现） */
  const svc = loadVideoSvc()
  const a = svc.buildVideoCommand('/x/y.mp4')
  const b = svc.buildVideoCommand('/x/y.mp4')
  ok('命令构造是纯函数（两次一致）', a === b)
}

testProbe().then(testResolve).then(function () {
  testCommandBuilder()
  testCommandBuilderIsPure()
}).then(function () {
  console.log('')
  console.log(fail === 0
    ? '[test-video-probe] 全部通过（' + pass + ' 项）'
    : '[test-video-probe] ' + fail + ' 项不通过（通过 ' + pass + '）')
  process.exit(fail === 0 ? 0 : 1)
}).catch(function (err) {
  console.error('测试自身出错：', err)
  process.exit(2)
})

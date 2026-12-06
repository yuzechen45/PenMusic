/**
 * 原生视频桥（services/videoNative.js）的回归测试。
 *
 * 这一层是「从 douyin 项目搬过来的播放器契约」，最容易回归的点有三个：
 *
 *   一、**参数映射**：`rate` 是倍数、原生要的是千分比（1000 = 1.0x）；
 *       少乘 1000 会变成「0.001 倍速」，画面几乎不动但没有任何报错。
 *   二、**首帧轮询**：`play()` 返回 ok 只代表输入打开了。不等 `videoW/videoH`
 *       就宣布成功，表现就是「黑屏但一切正常」—— 那是对方项目花大力气修的 bug。
 *   三、**坏主机黑名单**：只沉底、不删除（临时抖动还该有机会再试）。
 *
 * 另外把视频页的三条纪律也用 grep 钉住（它们是**注释级**的约定，
 * 没有类型系统会替你检查，一旦有人「顺手优化」就会退化成整屏黑）。
 *
 * 用法：node .tools_tmp/test-video-native.js    退出码 1 = 有用例不通过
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

const VN_FILE = path.join(__dirname, '..', 'ui', 'src', 'services', 'videoNative.js')
const VN_SRC = fs.readFileSync(VN_FILE, 'utf8')

function testGestures() {
  const util = (name) => fs.readFileSync(path.join(__dirname, '../ui/src/utils/', name + '.js'), 'utf8')
  const scope = { module: { exports: {} } }
  vm.runInNewContext((util('touch') + '\n' + util('videoGesture')).replace(/export function/g, 'function') +
    '\nmodule.exports = { touchPoints, createVideoGesture };', scope)
  const { touchPoints, createVideoGesture } = scope.module.exports
  const event = { detail: { touches: [
    { pageX: 300, pageY: 80, identifier: 1 },
    { pageX: 500, pageY: 80, identifier: 2 }
  ], changedTouches: [{ pageX: 500, pageY: 80 }] } }
  const points = touchPoints(event)
  ok('读取固件嵌套的两个触点，优先完整列表', points.length === 2 && points[1].id === 2)
  ok('抬手仅使用留下的触点',
    touchPoints({ touches: [], changedTouches: event.detail.touches }, true).length === 0)
  const area = { w: 800, h: 200, videoW: 1920, videoH: 1080 }
  const gesture = createVideoGesture()
  gesture.begin(points)
  const enlarged = gesture.move([{ x: 200, y: 80 }, { x: 600, y: 80 }], area)
  ok('双指展开 2×，缩放锚点跟随两指中点', enlarged.zoom === 2 && enlarged.x === 0 && enlarged.y === 0.1)
  const remaining = [{ x: 600, y: 80, id: 2 }]
  ok('松一根手指仍属于缩放手势', gesture.end(remaining))
  const panned = gesture.move([{ x: 630, y: 100, id: 2 }], area)
  ok('单指从剩余触点继续平移，缩放倍率不跳动', panned.zoom === 2 &&
    Math.abs(panned.x - 30 / 800) < 0.001 && Math.abs(panned.y - 0.2) < 0.001)
  const clamped = gesture.move([{ x: 1600, y: -1000, id: 2 }], area)
  ok('平移受视频边缘约束', clamped.x < 0.06 && clamped.y === -0.5)
  gesture.end([])
  gesture.begin(remaining)
  ok('短按不会被认作平移', gesture.move([{ x: 601, y: 81, id: 2 }], area) === null && !gesture.end([]))
}

/**
 * 载入桥。
 * @param {Object|null} nativeModule 假的 `import('video')` 返回值（null = 模块不存在）
 * @param {Object} [layout] 假的分辨率
 */
function loadBridge(nativeModule, layout) {
  let js = VN_SRC
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"]\s*$/gm, '')
    .replace(/^export\s+default\s+/m, 'module.exports = ')
    .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
    /* 把真实的动态 import 换成注入的桩：vm 里没有 import 回调 */
    .replace('await import(/* @vite-ignore */ name)', 'await loadNativeStub(name)')

  js += '\nObject.assign(module.exports, { resetProbe, clearBadHosts });\n'

  const sandbox = {
    module: { exports: {} },
    console: console,
    setTimeout: setTimeout,
    Promise: Promise,
    Date: Date,
    isFinite: isFinite,
    Number: Number,
    String: String,
    Math: Math,
    Object: Object,
    Array: Array,
    JSON: JSON,
    LAYOUT: layout || { width: 800, height: 254, source: 'env' },
    /*
     * 现在 `videoNative.api()` 是从 `custom` 命名空间里取 `VideoBridge`
     * （`const ns = await loadNative('custom'); ns.VideoBridge`），
     * 所以桩要把假模块包一层 —— 直接返回裸模块会被当成「命名空间里没有 VideoBridge」。
     */
    loadNativeStub: function () {
      return Promise.resolve(nativeModule ? { VideoBridge: nativeModule } : null)
    }
  }
  sandbox.global = sandbox
  vm.runInNewContext(js, sandbox, { filename: 'videoNative.js' })
  return sandbox.module.exports
}

/**
 * 造一个假的 `custom.VideoBridge` 原生模块。
 *
 * 契约照 `jsapi/src/Video/JSVideoBridge.cpp`：
 *   - 方法全是 `SetProtoMethodPromise` → **返回 Promise**；
 *   - 参数全是**字符串**、**位置参数**（`play(path, w, h, x, y, rectW, rectH, rate, volume)`）；
 *   - `getStatus` 给 `positionMs`/`durationMs`，`getPosition`/`getDuration` 给 `{ms}`。
 */
function makeNative(overrides) {
  const mod = {
    calls: [],
    listeners: {},
    _tokens: 0,
    _status: { ok: true, playing: true, paused: false, eos: false, videoW: 0, videoH: 0, positionMs: 0, durationMs: 0, backend: 'explicit-h264', error: '' },
    play: function (path, sw, sh, rx, ry, rw, rh, rate, volume, hostSurface, controls, sinkMode) {
      mod.calls.push({ name: 'play', args: { path: path, screenW: sw, screenH: sh, rectX: rx, rectY: ry, rectW: rw, rectH: rh, rate: rate, volume: volume, hostSurface: hostSurface, controls: controls, sinkMode: sinkMode } })
      return Promise.resolve({ ok: true, videoW: 1280, videoH: 720, durationMs: 12345, backend: 'explicit-h264' })
    },
    /* 内核的「唯一几何输入」：控制栏看不看得见 */
    setControls: function (visible) {
      mod.calls.push({ name: 'setControls', visible: visible })
      return Promise.resolve({ ok: true })
    },
    getInfo: function () {
      return Promise.resolve({
        ok: true, screenW: 800, screenH: 254, controls: true,
        rectX: 0, rectY: 0, rectW: 800, rectH: 190,
        videoW: 1280, videoH: 720, backend: 'explicit-h264@host',
        hostNote: '已接到宿主主表面', playing: true, paused: false, eos: false,
        positionMs: 0, durationMs: 0, error: ''
      })
    },
    on: function (topic, fn) {
      mod.calls.push({ name: 'on', topic: topic })
      mod.listeners[topic] = fn
      return Promise.resolve(topic + ':' + (++mod._tokens))
    },
    off: function (topic, token) {
      mod.calls.push({ name: 'off', topic: topic, token: token })
      return Promise.resolve(true)
    },
    pause: function () { mod.calls.push({ name: 'pause' }); return Promise.resolve({ ok: true }) },
    resume: function () { mod.calls.push({ name: 'resume' }); return Promise.resolve({ ok: true }) },
    stop: function () { mod.calls.push({ name: 'stop' }); return Promise.resolve({ ok: true }) },
    seek: function (seconds) { mod.calls.push({ name: 'seek', seconds: Number(seconds) }); return Promise.resolve({ ok: true }) },
    setRate: function (rate) { mod.calls.push({ name: 'setRate', rate: Number(rate) }); return Promise.resolve({ ok: true }) },
    setVolume: function (v) { mod.calls.push({ name: 'setVolume', v: Number(v) }); return Promise.resolve({ ok: true }) },
    setView: function (x, y, w, h) {
      mod.calls.push({ name: 'setView', rect: { rectX: Number(x), rectY: Number(y), rectW: Number(w), rectH: Number(h) } })
      return Promise.resolve({ ok: true })
    },
    setViewport: function (zoom, x, y) {
      mod.calls.push({ name: 'setViewport', args: [zoom, x, y] })
      return Promise.resolve(true)
    },
    getPosition: function () { return Promise.resolve({ ms: 4200 }) },
    getDuration: function () { return Promise.resolve({ ms: 30000 }) },
    getStatus: function () { return Promise.resolve(mod._status) },
    getCapabilities: function () {
      if (mod.caps !== undefined) return Promise.resolve(mod.caps)
      return Promise.resolve({ text: 'gst=1.14.4 elements=mppvideodec+,waylandsink-,kmssink+' })
    }
  }
  const patch = overrides || {}
  for (const key in patch) mod[key] = patch[key]
  return mod
}

/* ================================================================== */
/* 一、屏幕几何                                                        */
/* ================================================================== */
console.log('一、屏幕几何（原生坐标系用逻辑横屏 800×254）')

{
  const b = loadBridge(null)
  ok('env 报得出分辨率时用 env', b.SCREEN_W === 800 && b.SCREEN_H === 254,
    b.SCREEN_W + 'x' + b.SCREEN_H)

  const fallback = loadBridge(null, { width: 640, height: 260, source: 'fallback' })
  ok('env 报不出来时退回这台笔的已知尺寸 800×254',
    fallback.SCREEN_W === 800 && fallback.SCREEN_H === 254,
    fallback.SCREEN_W + 'x' + fallback.SCREEN_H)

  const weird = loadBridge(null, { width: 900, height: 300, source: 'env' })
  ok('别的机型按 env 走（不写死）', weird.SCREEN_W === 900 && weird.SCREEN_H === 300)

  ok('全屏矩形 = 整块屏',
    b.RECT_FULL.rectW === 800 && b.RECT_FULL.rectH === 254)
  ok('控制栏矩形比全屏矮（把画面让出来给 UI 画控制条）',
    b.RECT_WITHBAR.rectH < b.RECT_FULL.rectH && b.RECT_WITHBAR.rectH > 0,
    b.RECT_WITHBAR.rectH)
  ok('控制栏矩形宽度不变（只收缩高度）', b.RECT_WITHBAR.rectW === b.RECT_FULL.rectW)
}

/* ================================================================== */
/* 二、模块探测与参数映射                                              */
/* ================================================================== */
console.log('')
console.log('二、模块探测与参数映射')

async function testContract() {
  {
    const b = loadBridge(null)
    ok('模块不存在 → available() 为 false', (await b.available()) === false)
    const r = await b.play({ path: '/x.mp4' })
    ok('模块不存在 → play 返回 no-video-module',
      r.ok === false && r.error === 'no-video-module', JSON.stringify(r))
    const st = await b.status()
    ok('模块不存在 → status 返回安全默认值',
      st.ok === false && st.playing === false && st.videoW === 0, JSON.stringify(st))
    ok('模块不存在 → position 是 0（不是 NaN）', (await b.position()) === 0)
  }

  {
    const native = makeNative()
    const b = loadBridge(native)
    ok('模块存在 → available() 为 true', (await b.available()) === true)

    const r = await b.play({ path: '/userdisk/a.mp4', rate: 1.5 })
    const call = native.calls[native.calls.length - 1]
    ok('play 的返回值原样透出（含几何与时长）',
      r.ok === true && r.videoW === 1280 && r.durationMs === 12345, JSON.stringify(r))
    ok('倍速按**倍速字符串**传（1.5x → "1.5"，不再是千分比）',
      call.args.rate === '1.5', call.args.rate)
    ok('默认倍速 1x → "1"',
      (await b.play({ path: '/a' }), native.calls[native.calls.length - 1].args.rate === '1'))
    ok('默认矩形是整块屏（参数全是字符串）',
      call.args.rectW === '800' && call.args.rectH === '254',
      call.args.rectW + 'x' + call.args.rectH)
    ok('path 被转成字符串（不传 undefined）',
      (await b.play({}), native.calls[native.calls.length - 1].args.path === '')
    )

    const okSeek = await b.seek(-50)
    ok('seek 负数被夹到 0（对外毫秒、原生收秒）',
      native.calls[native.calls.length - 1].seconds === 0)
    ok('seek 返回 ok', okSeek.ok === true)

    await b.setVolume(300)
    ok('音量夹到 100', native.calls[native.calls.length - 1].v === 100)
    await b.setVolume(-5)
    ok('音量夹到 0', native.calls[native.calls.length - 1].v === 0)

    await b.setRate(2)
    ok('setRate 传的是倍数（不是千分比）', native.calls[native.calls.length - 1].rate === 2)

    await b.setView(b.RECT_WITHBAR)
    const view = native.calls[native.calls.length - 1].rect
    ok('setView 传矩形四件套', view && view.rectW === 800 && view.rectH === b.RECT_WITHBAR.rectH,
      JSON.stringify(view))

    const pos = await b.position()
    ok('position 从 {ms} 里取毫秒', pos === 4200, pos)
    const dur = await b.duration()
    ok('duration 从 {ms} 里取毫秒', dur === 30000, dur)
  }

  {
    /* 老引擎可能把位置直接返回数字 */
    const native = makeNative({
      getPosition: function () { return Promise.resolve(777) },
      getDuration: function () { return Promise.resolve(888) }
    })
    const b = loadBridge(native)
    ok('position 也能吃纯数字', (await b.position()) === 777)
    ok('duration 也能吃纯数字', (await b.duration()) === 888)
  }

  {
    /* 原生抛异常不能把页面带崩 */
    const native = makeNative({
      play: function () { throw new Error('boom') },
      getStatus: function () { throw new Error('boom') }
    })
    const b = loadBridge(native)
    const r = await b.play({ path: '/x' })
    ok('原生 play 抛异常 → 包成 {ok:false,error}', r.ok === false && /boom/.test(r.error),
      JSON.stringify(r))
    const st = await b.status()
    ok('原生 getStatus 抛异常 → 安全默认值', st.playing === false)
  }
}

/* ================================================================== */
/* 三、首帧轮询（黑屏的唯一对策）                                       */
/* ================================================================== */
console.log('')
console.log('三、首帧轮询 waitFirstFrame')

async function testFirstFrame() {
  {
    const b = loadBridge(null)
    /* play() 已经带回几何：立刻成功，一次都不轮询 */
    let reads = 0
    const r = await b.waitFirstFrame({
      initial: { videoW: 1280, videoH: 720 },
      read: function () { reads++; return Promise.resolve({ videoW: 0, videoH: 0 }) }
    })
    ok('play 已带几何 → 立刻成功', r.ok === true && r.waited === 0, JSON.stringify(r))
    ok('play 已带几何 → 不去轮询', reads === 0, reads)
  }

  {
    /* 前两次还没几何，第三次才有：应当成功并记录 waited */
    const b = loadBridge(null)
    let n = 0
    const r = await b.waitFirstFrame({
      initial: { videoW: 0, videoH: 0 },
      timeoutMs: 2000,
      stepMs: 100,
      read: function () {
        n++
        if (n < 3) return Promise.resolve({ videoW: 0, videoH: 0, playing: true })
        return Promise.resolve({ videoW: 640, videoH: 360, playing: true })
      }
    })
    ok('等两轮后拿到几何 → 成功', r.ok === true && r.w === 640 && r.h === 360, JSON.stringify(r))
    ok('记录了等待时长（不是 0）', r.waited >= 200, r.waited)
  }

  {
    /* 一直没几何：超时判死（这就是「ok 但黑屏」） */
    const b = loadBridge(null)
    const r = await b.waitFirstFrame({
      initial: { videoW: 0, videoH: 0 },
      timeoutMs: 800,
      stepMs: 100,
      read: function () { return Promise.resolve({ videoW: 0, videoH: 0, playing: true }) }
    })
    ok('一直没几何 → 判失败（不会假装成功）', r.ok === false, JSON.stringify(r))
    ok('超时后才退出（至少等满预算）', r.waited >= 800, r.waited)
  }

  {
    /* eos 都到了还没几何：不用等满预算，直接判死换候选 */
    const b = loadBridge(null)
    const r = await b.waitFirstFrame({
      initial: { videoW: 0, videoH: 0 },
      timeoutMs: 5000,
      stepMs: 100,
      read: function () { return Promise.resolve({ videoW: 0, videoH: 0, playing: false, eos: true }) }
    })
    ok('eos 已到 → 提前判死（不磨蹭满 5 秒）', r.ok === false && r.waited < 1000, r.waited)
  }

  {
    /* read 抛异常不算「拿到几何」 */
    const b = loadBridge(null)
    const r = await b.waitFirstFrame({
      initial: {},
      timeoutMs: 300,
      stepMs: 100,
      read: function () { throw new Error('boom') }
    })
    ok('read 抛异常 → 判失败而不是带崩', r.ok === false, JSON.stringify(r))
  }
}

/* ================================================================== */
/* 四、候选与坏主机黑名单                                              */
/* ================================================================== */
console.log('')
console.log('四、候选列表与坏主机黑名单')

{
  const b = loadBridge(null)
  b.clearBadHosts()

  ok('本地文件只有一个候选',
    b.playUrlCandidates('/userdisk/Music/a.mp4').length === 1 &&
    b.playUrlCandidates('/userdisk/Music/a.mp4')[0] === '/userdisk/Music/a.mp4',
    JSON.stringify(b.playUrlCandidates('/userdisk/Music/a.mp4')))

  const cands = b.playUrlCandidates('https://aweme.snssdk.com/aweme/v1/play/?video_id=abc123')
  ok('抖音入口会展开成多个等价候选', cands.length >= 4, cands.length)
  ok('第一个是**无参数形态**（对方项目真机唯一验过能出画面的那个）',
    cands[0] === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=abc123', cands[0])
  ok('候选不重复', new Set(cands).size === cands.length, cands.length)
  ok('普通 http 地址只有它自己',
    b.playUrlCandidates('https://cdn.example.com/a.mp4').length === 1)

  const u1 = 'https://good.example.com/a.mp4'
  const u2 = 'https://bad.example.com/b.mp4'
  ok('一开始都不是坏主机', b.isHostBad(u1) === false && b.isHostBad(u2) === false)
  b.markHostBad(u2, 'no-first-frame')
  ok('标记之后只坏那一个主机', b.isHostBad(u2) === true && b.isHostBad(u1) === false)
  ok('坏主机列表里有它', b.badHostList().indexOf('bad.example.com') >= 0, b.badHostList())

  const ordered = b.orderByHostHealth([u2, u1])
  ok('排序：没坏过的排前面', ordered[0] === u1 && ordered[1] === u2, JSON.stringify(ordered))
  ok('坏主机的候选**不删除**（只沉底）', ordered.length === 2, ordered.length)
  ok('本地路径也能参与排序（不炸）',
    b.orderByHostHealth(['/a.mp4', '/b.mp4']).length === 2)

  b.clearBadHosts()
  ok('clearBadHosts 之后恢复正常', b.isHostBad(u2) === false)
}

/* ================================================================== */
/* 五、视频页的三条纪律（注释级约定，用 grep 钉住）                      */
/* ================================================================== */
console.log('')
console.log('五、视频页的三条纪律（用 grep 钉住，防止「顺手优化」）')

{
  const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'src', 'pages', 'video', 'video.vue'), 'utf8')

  ok('原生画面留出 hole，固件组件只在单独后端挂载',
    page.includes('<hole class="v-hole"') && page.includes('<firmware-video v-if="kernel === \'element\'"'))
  ok('轻点切换控制栏，滑动后屏蔽合成点击', /@click="onVideoTap"/.test(page) && /_ignoreVideoClickUntil/.test(page))
  ok('控制栏用 setControls 收缩画面（矩形由内核自己算，JS 不再传几何）',
    /videoNative\.setControls\(/.test(page) && /setView\(/.test(page) === false)
  ok('进度读数先写非响应式字段（控制栏隐藏时不重绘）',
    /this\._posMs\s*=/.test(page) && /if\s*\(!this\.controlsVisible\)\s*return/.test(page))
  ok('起播必须等首帧（waitFirstFrame）', /waitFirstFrame\(/.test(page))
  ok('换候选前先 stop 再等 350ms（否则 ok 但黑屏）',
    /videoNative\.stop\(\)/.test(page) && /sleep\(350\)/.test(page))
  ok('软失败会把主机拉黑', /markHostBad\(/.test(page))
  ok('按实际经过时间限制重试', /Date\.now\(\) < deadline/.test(page))
  ok('离开页面会 stop（旧版退出页面还在放）',
    /beforeDestroy\(\)[\s\S]{0,400}this\.teardown\(\)/.test(page) &&
    /async teardown\(\)[\s\S]{0,300}videoNative\.stop\(\)/.test(page))
  ok('没有原生模块时走系统播放器（gstPlayer）并保留「只播声音」',
    /gstPlayer/.test(page) && /playAudioOnly/.test(page))
  ok('原生内核默认不试（必须由设置显式打开，否则会卡死界面）',
    /settings\.nativeVideo === true/.test(page))
  ok('暂停/继续/停止/改大小四个控制都在页面上',
    /onPlayPause/.test(page) && /onStopVideo/.test(page) && /onSizePicked/.test(page))
  ok('离开页面会停掉 gst 进程（独立进程，不停会一直在后台出声）',
    /async teardown\(\)[\s\S]{0,500}gstPlayer\.stop\(\)/.test(page))
}

/* ================================================================== */
/* 六、系统播放器（services/gstPlayer.js）                              */
/* ================================================================== */
console.log('')
console.log('六、系统播放器（GStreamer 管道 / 信号控制）')

{
  const file = path.join(__dirname, '..', 'ui', 'src', 'services', 'gstPlayer.js')
  let js = fs.readFileSync(file, 'utf8')
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"]\s*$/gm, '')
    .replace(/^export\s+default\s+\w+\s*$/gm, '')
    .replace(/export\s+(async\s+function|function|const|let|var|class)/g, '$1')
  js += '\nmodule.exports = { shellQuote, toFileUri, buildSinkArgs, buildPipelineArgs, ' +
    'buildLaunchCommand, buildSignalCommand, buildCleanupCommand, describeSinkGeometry, ' +
    'parsePid, SIZES, GST_LOG };\n'

  const sandbox = {
    module: { exports: {} },
    console: console,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    Date: Date,
    Math: Math,
    Number: Number,
    String: String,
    Object: Object,
    Array: Array,
    Promise: Promise,
    isFinite: isFinite,
    createEmitter: function () {
      return { on: function () { return function () {} }, emit: function () {}, off: function () {} }
    },
    getProbeShell: function () { return Promise.resolve({ exec: function () {} }) },
    execViaShell: function () { return Promise.resolve('') }
  }
  sandbox.global = sandbox
  vm.runInNewContext(js, sandbox, { filename: 'gstPlayer.js' })
  const g = sandbox.module.exports

  const VENDOR = "filesrc location='/oem/a.mp4' ! qtdemux name=d " +
    'd. ! queue ! h264parse ! mppvideodec ! videoconvert ! waylandsink'

  ok('厂商示例的元件顺序原样保留（filesrc ! qtdemux ! h264parse ! mppvideodec ! waylandsink）',
    g.buildPipelineArgs('/oem/a.mp4', { variant: 'vendor' }).indexOf(VENDOR) === 0,
    g.buildPipelineArgs('/oem/a.mp4', { variant: 'vendor' }))
  ok('带音频分支时视频链不受影响',
    g.buildPipelineArgs('/oem/a.mp4', { variant: 'vendor-audio' })
      .indexOf('d. ! queue ! decodebin ! audioconvert ! audioresample ! autoaudiosink') > 0)
  ok('playbin 兜底用 file:// URI',
    g.buildPipelineArgs('/oem/a b.mp4', { variant: 'playbin' })
      .indexOf("playbin uri='file:///oem/a b.mp4'") >= 0,
    g.buildPipelineArgs('/oem/a b.mp4', { variant: 'playbin' }))

  const quotedPath = g.buildPipelineArgs("/oem/it's.mp4", {})
  ok('路径里的单引号被转义（否则整条管道会被截断）',
    quotedPath.indexOf("it'\\''s.mp4") > 0, quotedPath)

  const size = { width: 800, height: 196 }
  ok('sink 支持 render-rectangle 时传矩形',
    g.buildSinkArgs(size, 'render-rectangle').indexOf('render-rectangle="<0,0,800,196>"') > 0,
    g.buildSinkArgs(size, 'render-rectangle'))
  ok('老版本 waylandsink 用 window-width/height',
    g.buildSinkArgs(size, 'window-size') === ' window-width=800 window-height=196',
    g.buildSinkArgs(size, 'window-size'))
  ok('sink 什么几何都不支持时**不传**（交给它自己，至少能放）',
    g.buildSinkArgs(size, '') === '')

  ok('从 inspect 输出认出 render-rectangle 优先',
    g.describeSinkGeometry('  render-rectangle  : Render rectangle\n  window-width : x') === 'render-rectangle')
  ok('只有 window-width 时退到 window-size',
    g.describeSinkGeometry('  window-width      : Width of window') === 'window-size')
  ok('都不认识就返回空串（不瞎传参数）', g.describeSinkGeometry('display : wayland') === '')

  const launch = g.buildLaunchCommand('/oem/a.mp4', { variant: 'vendor', size: size, geometry: '' })
  ok('启动命令后台跑并回显 pid', /nohup gst-launch-1\.0 -q /.test(launch) &&
    /echo "pid=\$!"/.test(launch), launch)
  ok('启动命令**不套 timeout**（否则 $! 是 timeout 的 pid，SIGSTOP 停不到解码进程）',
    launch.indexOf('timeout ') < 0)
  ok('启动命令**不套 sh -c**（同理，pid 必须是 gst-launch 本身）',
    launch.indexOf('sh -c') < 0)
  ok('日志重定向到固定文件', launch.indexOf(g.GST_LOG) >= 0)
  ok('没有 gst-launch 时先判存在再启动', launch.indexOf('command -v gst-launch-1.0') >= 0)

  ok('解析 pid', g.parsePid('pid=4321') === 4321 && g.parsePid('no-player') === 0)
  ok('暂停用 SIGSTOP', g.buildSignalCommand(99, 'pause').indexOf('kill -STOP 99') >= 0)
  ok('继续用 SIGCONT', g.buildSignalCommand(99, 'resume').indexOf('kill -CONT 99') >= 0)
  ok('停止先 TERM 再 KILL（兜底必杀）',
    g.buildSignalCommand(99, 'stop').indexOf('kill -TERM 99') >= 0 &&
    g.buildSignalCommand(99, 'stop').indexOf('kill -KILL 99') >= 0)
  ok('存活检查用 kill -0', g.buildSignalCommand(99, 'alive').indexOf('kill -0 99') >= 0)
  ok('pid 为 0 时不做任何信号操作', g.buildSignalCommand(0, 'pause') === 'echo "no-pid"')

  const clean = g.buildCleanupCommand()
  ok('清理只杀视频类进程（不碰音频链路的 ffmpeg | aplay）',
    clean.indexOf('gst-launch-1.0 .*filesrc location=') >= 0 &&
    clean.indexOf('pkill -f "ffmpeg') < 0, clean)
  ok('清理也顺带收拾老的 gst-play', clean.indexOf('gst-play-1.0') >= 0)

  ok('尺寸预设三个（铺满 / 留控制条 / 小窗）', g.SIZES.length === 3,
    g.SIZES.map(function (x) { return x.value }).join(','))
  ok('预设高度都小于等于屏幕逻辑高度 254',
    g.SIZES.every(function (x) { return x.width <= 800 && x.height <= 254 }))
}

/* ================================================================== */
/* 七、自研内核的契约细节（custom.VideoBridge）                          */
/* ================================================================== */
console.log('')
console.log('七、自研内核契约（参数位、单位、老字段兼容）')

async function testOwnContract() {
  {
    const native = makeNative()
    const b = loadBridge(native)
    await b.play({
      path: '/userdisk/b.mp4', screenW: 800, screenH: 254,
      rectX: 1, rectY: 2, rectW: 800, rectH: 196, rate: 1.25, volume: 55
    })
    const args = native.calls[native.calls.length - 1].args
    ok('play 传 12 个位置参数，且**全是字符串**（宿主 is_string 那一套）',
      Object.keys(args).length === 12 &&
        Object.keys(args).every(function (k) { return typeof args[k] === 'string' }),
      JSON.stringify(args))
    ok('矩形与倍速按位置排好（rectH=第 7 位、rate=第 8 位、volume=第 9 位）',
      args.rectH === '196' && args.rate === '1.25' && args.volume === '55',
      [args.rectH, args.rate, args.volume].join('|'))
    ok('第 12 位是显示后端，缺省收敛成 0（自动）',
      args.sinkMode === '0', args.sinkMode)
  }

  {
    /* 老原生只给 duration（秒）时，要归一化成毫秒，别把 12345 当毫秒又乘 1000 */
    const native = makeNative({
      play: function () {
        return Promise.resolve({ ok: true, videoW: 640, videoH: 360, duration: 12.345 })
      }
    })
    const b = loadBridge(native)
    const r = await b.play({ path: '/x.mp4' })
    ok('原生给 duration(秒) → 归一化成 durationMs', r.durationMs === 12345, r.durationMs)
  }

  {
    /* getStatus 老形状（position/duration 为秒）也要补齐毫秒字段 */
    const native = makeNative({
      getStatus: function () {
        return Promise.resolve({ ok: true, playing: true, eos: false, videoW: 0, videoH: 0, position: 1.5, duration: 30 })
      }
    })
    const b = loadBridge(native)
    const st = await b.status()
    ok('getStatus 的秒字段被补成毫秒', st.positionMs === 1500 && st.durationMs === 30000,
      st.positionMs + '/' + st.durationMs)
    ok('getStatus 缺的布尔字段有安全默认值',
      st.paused === false && st.eos === false && st.ok === true)
  }

  {
    /* custom 命名空间存在、但没有 VideoBridge（旧版 .so） */
    const b = loadBridge({ FileShell: {}, AudioBridge: {} })
    const okFlag = await b.available()
    ok('custom 里没有 VideoBridge → 判不可用', okFlag === false)
    const reason = b.lastError()
    ok('不可用原因说得出来（指向原生库太旧）', /VideoBridge/.test(reason), reason)
  }

  {
    const native = makeNative()
    const b = loadBridge(native)
    ok('pause/resume/stop 都是 await 后的 {ok:true}',
      (await b.pause()).ok === true && (await b.resume()).ok === true && (await b.stop()).ok === true)
  }
}

/* ================================================================== */
/* 八、内核能力（诊断用）                                              */
/* ================================================================== */
console.log('')
console.log('八、内核能力（放不出来时靠它分辨缺什么）')

async function testCapabilities() {
  {
    const b = loadBridge(makeNative())
    const text = await b.capabilities()
    ok('capabilities() 拿到原生那一行字', /^gst=/.test(text) && /mppvideodec\+/.test(text), text)
  }

  {
    /* 老原生没有 getCapabilities —— 不能抛，只能给空串 */
    const native = makeNative({ getCapabilities: undefined })
    const b = loadBridge(native)
    const text = await b.capabilities()
    ok('没有 getCapabilities 时返回空串（不抛）', text === '', JSON.stringify(text))
  }

  {
    const native = makeNative({ getCapabilities: function () { return Promise.resolve('裸字符串') } })
    const b = loadBridge(native)
    ok('原生误回字符串也认', (await b.capabilities()) === '裸字符串')
  }

  {
    const native = makeNative({ getCapabilities: function () { return Promise.reject(new Error('崩了')) } })
    const b = loadBridge(native)
    ok('探测失败返回空串（诊断信息不能拖垮播放）', (await b.capabilities()) === '')
  }

  {
    ok('capabilities 在默认导出里（页面/诊断页能直接用）',
      /export\s+default\s+\{[\s\S]*?\bcapabilities,[\s\S]*?\}/.test(VN_SRC))
  }
}

/* ================================================================== */
/* 九、事件推送与控制栏（本轮卡钝优化的落点）                          */
/* ================================================================== */
console.log('')
console.log('九、事件推送与控制栏（不再轮询）')

async function testPushModel() {
  {
    const native = makeNative()
    const bridge = loadBridge(native)
    const result = await bridge.setViewport({ zoom: 2.5, x: -0.2, y: 0.25 })
    ok('缩放和平移通过实际导出桥按原数值送入 JSAPI', result.ok &&
      JSON.stringify(native.calls[0].args) === '["2.5","-0.2","0.25"]')
  }
  {
    const native = makeNative()
    const b = loadBridge(native)
    await b.play({ path: '/x.mp4', controls: false, hostSurface: true })
    const call = native.calls.filter((c) => c.name === 'play')[0]
    ok('play 传 11 个位置参数（多了 hostSurface 与 controls）',
      call.args.controls !== undefined && call.args.hostSurface !== undefined,
      JSON.stringify(call.args))
    ok('controls 传成字符串 0/1（原生只认字符串）',
      call.args.controls === '0' && call.args.hostSurface === '1',
      call.args.controls + ' / ' + call.args.hostSurface)
    ok('参数顺序没串位：前九个仍是 800×254 与倍速',
      call.args.screenW === '800' && call.args.screenH === '254' && call.args.rate === '1',
      JSON.stringify([call.args.screenW, call.args.screenH, call.args.rate]))
  }

  {
    const native = makeNative()
    const b = loadBridge(native)
    await b.play({ path: '/x.mp4' })
    const call = native.calls.filter((c) => c.name === 'play')[0]
    ok('不传时默认「控制栏可见」且不贴宿主表面',
      call.args.controls === '1' && call.args.hostSurface === '0',
      call.args.controls + ' / ' + call.args.hostSurface)
  }

  {
    const native = makeNative()
    const b = loadBridge(native)
    await b.setControls(false)
    await b.setControls(true)
    const calls = native.calls.filter((c) => c.name === 'setControls')
    ok('setControls 传「0」「1」两个字符串',
      calls.length === 2 && calls[0].visible === '0' && calls[1].visible === '1',
      JSON.stringify(calls.map((c) => c.visible)))
  }

  {
    const native = makeNative({ setControls: undefined })
    const b = loadBridge(native)
    const r = await b.setControls(true)
    ok('老原生没有 setControls 时安静返回 false（不抛）', r === false || (r && r.ok === false))
  }

  {
    const b = loadBridge(makeNative())
    const info = await b.info()
    ok('info() 一次拿到矩形与后端', info && info.rectW === 800 && info.rectH === 190 && /@host/.test(info.backend),
      JSON.stringify(info && { rectW: info.rectW, rectH: info.rectH, backend: info.backend }))
    ok('info() 带 hostNote（为什么没贴进界面的答案在这）', /主表面/.test(info.hostNote), info.hostNote)
  }

  {
    const b = loadBridge(makeNative({ getInfo: undefined }))
    ok('没有 getInfo 时 info() 返回 null（不抛）', (await b.info()) === null)
  }

  {
    const native = makeNative()
    const b = loadBridge(native)
    let seat = 0
    const token = await b.on('onPosition', (p) => { seat = p.ms })
    ok('on() 返回原生给的 token', typeof token === 'string' && /onPosition/.test(token), String(token))
    native.listeners.onPosition({ ms: 4200 })
    ok('回调真的接了线（内核推一次，页面收一次）', seat === 4200, seat)
    await b.off('onPosition', token)
    const off = native.calls.filter((c) => c.name === 'off')[0]
    ok('off() 把 token 原样交回原生', off && off.token === token, off && String(off.token))
  }

  {
    const native = makeNative({ on: undefined })
    const b = loadBridge(native)
    const token = await b.on('onPosition', () => {})
    ok('老原生没有 on 时返回 null（页面据此跳过订阅）', token === null)
  }

  {
    /* 页面侧纪律：不能再用 500ms 轮询，也不能自己算矩形 */
    const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'src', 'pages', 'video', 'video.vue'), 'utf8')
    ok('视频页不再有 tick() 轮询', !/async tick\(/.test(page))
    ok('视频页用 setControls 切控制栏', /videoNative\.setControls\(/.test(page))
    ok('视频页不再自己 setView 改矩形', !/videoNative\.setView\(/.test(page))
    ok('视频页起播带 controls', /controls: this\.controlsVisible/.test(page))
  }
}

/* ================================================================== */

/**
 * 第九节：两条真机事故的回归守卫。
 *
 * 1）**死锁**：`play()` 全程持锁，结尾却调了会再加锁的 `status()`，
 *    同一线程对非递归互斥量二次 lock —— 真机表现是「点播放没反应、
 *    一直停在正在起播、没有画面也不报错」。守卫直接读源码断言不再这么写。
 * 2）**假首帧**：`status()` 曾经在画面尺寸未知时拿渲染矩形顶替，
 *    界面因此误判「首帧已到」，表现为「显示正在播放、屏上全黑」。
 */
async function testDeadlockAndGeometry() {
  const cpp = fs.readFileSync(
    path.join(__dirname, '..', 'jsapi', 'src', 'Video', 'VideoBridge.cpp'), 'utf8')
  const hpp = fs.readFileSync(
    path.join(__dirname, '..', 'jsapi', 'src', 'Video', 'VideoBridge.hpp'), 'utf8')

  ok('互斥量是递归的（兜底）', /std::recursive_mutex &guard\(\)/.test(cpp))
  ok('sinkGuard_ 也是递归的', /std::recursive_mutex sinkGuard_;/.test(hpp))
  ok('不再有非递归 lock_guard', !/std::lock_guard<std::mutex>/.test(cpp))
  ok('status() 是加锁外壳、statusLocked() 才是本体',
    /VideoStatus VideoBridge::status\(\)\s*\{[^}]*lock\(guard\(\)\);[^}]*statusLocked\(\)/.test(cpp))
  ok('play() 结尾用 statusLocked（不再二次加锁）', /\*out = statusLocked\(\);/.test(cpp))
  ok('play() 里不再直接调 status()', !/\*out = status\(\);/.test(cpp))
  ok('play() 里用 setRateLocked 应用倍速', /setRateLocked\(options\.rate\)/.test(cpp))
  ok('setRate() 是加锁外壳', /bool VideoBridge::setRate\(double rate\)[\s\S]{0,120}setRateLocked\(rate\)/.test(cpp))

  /* 几何：不知道就报 0，绝不拿矩形顶替 */
  ok('status 的画面尺寸不拿矩形顶替', !/out\.videoW = videoW_ > 0 \? videoW_ : last_\.rectW/.test(cpp))
  ok('status 里 rect 是独立字段', /out\.rectW = last_\.rectW/.test(cpp))

  const b = loadBridge(makeNative())
  const st = await b.status()
  ok('未起播时 status 的 videoW 是 0', st.videoW === 0)

  /* 页面对「内核结论」要有地方显示：真机上没画面时这是唯一线索 */
  const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'src', 'pages', 'video', 'video.vue'), 'utf8')
  ok('视频页把 backend/hostNote 显示出来', /kernelText/.test(page) && /result\.backend/.test(page))
}

/* ================================================================== */
/* 十、显示后端（videoSink 四选一）                                      */
/* ================================================================== */

async function testSinkMode() {
  console.log('')
  console.log('十、显示后端四选一（设置 → 视频画面 / 控制栏胶囊）')

  const b = loadBridge(makeNative())

  /* 常量与收敛函数：界面只认 0..3，别的一律当自动 */
  ok('SINK_MODES 是四项，值 0..3',
    Array.isArray(b.SINK_MODES) && b.SINK_MODES.length === 4 &&
      b.SINK_MODES.map(function (m) { return m.value }).join(',') === '0,1,2,3')
  ok('normalizeSinkMode 收敛乱值到 0',
    b.normalizeSinkMode(undefined) === 0 && b.normalizeSinkMode('abc') === 0 &&
      b.normalizeSinkMode(-3) === 0 && b.normalizeSinkMode(99) === 0)
  ok('normalizeSinkMode 认字符串数字',
    b.normalizeSinkMode('2') === 2 && b.normalizeSinkMode('1') === 1)
  ok('sinkModeLabel 给中文，认不出就当自动',
    b.sinkModeLabel(1) === '贴进界面' && b.sinkModeLabel(2) === 'KMS 平面' &&
      b.sinkModeLabel(3) === '独立窗口' && b.sinkModeLabel('x') === '自动')

  /* 四态各自的第 12 位：内核照这个走，不再自己猜降级 */
  for (const mode of [0, 1, 2, 3]) {
    const native = makeNative()
    const bridge = loadBridge(native)
    await bridge.play({ path: '/a.mp4', sinkMode: mode })
    const args = native.calls[native.calls.length - 1].args
    ok('sinkMode=' + mode + ' 原样传到第 12 位', args.sinkMode === String(mode), args.sinkMode)
  }

  /* hostSurface 与 sinkMode 是两件事：前者只描述「要不要贴宿主」，后者才是选路 */
  {
    const native = makeNative()
    const bridge = loadBridge(native)
    await bridge.play({ path: '/a.mp4', hostSurface: true, sinkMode: 2 })
    const args = native.calls[native.calls.length - 1].args
    ok('hostSurface 与 sinkMode 同时给出时互不覆盖',
      args.hostSurface === '1' && args.sinkMode === '2',
      args.hostSurface + '/' + args.sinkMode)
  }

  const page = fs.readFileSync(path.join(__dirname, '..', 'ui', 'src', 'pages', 'video', 'video.vue'), 'utf8')
  ok('视频页起播带 sinkMode', /sinkMode: this\.sinkMode/.test(page))
  ok('视频页从设置读 videoSink 并收敛', /normalizeSinkMode\(settings\.videoSink\)/.test(page))
  ok('控制栏有「换显示方式」的入口', /openSinkSheet/.test(page) && /sheet === 'sink'/.test(page))
  ok('换方式后会重起（只改设置不重起等于没生效）',
    /await videoNative\.stop\(\)[\s\S]{0,200}await this\.startPlay\(\)/.test(page))

  const settings = fs.readFileSync(path.join(__dirname, '..', 'ui', 'src', 'pages', 'settings', 'settings.vue'), 'utf8')
  ok('设置页支持四种原生模式与固件视频组件', /cycleVideoSink/.test(settings) && /% VIDEO_SINK_NAMES\.length/.test(settings) && /'固件视频组件'/.test(settings))
  ok('设置页不再有 cloudSurface 布尔', !/cloudSurface/.test(settings))
  ok('设置项落盘收成整数', /videoSink: Math\.round\(Number\(/.test(settings))

  const lib = fs.readFileSync(path.join(__dirname, '..', 'ui', 'src', 'services', 'library.js'), 'utf8')
  ok('默认值是 videoSink: 0', /videoSink: 0,/.test(lib) && !/cloudSurface: /.test(lib))

  /* 原生：三种 sink 的矩形属性名字与类型都不同，不能混着设 */
  const cpp = fs.readFileSync(path.join(__dirname, '..', 'jsapi', 'src', 'Video', 'VideoBridge.cpp'), 'utf8')
  ok('KMS 平面用 gst_util_set_object_arg 设 render-rectangle',
    /utilSetObjectArg\(sink, "render-rectangle"/.test(cpp))
  ok('窗口型 sink 才设 window-width/height', /objectSet\(sink, "window-width"/.test(cpp))
  ok('KMS 矩形经输出坐标转换后再交给 overlay', cpp.includes('VideoGeometry::outputRect') &&
    cpp.includes('a.overlaySetRect(sink, rect.x, rect.y, rect.w, rect.h)'))
  ok('sinkKind_ 在 teardown 里复位', /sinkKind_ = 0;/.test(cpp))
  ok('第 12 个参数在原生侧被读出来', /options\.sinkMode = argInt\(info, 11, 0\)/.test(
    fs.readFileSync(path.join(__dirname, '..', 'jsapi', 'src', 'Video', 'JSVideoBridge.cpp'), 'utf8')))
}

/* ================================================================== */

async function main() {
  testGestures()
  await testContract()
  await testFirstFrame()
  await testOwnContract()
  await testCapabilities()
  await testPushModel()
  await testDeadlockAndGeometry()
  await testSinkMode()

  console.log('')
  console.log('视频桥测试：' + pass + ' 条通过，' + fail + ' 条失败')
  process.exit(fail ? 1 : 0)
}

main().catch(function (err) {
  console.error(err)
  process.exit(1)
})

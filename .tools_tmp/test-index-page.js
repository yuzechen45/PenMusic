/**
 * 首页「单次加载数目」的单元测试。
 *
 * 要守住的是一条**容易写错、写错了用户会直接骂**的规则：
 *   首页默认只渲染 15 首，但**播放列表必须是全部歌曲** ——
 *   点第 3 首播的是整库里的第 3 首，上一首/下一首会走到第 16 首以后；
 *   如果偷懒把 `shownTracks` 传给播放器，播放列表就被截成 15 首了。
 *
 * 做法同 test-lyric-drag.js：把 index.vue 真实的 `<script>` 抠出来，
 * 平台依赖用桩替掉，计算属性按真实实现绑定，直接调用组件自己的方法与计算属性。
 *
 * 用法：node .tools_tmp/test-index-page.js     退出码 1 = 有用例不通过
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const FILE = path.join(__dirname, '..', 'ui', 'src', 'pages', 'index', 'index.vue')
const block = fs.readFileSync(FILE, 'utf8').match(/<script>([\s\S]*?)<\/script>/)
if (!block) throw new Error('读不到 <script>')

/*
 * 抠出真实脚本：去掉 import（平台依赖由桩提供），export default -> module.exports。
 * 注意 import **可能是多行的**（`import {\n  a, b\n} from '...'`），
 * 按行删会剩下半截语法 —— 第一版就栽在这，报了个假 SyntaxError。
 */
let js = block[1].replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
if (js.indexOf('export default') < 0) throw new Error('脚本里找不到 export default')
js = js.replace('export default', 'module.exports =')

/* ---------- 平台桩 ---------- */
const calls = { setPlaylist: null, navTo: null, attach: 0, scanKind: null, selected: null }

const sandbox = {
  module: { exports: {} },
  console: console,
  /* 图标内联：真实构建会换成 data URI，测试里只要是个字符串就够 */
  require: function () { return 'data:image/png;base64,TEST' },
  setTimeout: function () { return 0 },
  clearTimeout: function () {},
  $falcon: { navTo: function (name, params) { calls.navTo = { name: name, params: params } } },

  /* services/library.js 的桩（只桩纯函数，逻辑与真实实现一致） */
  sortTracks: function (list) { return list.slice() },
  filterTracks: function (list, keyword) {
    if (!keyword) return list
    return list.filter(function (t) { return (t.name || '').indexOf(keyword) >= 0 })
  },
  normalizePageSize: function (value) {
    const n = Number(value)
    if (!isFinite(n) || n < 0) return 15
    return Math.floor(n)
  },
  SORT_MODES: [],
  CANDIDATE_DIRS: [],
  sortModeLabel: function () { return '' },
  loadSettings: function () { return Promise.resolve({}) },
  saveSettings: function () { return Promise.resolve() },
  scanLibrary: function (opts) {
    calls.scanKind = (opts && opts.kind) || 'audio'
    /* 视频模式返回「视频文件」，音频模式返回空（本测试只关心 kind 与后续分支） */
    const tracks = calls.scanKind === 'video'
      ? [{ name: 'movie.mp4', path: '/userdisk/Music/movie.mp4', ext: 'mp4' }]
      : []
    return Promise.resolve({ ok: true, tracks: tracks, reason: 'ok' })
  },
  isVideoModeOn: function (s) {
    const st = s || {}
    return st.labs === true && st.videoMode === true
  },
  /* 「刚点开的视频」跨页面交接（真机上 navTo 参数取不到，靠这个模块状态） */
  setSelectedVideo: function (track) { calls.selected = track || null },
  getSelectedVideo: function () { return calls.selected || null },
  loadDurationCache: function () { return Promise.resolve() },
  loadTagCache: function () { return Promise.resolve() },

  /* services/player.js 的桩：记录「播放列表被设成了什么」 */
  player: {
    setPlaylist: function (list, index, auto) {
      calls.setPlaylist = { list: list, index: index, auto: auto }
    },
    attachLibrary: function () { calls.attach++ }
  },
  RATE_OPTIONS: [],
  PLAY_MODES: [],

  getPlatform: function () { return Promise.resolve({ hasFile: false }) },
  openKeyboard: function () { return Promise.resolve({ unsupported: true }) },

  /* 子组件：本测试不渲染，只要名字存在即可（components 里会引用到） */
  SongRow: {}, NowPlayingBar: {}, OptionSheet: {}, BuiltinKeyboard: {}, NavRail: {},
  BluetoothPrompt: {}
}
sandbox.global = sandbox
vm.runInNewContext(js, sandbox, { filename: 'index.vue<script>' })

const comp = sandbox.module.exports

/** 造 25 首假歌 */
function fakeTracks(n) {
  const out = []
  for (let i = 0; i < n; i++) {
    out.push({ name: 'song-' + String(i).padStart(2, '0'), path: '/userdisk/Music/song-' + i + '.mp3' })
  }
  return out
}

function page(opts) {
  const self = Object.assign({}, comp.data())
  const o = opts || {}
  self.tracks = fakeTracks(o.total === undefined ? 25 : o.total)
  self.pageSize = o.pageSize === undefined ? 15 : o.pageSize
  self.loadLimit = o.loadLimit === undefined ? self.pageSize : o.loadLimit
  self.videoMode = o.videoMode === true
  self.scanNote = 'ok'
  self.keyword = o.keyword || ''
  self.playerState = {}

  Object.keys(comp.computed).forEach(function (k) {
    Object.defineProperty(self, k, {
      configurable: true,
      get: function () { return comp.computed[k].call(self) }
    })
  })
  Object.keys(comp.methods).forEach(function (k) {
    self[k] = comp.methods[k].bind(self)
  })
  return self
}

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  OK   ' + label) }
  else { fail++; console.log('  XX   ' + label + (extra ? '   ' + extra : '')) }
}

/* ================= 用例 1：默认只渲染 15 首 ================= */
console.log('用例 1：25 首曲库、pageSize=15 → 只渲染 15 首')
{
  const p = page()
  ok('只渲染 15 首', p.shownTracks.length === 15, '实际 ' + p.shownTracks.length)
  ok('渲染的是前 15 首', p.shownTracks[0].path === '/userdisk/Music/song-0.mp3' &&
    p.shownTracks[14].path === '/userdisk/Music/song-14.mp3')
  ok('还有 10 首没渲染', p.restCount === 10, '实际 ' + p.restCount)
  ok('右上角计数写「15/25 首音频」', p.countText === '15/25 首音频', '实际 ' + p.countText)
}

/* ================= 用例 2：加载更多 ================= */
console.log('')
console.log('用例 2：点「加载更多」→ 再渲染 15 首（到这就全了）')
{
  const p = page()
  p.onLoadMore()
  ok('加载后 25 首全渲染', p.shownTracks.length === 25, '实际 ' + p.shownTracks.length)
  ok('没有剩余了', p.restCount === 0)
  ok('计数变回「25首音频」', p.countText === '25首音频', '实际 ' + p.countText)
}

/* ================= 用例 3：曲库比一页还多时，要能一直加载 ================= */
console.log('')
console.log('用例 3：50 首曲库 → 15 / 30 / 45 / 50')
{
  const p = page({ total: 50 })
  const steps = [p.shownTracks.length]
  p.onLoadMore(); steps.push(p.shownTracks.length)
  p.onLoadMore(); steps.push(p.shownTracks.length)
  p.onLoadMore(); steps.push(p.shownTracks.length)
  ok('依次是 15 / 30 / 45 / 50', steps.join(',') === '15,30,45,50', steps.join(','))
  ok('全部加载后 restCount = 0', p.restCount === 0)
}

/* ================= 用例 4：★ 播放列表必须是全部歌曲 ================= */
console.log('')
console.log('用例 4：★ 只渲染 15 首时点第 3 首 → 播放列表仍是全部 25 首')
{
  const p = page()
  calls.setPlaylist = null
  p.onSelectTrack(p.shownTracks[2])            /* 点第 3 首 */
  const got = calls.setPlaylist
  ok('确实调用了播放器', !!got)
  ok('播放列表长度 = 25（全部歌曲）', got && got.list.length === 25, '实际 ' + (got ? got.list.length : 'n/a'))
  ok('起播下标 = 2', got && got.index === 2, '实际 ' + (got ? got.index : 'n/a'))
  ok('自动播放标记为 true', got && got.auto === true)
}

/* ================= 用例 5：★ 播放列表里能拿到没渲染的那些歌 ================= */
console.log('')
console.log('用例 5：★ 播放列表包含第 16 首以后（没渲染的那 10 首）')
{
  const p = page()
  calls.setPlaylist = null
  p.onSelectTrack(p.shownTracks[0])
  const list = calls.setPlaylist.list
  const paths = list.map(function (t) { return t.path })
  ok('播放列表里有 song-24（最后一首）', paths.indexOf('/userdisk/Music/song-24.mp3') >= 0)
  ok('播放列表里有 song-15（第 16 首，没渲染）', paths.indexOf('/userdisk/Music/song-15.mp3') >= 0)
}

/* ================= 用例 6：0 = 全部 ================= */
console.log('')
console.log('用例 6：pageSize = 0（全部）→ 不截断、也不显示「加载更多」')
{
  const p = page({ pageSize: 0, loadLimit: 0 })
  ok('25 首一次全渲染', p.shownTracks.length === 25, '实际 ' + p.shownTracks.length)
  ok('restCount = 0（不会出现加载更多）', p.restCount === 0)
  ok('计数是「25首音频」', p.countText === '25首音频', '实际 ' + p.countText)
}

/* ================= 用例 7：搜索态计数不受影响 ================= */
console.log('')
console.log('用例 7：搜索时计数仍是搜索态写法')
{
  const p = page({ keyword: 'song-1' })
  /* 名字是零填充的 song-00..song-24，所以 "song-1" 只匹配 song-10..song-19 = 10 首
     （song-01 里是 "song-0"+"1"，不含子串 "song-1"） */
  ok('匹配 10 首（song-10..song-19）', p.visibleTracks.length === 10, '实际 ' + p.visibleTracks.length)
  ok('只渲染 10 首（不足一页）', p.shownTracks.length === 10, '实际 ' + p.shownTracks.length)
  ok('计数用「N / M 首音频」', p.countText === '10 / 25 首音频', '实际 ' + p.countText)
  calls.setPlaylist = null
  p.onSelectTrack(p.shownTracks[0])
  ok('搜索态下播放列表 = 匹配到的全部（10 首）', calls.setPlaylist.list.length === 10,
    '实际 ' + calls.setPlaylist.list.length)
}

/* ================= 用例 8：视频模式（实验室） ================= */
console.log('')
console.log('用例 8：视频模式开启 → 扫视频、计数论「个」、不进音频播放列表')
{
  const p = page({ videoMode: true })
  calls.setPlaylist = null
  calls.navTo = null
  calls.attach = 0
  calls.scanKind = null

  /*
   * rescan 是 async，但 `scanLibrary(...)` 在第一个 await 之前就被同步调用了，
   * 所以调用参数可以立刻断言 —— 不必（也不能，CJS 没有顶层 await）等它落地。
   */
  p.rescan(false)
  ok('扫描时带上了 kind=video', calls.scanKind === 'video', '实际 ' + calls.scanKind)

  calls.navTo = null
  calls.selected = null
  const video = { name: 'movie.mp4', path: '/userdisk/Music/movie.mp4', ext: 'mp4' }
  p.onSelectTrack(video)
  ok('点视频跳转到 video 页', calls.navTo && calls.navTo.name === 'video',
    calls.navTo ? calls.navTo.name : 'n/a')
  ok('把路径传给了视频页', calls.navTo && calls.navTo.params && calls.navTo.params.path === video.path)
  /*
   * 关键一步：真机上 navTo 的参数取不到（视频页因此只显示「没有视频路径」），
   * 所以条目还要存进模块状态 —— 同 JS 上下文，视频页一定读得到。
   */
  ok('★ 同时把条目存进了模块状态（视频页的主来源）',
    calls.selected && calls.selected.path === video.path,
    calls.selected ? calls.selected.path : 'null')
  ok('视频模式下**没有**碰音频播放列表', calls.setPlaylist === null)

  /* 计数用「个视频」 */
  p.tracks = [video, video]
  ok('计数写成「2个视频」', p.countText === '2个视频', '实际 ' + p.countText)
  ok('标题用「本地视频」分支', p.videoMode === true)
}

/* ================= 用例 9：视频模式关闭 ================= */
console.log('')
console.log('用例 9：视频模式关闭 → 扫音频、走音频播放列表')
{
  const p = page({ videoMode: false })
  calls.setPlaylist = null
  calls.navTo = null
  calls.scanKind = null
  p.rescan(false)
  ok('扫描时带的是 kind=audio', calls.scanKind === 'audio', '实际 ' + calls.scanKind)

  p.tracks = fakeTracks(3)
  calls.setPlaylist = null
  p.onSelectTrack(p.tracks[1])
  ok('点歌走音频播放列表', !!calls.setPlaylist && calls.setPlaylist.list.length === 3)
  ok('没有跳到视频页', calls.navTo === null)
}

/* ================= 用例 10：只有「实验室 + 视频模式」都开才算数 ================= */
console.log('')
console.log('用例 10：isVideoModeOn 必须两个开关都为真')
{
  /* 直接载入真实 library.js，测它导出的 isVideoModeOn / isVideoFile 语义 */
  const vmLib = require('vm')
  const fsLib = require('fs')
  const libPath = path.join(__dirname, '..', 'ui', 'src', 'services', 'library.js')
  let libJs = fsLib.readFileSync(libPath, 'utf8')
    .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    /*
     * 去掉 export 关键字：不能按行首匹配 —— library.js 里有一处是
     * 「JSDoc 注释的结束标记」紧跟着 export（同一行），行首规则漏掉它，
     * vm 直接报 Unexpected token 'export'。
     * 所以按「export + 声明关键字」的组合来匹配。
     */
    .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
  libJs += '\nmodule.exports = { isVideoModeOn: isVideoModeOn, VIDEO_EXTS: VIDEO_EXTS, isVideoFile: isVideoFile }\n'
  const libSandbox = {
    module: { exports: {} },
    console: console,
    $falcon: {},
    setTimeout: setTimeout,
    clearTimeout: clearTimeout
  }
  libSandbox.global = libSandbox
  vmLib.runInNewContext(libJs, libSandbox, { filename: 'library.js' })
  const lib = libSandbox.module.exports

  ok('实验室关 + 视频模式开 → 不生效（存储里的脏值兜住了）',
    lib.isVideoModeOn({ labs: false, videoMode: true }) === false)
  ok('实验室开 + 视频模式开 → 生效',
    lib.isVideoModeOn({ labs: true, videoMode: true }) === true)
  ok('两个都关 → 不生效', lib.isVideoModeOn({ labs: false, videoMode: false }) === false)
  ok('只有 labs 是字符串 true 也不算（严格 ===）',
    lib.isVideoModeOn({ labs: 'true', videoMode: true }) === false)

  ok('isVideoFile 认 mp4', lib.isVideoFile('a.mp4') === true)
  ok('isVideoFile 认大写 MKV', lib.isVideoFile('A.MKV') === true)
  ok('isVideoFile 不认 mp3', lib.isVideoFile('a.mp3') === false)
  ok('isVideoFile 不认安装包 .amr', lib.isVideoFile('app.amr') === false)
  ok('VIDEO_EXTS 里没有音频扩展名',
    lib.VIDEO_EXTS.indexOf('mp3') < 0 && lib.VIDEO_EXTS.indexOf('flac') < 0)
}

console.log('')
console.log(fail === 0
  ? '[test-index-page] 全部通过（' + pass + ' 项）'
  : '[test-index-page] ' + fail + ' 项不通过（通过 ' + pass + '）')
process.exit(fail === 0 ? 0 : 1)
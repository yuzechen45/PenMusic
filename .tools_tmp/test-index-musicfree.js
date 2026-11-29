/**
 * 首页 MusicFree 模式的单元测试：**音源筛选按钮组** 与 **批量下载（选择模式）**。
 *
 * 要守住的规则（写错了用户直接骂）：
 *   1. 侧边「下载」按钮**只属于在线音源模式** —— 本地曲库的歌本来就在设备上，
 *      多一个下载按钮只会让人以为「点一下能把本地歌导出」；
 *   2. 音源按钮组第一个永远是「全部」，`value` 空串代表并发所有音源；
 *   3. 点行在选择模式下是**勾选**，不是播放（否则选歌时就被拽去播放页）；
 *   4. 点一次下载按钮 → 进选择模式；点第二次 → 下载勾上的那些，然后
 *      **退出选择模式并清空勾选**（不清的话，用户顺手再点一次会把整批又下一遍）；
 *   5. 一次都没勾就再点一次 = 直接退出，不报错也不下载。
 *
 * 做法同 test-index-page.js：把 index.vue 真实的 `<script>` 抠出来，
 * 平台依赖（含 `services/musicfree.js` 那一整个动态 import）用桩替掉，
 * 计算属性按真实实现绑定，直接调用组件自己的方法与计算属性。
 *
 * 用法：node .tools_tmp/test-index-musicfree.js     退出码 1 = 有用例不通过
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const FILE = path.join(__dirname, '..', 'ui', 'src', 'pages', 'index', 'index.vue')
const block = fs.readFileSync(FILE, 'utf8').match(/<script>([\s\S]*?)<\/script>/)
if (!block) throw new Error('读不到 <script>')

/* import 可能是多行的，正则必须跨行（按行删会剩下半截语法） */
let js = block[1].replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
if (js.indexOf('export default') < 0) throw new Error('脚本里找不到 export default')
js = js.replace('export default', 'module.exports =')

/* ---------- 平台桩 ---------- */
const calls = {
  toasts: [], searches: [], picked: [], played: null, openedPlayer: 0,
  downloads: [], qualitySet: [], downloadRowsCalls: []
}

/** 造一条「插件条目」（字段与 services/musicfree.js 的 toRow 一致） */
function row(platform, id, title) {
  return {
    key: platform + '::' + id,
    platform: platform,
    id: id,
    title: title || (platform + ' song ' + id),
    artist: '歌手',
    album: '',
    cover: '',
    coverUrl: '',
    ext: 'online',
    duration: 200,
    item: { id: id }
  }
}

/* services/musicfree.js 的桩：每一次调用都记下来，供断言检查 */
const fakeMf = {
  init: function () { return Promise.resolve({ ok: true }) },
  getQuality: function () { return 'standard' },
  setQuality: function (q) { calls.qualitySet.push(q) },
  plugins: function () { return Promise.resolve([{ platform: 'qq', enabled: true }]) },
  sources: function () {
    return Promise.resolve([
      { platform: 'qq', name: 'QQ音乐', icon: '' },
      { platform: 'netease', name: '', icon: '' }
    ])
  },
  search: function (keyword, page, options) {
    calls.searches.push({ keyword: keyword, page: page, options: options })
    const platform = (options && options.platform) || ''
    return Promise.resolve({
      rows: [row(platform || 'qq', '1', '第一首'), row(platform || 'qq', '2', '第二首')],
      errors: [],
      platform: platform
    })
  },
  playRows: function (rows, index) {
    calls.played = { rows: rows, index: index }
    return Promise.resolve(true)
  },
  downloadRows: function (list, options) {
    calls.downloadRowsCalls.push({ list: list, options: options })
    calls.downloads.push(list.map(function (r) { return r.key }))
    /* 模拟回调：让页面把进度写进提示条 */
    if (options && options.onStart) options.onStart(0, list.length, list[0])
    if (options && options.onNote) options.onNote('正在取地址…')
    if (options && options.onProgress) options.onProgress(500, 1000)
    return Promise.resolve({
      ok: true, total: list.length, saved: list.length, existed: 0,
      duplicated: 0, failed: 0, files: [], errors: [],
      note: '共 ' + list.length + ' 首：新下载 ' + list.length + ' 首'
    })
  },
  downloadView: function () { return Promise.resolve({ ok: true }) },
  loadDir: function () { return Promise.resolve('/userdisk/musicfree') },
  sheets: function () { return Promise.resolve([]) }
}

const sandbox = {
  module: { exports: {} },
  console: console,
  require: function () { return 'data:image/png;base64,TEST' },
  setTimeout: function () { return 0 },
  clearTimeout: function () {},
  /* mfBeginBusy 会开秒表（真实实现用 setInterval），桩必须提供，否则整个 mf 流程抛错 */
  setInterval: function () { return 0 },
  clearInterval: function () {},
  process: { env: {} },
  $falcon: { navTo: function () {} },

  /* services/library.js 的桩 */
  sortTracks: function (list) { return list.slice() },
  filterTracks: function (list) { return list },
  normalizePageSize: function () { return 15 },
  SORT_MODES: [],
  CANDIDATE_DIRS: [],
  sortModeLabel: function () { return '' },
  loadSettings: function () { return Promise.resolve({ labs: true, musicfree: true }) },
  saveSettings: function () { return Promise.resolve() },
  scanLibrary: function () { return Promise.resolve({ ok: true, tracks: [], reason: 'ok' }) },
  isVideoModeOn: function () { return false },
  /* 本测试专门跑在线音源模式，所以这里恒为真 */
  isMusicfreeOn: function () { return true },
  setSelectedVideo: function () {},
  getSelectedVideo: function () { return null },
  loadDurationCache: function () { return Promise.resolve() },
  loadTagCache: function () { return Promise.resolve() },

  player: {
    setPlaylist: function () {},
    attachLibrary: function () {},
    getState: function () { return {} },
    on: function () { return function () {} },
    toggle: function () { return Promise.resolve(true) },
    next: function () { return Promise.resolve(true) }
  },
  RATE_OPTIONS: [],
  PLAY_MODES: [],
  getPlatform: function () { return Promise.resolve({ hasFile: false }) },
  openKeyboard: function () { return Promise.resolve({ unsupported: true }) },

  SongRow: {}, NowPlayingBar: {}, OptionSheet: {}, BuiltinKeyboard: {}, NavRail: {},
  BluetoothPrompt: {}
}
sandbox.global = sandbox
/*
 * index.vue 里 `mfModule()` 是 `await import('../../services/musicfree.js')`。
 * 这里**不**去满足动态 import：`import()` 是语法而不是变量，往 sandbox 里塞
 * `import: fn` 没有用；而 vm 的动态 import 回调又要求 `--experimental-vm-modules`
 * （报 ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG），给测试加启动参数不值得。
 * 于是 page() 里直接把 `mfModule` 换成一个返回桩模块的函数 —— 它本来就是
 * 「服务层的接线点」，替掉它不影响本文件要验的页面逻辑。
 */
vm.runInNewContext(js, sandbox, { filename: 'index.vue<script>' })

const comp = sandbox.module.exports

/** 造一个「已进在线音源模式」的页面实例 */
function page(opts) {
  const o = opts || {}
  const self = Object.assign({}, comp.data())
  self.mfOn = true
  self.mfPlugins = [{ platform: 'qq' }]
  self.mfSources = o.sources === undefined
    ? [{ platform: 'qq', name: 'QQ音乐' }, { platform: 'netease', name: '' }]
    : o.sources
  if (o.results) {
    self.mfResults = o.results
    self.mfSearched = true
  }
  Object.keys(comp.computed).forEach(function (k) {
    Object.defineProperty(self, k, {
      configurable: true,
      get: function () { return comp.computed[k].call(self) }
    })
  })
  Object.keys(comp.methods).forEach(function (k) {
    self[k] = comp.methods[k].bind(self)
  })
  /* showToast 是装配进 methods 的真实实现（写 this.toast），把它记下来更直观 */
  self.showToast = function (message) { calls.toasts.push(message) }
  /* 服务层接线点：替掉动态 import，直接给桩模块（见 runInNewContext 处的说明） */
  self.mfMod = fakeMf
  self.mfModule = function () { return Promise.resolve(fakeMf) }
  return self
}

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  OK   ' + label) }
  else { fail++; console.log('  XX   ' + label + (extra ? '   ' + extra : '')) }
}
function reset() {
  calls.toasts = []
  calls.searches = []
  calls.downloads = []
  calls.downloadRowsCalls = []
  calls.played = null
  calls.qualitySet = []
}

/* ================================================================== */
console.log('用例 1：下载按钮只属于在线音源模式')
/* ================================================================== */
{
  const on = page()
  const keys = on.navItems.map(function (it) { return it.key })
  ok('MusicFree 模式下有下载按钮', keys.indexOf('download') >= 0, keys.join('/'))
  const item = on.navItems.filter(function (it) { return it.key === 'download' })[0]
  ok('下载按钮不在选择模式时不点亮', item.on === false)
  on.mfSelect = true
  ok('选择模式下下载按钮点亮', on.navItems.filter(function (it) { return it.key === 'download' })[0].on === true)

  const off = page()
  off.mfOn = false
  ok('本地模式下没有下载按钮',
    off.navItems.map(function (it) { return it.key }).indexOf('download') < 0)
  ok('本地模式仍有原生那 4 个按钮', ['search', 'sort', 'rescan', 'dir'].every(function (k) {
    return off.navItems.map(function (it) { return it.key }).indexOf(k) >= 0
  }))
}

/* ================================================================== */
console.log('用例 2：音源按钮组（第一个「全部」）')
/* ================================================================== */
{
  const p = page()
  const btns = p.mfSourceButtons
  ok('第一个是「全部」', btns[0].value === '' && btns[0].label === '全部')
  ok('按钮数 = 1 + 音源数', btns.length === 3, '实际 ' + btns.length)
  ok('第二个用插件声明的显示名', btns[1].value === 'qq' && btns[1].label === 'QQ音乐')
  ok('没有显示名时退回 platform', btns[2].value === 'netease' && btns[2].label === 'netease')

  const none = page({ sources: [] })
  ok('一个音源都没有时只剩「全部」', none.mfSourceButtons.length === 1)

  ok('「全部」按钮高亮、其它不亮',
    p.mfSourceStyle('').backgroundColor === '#4fe0c4' &&
    p.mfSourceStyle('qq').backgroundColor === '#232428')
  ok('选中与未选中音源按钮都用白字',
    p.mfSourceStyle('').color === '#ffffff' &&
    p.mfSourceStyle('qq').color === '#ffffff')
  ok('原生 text 明确指定白色，不依赖父元素颜色继承',
    /\.mf-srcbtn-text\s*\{[^}]*color:\s*#ffffff\s*;/.test(fs.readFileSync(FILE, 'utf8')))
}

/* ================================================================== */
console.log('用例 3：点音源按钮 → 只搜那个音源')
/* ================================================================== */
async function case3() {
  reset()
  const p = page()
  await p.mfPickSource('qq')
  ok('没搜过时不发请求，只提示', calls.searches.length === 0 && calls.toasts[0] === '音源：QQ音乐',
    JSON.stringify(calls.toasts))
  ok('mfSource 记下来了', p.mfSource === 'qq')

  reset()
  const q = page({ results: [row('qq', '1')] })
  q.mfKeyword = '周杰伦'
  q.mfSource = ''
  q.mfPicked = { 'qq::1': row('qq', '1') }
  await q.mfPickSource('qq')
  ok('换音源后立刻重搜第 1 页', calls.searches.length === 1 && calls.searches[0].page === 1)
  ok('搜索带上了 platform', calls.searches[0].options.platform === 'qq')
  ok('换音源会清掉之前勾的歌', q.mfPickedCount === 0)
  ok('结果被替换成该音源的第 1 页', q.mfResults.length === 2)

  reset()
  const r = page({ results: [row('qq', '1')] })
  r.mfKeyword = 'x'
  r.mfSource = 'qq'
  await r.mfPickSource('qq')
  ok('重复点同一个音源不重搜', calls.searches.length === 0)

  reset()
  const s = page({ results: [row('qq', '1')] })
  s.mfKeyword = 'x'
  s.mfSource = 'qq'
  await s.mfPickSource('')
  ok('点回「全部」时 platform 是空串', calls.searches[0].options.platform === '')
}

/* ================================================================== */
console.log('用例 4：选择模式下点行是勾选，不是播放')
/* ================================================================== */
async function case4() {
  reset()
  const r1 = row('qq', '1', '第一首')
  const r2 = row('qq', '2', '第二首')
  const p = page({ results: [r1, r2] })

  await p.mfRowTap(r1, 0)
  ok('非选择模式下点行 = 播放', calls.played !== null && calls.played.index === 0)
  ok('播放时把整份结果交给播放器', calls.played.rows.length === 2)

  reset()
  p.mfSelect = true
  await p.mfRowTap(r1, 0)
  ok('选择模式下点行不播放', calls.played === null)
  ok('选择模式下点行 = 勾上', p.mfPickedCount === 1 && !!p.mfPicked['qq::1'])
  await p.mfRowTap(r1, 0)
  ok('再点一次 = 取消勾选', p.mfPickedCount === 0)

  await p.mfRowTap(r1, 0)
  await p.mfRowTap(r2, 1)
  ok('勾选顺序 = 点击顺序', p.mfPickedList.map(function (r) { return r.key }).join(',') === 'qq::1,qq::2')
  ok('提示条报已选几首', p.mfSelectText === '已选 2 首 —— 再点一次下载按钮开始下载', p.mfSelectText)

  p.mfTogglePick({ key: '' })
  ok('没有 key 的条目不会被勾上', p.mfPickedCount === 2)
}

/* ================================================================== */
console.log('用例 5：下载按钮的两段式（点一次选歌、再点一次下载）')
/* ================================================================== */
async function case5() {
  /* 没有搜索结果时不该进选择模式 */
  reset()
  const empty = page()
  await empty.mfDownloadAction()
  ok('还没搜过 → 提示先搜索', empty.mfSelect === false &&
    calls.toasts[0] === '先搜索出一些歌，再挑要下载的', JSON.stringify(calls.toasts))

  /* 第一次点：进选择模式，什么都不下 */
  reset()
  const p = page({ results: [row('qq', '1'), row('qq', '2')] })
  await p.mfDownloadAction()
  ok('第一次点进选择模式', p.mfSelect === true)
  ok('第一次点不下载', calls.downloads.length === 0)
  ok('提示教怎么勾', calls.toasts[0] === '已进入选择模式：点歌曲勾选', JSON.stringify(calls.toasts))

  /* 一次没勾就再点：退出，不下载 */
  reset()
  await p.mfDownloadAction()
  ok('没勾就再点 = 退出选择模式', p.mfSelect === false)
  ok('没勾就再点 = 不下载', calls.downloads.length === 0)
  ok('给出退出提示', calls.toasts[0] === '没有选中的歌，已退出选择模式')

  /* 勾两首再点：下载这两首，然后退出并清空 */
  reset()
  await p.mfDownloadAction()
  await p.mfRowTap(p.mfResults[0], 0)
  await p.mfRowTap(p.mfResults[1], 1)
  p.mfDlNote = ''
  await p.mfDownloadAction()
  ok('只下了勾上的那两首', calls.downloads.length === 1 && calls.downloads[0].length === 2,
    JSON.stringify(calls.downloads))
  ok('下载前把当前音质同步给服务', calls.qualitySet.length === 1)
  ok('下完退出选择模式', p.mfSelect === false)
  ok('下完清空勾选', p.mfPickedCount === 0)
  ok('下完清掉进度提示', p.mfDlNote === '')
  ok('汇总文案来自服务', calls.toasts.join('|').indexOf('共 2 首') >= 0, JSON.stringify(calls.toasts))

  /* busy 时不重复触发 */
  reset()
  const b = page({ results: [row('qq', '1')] })
  b.mfBusy = true
  await b.mfDownloadAction()
  ok('忙的时候不重复触发', calls.downloads.length === 0 && calls.toasts[0] === '正在忙，稍等一下')
}

/* ================================================================== */
console.log('用例 6：搜索页码与进度提示')
/* ================================================================== */
async function case6() {
  reset()
  const r1 = row('qq', '1')
  const p = page({ results: [r1] })
  p.mfKeyword = '周杰伦'
  p.mfSource = 'qq'
  p.mfPicked = { 'qq::1': r1 }
  await p.mfDoSearch(2)
  ok('第 2 页是追加而不是替换', calls.searches[0].page === 2 && p.mfResults.length === 3,
    '实际 ' + p.mfResults.length)
  ok('第 2 页不清空勾选（结果还在，勾选仍对应得上）', p.mfPickedCount === 1)
  /* 搜索走完 mfNote 已被结果/进度文案覆盖，所以「带上音源名」要在调用那一刻看 */
  const seenNote = []
  const origSearch = fakeMf.search
  fakeMf.search = function (kw, pg, opt) { seenNote.push(p.mfNote); return origSearch(kw, pg, opt) }
  await p.mfDoSearch(1)
  fakeMf.search = origSearch
  ok('搜索提示带上音源名', seenNote[0].indexOf('音源：qq') >= 0, seenNote[0])

  reset()
  const q = page({ results: [r1] })
  q.mfKeyword = '周杰伦'
  q.mfPicked = { 'qq::1': r1 }
  await q.mfDoSearch(1)
  ok('第 1 页换了一批结果 → 清掉旧勾选', q.mfPickedCount === 0)

  reset()
  const n = page()
  n.mfKeyword = 'x'
  n.mfPlugins = []
  await n.mfDoSearch(1)
  ok('一个插件都没装时不发请求、直接提示',
    calls.searches.length === 0 && calls.toasts[0] === '先导入一个音源插件',
    JSON.stringify(calls.toasts))
}

/* ================================================================== */
console.log('用例 7：音源列表的读取与失效回退')
/* ================================================================== */
async function case7() {
  reset()
  const p = page({ sources: [] })
  await p.mfLoadSources()
  ok('读到了两个音源', p.mfSources.length === 2)
  ok('名称取自服务层', p.mfSourceButtons[1].label === 'QQ音乐')

  /* 当前选中的音源从列表里消失了（插件被停用/删掉）→ 必须退回「全部」，
     否则按钮组一个都不亮，用户会以为筛选坏了 */
  const origSources = fakeMf.sources
  fakeMf.sources = function () { return Promise.resolve([{ platform: 'kugou', name: '酷狗' }]) }
  const q = page({ sources: [{ platform: 'kugou', name: '酷狗' }] })
  q.mfSource = 'qq'
  q.mfSources = []
  await q.mfLoadSources()
  fakeMf.sources = origSources
  ok('当前音源没了 → 退回「全部」', q.mfSource === '')
  ok('按钮组跟着换', q.mfSourceButtons.length === 2 &&
    q.mfSourceButtons[1].value === 'kugou', JSON.stringify(q.mfSourceButtons))

  /* 新列表里还有当前音源时不该动它 */
  const keep = page({ sources: [{ platform: 'qq', name: 'QQ音乐' }] })
  keep.mfSource = 'qq'
  await keep.mfLoadSources()
  ok('当前音源还在 → 保持不动', keep.mfSource === 'qq')
}

/* ================================================================== */
;(async function main() {
  await case3()
  await case4()
  await case5()
  await case6()
  await case7()
  console.log('')
  console.log('全部通过（' + pass + ' 项）' + (fail ? '，失败 ' + fail + ' 项' : ''))
  process.exit(fail === 0 ? 0 : 1)
})().catch(function (err) {
  console.error('测试自身抛错：', err)
  process.exit(1)
})

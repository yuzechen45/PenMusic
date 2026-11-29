/**
 * MusicFree 模式测试：设置门控 / 行映射 / 在线取址阶梯 / 交给现有播放器。
 *
 * 为什么这些必须测：
 *   1. **模式门控**决定「首页是本地曲库还是在线音源」，判错就是主模式被顶掉；
 *   2. **在线音频两条路**（直链 → 失败改下载）是本功能唯一的「真机上不一定灵」的地方，
 *      必须能证明：直链成功时确实没下载、直链失败时确实退了回去；
 *   3. **播放交接**用的是现有播放器，交接错了会表现为「一次播完跳两首」
 *      或者「列表里第二首开始全放不出来」。
 *
 * 用法：node .tools_tmp/test-musicfree.js      退出码 1 = 有用例不通过
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++ }
  else { fail++; console.log('  XX   ' + label + (extra ? '   ' + extra : '')) }
}
function section(title) { console.log(''); console.log(title) }

/* 音频下载与封面下载走同一个 downloadFile，只能靠超时区分：
 * 缓存音频 120 秒、显式下载 300 秒、封面 30 秒。计数断言一律只数音频那几路。 */
function audioDownloads(env) {
  return env.calls.downloads.filter(function (d) { return Number(d.timeout) !== 30 })
}
function coverDownloads(env) {
  return env.calls.downloads.filter(function (d) { return Number(d.timeout) === 30 })
}
function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms || 0)) }

/** 与 test-core.js 同一套加载器：剥掉 import/export，注入 stub，接回导出 */
function loadModule(relPath, stubs) {
  const file = path.join(__dirname, '..', 'ui', 'src', relPath)
  const raw = fs.readFileSync(file, 'utf8')

  const defaultMatch = raw.match(/^export default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/m)
  const defaultName = defaultMatch ? defaultMatch[1] : ''

  let js = raw
    .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
    .replace(/^export default\s*\{/m, 'var __defaultObject = {')
    .replace(/^export default[^\n]*$/gm, '')
    .replace(/\bexport\s*\{[^}]*\}\s*;?/g, '')

  const names = []
  const seen = Object.create(null)
  function collect(re) {
    let m
    while ((m = re.exec(js)) !== null) {
      if (!seen[m[1]]) { seen[m[1]] = true; names.push(m[1]) }
    }
  }
  collect(/^(?:async\s+)?function\s+(\w+)/gm)
  collect(/^(?:const|let|var)\s+(\w+)\s*=/gm)
  collect(/^class\s+(\w+)/gm)

  const exportLines = names.map(function (n) { return JSON.stringify(n) + ': ' + n }).join(', ')
  /* 具名 default（如 `export default axios`）先存进 __d0，供下面的导出段使用 */
  if (defaultName) js += '\nvar __d0 = (typeof ' + defaultName + ' !== "undefined") ? ' + defaultName + ' : null;\n'
  js += '\n;(function(){' +
    'var __e = {' + exportLines + '};' +
    'var __x = __e;' +
    'if (typeof __defaultObject !== "undefined") {' +
    '  for (var k0 in __defaultObject) { if (!(k0 in __e)) __e[k0] = __defaultObject[k0]; }' +
    '  __e.default = __defaultObject; __x = __e;' +
    '}' +
    'if (typeof __d0 !== "undefined" && __d0 !== null) {' +
    '  if (typeof __d0 === "function") {' +
    '    for (var k2 in __e) { if (!(k2 in __d0)) __d0[k2] = __e[k2]; }' +
    '    if (!("default" in __d0)) __d0.default = __d0;' +
    '    __x = __d0;' +
    '  } else if (typeof __d0 === "object") {' +
    '    for (var k1 in __d0) { if (!(k1 in __e)) __e[k1] = __d0[k1]; }' +
    '    __e.default = __d0; __x = __e;' +
    '  }' +
    '}' +
    'module.exports = __x;})();\n'

  const sandbox = Object.assign({
    module: { exports: {} },
    console: console,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    setInterval: setInterval,
    clearInterval: clearInterval,
    Date: Date,
    Promise: Promise,
    Object: Object,
    Array: Array,
    String: String,
    Number: Number,
    Boolean: Boolean,
    JSON: JSON,
    Math: Math,
    RegExp: RegExp,
    Error: Error,
    isFinite: isFinite,
    isNaN: isNaN,
    encodeURIComponent: encodeURIComponent,
    decodeURIComponent: decodeURIComponent
  }, stubs || {})
  sandbox.global = sandbox
  vm.runInNewContext(js, sandbox, { filename: relPath })
  return sandbox.module.exports
}

/* ================================================================== */
async function main() {
/* ================================================================== */
section('一、设置门控（library.js 的 isMusicfreeOn）')
/* ================================================================== */

const hashMod = loadModule('vendor/hash.js', {})
/* 逐字解析器是 services/lyrics.js 的真实依赖，空 stub 会让它整体报错 */
const wordLyricsMod = loadModule('services/wordLyrics.js', {})
const lyricsMod = loadModule('services/lyrics.js', { parseWordLyric: wordLyricsMod.parseWordLyric })
const lrcMod = loadModule('core/lrcParser.js', {
  parseLrcBase: lyricsMod.parseLrc,
  findLyricIndexBase: lyricsMod.findLyricIndex,
  stripLrcTagsBase: lyricsMod.stripLrcTags
})

const libraryMod = loadModule('services/library.js', {
  getPlatform: async function () { return { fs: null } },
  toLocalUrl: function (p) { return p },
  store: {
    getJson: async function () { return null },
    setJson: async function () { return true },
    getValue: async function () { return '' },
    setValue: async function () { return true }
  }
})

ok('默认设置里 MusicFree 是关的',
  libraryMod.DEFAULT_SETTINGS && libraryMod.DEFAULT_SETTINGS.musicfree === false,
  JSON.stringify(libraryMod.DEFAULT_SETTINGS && libraryMod.DEFAULT_SETTINGS.musicfree))
ok('实验室关着时 MusicFree 照样生效（v1.6.3 起不再受实验室控制）',
  libraryMod.isMusicfreeOn({ labs: false, musicfree: true }) === true)
ok('MusicFree 关着时不生效',
  libraryMod.isMusicfreeOn({ labs: true, musicfree: false }) === false)
ok('实验室开着、MusicFree 关着时不生效',
  libraryMod.isMusicfreeOn({ labs: true, musicfree: true }) === true &&
  libraryMod.isMusicfreeOn({ labs: true, musicfree: false }) === false)
ok('只开实验室不会把 MusicFree 带起来',
  libraryMod.isMusicfreeOn({ labs: true }) === false)
ok('判断是严格布尔：undefined / 0 / 字符串都不算开',
  libraryMod.isMusicfreeOn({ musicfree: undefined }) === false &&
  libraryMod.isMusicfreeOn({ musicfree: 0 }) === false &&
  libraryMod.isMusicfreeOn({ musicfree: 'true' }) === false &&
  libraryMod.isMusicfreeOn({ musicfree: true }) === true)
ok('传空对象不炸（拿默认设置判断）',
  typeof libraryMod.isMusicfreeOn({}) === 'boolean')
ok('视频模式与 MusicFree 是两个独立判断（视频仍要实验室）',
  libraryMod.isVideoModeOn({ labs: true, videoMode: true, musicfree: false }) === true &&
  libraryMod.isVideoModeOn({ labs: false, videoMode: true, musicfree: false }) === false &&
  libraryMod.isMusicfreeOn({ labs: true, videoMode: true, musicfree: false }) === false)

/* ================================================================== */
section('二、行 / 播放器条目的映射（toRow / toView）')
/* ================================================================== */

/** 造一套被测环境：假播放器、假文件系统、可断言的下载与插件 */
function createEnv(options) {
  const opts = options || {}
  const calls = {
    setPlaylist: [], playAt: [], stop: 0, downloads: [], writes: [], pluginSources: [], pluginLyrics: [], assets: [],
    searchPlatform: [], putSheet: [], updateSheet: [], removeSheet: [], importSheet: [],
  importSheetPlatform: [], fetchSheetInfo: []
  }

  const fakeFs = {
    files: Object.create(null),
    async exists(p) { return fakeFs.files[p] !== undefined },
    async readText(p) { return fakeFs.files[p] === undefined ? null : fakeFs.files[p] },
    async writeText(p, text) {
      calls.writes.push({ path: p, text: text })
      if (opts.writeThrow) throw new Error('只读缓存')
      if (opts.writeFail) return false
      fakeFs.files[p] = String(text)
      return true
    },
    async list() { return [] },
    async removeFile(p) { delete fakeFs.files[p]; return true },
    async mkdirs() { return true }
  }

  const playerCalls = { listeners: [] }
  const playerStub = {
    setPlaylist: async function (tracks, index, autoPlay) {
      calls.setPlaylist.push({ tracks: tracks, index: index, autoPlay: autoPlay })
      /* opts.playFail 指定「前几次直链播放失败」，用来验证退回去下载那条路 */
      const attempt = calls.setPlaylist.length
      if (opts.playFail && opts.playFail.indexOf(attempt) >= 0) return false
      return true
    },
    playAt: async function (index) { calls.playAt.push(index); return true },
    stop: async function () { calls.stop++; return true },
    getState: function () { return opts.playerState || { track: null, index: -1 } },
    on: function (name, fn) { playerCalls.listeners.push({ name: name, fn: fn }); return function () {} },
    off: function () {},
    updateTrackAssets: function (track) { calls.assets.push(track); return true },
    toggle: async function () { return true },
    next: async function () { return true },
    previous: async function () { return true },
    seek: async function () { return true },
    setRate: async function () { return true }
  }

  const plugin = {
    platform: opts.platform || 'test-src',
    hasMethod: function (name) { return name !== 'getLyric' || opts.hasLyric === true },
    getMediaSource: async function (item, quality) {
      calls.pluginSources.push({ id: item.id, quality: quality })
      if (opts.sourceError) throw new Error(opts.sourceError)
      return {
        url: 'http://cdn.example.com/' + item.id + '.mp3?q=' + quality,
        headers: opts.headers || null,
        userAgent: opts.headers ? 'UA/1.0' : ''
      }
    },
    getLyric: async function (item) {
      calls.pluginLyrics.push(item.id)
      if (opts.lyricsPromise) return opts.lyricsPromise
      return opts.lyricResult || { rawLrc: '[00:01.00]第一行\n[00:02.00]第二行', translation: '' }
    }
  }

  const mod = loadModule('services/musicfree.js', {
    player: playerStub,
    getPlatform: async function () { return { fs: fakeFs } },
    toLocalUrl: function (p) { return p ? 'file://' + p : '' },
    downloadFile: async function (request) {
      calls.downloads.push(request)
      /* 假下载器也要按真实实现那样报进度（界面靠它显示百分比） */
      if (typeof request.onProgress === 'function') {
        request.onProgress(512, 1024)
        request.onProgress(1024, 1024)
      }
      /* 封面单独失败：验证「封面挂了不影响歌曲」 */
      if (opts.coverFail && String(request.url).indexOf('/img/') >= 0) {
        return { ok: false, status: 404, path: request.path, size: 0, error: 'HTTP 404' }
      }
      if (opts.downloadFail) {
        return { ok: false, status: 403, path: request.path, size: 0, error: 'HTTP 403' }
      }
      if (opts.downloadEmpty) {
        /* 原生侧「下载到空文件」会报错；这里连文件都不写，验证我们会不会删残留 */
        return { ok: false, status: 200, path: request.path, size: 0, error: '下载到空文件' }
      }
      fakeFs.files[request.path] = 'BINARY'
      return { ok: true, status: 200, path: request.path, size: 1024 }
    },
    sha256: hashMod.sha256,
    setupPlugins: async function () { return { count: 1, plugins: [] } },
    refreshPlugins: async function () { return { count: 1, plugins: [] } },
    installPluginFromUrl: async function () { return { ok: true, platform: 'x' } },
    installPluginFromCode: async function () { return { ok: true, platform: 'x' } },
    uninstallPlugin: async function () { return { ok: true } },
    setPluginEnabled: async function () { return { ok: true } },
    getSortedSearchablePlugins: function () { return opts.noPlugin ? [] : [plugin] },
    getByMedia: function () { return opts.noPlugin ? null : plugin },
    getManagerInfo: function () {
      return { dir: '/data/store/plugins', count: 1, plugins: [{ platform: 'test-src', enabled: true }] }
    },
    resolveStoreDir: async function () { return '/data/store' },
    searchAll: async function (keyword, page) {
      return {
        sources: [{
          platform: 'test-src',
          isEnd: false,
          data: [
            {
              id: 'a1', title: '歌一', artist: '歌手一', album: '专辑',
              artwork: opts.noArtwork ? '' : (opts.coverUrl || 'http://img/a1.jpg'),
              duration: 215000
            },
            { id: 'a2', title: '歌二', artist: '歌手二', duration: 180 }
          ],
          error: ''
        }],
        errors: []
      }
    },
    /* 单音源搜索：默认与 searchAll 同形，测试可以临时换掉 */
    searchPlatform: async function (platform, keyword, page) {
      calls.searchPlatform.push({ platform: platform, keyword: keyword, page: page })
      if (opts.searchPlatformError) throw new Error(opts.searchPlatformError)
      return {
        sources: [{
          platform: platform,
          isEnd: false,
          data: [{ id: 'q1', title: '单音源歌', artist: '歌手Q' }],
          error: ''
        }],
        errors: []
      }
    },
    /* 歌单：默认一条都没有 */
    getSheets: function () { return opts.sheets || [] },
    getSheet: function (id) {
      const list = opts.sheets || []
      return list.filter(function (s) { return s.id === id })[0] || null
    },
    putSheet: async function (raw) {
      calls.putSheet.push(raw)
      if (opts.putSheetFail) return { ok: false, error: '磁盘满了' }
      return { ok: true, sheet: Object.assign({ id: 'sheet-1', createdAt: 1 }, raw), replaced: false }
    },
    updateSheet: async function (id, patch) {
      calls.updateSheet.push({ id: id, patch: patch })
      return { ok: true }
    },
    removeSheet: async function (id) { calls.removeSheet.push(id); return { ok: true } },
    importSheetFromUrl: async function (url, type, platform) {
      calls.importSheet.push(url)
      /* 第三参是「只问这一个音源」；记下来，断言要核对它有没有被原样传下去 */
      calls.importSheetPlatform.push(platform === undefined ? '(未传)' : String(platform))
      if (platform) {
        /*
         * 指定音源这条路：真实实现在 pluginManager 里就把它挡回去了
         * （不存在 / 没实现 importMusicSheet），这里照着模拟，好让服务层的
         * 「指定音源失败」这条分支也能被测到。
         */
        if (opts.platformFail) {
          return { ok: false, error: opts.platformFail, errors: [opts.platformFail], rows: [], platform: '' }
        }
        return {
          ok: true,
          platform: String(platform),
          url: url,
          rows: [{ id: 'p1', title: '指定音源的歌', artist: '歌手丁', sheetTitle: '指定音源歌单' }],
          sheetItem: null,
          size: 1,
          errors: []
        }
      }
      if (opts.importFail) {
        return { ok: false, error: opts.importFail, errors: ['qq：这条链接认不出来', 'netease：不支持导入'], rows: [], platform: '' }
      }
      return {
        ok: true,
        platform: opts.importPlatform || 'qq',
        url: url,
        rows: opts.importRows || [
          { id: 's1', title: '歌单一', artist: '歌手甲', sheetTitle: '我的歌单' },
          { id: 's2', title: '歌单二', artist: '歌手乙' }
        ],
        sheetItem: opts.importSheetItem || null,
        size: 2,
        errors: []
      }
    },
    fetchSheetInfo: async function (platform, item, page) {
      calls.fetchSheetInfo.push({ platform: platform, item: item, page: page })
      if (opts.sheetInfoFail) return { ok: false, error: opts.sheetInfoFail, rows: [], isEnd: true }
      return {
        ok: true,
        isEnd: opts.sheetInfoEnd === true,
        sheetItem: opts.sheetInfoItem === undefined ? null : opts.sheetInfoItem,
        rows: opts.sheetInfoRows || [{ id: 't1', title: '歌单曲目一', artist: '歌手丙' }],
        error: ''
      }
    },
    fetchTopLists: async function () { return { lists: [], errors: [] } },
    parsePluginLyric: lrcMod.parsePluginLyric
  })

  return { mod: mod, calls: calls, fakeFs: fakeFs }
}

const env1 = createEnv({})
const rows = [
  env1.mod.toRow({ id: 'a1', platform: 'test-src', title: '歌一', artist: '歌手一', artwork: 'http://img/a1.jpg', duration: 215000 }),
  env1.mod.toRow({ id: 'a2', platform: 'test-src', title: '歌二', duration: 180 })
]

ok('toRow 取标题/歌手', rows[0].title === '歌一' && rows[0].artist === '歌手一')
ok('toRow 把在线封面地址放在 coverUrl（先不直接给 <image>）',
  rows[0].coverUrl === 'http://img/a1.jpg' && rows[0].cover === '',
  rows[0].coverUrl + ' / "' + rows[0].cover + '"')
ok('toRow 把毫秒时长换成秒', rows[0].duration === 215, String(rows[0].duration))
ok('toRow 秒级时长原样保留', rows[1].duration === 180, String(rows[1].duration))
ok('toRow 的 key 带平台前缀（跨音源不会撞）',
  rows[0].key === 'test-src::a1' && rows[1].key === 'test-src::a2',
  rows[0].key + ' / ' + rows[1].key)
ok('toRow 标记 ext 为 online（卡片右下角显示 ONLINE）', rows[0].ext === 'online', rows[0].ext)

const view = env1.mod.toView(rows[0])
ok('toView 打上 __mf 标记（用来区分本地曲目）', view.__mf === true)
ok('toView 一开始没有 path（地址要现取）', view.path === '')
ok('toView 留着原始条目给插件用', view.pluginItem && view.pluginItem.id === 'a1')
ok('toView 带上了平台名', view.platform === 'test-src')

/* ================================================================== */
section('三、取址阶梯：直链优先，需要请求头或直链失败时下载')
/* ================================================================== */

/* ---- ① 没有自定义头 → 直链，不下载 ---- */
const envDirect = createEnv({})
const directRow = envDirect.mod.toRow({ id: 's1', platform: 'test-src', title: 'S1' })
const directView = await envDirect.mod.resolveView(envDirect.mod.toView(directRow), {})
ok('无请求头时直接用直链',
  directView.path === 'http://cdn.example.com/s1.mp3?q=standard', directView.path)
ok('无请求头时没有下载', audioDownloads(envDirect).length === 0)
ok('标记成「走的是直链」', directView.__stream === true)
ok('取址带上了音质', envDirect.calls.pluginSources[0].quality === 'standard')

/* ---- ② 有自定义头 → 必须下载（引擎只吃一个路径，带不了头） ---- */
const envHeaders = createEnv({ headers: { Referer: 'http://x/', 'User-Agent': 'UA/1.0' } })
const headerRow = envHeaders.mod.toRow({ id: 'h1', platform: 'test-src', title: 'H1' })
const headerView = await envHeaders.mod.resolveView(envHeaders.mod.toView(headerRow), {})
ok('有请求头时走下载', audioDownloads(envHeaders).length === 1)
ok('下载时把请求头一起带上',
  audioDownloads(envHeaders)[0].headers &&
  audioDownloads(envHeaders)[0].headers.Referer === 'http://x/',
  JSON.stringify(audioDownloads(envHeaders)[0].headers))
ok('下载后的 path 是本地文件（不是 URL）',
  headerView.path.indexOf('/data/store/online/') === 0 && /\.mp3$/.test(headerView.path),
  headerView.path)
ok('下载后不再标记为直链', headerView.__stream === false)

/* ---- ③ 同一首再解析：命中本地缓存，不再下载 ---- */
const againView = await envHeaders.mod.resolveView(headerView, {})
ok('第二次解析直接用已下好的文件', audioDownloads(envHeaders).length === 1)
ok('第二次解析仍然返回同一个路径', againView.path === headerView.path)

/* ---- ④ 并发解析同一首：插件只被调一次 ---- */
const envOnce = createEnv({ headers: { Referer: 'http://x/' } })
const onceView = envOnce.mod.toView(envOnce.mod.toRow({ id: 'c1', platform: 'test-src' }))
await Promise.all([
  envOnce.mod.resolveView(onceView, {}),
  envOnce.mod.resolveView(onceView, {}),
  envOnce.mod.resolveView(onceView, {})
])
ok('并发解析同一首只取一次地址', envOnce.calls.pluginSources.length === 1,
  String(envOnce.calls.pluginSources.length))

/* ---- ⑤ 取址失败：状态标 failed 并把原因留着 ---- */
const envFail = createEnv({ sourceError: '接口 403' })
const failView = envFail.mod.toView(envFail.mod.toRow({ id: 'f1', platform: 'test-src' }))
let failError = ''
try {
  await envFail.mod.resolveView(failView, {})
} catch (err) {
  failError = err && err.message
}
ok('取址失败会抛错并说明原因', failError.indexOf('接口 403') >= 0, failError)
ok('失败状态记在条目上', failView.__state === 'failed')
ok('失败原因记在条目上', failView.__error.indexOf('接口 403') >= 0, failView.__error)

/* ---- ⑥ 找不到插件 ---- */
const envNoPlugin = createEnv({ noPlugin: true })
const orphanView = envNoPlugin.mod.toView(envNoPlugin.mod.toRow({ id: 'o1', platform: 'ghost' }))
let orphanError = ''
try {
  await envNoPlugin.mod.resolveView(orphanView, {})
} catch (err) {
  orphanError = err && err.message
}
ok('找不到音源插件时提示明确', orphanError.indexOf('音源插件') >= 0, orphanError)

/* ================================================================== */
section('四、搜索与播放交接（交给现有播放器）')
/* ================================================================== */

const envPlay = createEnv({})
const searched = await envPlay.mod.search('测试', 1)
ok('搜索把两个音源的结果合成一份行', searched.rows.length === 2, String(searched.rows.length))
ok('搜索给行补上了平台', searched.rows[0].platform === 'test-src')
ok('空关键词不发请求', (await envPlay.mod.search('   ', 1)).rows.length === 0)

const played = await envPlay.mod.playRows(searched.rows, 0, {})
ok('播放成功', played === true)
ok('整份列表交给了现有播放器（它能自己切上一首/下一首）',
  envPlay.calls.setPlaylist.length === 1 && envPlay.calls.setPlaylist[0].tracks.length === 2,
  JSON.stringify(envPlay.calls.setPlaylist.length))
ok('交接时带上起始下标与「自动播放」',
  envPlay.calls.setPlaylist[0].index === 0 && envPlay.calls.setPlaylist[0].autoPlay === true)
ok('交给播放器的是「播放器条目」（带 path / title / artist）',
  envPlay.calls.setPlaylist[0].tracks[0].path === 'http://cdn.example.com/a1.mp3?q=standard' &&
  envPlay.calls.setPlaylist[0].tracks[0].title === '歌一',
  envPlay.calls.setPlaylist[0].tracks[0].path)

/*
 * 起播后**不再后台预取后面的歌**。
 *
 * 这一条是改过的（原来是「后台已经把下一首的地址取好了」）：
 * 取址对一部分音源意味着真的去下载（插件要求请求头时只能先下到本地），
 * 表现为「play 之后它自己一直在下后面的歌」。现在只有用户点「下载」才下载。
 */
await wait(60)
ok('起播后不再预取后面的歌（插件只被问过当前这一首）',
  envPlay.calls.pluginSources.filter(function (c) { return c.id === 'a2' }).length === 0,
  JSON.stringify(envPlay.calls.pluginSources.map(function (c) { return c.id })))
ok('没被预取的条目 path 仍然为空（播放器切到它时由 bindPlayerHook 现场解析）',
  envPlay.calls.setPlaylist[0].tracks[1].path === '',
  envPlay.calls.setPlaylist[0].tracks[1].path)
ok('PRE_RESOLVE_AHEAD 默认是 0（关掉预取）',
  envPlay.mod.PRE_RESOLVE_AHEAD === 0, String(envPlay.mod.PRE_RESOLVE_AHEAD))

/* 直链失败 → 自动退回「下载后播」 */
const envFallback = createEnv({ playFail: [1] })
const fbRows = (await envFallback.mod.search('x', 1)).rows
const fbOk = await envFallback.mod.playRows(fbRows, 0, {})
const fbAudioDownloads = envFallback.calls.downloads.filter(function (d) {
  return d.url.indexOf('cdn.example.com') >= 0
})
ok('直链放不出来时仍然返回成功', fbOk === true)
ok('直链失败后把音频下载了一次', fbAudioDownloads.length === 1,
  JSON.stringify(envFallback.calls.downloads.map(function (d) { return d.url })))
ok('第二次交接用的是本地文件',
  envFallback.calls.setPlaylist.length === 2 &&
  envFallback.calls.setPlaylist[1].tracks[0].path.indexOf('/data/store/online/') === 0,
  envFallback.calls.setPlaylist.length > 1 ? envFallback.calls.setPlaylist[1].tracks[0].path : '（没有第二次）')

/* 下载也失败：如实报错，不假装在放 */
const envBothFail = createEnv({ playFail: [1, 2], downloadFail: true })
const bfRows = (await envBothFail.mod.search('x', 1)).rows
const bfOk = await envBothFail.mod.playRows(bfRows, 0, {})
ok('直链与下载都失败时返回 false', bfOk === false)
ok('两种方式都失败时条目标 failed', bfRows[0].__view.__state === 'failed')

/* 快速返回的资源起播前准备好；晚到歌词也必须通知页面刷新。 */
const envMeta = createEnv({ hasLyric: true })
const metaRows = (await envMeta.mod.search('x', 1)).rows
await envMeta.mod.playRows(metaRows, 0, {})
await wait(80)
ok('封面下到本地并换成 file://',
  metaRows[0].__view.cover.indexOf('file:///data/store/online/') === 0,
  metaRows[0].__view.cover)
ok('封面路径同步回了列表那一行（列表也显示封面）',
  metaRows[0].cover === metaRows[0].__view.cover,
  metaRows[0].cover)
ok('歌词取回来了', envMeta.calls.pluginLyrics.indexOf('a1') >= 0)
ok('歌词写成了 .lrc 文件',
  envMeta.calls.writes.filter(function (w) { return /\.lrc$/.test(w.path) }).length === 1,
  JSON.stringify(envMeta.calls.writes.map(function (w) { return w.path })))
ok('歌词路径挂到了播放器条目上（播放页据此显示歌词）',
  metaRows[0].__view.lyricPath.indexOf('/data/store/online/') === 0 &&
  /\.lrc$/.test(metaRows[0].__view.lyricPath),
  metaRows[0].__view.lyricPath)
ok('歌词文件里是真正的 LRC 文本',
  envMeta.calls.writes[0].text.indexOf('[00:01.00]') === 0 ||
  envMeta.fakeFs.files[metaRows[0].__view.lyricPath].indexOf('[00:01.00]') === 0)

ok('资源解析结果保留在内存', metaRows[0].__view.__lyricLines.length === 2)
ok('资源完成发出页面刷新通知', envMeta.calls.assets.indexOf(metaRows[0].__view) >= 0)
ok('资源版本递增', metaRows[0].__view.__lyricRevision === 1)
const richRaw = '[1000,1000](1000,500,0)甲(1500,500,0)乙'
const envWordMeta = createEnv({ hasLyric: true, lyricResult: {
  rawLrc: '[00:01.00]甲乙', yrc: { lyric: richRaw }, translation: '[00:01.00]AB'
} })
const wordRows = (await envWordMeta.mod.search('x', 1)).rows
await envWordMeta.mod.playRows(wordRows, 0, {})
const wordView = wordRows[0].__view
ok('在线曲目内存解析保留逐字时间轴', wordView.__lyricLines[0].words.length === 2)
ok('在线翻译不因二次读盘丢掉', wordView.__lyricLines[0].trans === 'AB')
ok('下载复用原文不退化普通LRC', wordView.__lrcText === richRaw)
ok('写盘内容同样保留YRC', envWordMeta.fakeFs.files[wordView.lyricPath] === richRaw)
const envReadOnlyMeta = createEnv({ hasLyric: true, writeFail: true, lyricResult: { yrc: richRaw } })
const readOnlyRows = (await envReadOnlyMeta.mod.search('x', 1)).rows
await envReadOnlyMeta.mod.playRows(readOnlyRows, 0, {})
ok('缓存写失败内存仍有words', readOnlyRows[0].__view.__lyricLines[0].words.length === 2)
ok('缓存写失败也通知页面', envReadOnlyMeta.calls.assets.indexOf(readOnlyRows[0].__view) >= 0)
const envThrowMeta = createEnv({ hasLyric: true, writeThrow: true, lyricResult: { yrc: richRaw } })
const throwRows = (await envThrowMeta.mod.search('x', 1)).rows
await envThrowMeta.mod.playRows(throwRows, 0, {})
ok('缓存写抛异常也不丢逐字数据', throwRows[0].__view.__lyricLines[0].words.length === 2)
ok('缓存写抛异常也发布资源更新', envThrowMeta.calls.assets.indexOf(throwRows[0].__view) >= 0)
let deliverLyrics
const lateLyrics = new Promise(resolve => { deliverLyrics = resolve })
const envLate = createEnv({ hasLyric: true, lyricsPromise: lateLyrics })
const lateRows = (await envLate.mod.search('x', 1)).rows
await envLate.mod.playRows(lateRows, 0, {}) // 真的越过 META_WAIT_MS 后起播，不能虚构晚到。
ok('歌词未回仍可开始播放', envLate.calls.setPlaylist.length === 1 && !lateRows[0].__view.__lyricLines)
deliverLyrics({ yrc: richRaw })
await wait(10)
ok('晚到歌词生成资源revision', lateRows[0].__view.__lyricRevision === 1)
ok('晚到逐字数据不丢', lateRows[0].__view.__lyricLines[0].words.length === 2)
ok('晚到资源也发刷新事件', envLate.calls.assets.indexOf(lateRows[0].__view) >= 0)

/* ================================================================== */
section('五、切回本地模式：只停在线曲目，不碰本地播放')
/* ================================================================== */

const localTrack = { path: '/userdisk/Music/a.mp3', title: '本地歌', name: 'a.mp3' }
const envDeact1 = createEnv({ playerState: { track: localTrack, index: 0 } })
const stoppedLocal = await envDeact1.mod.deactivate()
ok('当前放的是本地曲目时，deactivate 什么都不做', stoppedLocal === false)
ok('本地曲目不会被停', envDeact1.calls.stop === 0)
ok('本地播放列表不会被清空', envDeact1.calls.setPlaylist.length === 0)

const envDeact2 = createEnv({})
const onlineRows = (await envDeact2.mod.search('x', 1)).rows
await envDeact2.mod.playRows(onlineRows, 0, {})
const onlineView = onlineRows[0].__view
const envDeact3 = createEnv({ playerState: { track: onlineView, index: 0 } })
const stoppedOnline = await envDeact3.mod.deactivate()
ok('在线曲目会被停掉', stoppedOnline === true)
ok('在线曲目调用过 stop', envDeact3.calls.stop === 1)
ok('在线播放列表被清空（否则会被持久化到本地模式）',
  envDeact3.calls.setPlaylist.length === 1 &&
  envDeact3.calls.setPlaylist[0].tracks.length === 0,
  JSON.stringify(envDeact3.calls.setPlaylist))

/* ================================================================== */
section('六、音质与缓存')
/* ================================================================== */

const envQ = createEnv({})
ok('默认音质是标准', envQ.mod.getQuality() === 'standard')
ok('设置高音质生效', envQ.mod.setQuality('high') === 'high')
ok('非法音质退回标准', envQ.mod.setQuality('bogus') === 'standard')
envQ.mod.setQuality('super')
const qRows = (await envQ.mod.search('x', 1)).rows
await envQ.mod.playRows(qRows, 0, {})
ok('取址时用的是设置里的音质',
  envQ.calls.pluginSources[0].quality === 'super',
  envQ.calls.pluginSources[0].quality)

const cacheDir = await envQ.mod.cacheDir()
ok('缓存目录在数据目录下的 online/',
  cacheDir === '/data/store/online', cacheDir)

/* ================================================================== */
section('七、显式下载：落到音乐目录（/userdisk/Music）')
/* ================================================================== */

/* ---- ① 正常下载：文件名 = 歌名 - 歌手.mp3，落在音乐目录，不是缓存目录 ---- */
const envDl = createEnv({})
const dlRows = (await envDl.mod.search('x', 1)).rows
const dlView = envDl.mod.toView(dlRows[0])
const dlResult = await envDl.mod.downloadView(dlView, {})
ok('下载成功', dlResult.ok === true, dlResult.error)
ok('落到音乐目录而不是缓存目录',
  dlResult.path === '/userdisk/Music/歌一 - 歌手一.mp3', dlResult.path)
ok('返回的文件名带扩展名', dlResult.name === '歌一 - 歌手一.mp3', dlResult.name)
ok('返回了体积（界面要显示）', dlResult.size === 1024, String(dlResult.size))
ok('不是「已存在」', dlResult.exists === false)
ok('下载走的是原生 downloadFile（不是直链播放）', audioDownloads(envDl).length === 1,
  String(audioDownloads(envDl).length))
ok('下载前建了音乐目录', envDl.fakeFs.files['/userdisk/Music/歌一 - 歌手一.mp3'] === 'BINARY')

/* ---- ② 重复下载：不覆盖，报「已存在」 ---- */
const againResult = await envDl.mod.downloadView(dlView, {})
ok('重复下载不再次请求', audioDownloads(envDl).length === 1,
  String(audioDownloads(envDl).length))
ok('重复下载如实报「已存在」', againResult.ok === true && againResult.exists === true)

/* ---- ③ 请求头要带过去（很多音源缺 Referer 就是 403） ---- */
const envDlH = createEnv({ headers: { Referer: 'http://x/', 'User-Agent': 'UA/1.0' } })
const dlhRows = (await envDlH.mod.search('x', 1)).rows
await envDlH.mod.downloadView(envDlH.mod.toView(dlhRows[0]), {})
ok('下载把插件的请求头一起带上',
  audioDownloads(envDlH)[0].headers && audioDownloads(envDlH)[0].headers.Referer === 'http://x/',
  JSON.stringify(audioDownloads(envDlH)[0].headers))
ok('下载超时给得比缓存下载长（大文件）',
  audioDownloads(envDlH)[0].timeout === 300, String(audioDownloads(envDlH)[0].timeout))

/* ---- ④ 文件名净化：斜杠、冒号、结尾点、超长 ---- */
ok('歌名里的斜杠被换成空格（不会变成子目录）',
  envDl.mod.safeMusicName('AC/DC - 雷电', '') === 'AC DC - 雷电',
  envDl.mod.safeMusicName('AC/DC - 雷电', ''))
ok('冒号星号问号都被清掉',
  envDl.mod.safeMusicName('a:b*c?d"e<f>g|h', '') === 'a b c d e f g h',
  envDl.mod.safeMusicName('a:b*c?d"e<f>g|h', ''))
ok('结尾的点被去掉（有的文件系统会吃掉它）',
  envDl.mod.safeMusicName('歌名...', '') === '歌名',
  envDl.mod.safeMusicName('歌名...', ''))
ok('中文原样保留（不能像存储键那样全换成下划线）',
  envDl.mod.safeMusicName('晴天 - 周杰伦', '') === '晴天 - 周杰伦')
ok('空名字用兜底值', envDl.mod.safeMusicName('///', '在线歌曲') === '在线歌曲',
  envDl.mod.safeMusicName('///', '在线歌曲'))
ok('超长名字被截断到 80 字以内',
  envDl.mod.safeMusicName(new Array(200).join('字'), '').length === 80,
  String(envDl.mod.safeMusicName(new Array(200).join('字'), '').length))
ok('控制字符被删掉', envDl.mod.safeMusicName('a\u0001b', '') === 'ab')

/* ---- ⑤ 扩展名：白名单内保留、带 query 也能认、不认识就拒绝 ---- */
ok('带署名参数的地址能认出 mp3',
  envDl.mod.downloadExtFor('http://x/a.mp3?auth=1&t=2') === 'mp3')
ok('flac 被认出来', envDl.mod.downloadExtFor('http://x/a.flac') === 'flac')
ok('没有后缀时按 mp3', envDl.mod.downloadExtFor('http://x/stream') === 'mp3')
ok('白名单外的后缀返回空（拒绝下载）',
  envDl.mod.downloadExtFor('http://x/a.m3u8') === '' &&
  envDl.mod.downloadExtFor('http://x/a.txt') === '',
  '[' + envDl.mod.downloadExtFor('http://x/a.m3u8') + ']')

/* ---- ⑥ 下载目录可覆盖，默认是 /userdisk/Music ---- */
ok('默认音乐目录就是 /userdisk/Music',
  envDl.mod.DOWNLOAD_DIR === '/userdisk/Music', envDl.mod.DOWNLOAD_DIR)
const otherDir = await envDl.mod.downloadView(dlView, { dir: '/sdcard/Music/' })
ok('传 dir 时落到指定目录（并且处理了结尾斜杠）',
  otherDir.ok === true && otherDir.path === '/sdcard/Music/歌一 - 歌手一.mp3',
  otherDir.path)

/* ---- ⑦ 本地曲目不能走这条路 ---- */
const localResult = await envDl.mod.downloadView({ path: '/userdisk/Music/a.mp3', title: '本地歌' }, {})
ok('本地曲目被拒绝（不需要下载）',
  localResult.ok === false && localResult.error.indexOf('本地文件') >= 0, localResult.error)

/* ---- ⑧ 下载失败要如实报错 ---- */
const envDlFail = createEnv({ downloadFail: true })
const dlFailRows = (await envDlFail.mod.search('x', 1)).rows
const dlFail = await envDlFail.mod.downloadView(envDlFail.mod.toView(dlFailRows[0]), {})
ok('下载失败时 ok=false', dlFail.ok === false)
ok('失败原因带出来给界面看', dlFail.error.indexOf('403') >= 0, dlFail.error)

/* ---- ⑨ 空文件算失败并删掉（别在音乐目录留个 0 字节的假歌） ---- */
const envDlEmpty = createEnv({ downloadEmpty: true })
const dlEmptyRows = (await envDlEmpty.mod.search('x', 1)).rows
const dlEmpty = await envDlEmpty.mod.downloadView(envDlEmpty.mod.toView(dlEmptyRows[0]), {})
ok('下到空文件时算失败', dlEmpty.ok === false, dlEmpty.error)
ok('空文件被删掉，不留垃圾',
  envDlEmpty.fakeFs.files['/userdisk/Music/歌一 - 歌手一.mp3'] === undefined)

/* ---- ⑩ 歌词顺手落成同名 .lrc（失败不影响歌曲） ---- */
const envDlLyric = createEnv({ hasLyric: true })
const dllRows = (await envDlLyric.mod.search('x', 1)).rows
const dllResult = await envDlLyric.mod.downloadView(envDlLyric.mod.toView(dllRows[0]), {})
ok('下载成功后返回歌词路径',
  dllResult.lyricPath === '/userdisk/Music/歌一 - 歌手一.lrc', dllResult.lyricPath)
ok('歌词写成了同名 .lrc（与音频同目录、同主体名）',
  envDlLyric.fakeFs.files['/userdisk/Music/歌一 - 歌手一.lrc'] !== undefined &&
  envDlLyric.fakeFs.files['/userdisk/Music/歌一 - 歌手一.lrc'].indexOf('[00:01.00]') === 0,
  String(envDlLyric.fakeFs.files['/userdisk/Music/歌一 - 歌手一.lrc']).slice(0, 20))

/* 音源没有 getLyric 时（hasMethod 返回 false）不能因此失败 */
const envDlNoLyric = createEnv({ hasLyric: false })
const dlnlRows = (await envDlNoLyric.mod.search('x', 1)).rows
const dlnlResult = await envDlNoLyric.mod.downloadView(envDlNoLyric.mod.toView(dlnlRows[0]), {})
ok('没有歌词的音源不会因此失败',
  dlnlResult.ok === true && dlnlResult.lyricPath === '',
  '[' + String(dlnlResult.lyricPath) + ']')
ok('没有歌词时不去调 getLyric', envDlNoLyric.calls.pluginLyrics.length === 0,
  JSON.stringify(envDlNoLyric.calls.pluginLyrics))

/* ---- ⑪ 进度回调要透传给界面 ---- */
const envDlProg = createEnv({})
const seen = []
const progRows = (await envDlProg.mod.search('x', 1)).rows
await envDlProg.mod.downloadView(envDlProg.mod.toView(progRows[0]), {
  onProgress: function (received, total) { seen.push([received, total]) },
  onNote: function (text) { seen.push(text) }
})
ok('onNote 至少报过「正在下载…」',
  seen.filter(function (x) { return x === '正在下载…' }).length === 1, JSON.stringify(seen))
ok('onProgress 被透传（收到两次：512/1024 与 1024/1024）',
  seen.filter(function (x) { return Array.isArray(x) }).length === 2,
  JSON.stringify(seen.filter(function (x) { return Array.isArray(x) })))

/* ================================================================== */
section('八、音源筛选（search 的 platform 参数）')
/* ================================================================== */

/* ---- ① 指定音源：走单音源搜索，不并发 ---- */
const envSrc = createEnv({})
const oneSrc = await envSrc.mod.search('周杰伦', 1, { platform: 'qq' })
ok('指定音源时不并发搜索', envSrc.calls.searchPlatform.length === 1,
  String(envSrc.calls.searchPlatform.length))
ok('音源名、页码、关键词都传下去',
  envSrc.calls.searchPlatform[0].platform === 'qq' &&
  envSrc.calls.searchPlatform[0].page === 1 &&
  envSrc.calls.searchPlatform[0].keyword === '周杰伦',
  JSON.stringify(envSrc.calls.searchPlatform[0]))
ok('返回里带上这次搜的是哪个音源', oneSrc.platform === 'qq', oneSrc.platform)
ok('结果里带 platform（跨音源去重靠它）', oneSrc.rows[0].platform === 'qq', oneSrc.rows[0].platform)
ok('结果仍然是 toRow 的产物（有 key）', oneSrc.rows[0].key === 'qq::q1', oneSrc.rows[0].key)

/* ---- ② 不指定（「全部」按钮）：走并发搜索 ---- */
const envAll = createEnv({})
const allSrc = await envAll.mod.search('周杰伦', 1, { platform: '' })
ok('「全部」不调单音源搜索', envAll.calls.searchPlatform.length === 0)
ok('「全部」时 platform 是空串', allSrc.platform === '')

/* ---- ③ 兼容老签名：不传第三个参数也能用 ---- */
const envOld = createEnv({})
const oldSrc = await envOld.mod.search('周杰伦', 1)
ok('不传 options 仍能搜索（旧调用点不会炸）', oldSrc.rows.length === 2 && oldSrc.platform === '')

/* ---- ④ 单音源报错要抛出来（用户点了具体音源，必须知道为什么没结果） ---- */
let srcErr = null
try {
  await createEnv({ searchPlatformError: '接口 404' }).mod.search('x', 1, { platform: 'qq' })
} catch (err) { srcErr = err }
ok('单音源搜索失败会抛错', srcErr !== null && srcErr.message.indexOf('404') >= 0,
  srcErr ? srcErr.message : '没有抛错')

/* ---- ⑤ 空关键词不请求任何音源 ---- */
const envEmpty = createEnv({})
const emptySrc = await envEmpty.mod.search('   ', 1, { platform: 'qq' })
ok('空关键词直接返回空、不发请求',
  emptySrc.rows.length === 0 && envEmpty.calls.searchPlatform.length === 0)

/* ================================================================== */
section('九、歌单：导入、落盘、分页取曲目')
/* ================================================================== */

/* ---- ① 导入成功：标题取插件吐回来的 sheetTitle，并把「怎么再取回来」存下来 ---- */
const envSheet = createEnv({})
const imported = await envSheet.mod.importSheet('https://music.163.com/#/playlist?id=123')
ok('导入成功', imported.ok === true, imported.error)
ok('标题用插件吐回来的 sheetTitle', imported.sheet.title === '我的歌单', imported.sheet.title)
ok('记下来源音源', imported.sheet.platform === 'qq', imported.sheet.platform)
ok('记下链接（下次靠它再取）',
  imported.sheet.url === 'https://music.163.com/#/playlist?id=123', imported.sheet.url)
ok('曲目换算成 toRow 的产物', imported.rows[0].key === 'qq::s1', imported.rows[0].key)
ok('曲数按导入那一批记', imported.sheet.size === 2, String(imported.sheet.size))
ok('封面取第一条的 artwork（没有就不写）', envSheet.calls.putSheet[0].cover === '',
  '[' + envSheet.calls.putSheet[0].cover + ']')
ok('导入时还不知道有没有到底', imported.sheet.isEnd === false)
ok('导入结果里带回 attempts（哪些音源试过）', Array.isArray(imported.attempts))
ok('不指定音源时第三参原样是空（不能传成 undefined 之外的怪值）',
  envSheet.calls.importSheetPlatform[0] === '', '[' + envSheet.calls.importSheetPlatform[0] + ']')

/* ---- ①之二 指定音源导入：音源卡片上那个「导入歌单」按钮走这条路 ---- */
const envOne = createEnv({})
const oneImported = await envOne.mod.importSheet('https://music.163.com/#/playlist?id=9', 'netease')
ok('指定音源也能导入成功', oneImported.ok === true, oneImported.error)
ok('平台号原样传到核心层（不能被换掉）',
  envOne.calls.importSheetPlatform[0] === 'netease',
  '[' + envOne.calls.importSheetPlatform[0] + ']')
ok('歌单记在指定音源名下', oneImported.sheet.platform === 'netease', oneImported.sheet.platform)
ok('曲目 key 用指定音源做前缀', oneImported.rows[0].key === 'netease::p1', oneImported.rows[0].key)
ok('标题仍取插件吐回来的 sheetTitle', oneImported.sheet.title === '指定音源歌单', oneImported.sheet.title)
/*
 * 注意 `attempts` 装的是**失败原因**（哪个音源为什么没认），不是「试过哪些」——
 * 指定音源一把成功时它就该是空的。第一版这里断言成 length===1，是把它当成
 * 「尝试记录」了，被这条断言纠正了回来。
 */
ok('指定音源一把成功时 attempts 是空的（它只装失败原因）',
  oneImported.attempts.length === 0, JSON.stringify(oneImported.attempts))
ok('只问了一次（没有拿别的音源挨个试）', envOne.calls.importSheet.length === 1,
  envOne.calls.importSheet.length + ' 次')

/* ---- ①之三 指定音源但不支持 / 链接不认：失败要说清是哪个音源 ---- */
const envOneFail = createEnv({ platformFail: 'qq 不支持导入歌单（插件没实现 importMusicSheet）' })
const oneFail = await envOneFail.mod.importSheet('https://x/y', 'qq')
ok('指定音源失败时 ok=false', oneFail.ok === false)
ok('失败原因里点明是哪个音源', oneFail.error.indexOf('qq') === 0, oneFail.error)
ok('指定音源失败不落盘', envOneFail.calls.putSheet.length === 0)

/* ---- ② 导入失败：把每个插件的原话带出来 ---- */
const envSheetFail = createEnv({ importFail: '这条链接没有音源认得出来' })
const importFail = await envSheetFail.mod.importSheet('https://x/y')
ok('导入失败时 ok=false', importFail.ok === false)
ok('失败原因带出来', importFail.error.indexOf('没有音源') >= 0, importFail.error)
ok('每个插件为什么失败都要能看到',
  importFail.attempts.length === 2 && importFail.attempts[0].indexOf('qq') === 0,
  JSON.stringify(importFail.attempts))
ok('导入失败不落盘', envSheetFail.calls.putSheet.length === 0)

/* ---- ③ 落盘失败（存储写不进去）要如实报，不能假装成功 ---- */
const envSheetPutFail = createEnv({ putSheetFail: true })
const putFail = await envSheetPutFail.mod.importSheet('https://x/y')
ok('落盘失败时 ok=false', putFail.ok === false)
ok('落盘失败把原因带出来', putFail.error.indexOf('磁盘') >= 0, putFail.error)

/* ---- ④ 取歌单曲目：没有 sheetItem 时用惯例字段拼一个 ---- */
const envTracks = createEnv({})
const rec = {
  id: 'rec-1', title: '我的歌单', platform: 'qq', url: 'https://x/y', sheetItem: null, isEnd: false
}
const tracks = await envTracks.mod.sheetTracks(rec, 2)
ok('取曲目成功', tracks.ok === true, tracks.error)
ok('页码传下去', envTracks.calls.fetchSheetInfo[0].page === 2)
ok('拼出来的 sheetItem 带 id / platform / title / worksheetId',
  envTracks.calls.fetchSheetInfo[0].item.id === 'rec-1' &&
  envTracks.calls.fetchSheetInfo[0].item.platform === 'qq' &&
  envTracks.calls.fetchSheetInfo[0].item.title === '我的歌单' &&
  envTracks.calls.fetchSheetInfo[0].item.worksheetId === 'rec-1',
  JSON.stringify(envTracks.calls.fetchSheetInfo[0].item))
ok('曲目换算成 toRow 的产物并补上 platform', tracks.rows[0].key === 'qq::t1', tracks.rows[0].key)

/* ---- ⑤ 插件这次给了 sheetItem：存回去，下次加载更多不用重新猜 ---- */
const envTracksItem = createEnv({ sheetInfoItem: { id: 'real-sheet-id', platform: 'qq' } })
await envTracksItem.mod.sheetTracks(rec, 1)
ok('插件补齐的 sheetItem 被存回歌单记录',
  envTracksItem.calls.updateSheet.length === 1 &&
  envTracksItem.calls.updateSheet[0].patch.sheetItem.id === 'real-sheet-id',
  JSON.stringify(envTracksItem.calls.updateSheet))

/* ---- ⑥ 到底了：标记 isEnd，下次不再请求 ---- */
const envTracksEnd = createEnv({ sheetInfoEnd: true })
const endTracks = await envTracksEnd.mod.sheetTracks(
  { id: 'rec-2', title: 't', platform: 'qq', sheetItem: { id: 'x' }, isEnd: false }, 3)
ok('到底了如实返回 isEnd', endTracks.isEnd === true)
ok('到底会写回歌单记录',
  envTracksEnd.calls.updateSheet.length === 1 && envTracksEnd.calls.updateSheet[0].patch.isEnd === true,
  JSON.stringify(envTracksEnd.calls.updateSheet))

const envTracksEnd2 = createEnv({})
await envTracksEnd2.mod.sheetTracks(
  { id: 'rec-3', title: 't', platform: 'qq', sheetItem: { id: 'x' }, isEnd: true }, 4)
ok('已经标记过到底就不再写一次', envTracksEnd2.calls.updateSheet.length === 0)

/* ---- ⑦ 插件报错（音源被删/不支持）不要抛，返回 ok:false 让界面提示 ---- */
const envTracksFail = createEnv({ sheetInfoFail: '这个歌单所属的音源插件已经没了：qq' })
const failTracks = await envTracksFail.mod.sheetTracks(rec, 1)
ok('取曲目失败时 ok=false 而不是抛错', failTracks.ok === false)
ok('失败原因带出来', failTracks.error.indexOf('插件已经没了') >= 0, failTracks.error)

/* ---- ⑧ 歌单列表与删除 ---- */
const envSheets = createEnv({ sheets: [{ id: 'a', title: 'A', platform: 'qq' }] })
ok('读出已导入的歌单', (await envSheets.mod.sheets()).length === 1)
ok('按 id 取单条', (await envSheets.mod.sheet('a')).title === 'A')
await envSheets.mod.removeSheetById('a')
ok('删除走的是 pluginManager 的 removeSheet', envSheets.calls.removeSheet[0] === 'a')

/* ================================================================== */
section('十、批量下载：串行、去重、单首失败不拖累整批')
/* ================================================================== */

/* ---- ① 两首正常下载：串行（不是并发），逐首报进度 ---- */
const envBatch = createEnv({})
const batchRows = (await envBatch.mod.search('x', 1)).rows
const batchSeen = []
const batch = await envBatch.mod.downloadRows(batchRows, {
  onStart: function (index, total, row) { batchSeen.push('start:' + index + '/' + total + ':' + row.title) },
  onNote: function (text) { batchSeen.push(text) },
  onProgress: function (received, total, index) { batchSeen.push('prog:' + index) }
})
ok('两首都下了', batch.ok === true && batch.saved === 2, JSON.stringify(batch))
ok('没有 failed / duplicated', batch.failed === 0 && batch.duplicated === 0)
ok('onStart 每首各一次、页码从 0 开始计数',
  batchSeen.filter(function (x) { return String(x).indexOf('start:') === 0 }).length === 2 &&
  batchSeen[0] === 'start:0/2:歌一',
  JSON.stringify(batchSeen.filter(function (x) { return String(x).indexOf('start:') === 0 })))
ok('onStart 的 total 是整批数量（进度条靠它）',
  batchSeen.filter(function (x) { return String(x).indexOf('start:') === 0 })[1].indexOf('/2:') > 0)
ok('每首都下了（原生下载调用 2 次）', audioDownloads(envBatch).length === 2,
  String(audioDownloads(envBatch).length))
ok('落盘文件名 = 歌名 - 歌手.mp3',
  envBatch.fakeFs.files['/userdisk/Music/歌一 - 歌手一.mp3'] === 'BINARY' &&
  envBatch.fakeFs.files['/userdisk/Music/歌二 - 歌手二.mp3'] === 'BINARY',
  Object.keys(envBatch.fakeFs.files).join(','))
ok('汇总文案分开报「新下载」', batch.note === '共 2 首：新下载 2 首', batch.note)
ok('files 里逐首给结果（界面可以列出来）',
  batch.files.length === 2 && batch.files[0].title === '歌一' && batch.files[0].ok === true)

/* ---- ② 同一批里重名：第二首直接跳过，不白跑一趟网络 ---- */
const envDup = createEnv({})
const dupRows = [
  envDup.mod.toRow({ id: 'd1', title: '晴天', artist: '周杰伦', platform: 'test-src' }),
  envDup.mod.toRow({ id: 'd2', title: '晴天', artist: '周杰伦', platform: 'test-src' })
]
const dup = await envDup.mod.downloadRows(dupRows, {})
ok('重名的那首被跳过', dup.duplicated === 1 && dup.saved === 1, JSON.stringify(dup))
ok('重名的那首没有发起下载', audioDownloads(envDup).length === 1,
  String(audioDownloads(envDup).length))
ok('重名条目里说清楚跟第几首撞了',
  dup.files[1].duplicated === true && dup.files[1].error.indexOf('第 1 首') >= 0,
  dup.files[1].error)
ok('汇总文案报「重名跳过 1 首」', dup.note === '共 2 首：新下载 1 首、重名跳过 1 首', dup.note)

/* ---- ③ 单首失败：后面的照下，最后如实报失败数 ---- */
const envBatchFail = createEnv({ downloadFail: true })
const bfRows2 = (await envBatchFail.mod.search('x', 1)).rows
const bf = await envBatchFail.mod.downloadRows(bfRows2, {})
ok('全失败时 ok=false', bf.ok === false)
ok('失败数如实统计', bf.failed === 2 && bf.saved === 0, JSON.stringify(bf))
ok('每首的失败原因都留着', bf.errors.length === 2 && bf.errors[0].indexOf('403') >= 0,
  JSON.stringify(bf.errors))
ok('汇总文案报「失败 2 首」', bf.note === '共 2 首：失败 2 首', bf.note)
/* ---- ④ 本来就有：算「已有」，不算「新下载」 ---- */
const envExists = createEnv({})
const exRows = (await envExists.mod.search('x', 1)).rows
/* 先手动把第一首的文件放进去（模拟「上次已经下过」） */
envExists.fakeFs.files['/userdisk/Music/歌一 - 歌手一.mp3'] = 'BINARY'
const ex = await envExists.mod.downloadRows([exRows[0]], {})
ok('已有文件算 existed 而不是 saved', ex.existed === 1 && ex.saved === 0, JSON.stringify(ex))
ok('汇总文案报「已有 1 首」', ex.note === '共 1 首：已有 1 首', ex.note)
ok('已有文件时不再请求网络', audioDownloads(envExists).length === 0,
  String(audioDownloads(envExists).length))

/* ---- ⑤ 空列表：直接报错，不启动任何下载 ---- */
const envBatchEmpty = createEnv({})
const bEmpty = await envBatchEmpty.mod.downloadRows([], {})
ok('空列表时 ok=false', bEmpty.ok === false)
ok('空列表给一句人话', bEmpty.error === '没有选中任何歌曲', bEmpty.error)
ok('空列表不发起下载', audioDownloads(envBatchEmpty).length === 0)

/* ---- ⑥ 目录可覆盖（歌单页以后想下到别处不用改服务层） ---- */
const envBatchDir = createEnv({})
const dirRows = (await envBatchDir.mod.search('x', 1)).rows
await envBatchDir.mod.downloadRows([dirRows[0]], { dir: '/userdisk/MyDownloads' })
ok('批量下载能换目标目录',
  envBatchDir.fakeFs.files['/userdisk/MyDownloads/歌一 - 歌手一.mp3'] === 'BINARY',
  Object.keys(envBatchDir.fakeFs.files).join(','))

/* ================================================================== */
section('十一、下载歌曲时顺手存封面')
/* ================================================================== */

/* ---- ① 正常：封面落到音乐目录，文件名跟着音频走 ---- */
const envCv = createEnv({})
const cvRows = (await envCv.mod.search('x', 1)).rows
const cvResult = await envCv.mod.downloadView(envCv.mod.toView(cvRows[0]), {})
ok('歌曲下载成功', cvResult.ok === true, cvResult.error)
ok('返回了封面路径', cvResult.coverPath === '/userdisk/Music/歌一 - 歌手一.jpg', cvResult.coverPath)
ok('封面文件真的写进去了',
  envCv.fakeFs.files['/userdisk/Music/歌一 - 歌手一.jpg'] === 'BINARY',
  Object.keys(envCv.fakeFs.files).join(','))
ok('封面用的是那条 artwork 地址', coverDownloads(envCv)[0].url === 'http://img/a1.jpg',
  String(coverDownloads(envCv)[0] && coverDownloads(envCv)[0].url))
ok('封面下载超时短（几十 KB 的图不该占 5 分钟）', coverDownloads(envCv)[0].timeout === 30,
  String(coverDownloads(envCv)[0].timeout))

/* ---- ② 封面是 png：扩展名跟着地址走，不能一律 .jpg ---- */
const envCvPng = createEnv({ coverUrl: 'http://img/b2.png' })
const pngRows = (await envCvPng.mod.search('x', 1)).rows
const pngResult = await envCvPng.mod.downloadView(envCvPng.mod.toView(pngRows[0]), {})
ok('png 封面存成 .png', pngResult.coverPath === '/userdisk/Music/歌一 - 歌手一.png', pngResult.coverPath)

/* ---- ③ 封面下载失败：歌曲仍然是成功，封面路径给空串 ---- */
const envCvFail = createEnv({ coverFail: true })
const cvfRows = (await envCvFail.mod.search('x', 1)).rows
const cvfResult = await envCvFail.mod.downloadView(envCvFail.mod.toView(cvfRows[0]), {})
ok('封面挂了不影响歌曲', cvfResult.ok === true, cvfResult.error)
ok('封面失败时 coverPath 是空串', cvfResult.coverPath === '', cvfResult.coverPath)
ok('封面失败不会留空文件',
  envCvFail.fakeFs.files['/userdisk/Music/歌一 - 歌手一.jpg'] === undefined,
  String(envCvFail.fakeFs.files['/userdisk/Music/歌一 - 歌手一.jpg']))

/* ---- ④ 没有封面地址：一次请求都不发 ---- */
const envCvNone = createEnv({ noArtwork: true })
const cvnRows = (await envCvNone.mod.search('x', 1)).rows
const cvnResult = await envCvNone.mod.downloadView(envCvNone.mod.toView(cvnRows[0]), {})
ok('没有封面地址时不请求', coverDownloads(envCvNone).length === 0,
  String(coverDownloads(envCvNone).length))
ok('没有封面时 coverPath 是空串', cvnResult.coverPath === '', cvnResult.coverPath)

/* ---- ⑤ 已经是本地 file:// 的封面不能再当 URL 下载 ---- */
const envCvFile = createEnv({ coverUrl: 'file:///userdisk/cache/cover.jpg' })
const cvfileRows = (await envCvFile.mod.search('x', 1)).rows
const cvfileView = envCvFile.mod.toView(cvfileRows[0])
cvfileView.cover = 'file:///userdisk/cache/cover.jpg'
const cvfileResult = await envCvFile.mod.downloadView(cvfileView, {})
ok('file:// 的封面不会被下载', coverDownloads(envCvFile).length === 0,
  JSON.stringify(coverDownloads(envCvFile).map(function (d) { return d.url })))
ok('file:// 封面时 coverPath 为空', cvfileResult.coverPath === '', cvfileResult.coverPath)

/* ---- ⑥ 音频失败时也不该白下一张图（提前 return 掉了） ---- */
const envCvAudioFail = createEnv({ downloadFail: true })
const cvafRows = (await envCvAudioFail.mod.search('x', 1)).rows
const cvafResult = await envCvAudioFail.mod.downloadView(envCvAudioFail.mod.toView(cvafRows[0]), {})
ok('音频失败时整件事失败', cvafResult.ok === false)
ok('音频失败时没有去下封面', coverDownloads(envCvAudioFail).length === 0,
  String(coverDownloads(envCvAudioFail).length))

/* ---- ⑦ 界面要把封面写进提示里 ---- */
const playerSfc = fs.readFileSync(path.join(__dirname, '..', 'ui', 'src', 'pages', 'player', 'player.vue'), 'utf8')
ok('播放页提示里会说「封面已一起保存」', playerSfc.indexOf('封面已一起保存') >= 0)
ok('提示只在真有封面时才加', /result\.coverPath \? ' · 封面已一起保存'/.test(playerSfc))

/* ================================================================== */
}

/* ================================================================== */
Promise.resolve()
  .then(main)
  .then(function () {
    console.log('')
    console.log(fail === 0
      ? '[test-musicfree] 全部通过（' + pass + ' 项）'
      : '[test-musicfree] ' + fail + ' 项不通过（通过 ' + pass + '）')
    process.exit(fail === 0 ? 0 : 1)
  })
  .catch(function (err) {
    console.error('测试自身出错：', err)
    process.exit(2)
  })

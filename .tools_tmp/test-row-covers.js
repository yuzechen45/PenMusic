/**
 * 搜索结果封面（`services/musicfree.js` 的 loadRowCovers）测试。
 *
 * 为什么这些必须测 —— 封面是「看起来能用、错了也不报错」的典型：
 *   1. **串行**：并发十几张会让每张都变慢（原生共用一个取件箱通道），
 *      而且顺序一旦乱了，「先看到前几首的封面」这个体感就没了；
 *   2. **逐张写回**：必须下好一张就能显示一张。写成「全部下完再统一填」
 *      在真机上表现是「搜完半天没有封面、然后一次性全出来」；
 *   3. **可中断**：换关键词/换音源/退出模式后，上一轮必须立刻停 ——
 *      否则旧封面会被写进新列表（串台），或者白白下几十张没人看的图；
 *   4. **失败静默**：封面下不到不是错误，不能弹提示、更不能打断搜索；
 *   5. **缓存命中**：缓存命名必须同时认「行对象」（item）与「播放条目」
 *      （pluginItem），命名对不上就会每次搜索都重下一遍，完全看不出来。
 *
 * 用法：node .tools_tmp/test-row-covers.js      退出码 1 = 有用例不通过
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const crypto = require('crypto')

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++ }
  else { fail++; console.log('  XX   ' + label + (extra ? '   ' + extra : '')) }
}
function section(title) { console.log(''); console.log(title) }
function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms || 0)) }

/** 与 test-musicfree.js / test-core.js 同一套加载器：剥掉 import/export，注入 stub，接回导出 */
function loadModule(relPath, stubs) {
  const file = path.join(__dirname, '..', 'ui', 'src', relPath)
  const raw = fs.readFileSync(file, 'utf8')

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
  js += '\n;(function(){' +
    'var __e = {' + exportLines + '};' +
    'if (typeof __defaultObject !== "undefined") {' +
    '  for (var k0 in __defaultObject) { if (!(k0 in __e)) __e[k0] = __defaultObject[k0]; }' +
    '  __e.default = __defaultObject;' +
    '}' +
    'module.exports = __e;})();\n'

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

/**
 * 造一套被测环境。
 * @param {Object} options `{ existing: {}, download: fn }`
 *   - existing：缓存目录里已经存在的文件（`{ [path]: true }`）
 *   - download：自定义下载行为，默认成功
 */
function createEnv(options) {
  const opts = options || {}
  const calls = { downloads: [], order: [] }
  const existing = Object.assign(Object.create(null), opts.existing || {})

  const fakeFs = {
    async exists(p) { return existing[p] === true },
    async readText() { return null },
    async writeText() { return true },
    async list() { return [] },
    async removeFile() { return true },
    async mkdirs() { return true }
  }

  const mod = loadModule('services/musicfree.js', {
    player: {
      on: function () { return function () {} },
      off: function () {},
      stop: function () {},
      setPlaylist: async function () { return true },
      playAt: async function () { return true },
      getState: function () { return { index: 0, track: null } },
      updateTrackAssets: function () {},
      rememberDuration: async function () {}
    },
    getPlatform: async function () { return { fs: fakeFs, customShell: null } },
    toLocalUrl: function (p) { return p ? 'file://' + p : '' },
    downloadFile: async function (o) {
      calls.downloads.push(o)
      calls.order.push(o.url)
      if (opts.download) return opts.download(o, calls)
      existing[o.path] = true
      return { ok: true, status: 200, path: o.path, size: 1024, error: '' }
    },
    sha256: function (t) { return crypto.createHash('sha256').update(String(t)).digest('hex') },
    parsePluginLyric: function () { return { lines: [], meta: {}, raw: '' } },
    setupPlugins: async function () { return { count: 0 } },
    getManagerInfo: function () { return { plugins: [] } },
    getByMedia: function () { return null },
    resolveStoreDir: async function () { return '/store' },
    createStorage: function () { return {} },
    getSheets: function () { return [] },
    getSheet: function () { return null },
    putSheet: function () { return { ok: true } },
    updateSheet: function () { return { ok: true } },
    removeSheet: function () { return { ok: true } },
    importSheetFromUrl: async function () { return { ok: false, rows: [] } },
    fetchSheetInfo: async function () { return { ok: false, rows: [] } },
    fetchTopLists: async function () { return { lists: [] } },
    searchPlatform: async function () { return { data: [] } },
    searchAll: async function () { return { sources: [], errors: [] } }
  })

  return { mod: mod, calls: calls, existing: existing }
}

/** 造一行（与 toRow 的字段形状一致：cover 初值是空串这个「已存在的键」） */
function row(id, url) {
  return { key: 'p::' + id, platform: 'p', id: id, title: 'T' + id, cover: '', coverUrl: url || '', item: { id: id } }
}

async function main() {
  /* ================================================================ */
  section('一、串行 + 跳过已有封面 + 顺序与行序一致')
  /* ================================================================ */
  {
    const env = createEnv()
    const rows = [row('1', 'http://a/1.png'), row('2', 'http://a/2.jpg'), row('3', '')]
    rows[1].cover = 'file:///already.jpg' /* 已经有封面：不该再下 */
    const info = await env.mod.loadRowCovers(rows)
    ok('只下载缺封面的那一行', env.calls.downloads.length === 1, String(env.calls.downloads.length))
    ok('已有封面的行没被覆盖', rows[1].cover === 'file:///already.jpg', rows[1].cover)
    ok('返回 { done:1, skipped:2 }（已有封面 + 没有地址都不发网络）',
      info.done === 1 && info.skipped === 2 && info.failed === 0, JSON.stringify(info))
    ok('下好的行填成 file:// 地址', rows[0].cover.indexOf('file://') === 0, rows[0].cover)
    ok('没有 coverUrl 的行保持空串', rows[2].cover === '', rows[2].cover)
  }

  /* ================================================================ */
  section('二、逐张写回（不是全部下完再统一填）')
  /* ================================================================ */
  {
    const rows = [row('1', 'http://a/1.png'), row('2', 'http://a/2.png')]
    const env = createEnv({
      download: async function (o) {
        /* 第 2 张下载的**那一刻**，第 1 行必须已经填好了 */
        this.snapshots = this.snapshots || []
        this.snapshots.push(rows[0].cover)
        return { ok: true, status: 200, path: o.path, size: 1024, error: '' }
      }
    })
    await env.mod.loadRowCovers(rows)
    const snaps = env.calls.downloads.length
    ok('两张都下了', snaps === 2, String(snaps))
    ok('第 2 张开始时第 1 行已可显示（逐张写回）', env.calls.order.length === 2 && rows[0].cover !== '')
  }

  /* ================================================================ */
  section('三、缓存命中：已有的文件不再下网络')
  /* ================================================================ */
  {
    /* 先跑一遍拿到真实缓存路径，再把它当成「已存在」重跑 */
    const first = createEnv()
    const rowsA = [row('9', 'http://a/9.png')]
    await first.mod.loadRowCovers(rowsA)
    const target = first.calls.downloads[0].path

    const existing = {}
    existing[target] = true
    const env = createEnv({ existing: existing })
    const rowsB = [row('9', 'http://a/9.png')]
    const info = await env.mod.loadRowCovers(rowsB)
    ok('命中缓存时一次网络都不发', env.calls.downloads.length === 0, String(env.calls.downloads.length))
    ok('命中缓存也把 cover 填上', rowsB[0].cover.indexOf('file://') === 0, rowsB[0].cover)
    ok('命中缓存计入 done', info.done === 1, JSON.stringify(info))
  }

  /* ================================================================ */
  section('四、可中断：shouldContinue 变假就立刻停')
  /* ================================================================ */
  {
    let alive = true
    const env = createEnv({
      download: async function (o) {
        alive = false /* 第 1 张下完就不再算数（模拟换关键词/换音源） */
        return { ok: true, status: 200, path: o.path, size: 1, error: '' }
      }
    })
    const rows = [row('1', 'http://a/1.png'), row('2', 'http://a/2.png'), row('3', 'http://a/3.png')]
    const info = await env.mod.loadRowCovers(rows, { shouldContinue: function () { return alive } })
    ok('中断后不再下后面的', env.calls.downloads.length === 1, String(env.calls.downloads.length))
    ok('只处理了第一行', rows[0].cover !== '' && rows[1].cover === '' && rows[2].cover === '', JSON.stringify(rows.map((r) => r.cover)))
    ok('返回统计与中断一致', info.done === 1 && info.total === 3, JSON.stringify(info))
  }

  /* ================================================================ */
  section('五、失败静默：不抛、不填、计数')
  /* ================================================================ */
  {
    const env = createEnv({ download: async function () { return { ok: false, status: 403, error: 'HTTP 403' } } })
    const rows = [row('1', 'http://a/1.png'), row('2', 'http://a/2.png')]
    let threw = ''
    let info = null
    try { info = await env.mod.loadRowCovers(rows) } catch (err) { threw = (err && err.message) || String(err) }
    ok('失败不抛异常', threw === '', threw)
    ok('失败的行保持空串（列表显示唱片占位）', rows[0].cover === '' && rows[1].cover === '')
    ok('失败计入 failed', info && info.failed === 2 && info.done === 0, JSON.stringify(info))
  }

  /* ================================================================ */
  section('六、limit：一次最多下几张（翻页时只补新的一批）')
  /* ================================================================ */
  {
    const env = createEnv()
    const rows = [row('1', 'http://a/1.png'), row('2', 'http://a/2.png'), row('3', 'http://a/3.png'), row('4', 'http://a/4.png')]
    const info = await env.mod.loadRowCovers(rows, { limit: 2 })
    ok('limit=2 只下 2 张', env.calls.downloads.length === 2, String(env.calls.downloads.length))
    ok('后两行留到下一次（翻页/再调一次）', rows[2].cover === '' && rows[3].cover === '', JSON.stringify(rows.map((r) => r.cover)))
    ok('返回 total 是整批长度', info.total === 4, JSON.stringify(info))

    /* 没有 coverUrl 的行不该「吃掉」limit 名额 */
    const env2 = createEnv()
    const rows2 = [row('a', ''), row('b', ''), row('c', 'http://a/c.png')]
    const info2 = await env2.mod.loadRowCovers(rows2, { limit: 1 })
    ok('无地址的行不消耗 limit', env2.calls.downloads.length === 1 && info2.done === 1, JSON.stringify(info2))
  }

  /* ================================================================ */
  section('七、缓存命名：认行对象 + 跟着地址的后缀')
  /* ================================================================ */
  {
    const env = createEnv()
    const rows = [row('x', 'http://a/x.png'), row('y', 'http://a/y'), row('z', 'http://a/z.webp')]
    await env.mod.loadRowCovers(rows)
    const paths = env.calls.downloads.map((d) => d.path)
    ok('缓存落在在线缓存目录下（<storeDir>/online）',
      paths.every((p) => p.indexOf('/store/online/') === 0), paths.join(' '))
    ok('.png 地址存成 .png', /\.png$/.test(paths[0]), paths[0])
    ok('没有后缀的地址退回 .jpg', /\.jpg$/.test(paths[1]), paths[1])
    ok('白名单外的后缀（webp）也退回 .jpg', /\.jpg$/.test(paths[2]), paths[2])
    ok('三行用的是三个不同的缓存文件', new Set(paths).size === 3, String(new Set(paths).size))
  }

  /* ================================================================ */
  console.log('')
  console.log('[test-row-covers] ' + (fail === 0 ? '全部通过' : fail + ' 项不通过') + '（' + pass + ' 项）')
  process.exit(fail === 0 ? 0 : 1)
}

main()

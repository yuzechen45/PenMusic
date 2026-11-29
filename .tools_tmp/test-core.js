/**
 * 核心层测试：插件沙箱 / 五级取址回退 / 歌词 / 插件管理器 / 播放队列。
 *
 * 为什么要在这台机器上跑：这四层是全套音源功能的承重墙，而且**平台无关**
 * （只依赖注入进来的 stub），所以能在 Node 里把真实源码跑起来，不必装到机器上试。
 * 重点是三类容易被"看起来没问题"糊过去的地方：
 *
 *   1. 沙箱边界 —— 插件是 `new Function` 跑起来的第三方代码，
 *      require 白名单、userVariables、模块导出校验都得真的走通；
 *   2. 回退链 —— 缓存命中 / 重试一次 / NOT RETRY 不重试 / qualities 兜底，
 *      每一条都要能单独成立（少一条就是"某些歌放不了"）；
 *   3. 播放队列的两种交接 —— 整份列表交给播放器 vs 队列自己驱动，
 *      "播完切下一首"只能发生一次（重复切歌 = 一次播完跳两首）。
 *
 * 用法：node .tools_tmp/test-core.js      退出码 1 = 有用例不通过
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

/** 与 test-adapter.js 同一套加载器：剥掉 import/export，注入 stub，接回导出 */
function loadModule(relPath, stubs) {
  const file = path.join(__dirname, '..', 'ui', 'src', relPath)
  const raw = fs.readFileSync(file, 'utf8')

  const defaultMatch = raw.match(/^export default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/m)
  const defaultName = defaultMatch ? defaultMatch[1] : ''

  let js = raw
    .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
    /* `export default { ... }` 是多行对象字面量：只删这一行会把对象体孤零零留下 */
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
/* 公共 stub                                                          */
/* ================================================================== */

const hashMod = loadModule('vendor/hash.js', {})

/** 记录调用的 axios 门面（插件里 require('axios') 拿到的就是它） */
function createAxiosStub() {
  const calls = []
  function make(method) {
    return async function (url, body) {
      calls.push({ method: method, url: String(url), body: body })
      return { status: 200, data: 'DATA:' + url, headers: {} }
    }
  }
  return {
    calls: calls,
    get: make('get'),
    post: make('post'),
    put: make('put'),
    delete: make('delete'),
    create: function () { return this }
  }
}

const requireMod = loadModule('adapter/require.js', {
  axios: createAxiosStub(),
  hash: hashMod,
  qs: { stringify: function () { return '' }, parse: function () { return {} } },
  he: { decode: function (s) { return s } }
})

/* ================================================================== */
async function main() {
/* ================================================================== */
section('一、插件沙箱（core/plugin.js）')
/* ================================================================== */

const PLUGIN_A_CODE = [
  "var tries = {}",
  "module.exports = {",
  "  platform: 'test-src',",
  "  version: '1.2.3',",
  "  author: 'tester',",
  "  description: '测试音源',",
  "  srcUrl: 'http://example.com/test.js',",
  "  cacheControl: 'cache',",
  "  primaryKey: ['id'],",
  "  supportedSearchType: ['music'],",
  "  defaultSearchType: 'music',",
  "  userVariables: ['cookie'],",
  "  search: async function (query, page, type) {",
  "    var axios = require('axios')",
  "    var res = await axios.get('http://api/search?q=' + encodeURIComponent(query) + '&p=' + page + '&t=' + type)",
  "    var vars = env.getUserVariables()",
  "    return { isEnd: page >= 3, data: [{ id: 'a1', title: res.data + '|' + (vars.cookie || ''), artist: 'A' }] }",
  "  },",
  "  getMediaSource: async function (musicItem, quality) {",
  "    var key = String(musicItem.id)",
  "    tries[key] = (tries[key] || 0) + 1",
  "    if (musicItem.id === 'notretry') { var e = new Error('版权受限'); e.code = 'NOT RETRY'; throw e }",
  "    if (musicItem.id === 'transient' && tries[key] < 2) throw new Error('临时故障')",
  "    if (musicItem.id === 'always') throw new Error('一直失败')",
  "    return { url: 'http://cdn/' + musicItem.id + '.mp3?q=' + quality, headers: { referer: 'http://example.com' } }",
  "  },",
  "  getLyric: async function (musicItem) {",
  "    if (musicItem.id === 'word') return { rawLrc: '[00:01.00]甲乙', yrc: { lyric: '[1000,1000](1000,500,0)甲(1500,500,0)乙' }, tlyric: { lyric: '[00:01.00]AB' } }",
  "    if (musicItem.id === 'string') return '[00:02.00]字符串'",
  "    if (musicItem.id === 'alias') return { lrc: '[00:01.00]别名', tlyric: '[00:01.00]Alias' }",
  "    return { rawLrc: '[00:01.00]第一行\\n[00:03.50]第二行', translation: '[00:01.00]line1\\n[00:03.50]line2' }",
  "  },",
  "  __tries: function (id) { return tries[String(id)] || 0 }",
  "}"
].join('\n')

/*
 * 第二个插件：专门盯「插件没返回 isEnd」这一种。
 *
 * MusicFree 协议里 `isEnd` 不传时**默认为 true**（最后一页）。原来的实现写成
 * `!!(result && result.isEnd)`，缺失时算出 false = 「后面还有」，
 * 于是界面永远显示「加载更多」、点下去又发一次同样的请求再拼一次，
 * 列表越滚越长全是重复项。这里两条路（search / getMusicSheetInfo）都要盯住。
 * 顺带盯住歌单详情的字段名是 `musicList` 而不是 `data`。
 */
const PLUGIN_NO_ISEND_CODE = [
  "module.exports = {",
  "  platform: 'no-isend-src',",
  "  primaryKey: ['id'],",
  "  supportedSearchType: ['music'],",
  "  search: async function (q, p) {",
  "    return { data: [{ id: 'n' + p, title: 'N' + q }] }",
  "  },",
  "  getMusicSheetInfo: async function (sheetItem, page) {",
  "    return { musicList: [{ id: 'm' + page, title: 'M' + page }] }",
  "  },",
  "  getMediaSource: async function (item) { return { url: 'http://cdn/' + item.id + '.mp3' } }",
  "}"
].join('\n')

const pluginMod = loadModule('core/plugin.js', {
  createRequire: requireMod.createRequire,
  /*
   * 运行时补丁（URLSearchParams 那一套）由 test-polyfills.js 专门测 ——
   * 那边把 polyfills.js 和 plugin.js 放进**同一个沙箱**跑，才验得准
   * （补丁装的是 realm 的全局对象，跨 vm 装等于没装）。
   * 这里只需要它存在、别把沙箱测试带崩。
   */
  installPolyfills: function () { return [] },
  /* 同上：沙箱参数的补丁，这里给个空实现（真行为由 test-polyfills.js 验） */
  polyfillValues: function () { return {} }
})
const { createPlugin, PLUGIN_STATE } = pluginMod

const pluginA = createPlugin({
  code: PLUGIN_A_CODE,
  userVariables: { cookie: 'C=1' },
  appVersion: '1.1.1'
})
pluginA.mount()

ok('挂载成功', pluginA.state === PLUGIN_STATE.Mounted, pluginA.error)
ok('读出了 platform', pluginA.platform === 'test-src', pluginA.platform)
ok('读出了 version / author', pluginA.version === '1.2.3' && pluginA.author === 'tester')
ok('读出了 primaryKey', Array.isArray(pluginA.primaryKey) && pluginA.primaryKey[0] === 'id')
ok('supportedMethods 列出实现的方法',
  pluginA.supportedMethods().indexOf('search') >= 0 &&
  pluginA.supportedMethods().indexOf('getMediaSource') >= 0 &&
  pluginA.supportedMethods().indexOf('getTopLists') < 0,
  pluginA.supportedMethods().join(','))
ok('hasMethod 对未实现的方法返回 false', pluginA.hasMethod('getTopLists') === false)

const searchResult = await pluginA.search('晴天', 2, 'music')
ok('search 返回 data', Array.isArray(searchResult.data) && searchResult.data.length === 1)
ok('search 把 platform 补进条目', searchResult.data[0].platform === 'test-src')
ok('search 把主键声明补进条目',
  Array.isArray(searchResult.data[0].__primaryKey) && searchResult.data[0].__primaryKey[0] === 'id')
ok('search 透传 query / page / type 给插件',
  searchResult.data[0].title.indexOf('http://api/search?q=%E6%99%B4%E5%A4%A9&p=2&t=music') > 0,
  searchResult.data[0].title)
ok('search 里 env.getUserVariables() 拿得到用户变量',
  searchResult.data[0].title.indexOf('|C=1') > 0,
  searchResult.data[0].title)
ok('search 的 isEnd 透传', searchResult.isEnd === false)

/* ---- isEnd 的默认值：插件不写这个字段时必须当成「到底了」 ---- */

const pluginNoIsEnd = createPlugin({ code: PLUGIN_NO_ISEND_CODE, appVersion: '1.1.1' })
pluginNoIsEnd.mount()
ok('第二个插件挂上了', pluginNoIsEnd.state === PLUGIN_STATE.Mounted, pluginNoIsEnd.error)

const noIsEndSearch = await pluginNoIsEnd.search('随便', 1, 'music')
ok('插件不返回 isEnd 时按「到底了」处理（默认 true）', noIsEndSearch.isEnd === true)
ok('  顺带：data 照样拿得到', noIsEndSearch.data.length === 1)
ok('  顺带：platform 补上了', noIsEndSearch.data[0].platform === 'no-isend-src')

const noIsEndSheet = await pluginNoIsEnd.getMusicSheetInfo({ id: 's1' }, 1)
ok('歌单详情不返回 isEnd 时同样按「到底了」处理', noIsEndSheet.isEnd === true)
ok('歌单详情读的是 musicList 字段（不是 data）',
  Array.isArray(noIsEndSheet.data) && noIsEndSheet.data.length === 1 &&
  noIsEndSheet.data[0].title === 'M1',
  JSON.stringify(noIsEndSheet.data))
ok('歌单详情的条目也补了 platform', noIsEndSheet.data[0].platform === 'no-isend-src')

/* 显式给值时要如实透传（别把「还有下一页」也吞掉） */
const sheetIsEndFalse = createPlugin({
  code: PLUGIN_NO_ISEND_CODE.replace(
    "return { musicList: [{ id: 'm' + page, title: 'M' + page }] }",
    "return { isEnd: false, musicList: [{ id: 'm' + page, title: 'M' + page }] }"
  ),
  appVersion: '1.1.1'
})
sheetIsEndFalse.mount()
const sheetFalse = await sheetIsEndFalse.getMusicSheetInfo({ id: 's1' }, 1)
ok('插件显式写 isEnd:false 时如实返回 false（不被默认值盖掉）', sheetFalse.isEnd === false)

const searchIsEndFalse = createPlugin({
  code: PLUGIN_NO_ISEND_CODE.replace(
    "return { data: [{ id: 'n' + p, title: 'N' + q }] }",
    "return { isEnd: false, data: [{ id: 'n' + p, title: 'N' + q }] }"
  ),
  appVersion: '1.1.1'
})
searchIsEndFalse.mount()
const searchFalse = await searchIsEndFalse.search('x', 1, 'music')
ok('搜索显式写 isEnd:false 时同样如实返回', searchFalse.isEnd === false)

/* 没实现 getMusicSheetInfo 的插件：直接当「到底了 + 空列表」，不要去调 */
const noSheetMethod = await pluginA.getMusicSheetInfo({ id: 'x' }, 1)
ok('插件没实现 getMusicSheetInfo 时返回「到底了 + 空」',
  noSheetMethod.isEnd === true && Array.isArray(noSheetMethod.data) && noSheetMethod.data.length === 0)

/* ---- 五级回退 ---- */

const itemPlain = { id: 's1', platform: 'test-src' }
const src1 = await pluginA.getMediaSource(itemPlain, 'high')
ok('第 2 级：插件 getMediaSource 生效',
  src1.url === 'http://cdn/s1.mp3?q=high', src1.url)
ok('取址结果带回请求头', src1.headers && src1.headers.referer === 'http://example.com')

const src2 = await pluginA.getMediaSource(itemPlain, 'high')
ok('第 1 级：第二次命中缓存（fromCache）', src2.fromCache === true)

const src3 = await pluginA.getMediaSource(itemPlain, 'low')
ok('缓存按音质分开', src3.url === 'http://cdn/s1.mp3?q=low' && src3.fromCache !== true, src3.url)
ok('缓存条数 = 2', pluginMod.getMediaCacheSize() === 2, String(pluginMod.getMediaCacheSize()))
pluginMod.clearMediaCache()
ok('clearMediaCache 清空', pluginMod.getMediaCacheSize() === 0)

/* NOT RETRY：不重试，直接落到 qualities 兜底 */
const itemNoRetry = { id: 'notretry', platform: 'test-src', qualities: { standard: { url: 'http://fallback/n.mp3' } } }
const srcNoRetry = await pluginA.getMediaSource(itemNoRetry, 'standard')
ok('第 3 级：NOT RETRY 时用条目自带 qualities 兜底',
  srcNoRetry.url === 'http://fallback/n.mp3', srcNoRetry.url)
ok('NOT RETRY 只调用了一次（没有重试）',
  pluginA.instance.__tries('notretry') === 1,
  String(pluginA.instance.__tries('notretry')))

/* 临时故障：重试一次能成功 */
const itemTransient = { id: 'transient', platform: 'test-src' }
const srcTransient = await pluginA.getMediaSource(itemTransient, 'standard')
ok('第 4 级：普通错误重试一次后成功',
  srcTransient.url === 'http://cdn/transient.mp3?q=standard', srcTransient.url)
ok('普通错误确实重试了（共调用两次）',
  pluginA.instance.__tries('transient') === 2,
  String(pluginA.instance.__tries('transient')))

/* 一直失败：重试一次后仍失败 → 报错，且不会无限重试 */
let alwaysError = ''
try {
  await pluginA.getMediaSource({ id: 'always', platform: 'test-src' }, 'standard')
} catch (err) {
  alwaysError = (err && err.message) || ''
}
ok('一直失败时抛错', alwaysError.indexOf('没有取到播放地址') === 0, alwaysError)
ok('失败最多重试一次（共调用两次）',
  pluginA.instance.__tries('always') === 2,
  String(pluginA.instance.__tries('always')))

/* 插件没有 getMediaSource 方法 → qualities 兜底 */
const pluginNoSource = createPlugin({
  code: "module.exports = { platform: 'no-source', version: '1.0.0' }"
})
pluginNoSource.mount()
ok('没有 getMediaSource 的插件也能挂上', pluginNoSource.state === PLUGIN_STATE.Mounted)
const srcFallback = await pluginNoSource.getMediaSource(
  { id: 'x', platform: 'no-source', qualities: { high: { url: 'http://q/high.mp3' } } },
  'high'
)
ok('没有 getMediaSource 时走 qualities', srcFallback.url === 'http://q/high.mp3', srcFallback.url)

/* 全都没有 → 明确报错 */
let noSourceError = ''
try {
  await pluginNoSource.getMediaSource({ id: 'y', platform: 'no-source' }, 'standard')
} catch (err) {
  noSourceError = err && err.code
}
ok('取不到地址时抛 NO_MEDIA_SOURCE', noSourceError === 'NO_MEDIA_SOURCE', noSourceError)

/* no-cache 策略：不写缓存 */
const pluginNoCache = createPlugin({
  platform: 'nc',
  userVariables: {},
  code: [
    "module.exports = {",
    "  platform: 'nc',",
    "  cacheControl: 'no-cache',",
    "  getMediaSource: async function (item, q) { return { url: 'http://nc/' + item.id + '?t=' + Math.random() } }",
    "}"
  ].join('\n')
})
pluginNoCache.mount()
const cacheBefore = pluginMod.getMediaCacheSize()
const nc1 = await pluginNoCache.getMediaSource({ id: 'n1', platform: 'nc' }, 'standard')
const nc2 = await pluginNoCache.getMediaSource({ id: 'n1', platform: 'nc' }, 'standard')
ok('cacheControl=no-cache 时不走缓存', nc1.url !== nc2.url, nc1.url + ' / ' + nc2.url)
ok('no-cache 插件不往缓存里写',
  pluginMod.getMediaCacheSize() === cacheBefore,
  cacheBefore + ' -> ' + pluginMod.getMediaCacheSize())

/* 歌词 */
const lyric = await pluginA.getLyric({ id: 's1', platform: 'test-src' })
ok('getLyric 归一化 rawLrc / translation',
  lyric.rawLrc.indexOf('第一行') > 0 && lyric.translation.indexOf('line1') > 0)

/* 坏插件不该带崩列表 */
const pluginBad = createPlugin({ code: 'this is not javascript(((' })
pluginBad.mount()
ok('语法错误的插件落到 Error 状态', pluginBad.state === PLUGIN_STATE.Error)
ok('错误原因被记下来', !!pluginBad.error, pluginBad.error)

const pluginNoPlatform = createPlugin({ code: 'module.exports = { version: "1.0.0" }' })
pluginNoPlatform.mount()
ok('缺 platform 的插件被拒绝', pluginNoPlatform.state === PLUGIN_STATE.Error)

let callError = ''
try {
  await pluginBad.call('search', ['x', 1, 'music'])
} catch (err) {
  callError = err && err.message
}
ok('对坏插件调用方法会抛错（而不是静默返回）', callError.indexOf('插件未加载成功') === 0, callError)

/* ================================================================== */
section('二、歌词解析（core/lrcParser.js）')
/* ================================================================== */

/* lrcParser 只是 services/lyrics.js 的转发 + 补齐，所以把真实解析器注进去 */
/* services/lyrics.js 还依赖逐字解析器（QRC/YRC 的 `[毫秒,毫秒]` 行头只有它认得），同样注真的 */
const wordLyricsMod = loadModule('services/wordLyrics.js', {})
const lyricsMod = loadModule('services/lyrics.js', { parseWordLyric: wordLyricsMod.parseWordLyric })
const lrc = loadModule('core/lrcParser.js', {
  parseLrcBase: lyricsMod.parseLrc,
  findLyricIndexBase: lyricsMod.findLyricIndex,
  stripLrcTagsBase: lyricsMod.stripLrcTags
})

const parsed = lrc.parsePluginLyric({
  rawLrc: '[00:01.00]第一行\n[00:03.50]第二行',
  translation: '[00:01.00]line1\n[00:03.50]line2'
})
ok('插件歌词解析出两行', parsed.lines.length === 2, String(parsed.lines.length))
ok('行数相同 → 按行号贴上翻译',
  parsed.lines[0].trans === 'line1' && parsed.lines[1].trans === 'line2',
  JSON.stringify(parsed.lines.map(function (l) { return l.trans })))
ok('hasTranslation 为真', parsed.hasTranslation === true)
ok('hasTimeline 为真', parsed.hasTimeline === true)

const parsedTime = lrc.parsePluginLyric({
  rawLrc: '[00:01.00]A\n[00:03.50]B\n[00:06.00]C',
  translation: '[00:01.10]a\n[00:03.40]b'
})
ok('行数不同 → 按时间就近配对',
  parsedTime.lines[0].trans === 'a' && parsedTime.lines[1].trans === 'b' && !parsedTime.lines[2].trans,
  JSON.stringify(parsedTime.lines.map(function (l) { return l.trans })))

const parsedString = lrc.parsePluginLyric('[00:02.00]只有主歌词')
ok('纯字符串返回值也能解析', parsedString.lines.length === 1 && parsedString.lines[0].text === '只有主歌词')
ok('纯字符串没有翻译', parsedString.hasTranslation === false)

const parsedAlias = lrc.parsePluginLyric({ lyric: '[00:01.00]主', tlyric: '[00:01.00]译' })
ok('兼容 { lyric, tlyric } 字段', parsedAlias.lines[0].trans === '译', parsedAlias.lines[0].trans)

const adapterWord = await pluginA.getLyric({ id: 'word', platform: 'test-src' })
ok('插件adapter不丢嵌套逐字字段', adapterWord.yrc && typeof adapterWord.yrc.lyric === 'string')
const adapterParsed = lrc.parsePluginLyric(adapterWord)
ok('adapter到解析器全链优先真实逐字版', adapterParsed.lines[0].words && adapterParsed.lines[0].words.length === 2)
ok('nested tlyric翻译仍贴在逐字行', adapterParsed.lines[0].trans === 'AB')
ok('缓存/下载原文保持逐字格式', adapterParsed.raw === adapterWord.yrc.lyric)
const adapterString = lrc.parsePluginLyric(await pluginA.getLyric({ id: 'string', platform: 'test-src' }))
ok('adapter不丢字符串歌词', adapterString.lines[0].text === '字符串')
const adapterAlias = lrc.parsePluginLyric(await pluginA.getLyric({ id: 'alias', platform: 'test-src' }))
ok('adapter不丢lrc/tlyric别名', adapterAlias.lines[0].trans === 'Alias')
const wordQrc = '[1000,1000]甲(1000,500)乙(1500,500)'
for (const key of ['qrc', 'yrc', 'krc', 'ttml', 'wordLyric', 'rawLyric']) {
  const sibling = lrc.parsePluginLyric({ rawLrc: '[00:01.00]甲乙', [key]: wordQrc })
  ok(key + '候选按内容而非字段名择可信words', !!sibling.lines[0].words && sibling.raw === wordQrc)
}
const invalidRich = lrc.parsePluginLyric({ ttml: '<not-lyrics/>', qrc: {}, yrc: '', rawLrc: '[00:01.00]有效LRC' })
ok('坏rich候选不能遮住有效LRC', invalidRich.lines.length === 1 && invalidRich.lines[0].text === '有效LRC')
ok('不把对象转换成object Object', lrc.normalizePluginLyric({ lyric: {}, tlyric: {} }).rawLrc === '')
const plainTtml = '<tt><body><p begin="1s" end="2s"><span>甲</span> <span>乙</span>!</p></body></tt>'
const trustFallback = lrc.parsePluginLyric({ ttml: plainTtml, qrc: wordQrc })
ok('仅有整行时间的TTML不能冒充words抢优先权', trustFallback.raw === wordQrc)

const inline = lrc.parsePluginLyric('[00:01.00]主\n[00:01.00]译')
ok('同一时间戳两行 → 第二行当翻译（沿用现有解析器行为）',
  inline.lines.length === 1 && inline.lines[0].trans === '译',
  JSON.stringify(inline.lines))

const rebuilt = lrc.buildLrc(parsed.lines)
const reparsed = lrc.parseLrc(rebuilt)
ok('buildLrc 能往返', reparsed.lines.length === 2 &&
  Math.abs(reparsed.lines[1].time - 3.5) < 0.02,
  rebuilt)

const at = lrc.lyricAt(parsed.lines, 4)
ok('lyricAt 取到当前行（含翻译）', at.index === 1 && at.text === '第二行' && at.trans === 'line2',
  JSON.stringify(at))
ok('lyricAt 在第一句之前返回 -1', lrc.lyricAt(parsed.lines, 0.2).index === -1)

const plain = lrc.attachPlainTranslation(
  lrc.parseLrc('[00:01.00]A\n[00:02.00]B').lines, '甲\n乙')
ok('无时间戳的纯文本翻译按行贴', plain[0].trans === '甲' && plain[1].trans === '乙')

/* ================================================================== */
section('三、插件管理器（core/pluginManager.js）')
/* ================================================================== */

/** 内存文件系统：dirname / 目录表 / 文件表，行为按 POSIX 习惯 */
function createFakeFs(options) {
  const opts = options || {}
  const files = Object.create(null)
  const dirs = Object.create(null)
  const calls = { write: [], remove: [], list: [] }

  function dirOf(p) {
    const at = p.lastIndexOf('/')
    return at <= 0 ? '/' : p.slice(0, at)
  }

  return {
    files: files,
    dirs: dirs,
    calls: calls,
    async list(p) {
      calls.list.push(p)
      const out = []
      const prefix = p.charAt(p.length - 1) === '/' ? p : p + '/'
      Object.keys(files).forEach(function (f) {
        if (f.indexOf(prefix) !== 0) return
        const rest = f.slice(prefix.length)
        if (rest.indexOf('/') >= 0) return
        out.push({ name: rest, path: f, dir: false, size: files[f].length, mtime: 0 })
      })
      return out
    },
    async exists(p) { return files[p] !== undefined || dirs[p] === true || p === '/' },
    async readText(p) { return files[p] === undefined ? null : files[p] },
    async writeText(p, text) {
      calls.write.push(p)
      if (opts.readOnly) return false
      /* 只让某一段路径写不进去（用来验证候选目录的退让） */
      if (opts.readOnlyPreferred && p.indexOf(opts.readOnlyPreferred) === 0) return false
      files[p] = String(text)
      dirs[dirOf(p)] = true
      return true
    },
    async mkdirs(p) {
      if (opts.readOnlyPreferred && p.indexOf(opts.readOnlyPreferred) === 0) return false
      dirs[p] = true
      return true
    },
    async removeFile(p) {
      calls.remove.push(p)
      if (files[p] === undefined) return false
      delete files[p]
      return true
    }
  }
}

/** 组装一份「管理器 + 可断言的后端」 */
function createManagerEnv(options) {
  const opts = options || {}
  const fakeFs = createFakeFs(opts)
  const kv = Object.create(null)
  const downloads = { calls: [], responses: opts.responses || {} }
  const store = { dirResolved: false }

  const module = loadModule('core/pluginManager.js', {
    getPlatform: async function () { return { fs: fakeFs } },
    storeDir: function () { return store.dirResolved ? '/data/store' : '' },
    setValue: async function (key, value) { store.dirResolved = true; kv[key] = String(value); return true },
    getValue: async function (key) { store.dirResolved = true; return kv[key] },
    setJson: async function (key, value) { kv[key] = value; return true },
    getJson: async function (key, fallback) { return kv[key] === undefined ? fallback : kv[key] },
    /*
     * 装插件走的是原生「下载到文件」，所以这里模拟的也是它：
     * 往目标路径写内容（= 真机上 libcurl 干的事），并回报 ok/status/size。
     */
    downloadFile: async function (request) {
      downloads.calls.push({ url: String(request.url), path: String(request.path), sync: request.sync === true })
      if (opts.downloadFail) {
        return { ok: false, status: 403, path: String(request.path), size: 0, error: 'HTTP 403' }
      }
      const hit = downloads.responses[String(request.url)]
      if (hit === undefined) {
        return { ok: false, status: 404, path: String(request.path), size: 0, error: 'HTTP 404' }
      }
      /*
       * 下载**不受文件系统 stub 的只读开关影响** —— 真实世界里那是原生的 libcurl
       * 在写文件，和 FileShell.writeFile 是两码事。只读场景要验的是「下下来了，
       * 但应用自己写不进去时还能不能用」。
       */
      fakeFs.files[String(request.path)] = hit
      return { ok: true, status: 200, path: String(request.path), size: hit.length, error: '' }
    },
    createStorage: function (prefix) {
      return {
        prefix: prefix,
        getString: function () { return '' },
        set: function () { return true },
        setObject: function () { return true },
        getAllKeys: function () { return [] }
      }
    },
    loadStorage: async function () { return true },
    flushStorage: function () { return true },
    sha256: hashMod.sha256,
    createPlugin: createPlugin,
    PLUGIN_STATE: PLUGIN_STATE
  })

  module.__env = { fs: fakeFs, kv: kv, downloads: downloads, store: store }
  return module
}

const PLUGIN_B_CODE = [
  "module.exports = {",
  "  platform: 'zzz-src',",
  "  version: '2.0.0',",
  "  srcUrl: 'http://example.com/b.js',",
  "  search: async function (q, p) { return { isEnd: true, data: [{ id: 'b' + p, title: 'B' + q }] } },",
  "  getMediaSource: async function (item) { return { url: 'http://b/' + item.id + '.mp3' } }",
  "}"
].join('\n')

const PLUGIN_C_CODE = [
  "module.exports = {",
  "  platform: 'netease',",
  "  version: '3.0.0',",
  "  srcUrl: 'http://example.com/c.js',",
  "  search: async function (q, p) { return { isEnd: true, data: [{ id: 'c' + p, title: 'C' + q }] } }",
  "}"
].join('\n')

const mgrEnv = createManagerEnv({
  responses: {
    'http://example.com/b.js': PLUGIN_B_CODE,
    'http://example.com/c.js': PLUGIN_C_CODE,
    'http://example.com/bad.js': 'this is not javascript((('
  }
})
const mgr = mgrEnv

const setupEmpty = await mgr.setup()
ok('空目录 setup 正常', setupEmpty.count === 0 && setupEmpty.mounted === 0)
ok('插件目录 = /userdisk/musicfree（用户指定的可见路径）',
  setupEmpty.dir === '/userdisk/musicfree', setupEmpty.dir)
ok('首选目录被建出来了', mgrEnv.__env.fs.dirs['/userdisk/musicfree'] === true)
ok('落盘前先写过一次探针（确认可写）',
  mgrEnv.__env.fs.calls.write.indexOf('/userdisk/musicfree/.mlp-write-test') >= 0,
  mgrEnv.__env.fs.calls.write.join(','))

const installB = await mgr.installPluginFromUrl('http://example.com/b.js')
ok('从 URL 安装成功', installB.ok === true && installB.platform === 'zzz-src', JSON.stringify(installB))
const hashB = crypto.createHash('sha256').update(PLUGIN_B_CODE).digest('hex').slice(0, 16)
ok('文件名 = 源码 sha256 前 16 位',
  mgrEnv.__env.fs.files['/userdisk/musicfree/' + hashB + '.js'] === PLUGIN_B_CODE,
  Object.keys(mgrEnv.__env.fs.files).join(','))
ok('清单文件写出来了', !!mgrEnv.__env.fs.files['/userdisk/musicfree/index.json'])
ok('清单里记的是短指纹', installB.hash === hashB, installB.hash)
ok('安装走原生下载（不是 fetch）',
  mgrEnv.__env.downloads.calls.length === 1 &&
  mgrEnv.__env.downloads.calls[0].url === 'http://example.com/b.js',
  JSON.stringify(mgrEnv.__env.downloads.calls))
ok('下载用的是同步那条（不依赖事件，不会卡在「下载中」）',
  mgrEnv.__env.downloads.calls[0].sync === true)
ok('先下到 .incoming- 临时文件（下完才改成指纹名）',
  mgrEnv.__env.downloads.calls[0].path.indexOf('/userdisk/musicfree/.incoming-') === 0,
  mgrEnv.__env.downloads.calls[0].path)
ok('临时文件已清掉',
  Object.keys(mgrEnv.__env.fs.files).filter(function (f) { return f.indexOf('.incoming-') >= 0 }).length === 0,
  Object.keys(mgrEnv.__env.fs.files).join(','))

/* 安装过程的分步回报（界面据此显示进度，卡住时能看出卡在哪一步） */
const stages = []
const installStaged = await mgr.installPluginFromUrl('http://example.com/c.js', {
  onStage: function (text) { stages.push(text) }
})
ok('安装过程分步回报', installStaged.ok === true && stages.length >= 3, JSON.stringify(stages))
ok('第一步是「下载」', stages[0].indexOf('下载插件到') === 0, stages[0])
ok('最后一步是「写入」', stages[stages.length - 1].indexOf('写入') === 0, stages[stages.length - 1])

const installBDup = await mgr.installPluginFromUrl('http://example.com/b.js')
ok('同一份代码重复安装 → duplicated（不是错误）',
  installBDup.ok === true && installBDup.duplicated === true && installBDup.platform === 'zzz-src')
ok('重复安装没有多出文件',
  Object.keys(mgrEnv.__env.fs.files).filter(function (f) { return /\.js$/.test(f) }).length === 2)
ok('重复安装没有多出记录', mgr.getRecords().length === 2)

let badError = ''
try {
  await mgr.installPluginFromUrl('http://example.com/bad.js')
} catch (err) {
  badError = err && err.message
}
ok('坏插件装不上并说明原因', badError.indexOf('插件加载失败') === 0, badError)
ok('坏插件的临时文件被清掉',
  Object.keys(mgrEnv.__env.fs.files).filter(function (f) { return f.indexOf('.incoming-') >= 0 }).length === 0,
  Object.keys(mgrEnv.__env.fs.files).join(','))
ok('坏插件没有进清单', mgr.getRecords().length === 2)

/* 下载失败：报明确原因、不留垃圾 */
const failEnv = createManagerEnv({
  downloadFail: true,
  responses: { 'http://example.com/b.js': PLUGIN_B_CODE }
})
await failEnv.setup()
let dlError = ''
try {
  await failEnv.installPluginFromUrl('http://example.com/b.js')
} catch (err) {
  dlError = err && err.message
}
ok('下载失败时报出 HTTP 状态', dlError.indexOf('403') >= 0, dlError)
ok('下载失败时没有留下任何插件文件',
  Object.keys(failEnv.__env.fs.files).filter(function (f) { return /\.js$/.test(f) }).length === 0,
  Object.keys(failEnv.__env.fs.files).join(','))
ok('下载失败时清单里没有记录', failEnv.getRecords().length === 0)

/* 首选目录写不进去时要退回私有目录 */
const fallbackEnv = createManagerEnv({
  readOnlyPreferred: '/userdisk/musicfree',
  responses: { 'http://example.com/b.js': PLUGIN_B_CODE }
})
const fallbackInfo = await fallbackEnv.pluginDirInfo()
ok('首选目录不可写时换一个候选目录',
  fallbackInfo.dir !== '/userdisk/musicfree', fallbackInfo.dir)
ok('候选里仍然带着首选路径（诊断页要显示）',
  fallbackInfo.candidates[0] === '/userdisk/musicfree', JSON.stringify(fallbackInfo.candidates))
ok('退回的是数据目录下的 plugins',
  fallbackInfo.dir === '/data/store/plugins', fallbackInfo.dir)

/* 排序：内置顺序里 netease 优先 */
const sorted = mgr.getSortedSearchablePlugins()
ok('排序把 netease 排在前面',
  sorted.length === 2 && sorted[0].platform === 'netease',
  sorted.map(function (p) { return p.platform }).join(','))

/* 搜索聚合 */
const all = await mgr.searchAll('周杰伦', 1, 'music')
ok('searchAll 聚合两个音源', all.sources.length === 2, JSON.stringify(all.sources.map(function (s) { return s.platform })))
ok('searchAll 没有错误', all.errors.length === 0, JSON.stringify(all.errors))

/* 按条目找插件 */
ok('getByMedia 按 platform 命中', !!mgr.getByMedia({ id: 'x', platform: 'netease' }))
ok('getByMedia 对未知 platform 返回 null', mgr.getByMedia({ id: 'x', platform: 'nope' }) === null)
ok('getByMedia 对空条目返回 null', mgr.getByMedia(null) === null)

/* 启用/停用 */
await mgr.setPluginEnabled('zzz-src', false)
ok('停用后不在 enabled 列表里',
  mgr.getEnabledPlugins().length === 1 && mgr.getEnabledPlugins()[0].platform === 'netease')
ok('停用后也不在可搜索列表里', mgr.getSortedSearchablePlugins().length === 1)
const indexAfterDisable = JSON.parse(mgrEnv.__env.fs.files['/userdisk/musicfree/index.json'])
ok('停用状态落盘',
  indexAfterDisable.plugins.filter(function (p) { return p.enabled === false }).length === 1)
await mgr.setPluginEnabled('zzz-src', true)
ok('重新启用生效', mgr.getEnabledPlugins().length === 2)

/* 用户变量 */
await mgr.setUserVariables('netease', { cookie: 'MUSIC_U=abc' })
ok('用户变量读得回来', mgr.getUserVariables('netease').cookie === 'MUSIC_U=abc')
const indexAfterVars = JSON.parse(mgrEnv.__env.fs.files['/userdisk/musicfree/index.json'])
ok('用户变量落盘',
  indexAfterVars.plugins.filter(function (p) { return p.platform === 'netease' })[0].userVariables.cookie === 'MUSIC_U=abc')

/* 更新：内容没变 */
const noChange = await mgr.updatePlugin('netease')
ok('updatePlugin 内容未变时不重装', noChange.ok === true && noChange.updated === false, JSON.stringify(noChange))

/* 更新：内容变了（同 platform） */
const PLUGIN_C2 = PLUGIN_C_CODE.replace("version: '3.0.0'", "version: '3.1.0'")
const hashC = crypto.createHash('sha256').update(PLUGIN_C_CODE).digest('hex').slice(0, 16)
mgrEnv.__env.downloads.responses['http://example.com/c.js'] = PLUGIN_C2
const updated = await mgr.updatePlugin('netease')
ok('updatePlugin 内容变了会重装', updated.ok === true && updated.updated === true, JSON.stringify(updated))
ok('更新后只剩一条记录', mgr.getRecords().length === 2)
ok('更新后版本跟着变', mgr.getPlugin('netease').version === '3.1.0', mgr.getPlugin('netease').version)
const hashC2 = crypto.createHash('sha256').update(PLUGIN_C2).digest('hex').slice(0, 16)
ok('新文件在、旧文件已删',
  !!mgrEnv.__env.fs.files['/userdisk/musicfree/' + hashC2 + '.js'] &&
  !mgrEnv.__env.fs.files['/userdisk/musicfree/' + hashC + '.js'],
  Object.keys(mgrEnv.__env.fs.files).join(','))
ok('更新保住了用户变量', mgr.getUserVariables('netease').cookie === 'MUSIC_U=abc')
ok('更新没有留下临时文件',
  Object.keys(mgrEnv.__env.fs.files).filter(function (f) { return f.indexOf('.incoming-') >= 0 }).length === 0,
  Object.keys(mgrEnv.__env.fs.files).join(','))

/* 重启：refresh 后状态从磁盘读回来 */
await mgr.setPluginEnabled('netease', false)
const refreshed = await mgr.refresh()
ok('refresh 之后插件数不变', refreshed.count === 2, String(refreshed.count))
ok('refresh 之后仍然挂载成功', refreshed.mounted === 2, JSON.stringify(refreshed))
ok('停用状态经 refresh 后仍在',
  mgr.getEnabledPlugins().length === 1 && mgr.getEnabledPlugins()[0].platform === 'zzz-src',
  mgr.getEnabledPlugins().map(function (p) { return p.platform }).join(','))
await mgr.setPluginEnabled('netease', true)
ok('重新启用后两个都在', mgr.getEnabledPlugins().length === 2)

/* 清单丢了也能从目录恢复（写清单时断电的情形） */
delete mgrEnv.__env.fs.files['/userdisk/musicfree/index.json']
mgrEnv.__env.kv['mlp_plugin_index_v1'] = null
const recovered = await mgr.refresh()
ok('index.json 丢失时从目录恢复插件', recovered.count === 2, JSON.stringify(recovered.plugins))
ok('恢复出来的插件能用', !!mgr.getByMedia({ id: 'x', platform: 'netease' }))

/* 文件丢了 → 标 missing，但不从清单里抹掉 */
delete mgrEnv.__env.fs.files['/userdisk/musicfree/' + hashC2 + '.js']
const afterMissing = await mgr.refresh()
const missingRec = afterMissing.plugins.filter(function (p) { return p.platform === 'netease' })[0]
ok('插件文件丢失 → 记录标 missing', !!missingRec && missingRec.missing === true, JSON.stringify(missingRec))
ok('missing 的插件不进 enabled 列表',
  mgr.getEnabledPlugins().filter(function (p) { return p.platform === 'netease' }).length === 0)

/* 卸载 */
const uninstalled = await mgr.uninstallPlugin('zzz-src')
ok('卸载返回成功', uninstalled.ok === true && uninstalled.fileRemoved === true, JSON.stringify(uninstalled))
ok('卸载后记录只剩一条', mgr.getRecords().length === 1)
ok('卸载后插件文件没了', !mgrEnv.__env.fs.files['/userdisk/musicfree/' + hashB + '.js'])
ok('卸载后 getByMedia 找不到', mgr.getByMedia({ id: 'x', platform: 'zzz-src' }) === null)
ok('卸载不存在的插件返回 ok:false', (await mgr.uninstallPlugin('nope')).ok === false)

/* 只读文件系统：装不上盘也要能用（本次会话内存态） */
const roEnv = createManagerEnv({
  readOnly: true,
  responses: { 'http://example.com/b.js': PLUGIN_B_CODE }
})
await roEnv.setup()
const roInstall = await roEnv.installPluginFromUrl('http://example.com/b.js')
ok('文件系统只读时安装仍返回成功', roInstall.ok === true, JSON.stringify(roInstall))
ok('只读环境下插件在内存里可用', !!roEnv.getByMedia({ id: 'x', platform: 'zzz-src' }))

const info = mgr.getManagerInfo()
ok('getManagerInfo 统计齐备',
  info.count === 1 && typeof info.mounted === 'number' && typeof info.failed === 'number',
  JSON.stringify({ count: info.count, mounted: info.mounted, failed: info.failed }))

/*
 * ---------------------------------------------------------------
 * 导入歌单：不传 platform = 挨个试（谁认领算谁的）；传了 = 只问它一个。
 *
 * 两个插件都实现 importMusicSheet，而且**都认得同一条链接**，这样才验得出
 * 「指定音源时不会被别的音源半路认领走」—— 两边都认的场景里，谁抢到
 * 完全是插件顺序决定的，正是要排除的不确定。
 * ---------------------------------------------------------------
 */
/*
 * 注意：两个插件都**同时实现了 search** —— 因为 `getSortedImportablePlugins()`
 * 是从 `getSortedSearchablePlugins()` 里筛出来的，而后者要求插件实现 search。
 * 这是**当前实现的真实约束**（能搜的音源才谈得上导入），不是测试凑条件：
 * 只实现 importMusicSheet、不实现 search 的插件现在确实不会被列进去。
 */
const SHEET_PLUGIN_NE = [
  "module.exports = {",
  "  platform: 'netease',",
  "  version: '1.0.0',",
  "  srcUrl: 'http://example.com/ne.js',",
  "  search: async function (q, p) { return { isEnd: true, data: [] } },",
  "  importMusicSheet: async function (url) {",
  "    return [{ id: 'ne1', title: 'NE:' + url }]",
  "  }",
  "}"
].join('\n')
const SHEET_PLUGIN_QQ = [
  "module.exports = {",
  "  platform: 'qq',",
  "  version: '1.0.0',",
  "  srcUrl: 'http://example.com/qq.js',",
  "  search: async function (q, p) { return { isEnd: true, data: [] } },",
  "  importMusicSheet: async function (url) {",
  "    return [{ id: 'qq1', title: 'QQ:' + url }]",
  "  }",
  "}"
].join('\n')
/* 不实现 importMusicSheet 的：音源卡片上就不该出现「导入歌单」按钮 */
const SHEET_PLUGIN_BARE = [
  "module.exports = {",
  "  platform: 'bare-src',",
  "  version: '1.0.0',",
  "  srcUrl: 'http://example.com/bare.js',",
  "  search: async function (q, p) { return { isEnd: true, data: [] } }",
  "}"
].join('\n')

const sheetEnv = createManagerEnv({
  responses: {
    'http://example.com/ne.js': SHEET_PLUGIN_NE,
    'http://example.com/qq.js': SHEET_PLUGIN_QQ,
    'http://example.com/bare.js': SHEET_PLUGIN_BARE
  }
})
await sheetEnv.setup()
await sheetEnv.installPluginFromUrl('http://example.com/ne.js')
await sheetEnv.installPluginFromUrl('http://example.com/qq.js')
await sheetEnv.installPluginFromUrl('http://example.com/bare.js')

const importables = sheetEnv.getSortedImportablePlugins()
ok('只列出实现了 importMusicSheet 的音源（判定按钮显不显示的那一条）',
  importables.length === 2 &&
  importables.map(function (p) { return p.platform }).sort().join(',') === 'netease,qq',
  importables.map(function (p) { return p.platform }).join(','))

const sheetInfo = sheetEnv.getManagerInfo()
const bareInfo = sheetInfo.plugins.filter(function (p) { return p.platform === 'bare-src' })[0]
ok('getManagerInfo 里不支持的音源 methods 里没有 importMusicSheet（界面据此隐藏按钮）',
  !!bareInfo && bareInfo.methods.indexOf('importMusicSheet') < 0,
  bareInfo ? bareInfo.methods.join(',') : '(没有 bare-src)')
const neInfo = sheetInfo.plugins.filter(function (p) { return p.platform === 'netease' })[0]
ok('支持的音源 methods 里有 importMusicSheet',
  !!neInfo && neInfo.methods.indexOf('importMusicSheet') >= 0,
  neInfo ? neInfo.methods.join(',') : '(没有 netease)')

/* ---- 不传 platform：挨个试，第一个认领的算数 ---- */
const anyClaim = await sheetEnv.importSheetFromUrl('https://x/sheet')
ok('不传音源时导入成功', anyClaim.ok === true, anyClaim.error)
ok('认领的音源是实现了导入的那一个',
  anyClaim.platform === 'netease' || anyClaim.platform === 'qq', anyClaim.platform)
ok('曲目带上了认领音源的标记',
  anyClaim.rows[0].title.indexOf(anyClaim.platform === 'netease' ? 'NE:' : 'QQ:') === 0,
  anyClaim.rows[0].title)

/* ---- 传 platform：**只问那一个** ---- */
const pickQq = await sheetEnv.importSheetFromUrl('https://x/sheet', undefined, 'qq')
ok('指定音源导入成功', pickQq.ok === true, pickQq.error)
ok('认领的就是指定的那一个（没被别的音源抢走）', pickQq.platform === 'qq', pickQq.platform)
ok('曲目来自指定的那一个插件', pickQq.rows[0].title === 'QQ:https://x/sheet', pickQq.rows[0].title)

/* ---- 指定了不支持导入的音源：要明说，而不是偷偷换个音源试 ---- */
const pickBare = await sheetEnv.importSheetFromUrl('https://x/sheet', undefined, 'bare-src')
ok('指定不支持导入的音源时失败', pickBare.ok === false)
ok('失败原因是「这个音源不支持导入」，而不是含糊的一句',
  pickBare.error.indexOf('不支持导入歌单') >= 0, pickBare.error)
ok('失败信息里点明是哪个音源', pickBare.error.indexOf('bare-src') === 0, pickBare.error)
ok('这种情况下**没有**去问别人（失败就是失败）', pickBare.rows.length === 0)

/* ---- 指定一个不存在的音源 ---- */
const pickGhost = await sheetEnv.importSheetFromUrl('https://x/sheet', undefined, 'ghost-src')
ok('指定不存在的音源时失败', pickGhost.ok === false)
ok('失败原因说「没找到音源」', pickGhost.error.indexOf('没找到音源') >= 0, pickGhost.error)

/* ---- 空链接：两种情况都要挡住 ---- */
const emptyAny = await sheetEnv.importSheetFromUrl('   ')
ok('空链接（不指定音源）被挡住', emptyAny.ok === false && emptyAny.error.indexOf('粘贴') >= 0, emptyAny.error)
const emptyOne = await sheetEnv.importSheetFromUrl('   ', undefined, 'qq')
ok('空链接（指定音源）同样被挡住', emptyOne.ok === false && emptyOne.error.indexOf('粘贴') >= 0, emptyOne.error)

/*
 * ---------------------------------------------------------------
 * 报错要看得懂：`not a function` 这种消息里**没有标识符**。
 *
 * 起因是真机上「元力QQ」的报错：插件是打包压缩过的，
 * `axios({...})` 被 Babel 编成 `(0, _Zw.default)({...})`，QuickJS 对
 * 「把非函数当函数调」就只报三个词。离开插件上下文，这句话既看不出
 * 是哪个插件、也看不出哪一行 —— 当时排查了很久。
 *
 * 现在的约定：
 *   - 界面上那句话仍是 `<平台> 搜索失败：<原消息>`（不许被装饰）；
 *   - console.log 里换成 describePluginError 的结果：消息不透明时
 *     补上「插件自己那一层的第一个栈帧」。
 * ---------------------------------------------------------------
 */
const BOOM_PLUGIN = [
  "module.exports = {",
  "  platform: 'boom-src',",
  "  version: '1.0.0',",
  "  srcUrl: 'http://example.com/boom.js',",
  "  search: async function (q, p) {",
  "    const f = undefined",
  "    f()",
  "    return { isEnd: true, data: [] }",
  "  }",
  "}"
].join('\n')
const BIZ_PLUGIN = [
  "module.exports = {",
  "  platform: 'biz-src',",
  "  version: '1.0.0',",
  "  srcUrl: 'http://example.com/biz.js',",
  "  search: async function (q, p) { throw new Error('这个音源今天限流了') }",
  "}"
].join('\n')

const boomEnv = createManagerEnv({
  responses: {
    'http://example.com/boom.js': BOOM_PLUGIN,
    'http://example.com/biz.js': BIZ_PLUGIN
  }
})
await boomEnv.setup()
await boomEnv.installPluginFromUrl('http://example.com/boom.js')
await boomEnv.installPluginFromUrl('http://example.com/biz.js')

const boomLog = []
const realLog = console.log
console.log = function () {
  const parts = []
  for (let i = 0; i < arguments.length; i++) parts.push(String(arguments[i]))
  boomLog.push(parts.join(' '))
}
let boomErr = null
try {
  await boomEnv.searchPlatform('boom-src', '周杰伦', 1)
} catch (err) {
  boomErr = err
}
console.log = realLog

ok('单音源搜索失败会抛错（不是静默返回空）', !!boomErr)
ok('界面文案保持 `<平台> 搜索失败：<原消息>` 的形状',
  !!boomErr && boomErr.message.indexOf('boom-src 搜索失败：') === 0, boomErr && boomErr.message)
ok('界面文案里带着插件自己抛的那句话',
  !!boomErr && boomErr.message.indexOf('not a function') >= 0, boomErr && boomErr.message)
ok('日志里补上了是哪一行（不透明消息才补）',
  boomLog.join('\n').indexOf('@ ') >= 0 && boomLog.join('\n').indexOf('boom-src') >= 0,
  boomLog.join(' | '))
ok('日志里指出是哪个插件',
  boomLog.join('\n').indexOf('[pluginManager] 音源 boom-src 搜索失败') >= 0, boomLog.join(' | '))

/* 业务错误（插件自己写清楚了）就不该被加栈：原样透传 */
const bizLog = []
console.log = function () {
  const parts = []
  for (let i = 0; i < arguments.length; i++) parts.push(String(arguments[i]))
  bizLog.push(parts.join(' '))
}
let bizErr = null
try {
  await boomEnv.searchPlatform('biz-src', 'x', 1)
} catch (err) {
  bizErr = err
}
console.log = realLog
ok('插件自己写清楚的错误原样透传（不加栈、不改字）',
  !!bizErr && bizErr.message === 'biz-src 搜索失败：这个音源今天限流了', bizErr && bizErr.message)
ok('中文业务错误不进 describePluginError（日志里没有 @ 栈帧）',
  bizLog.join('\n').indexOf('@ ') < 0, bizLog.join(' | '))

/* 全音源模式：所有音源都失败时，聚合出来的那句话里要能看出是谁 */
let allErr = null
try {
  await boomEnv.searchAll('x', 1)
} catch (err) {
  allErr = err
}
ok('所有音源都失败时抛错', !!allErr)
ok('聚合错误里点出每个音源的名字',
  !!allErr && allErr.message.indexOf('boom-src') >= 0 && allErr.message.indexOf('biz-src') >= 0,
  allErr && allErr.message)
ok('聚合错误里也补了栈帧（不透明的那个）',
  !!allErr && allErr.message.indexOf('@ ') >= 0, allErr && allErr.message)

/* ================================================================== */
section('四、播放队列（core/trackQueue.js）')
/* ================================================================== */

const emitterMod = loadModule('utils/emitter.js', {})

/** 假的播放器引擎：既能当「整份列表交出去」的播放器，也能当「单曲引擎」 */
function createFakeAdapter(options) {
  const opts = options || {}
  const log = { loadList: [], load: [], play: [], seek: [], rate: [], next: 0, previous: 0, stop: 0 }
  const subscribers = []
  const player = {
    index: 0,
    position: 0,
    duration: 0,
    isPlaying: false,
    loading: false,
    error: '',
    hasTrack: false
  }

  function snapshotSource() {
    return {
      index: player.index,
      position: player.position,
      duration: player.duration,
      isPlaying: player.isPlaying,
      loading: player.loading,
      error: player.error
    }
  }
  function push() {
    const snap = snapshotSource()
    subscribers.slice().forEach(function (fn) { fn(snap) })
  }

  return {
    log: log,
    player: player,
    push: push,
    kind: 'fake.player',
    capabilities: {
      autoNext: false,
      seek: true,
      rate: true,
      playlist: opts.playlist !== false,
      headers: true
    },
    available: true,
    loadList: async function (tracks, index, autoPlay) {
      log.loadList.push({ tracks: tracks, index: index, autoPlay: autoPlay })
      player.index = index
      player.duration = Number(tracks[index] && tracks[index].duration) || 0
      player.position = 0
      player.hasTrack = true
      player.isPlaying = autoPlay !== false
      push()
      return true
    },
    load: async function (track, autoPlay) {
      log.load.push({ track: track, autoPlay: autoPlay })
      player.index = 0
      player.duration = Number(track.duration) || 0
      player.position = 0
      player.hasTrack = true
      player.isPlaying = autoPlay !== false
      push()
      return true
    },
    play: async function (index) {
      log.play.push(index)
      if (!player.hasTrack) return false
      player.isPlaying = true
      push()
      return true
    },
    pause: async function () {
      player.isPlaying = false
      push()
      return true
    },
    stop: async function () {
      log.stop++
      player.isPlaying = false
      player.position = 0
      push()
      return true
    },
    seek: async function (seconds) {
      log.seek.push(seconds)
      player.position = Number(seconds) || 0
      push()
      return true
    },
    setRate: async function (rate) {
      log.rate.push(rate)
      return true
    },
    next: async function () {
      log.next++
      player.index = Math.min(player.index + 1, 9)
      player.position = 0
      push()
      return true
    },
    previous: async function () {
      log.previous++
      player.index = Math.max(player.index - 1, 0)
      player.position = 0
      push()
      return true
    },
    poll: async function () { return snapshotSource() },
    subscribe: function (handler) {
      subscribers.push(handler)
      return function () {
        const at = subscribers.indexOf(handler)
        if (at >= 0) subscribers.splice(at, 1)
      }
    }
  }
}

/** 造一个队列（依赖全部 stub 掉） */
function createQueue(options) {
  const opts = options || {}
  const events = []
  const trackQueueMod = loadModule('core/trackQueue.js', {
    createEmitter: emitterMod.createEmitter,
    getByMedia: function (item) {
      if (opts.plugin === undefined) return null
      if (opts.plugin === null) return null
      return opts.plugin
    },
    setupPlugins: async function () { return { count: 1 } }
  })
  const queue = trackQueueMod.createTrackQueue(opts.queueOptions || {})
  ;['state', 'trackChanged', 'complete', 'player:complete', 'progress', 'error'].forEach(function (name) {
    queue.on(name, function (payload) { events.push({ name: name, payload: payload }) })
  })
  return { queue: queue, events: events, mod: trackQueueMod }
}

function namesOf(events) {
  return events.map(function (e) { return e.name }).join(',')
}
function countOf(events, name) {
  return events.filter(function (e) { return e.name === name }).length
}

const localTracks = [
  { path: '/music/a.mp3', title: 'A', artist: 'x', duration: 10 },
  { path: '/music/b.mp3', title: 'B', artist: 'y', duration: 20 }
]
const pluginTracks = [
  { id: 'p1', platform: 'test-src', title: 'P1' },
  { id: 'p2', platform: 'test-src', title: 'P2' }
]

/* ---- 交接方式一：整份列表交给播放器（本地曲目） ---- */

const playlistAdapter = createFakeAdapter({ playlist: true })
const caseA = createQueue({ queueOptions: { adapter: playlistAdapter, pollInterval: 20 } })
const qa = caseA.queue

const startedA = await qa.setList(localTracks, 0, true)
ok('本地列表起播成功', startedA === true)
ok('本地列表走「整份交接」', qa.getState().handoff === 'playlist', qa.getState().handoff)
ok('播放器拿到了整份列表（2 首）',
  playlistAdapter.log.loadList.length === 1 && playlistAdapter.log.loadList[0].tracks.length === 2,
  JSON.stringify(playlistAdapter.log.loadList.length))
ok('交接时带上起始下标', playlistAdapter.log.loadList[0].index === 0)
ok('状态是播放中', qa.getState().isPlaying === true)
ok('适配器信息可读', (await qa.getAdapterInfo()).kind === 'fake.player')

playlistAdapter.player.duration = 10
playlistAdapter.player.position = 0
playlistAdapter.player.isPlaying = true
playlistAdapter.push()
playlistAdapter.player.index = 1
playlistAdapter.player.position = 0
playlistAdapter.player.duration = 20
playlistAdapter.push()
await wait(10)
ok('播放器往前走了 → 队列跟上', qa.getIndex() === 1, String(qa.getIndex()))
ok('播放器往前走时补一个 complete', countOf(caseA.events, 'complete') === 1, namesOf(caseA.events))
ok('complete 带的是上一首',
  caseA.events.filter(function (e) { return e.name === 'complete' })[0].payload.track.title === 'A')

await qa.next()
await wait(10)
ok('整份交接时 next 用播放器自己的 next（不重复切）',
  playlistAdapter.log.next === 1 && playlistAdapter.log.loadList.length === 1,
  JSON.stringify(playlistAdapter.log.next))
await qa.previous()
ok('整份交接时 previous 同理', playlistAdapter.log.previous === 1)

/* ---- 交接方式二：插件条目 → 队列自己驱动 ---- */

const sourceCalls = []
const fakePlugin = {
  platform: 'test-src',
  getMediaSource: async function (item, quality) {
    sourceCalls.push({ id: item.id, quality: quality })
    return { url: 'http://cdn/' + item.id + '.mp3', headers: { referer: 'http://x' }, userAgent: 'UA' }
  }
}

const singleAdapter = createFakeAdapter({ playlist: true })
const caseB = createQueue({
  plugin: fakePlugin,
  queueOptions: { adapter: singleAdapter, pollInterval: 20, quality: 'high' }
})
const qb = caseB.queue

await qb.setList(pluginTracks, 0, true)
ok('插件条目走「单曲交接」', qb.getState().handoff === 'single', qb.getState().handoff)
ok('单曲交接只交当前这一首',
  singleAdapter.log.loadList.length === 0 && singleAdapter.log.load.length === 1,
  JSON.stringify({ list: singleAdapter.log.loadList.length, one: singleAdapter.log.load.length }))
ok('交给播放器的地址来自插件',
  singleAdapter.log.load[0].track.url === 'http://cdn/p1.mp3',
  singleAdapter.log.load[0].track.url)
ok('请求头一起交给播放器',
  singleAdapter.log.load[0].track.headers && singleAdapter.log.load[0].track.headers.referer === 'http://x')
ok('取址时带上了音质设置', sourceCalls[0].quality === 'high', JSON.stringify(sourceCalls))
ok('state.source 记下了解析结果', qb.getSource().url === 'http://cdn/p1.mp3')

/* 播完 → complete + 自动下一首 */
singleAdapter.player.isPlaying = true
singleAdapter.player.duration = 100
singleAdapter.player.position = 100
singleAdapter.player.isPlaying = false
singleAdapter.push()
await wait(20)

ok('播完发出 complete', countOf(caseB.events, 'complete') === 1, namesOf(caseB.events))
ok('同时还发了 player:complete（别名）', countOf(caseB.events, 'player:complete') === 1)
ok('播完自动切下一首', qb.getIndex() === 1, String(qb.getIndex()))
ok('第二首的地址也取过了',
  sourceCalls.length === 2 && sourceCalls[1].id === 'p2',
  JSON.stringify(sourceCalls))
ok('第二首真的交给了播放器',
  singleAdapter.log.load.length === 2 && singleAdapter.log.load[1].track.url === 'http://cdn/p2.mp3')
ok('播完只切一首（没有连跳）', countOf(caseB.events, 'trackChanged') === 2, namesOf(caseB.events))

/* 列表循环模式：最后一首播完回到第一首 */
qb.setMode('list_loop')
await wait(5)
singleAdapter.player.isPlaying = true
singleAdapter.player.duration = 100
singleAdapter.player.position = 100
singleAdapter.player.isPlaying = false
singleAdapter.push()
await wait(20)
ok('列表循环模式：最后一首播完回到第一首',
  qb.getIndex() === 0 && countOf(caseB.events, 'complete') === 2,
  String(qb.getIndex()) + ' / complete=' + countOf(caseB.events, 'complete'))

/* 顺序模式：最后一首播完停住 */
const seqAdapter = createFakeAdapter({ playlist: true })
const caseC = createQueue({
  plugin: fakePlugin,
  queueOptions: { adapter: seqAdapter, pollInterval: 20 }
})
const qc = caseC.queue
await qc.setList(pluginTracks, 1, true)
qc.setMode('list_seq')
await wait(5)
seqAdapter.player.isPlaying = true
seqAdapter.player.duration = 50
seqAdapter.player.position = 50
seqAdapter.player.isPlaying = false
seqAdapter.push()
await wait(20)
ok('顺序模式放完最后一首不再回到开头', qc.getIndex() === 1, String(qc.getIndex()))
ok('顺序模式放完最后一首停下', qc.getState().isPlaying === false)
ok('顺序模式也报了 complete', countOf(caseC.events, 'complete') === 1)

/* 单曲循环：播完重放同一首 */
const singleLoopAdapter = createFakeAdapter({ playlist: true })
const caseD = createQueue({
  plugin: fakePlugin,
  queueOptions: { adapter: singleLoopAdapter, pollInterval: 20 }
})
const qd = caseD.queue
await qd.setList(pluginTracks, 0, true)
qd.setMode('single')
await wait(5)
const loadsBefore = singleLoopAdapter.log.load.length
singleLoopAdapter.player.isPlaying = true
singleLoopAdapter.player.duration = 30
singleLoopAdapter.player.position = 30
singleLoopAdapter.player.isPlaying = false
singleLoopAdapter.push()
await wait(20)
ok('单曲循环：播完重放同一首',
  qd.getIndex() === 0 && singleLoopAdapter.log.load.length === loadsBefore + 1,
  String(qd.getIndex()))

/* 用户在播放中手动 next：不应被记成 complete */
const nextAdapter = createFakeAdapter({ playlist: true })
const caseE = createQueue({
  plugin: fakePlugin,
  queueOptions: { adapter: nextAdapter, pollInterval: 20 }
})
const qe = caseE.queue
await qe.setList(pluginTracks, 0, true)
await qe.next()
await wait(10)
ok('手动 next 走队列自己算下标', qe.getIndex() === 1, String(qe.getIndex()))
ok('手动 next 不算「播完」', countOf(caseE.events, 'complete') === 0, namesOf(caseE.events))

/* ---- 其它行为 ---- */

await qe.seek(12)
ok('seek 转给适配器', nextAdapter.log.seek[0] === 12, JSON.stringify(nextAdapter.log.seek))
ok('seek 之后位置同步', qe.getState().position === 12)

await qe.setRate(1.5)
ok('setRate 转给适配器', nextAdapter.log.rate[0] === 1.5, JSON.stringify(nextAdapter.log.rate))
ok('倍速记进状态', qe.getState().rate === 1.5)

await qe.pause()
ok('暂停后 isPlaying=false', qe.getState().isPlaying === false)
await qe.toggle()
ok('toggle 从暂停恢复', qe.getState().isPlaying === true)

const addedCount = await qe.add([{ id: 'p3', platform: 'test-src', title: 'P3' }])
ok('add 追加到队尾', addedCount === 3 && qe.getList()[2].title === 'P3')
await qe.addNext([{ id: 'p4', platform: 'test-src', title: 'P4' }])
ok('addNext 插到当前曲目后面', qe.getList()[2].title === 'P4', qe.getList().map(function (t) { return t.title }).join(','))
await qe.removeAt(2)
ok('removeAt 删掉指定位置', qe.getList().length === 3 && qe.getList()[2].title === 'P3')

/* 取址失败：错误的曲目不能把队列搞挂 */
const failAdapter = createFakeAdapter({ playlist: true })
const failCase = createQueue({
  plugin: {
    platform: 'broken',
    getMediaSource: async function () { throw new Error('接口 403') }
  },
  queueOptions: { adapter: failAdapter, pollInterval: 20 }
})
const qf = failCase.queue
const failPlay = await qf.setList([{ id: 'z1', platform: 'broken', title: 'Z' }], 0, true)
ok('取址失败时 setList 返回 false', failPlay === false)
ok('取址失败时发出 error 事件', countOf(failCase.events, 'error') === 1, namesOf(failCase.events))
ok('错误信息里带上了插件给的原因',
  qf.getState().error.indexOf('接口 403') >= 0, qf.getState().error)
ok('取址失败没有留下 loading', qf.getState().loading === false)

/* 找不到插件 */
const noPluginCase = createQueue({
  plugin: null,
  queueOptions: { adapter: createFakeAdapter({ playlist: true }), pollInterval: 20 }
})
await noPluginCase.queue.setList([{ id: 'z2', platform: 'ghost', title: 'G' }], 0, true)
ok('找不到音源插件时提示明确',
  noPluginCase.queue.getState().error.indexOf('音源插件') >= 0,
  noPluginCase.queue.getState().error)

/* mediaResolver 自定义取址 */
const customCase = createQueue({
  plugin: null,
  queueOptions: {
    adapter: createFakeAdapter({ playlist: true }),
    pollInterval: 20,
    mediaResolver: async function (track) { return { url: 'file://' + track.title + '.flac', headers: null } }
  }
})
await customCase.queue.setList([{ id: 'c1', platform: 'whatever', title: 'My' }], 0, true)
ok('mediaResolver 可以完全接管取址',
  customCase.queue.getState().source.url === 'file://My.flac',
  customCase.queue.getState().source.url)

/* 没有任何播放能力时的降级：noop 适配器 */
const noopCase = createQueue({ queueOptions: { adapter: 'custom', pollInterval: 20 } })
const noopInfo = await noopCase.queue.getAdapterInfo()
ok('拿不到 custom.Player 时降级成 noop 适配器',
  noopInfo.kind === 'noop' && noopInfo.available === false, JSON.stringify(noopInfo))
ok('noop 适配器说明了原因',
  noopInfo.reason.indexOf('custom.Player') >= 0, noopInfo.reason)
const noopPlay = await noopCase.queue.setList(
  [{ path: '/music/a.mp3', title: 'A', duration: 3 }], 0, true)
ok('noop 适配器下播放返回 false 而不是抛异常', noopPlay === false)
ok('noop 适配器下也有错误提示', noopCase.queue.getState().error.length > 0)

/* dispose 之后不再发事件 */
const disposeCase = createQueue({
  plugin: fakePlugin,
  queueOptions: { adapter: createFakeAdapter({ playlist: true }), pollInterval: 20 }
})
await disposeCase.queue.setList(pluginTracks, 0, true)
disposeCase.queue.dispose()
const eventsAfterDispose = disposeCase.events.length
await wait(60)
ok('dispose 之后轮询停止', disposeCase.events.length === eventsAfterDispose,
  eventsAfterDispose + ' -> ' + disposeCase.events.length)

}

/* ================================================================== */
Promise.resolve()
  .then(main)
  .then(function () {
    console.log('')
    console.log('')
    console.log(fail === 0
      ? '[test-core] 全部通过（' + pass + ' 项）'
      : '[test-core] ' + fail + ' 项不通过（通过 ' + pass + '）')
    process.exit(fail === 0 ? 0 : 1)
  })
  .catch(function (err) {
    console.error('测试自身出错：', err)
    process.exit(2)
  })

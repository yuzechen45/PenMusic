/**
 * 运行时补丁测试（core/polyfills.js）。
 *
 * 起因（真机上报回来的）：
 *   所有音源都搜失败了 —— リ-QQ: 'URLSearchParams' is not defined
 * 插件本身没问题，是 QuickJS 20200705 里没有这个全局对象。
 *
 * 判定标准很硬：**拿 Node 自己的 URLSearchParams / URL 当对照**，
 * 逐条比对编码与解析结果 —— 插件就是拿它拼请求参数的，
 * 差一个字符（比如空格该编成 `+` 还是 `%20`）就可能被服务端拒。
 *
 * 用法：node .tools_tmp/test-polyfills.js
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
    TypeError: TypeError,
    Symbol: Symbol,
    Uint8Array: Uint8Array,
    isFinite: isFinite,
    isNaN: isNaN,
    encodeURIComponent: encodeURIComponent,
    decodeURIComponent: decodeURIComponent
  }, stubs || {})
  sandbox.global = sandbox
  vm.runInNewContext(js, sandbox, { filename: relPath })
  return sandbox.module.exports
}

async function main() {
/* ================================================================== */
section('一、URLSearchParams：与 Node 的实现逐条对照')
/* ================================================================== */

/** 自带摘要库（补丁里的 crypto 用它，插件里的 crypto-js 也用它） */
const hashMod = loadModule('vendor/hash.js', {})

const mod = loadModule('core/polyfills.js', { hashLib: hashMod })
const installed = mod.installPolyfills()
ok('installPolyfills 返回装了哪些', Array.isArray(installed), JSON.stringify(installed))

/* 这个 vm 沙箱里没有 URLSearchParams，所以补丁应该把它装上 */
const URLSearchParamsImpl = globalThis.URLSearchParams

/* 在 vm 里跑补丁实现，拿它的结果和 Node 的比 */
function ours(init) {
  const factory = mod.URLSearchParamsPolyfill || mod.default.URLSearchParamsPolyfill
  return factory(init)
}
const factory = mod.URLSearchParamsPolyfill || (mod.default && mod.default.URLSearchParamsPolyfill)
ok('能拿到 URLSearchParams 实现', typeof factory === 'function')

/** 编码/解析的关键用例：全部与 Node 的 URLSearchParams 逐字对照 */
const CASES = [
  '',
  'a=1',
  'a=1&b=2',
  'q=%E6%99%B4%E5%A4%A9',
  'q=晴天',                       /* 原文里的中文（未编码） */
  'q=a b',                        /* 空格：应当是 `+` */
  'q=a+b',                        /* `+` 应当解回空格 */
  'q=a%20b',
  'tags=a&tags=b&tags=c',
  'empty=&x=',
  'novalue',
  '=empty',
  'a=!*()~\'',                    /* 这几个字符的转义最容易写错 */
  'q=%E4%B8%AD%20%E6%96%87',
  'x=1&x=2&y=3',
  'q=100%25',
  'a=1&b=2&c=3&d=4&e=5&f=6&g=7&h=8&i=9&j=10'
]

let same = 0
for (const input of CASES) {
  const a = new URLSearchParamsImpl(input).toString()
  const b = ours(input).toString()
  if (a === b) same++
  else console.log('  XX   toString 不一致：' + JSON.stringify(input) + '  Node=' + a + '  我们=' + b)
}
ok('toString 与 Node 完全一致（' + CASES.length + ' 个用例）', same === CASES.length,
  same + '/' + CASES.length)

/* get / getAll / has */
const p1 = ours('tags=a&tags=b&q=x+y')
ok('get 解回空格', p1.get('q') === 'x y', JSON.stringify(p1.get('q')))
ok('getAll 按顺序返回', JSON.stringify(p1.getAll('tags')) === JSON.stringify(['a', 'b']))
ok('get 取不到返回 null', p1.get('nope') === null)
ok('has', p1.has('tags') === true && p1.has('nope') === false)

/* set / append / delete 的语义（与 Node 对照） */
function compareOps(build) {
  const node = new URLSearchParamsImpl('a=1&b=2&a=3')
  const mine = ours('a=1&b=2&a=3')
  build(node)
  build(mine)
  return { node: node.toString(), mine: mine.toString() }
}
let r = compareOps(function (p) { p.set('a', '9') })
ok('set 替换第一个、删掉其余（与 Node 一致）', r.node === r.mine, JSON.stringify(r))
r = compareOps(function (p) { p.append('a', '9') })
ok('append 追加（与 Node 一致）', r.node === r.mine, JSON.stringify(r))
r = compareOps(function (p) { p.delete('a') })
ok('delete 删干净（与 Node 一致）', r.node === r.mine, JSON.stringify(r))
r = compareOps(function (p) { p.set('c', '新') })
ok('set 新键 + 中文编码（与 Node 一致）', r.node === r.mine, JSON.stringify(r))

/* sort */
const s1 = ours('b=2&a=1&c=3&a=0')
const s2 = new URLSearchParamsImpl('b=2&a=1&c=3&a=0')
s1.sort(); s2.sort()
ok('sort 按 key 稳定排序（与 Node 一致）', s1.toString() === s2.toString(), s1.toString())

/* 对象 / 数组初始化 */
const o1 = ours({ a: 1, b: '中' })
const o2 = new URLSearchParamsImpl({ a: 1, b: '中' })
ok('对象初始化（与 Node 一致）', o1.toString() === o2.toString(), o1.toString() + ' / ' + o2.toString())
const arr1 = ours([['a', '1'], ['b', '2']])
const arr2 = new URLSearchParamsImpl([['a', '1'], ['b', '2']])
ok('数组初始化（与 Node 一致）', arr1.toString() === arr2.toString())

/* forEach 与迭代器 */
const seenKeys = []
ours('a=1&b=2').forEach(function (value, key) { seenKeys.push(key + '=' + value) })
ok('forEach 回调参数是 (value, key)', seenKeys.join(',') === 'a=1,b=2', seenKeys.join(','))
const entries = []
const it = ours('a=1&b=2').entries()
for (let step = it.next(); !step.done; step = it.next()) entries.push(step.value)
ok('entries() 迭代器可用', JSON.stringify(entries) === JSON.stringify([['a', '1'], ['b', '2']]))

/* ================================================================== */
section('二、URL：与 Node 的 URL 对照')
/* ================================================================== */

const URLFactory = mod.URLPolyfill
const URLImpl = globalThis.URL

const URL_CASES = [
  'https://example.com',
  'https://example.com/',
  'https://example.com/a/b?c=1&d=2#hash',
  'http://user:pass@example.com:8080/path?q=%E4%B8%AD#h',
  'https://cdn.example.com/song.mp3?token=abc%3D%3D&x=1',
  'https://example.com/path with space?q=a b',
  'ftp://files.example.com/pub/file.txt',
  'https://example.com/a/b/c/'
]

let urlSame = 0
const urlFields = ['protocol', 'hostname', 'port', 'pathname', 'search', 'hash']
for (const input of URL_CASES) {
  const a = new URLImpl(input)
  const b = URLFactory(input)
  const bad = urlFields.filter(function (f) { return String(a[f]) !== String(b[f]) })
  if (!bad.length && a.href === b.href) urlSame++
  else {
    console.log('  XX   URL 不一致：' + JSON.stringify(input))
    console.log('        Node: ' + JSON.stringify({ href: a.href, protocol: a.protocol, hostname: a.hostname, port: a.port, pathname: a.pathname, search: a.search, hash: a.hash }))
    console.log('        我们: ' + JSON.stringify({ href: b.href, protocol: b.protocol, hostname: b.hostname, port: b.port, pathname: b.pathname, search: b.search, hash: b.hash }))
  }
}
ok('URL 解析与 Node 一致（' + URL_CASES.length + ' 个用例，含 host/port/userinfo/query/hash）',
  urlSame === URL_CASES.length, urlSame + '/' + URL_CASES.length)

const u = URLFactory('https://example.com/a/b?c=1&d=2#hash')
ok('searchParams 能从 URL 里取出来用', u.searchParams.get('c') === '1', u.searchParams.get('c'))
ok('origin 正确', u.origin === 'https://example.com', u.origin)
ok('host 带端口时是 host:port',
  URLFactory('http://a.com:8080/x').host === 'a.com:8080',
  URLFactory('http://a.com:8080/x').host)
ok('toString = href', u.toString() === u.href)

/* 相对地址解析（插件拼接口地址时会用到） */
const rel = [
  ['/api/v1/song', 'https://example.com/base/page', 'https://example.com/api/v1/song'],
  ['song?id=1', 'https://example.com/api/v1/', 'https://example.com/api/v1/song?id=1'],
  ['../other', 'https://example.com/api/v1/page', 'https://example.com/api/other'],
  ['?page=2', 'https://example.com/api/v1/?x=1', 'https://example.com/api/v1/?page=2'],
  ['#top', 'https://example.com/api/v1/?x=1', 'https://example.com/api/v1/?x=1#top']
]
let relOk = 0
for (const item of rel) {
  const mine = URLFactory(item[0], item[1]).href
  const node = new URLImpl(item[0], item[1]).href
  if (mine === node) relOk++
  else console.log('  XX   相对地址不一致：' + JSON.stringify(item) + '  Node=' + node + '  我们=' + mine)
}
ok('相对地址解析与 Node 一致（' + rel.length + ' 个用例）', relOk === rel.length, relOk + '/' + rel.length)

let threw = false
try {
  URLFactory('not a url')
} catch (err) {
  threw = err instanceof TypeError
}
ok('没有 base 的非法地址抛 TypeError（插件会 try/catch 它）', threw === true)

/* ---- 赋值行为：插件最常见的写法就是「拼好 query 再赋给 u.search」---- */
const setCases = [
  ['search', '?a=1&b=2', function (u, v) { u.search = v }],
  ['search', 'a=1', function (u, v) { u.search = v }],
  ['search', '', function (u, v) { u.search = v }],
  ['hash', 'top', function (u, v) { u.hash = v }],
  ['hash', '#top', function (u, v) { u.hash = v }],
  ['pathname', 'x/y', function (u, v) { u.pathname = v }],
  ['pathname', '/x/y', function (u, v) { u.pathname = v }],
  ['host', 'other.com:99', function (u, v) { u.host = v }],
  ['port', '8443', function (u, v) { u.port = v }],
  ['protocol', 'http:', function (u, v) { u.protocol = v }]
]
let setOk = 0
for (const item of setCases) {
  const nodeUrl = new URLImpl('https://example.com/p?x=1#h')
  const mineUrl = URLFactory('https://example.com/p?x=1#h')
  item[2](nodeUrl, item[1])
  item[2](mineUrl, item[1])
  if (nodeUrl.href === mineUrl.href) setOk++
  else {
    console.log('  XX   赋值 ' + item[0] + '=' + JSON.stringify(item[1]) +
      ' 后 href 不一致：Node=' + nodeUrl.href + '  我们=' + mineUrl.href)
  }
}
ok('属性赋值后 href 与 Node 一致（' + setCases.length + ' 个用例）', setOk === setCases.length,
  setOk + '/' + setCases.length)

const reassign = URLFactory('https://a.com/x')
reassign.href = 'http://b.com:81/y?z=1#w'
ok('整体赋 href 会重新解析',
  reassign.href === 'http://b.com:81/y?z=1#w' && reassign.hostname === 'b.com' && reassign.port === '81',
  reassign.href)

/* ================================================================== */
section('三、其它补丁（btoa/atob、TextEncoder/TextDecoder、内建方法）')
/* ================================================================== */

const btoaImpl = mod.base64Encode || (mod.default && mod.default.base64Encode)
const atobImpl = mod.base64Decode || (mod.default && mod.default.base64Decode)
/* btoa 按规范只吃「一字符一字节」的字符串，所以对照用例都用字节安全的内容 */
const samples = ['', 'a', 'ab', 'abc', 'hello world', '{"a":1}', 'ÿþ', 'basic dXNlcjpwYXNz']
let b64Ok = 0
for (const s of samples) {
  if (btoaImpl(s) === Buffer.from(s, 'latin1').toString('base64') &&
      atobImpl(btoaImpl(s)) === s) b64Ok++
  else console.log('  XX   base64 不一致：' + JSON.stringify(s) + ' -> ' + btoaImpl(s))
}
ok('base64 与 Node 一致（' + samples.length + ' 个用例，含 Latin-1 边界）', b64Ok === samples.length,
  b64Ok + '/' + samples.length)

let btoaThrew = false
try {
  btoaImpl('中文')
} catch (err) {
  btoaThrew = true
}
ok('中文调 btoa 会明确抛错（不静默按低字节截断）', btoaThrew === true)

/* TextEncoder 编出来的字节再 base64，是插件处理中文的正路 */
const encoderForB64 = mod.makeTextEncoder()
const enc = new encoderForB64()
const bytesForB64 = enc.encode('中文')
ok('TextEncoder 编出的字节与 Node 一致',
  Buffer.from(bytesForB64).toString('hex') === Buffer.from('中文', 'utf8').toString('hex'),
  Buffer.from(bytesForB64).toString('hex'))
ok('字节 -> base64 -> 还原，中文无损',
  Buffer.from(atobImpl(btoaImpl(Array.prototype.map.call(bytesForB64, function (b) {
    return String.fromCharCode(b)
  }).join(''))), 'latin1').toString('utf8') === '中文')

/* TextDecoder */
const decoderForTest = mod.makeTextDecoder()
const dec = new decoderForTest('utf-8')
ok('TextDecoder 解回中文',
  dec.decode(bytesForB64) === '中文',
  dec.decode(bytesForB64))
ok('TextDecoder 解 emoji（4 字节序列）',
  dec.decode(new encoderForB64().encode('a😀b')) === 'a😀b',
  dec.decode(new encoderForB64().encode('a😀b')))

/*
 * 说明：这里**不模拟「老引擎」去删内建方法** —— 第一版就是那么写的，
 * 结果在宿主 Node 的 Promise/Object 上删了一把（沙箱里传的是宿主对象），
 * 反倒把测试环境自己弄脏了。要验「只补缺的」，看下面这条就够了。
 */
const installedHere = mod.installPolyfills()
ok('宿主环境里已有这些实现时不重复安装（只补缺的）', installedHere.length === 0, JSON.stringify(installedHere))

/* ================================================================== */
section('四、插件沙箱里确实能用到（模拟真机报错那一条路径）')
/* ================================================================== */

/*
 * 关键点：`core/plugin.js` 与 `core/polyfills.js` 在**同一个 realm** 里
 * （打包后就是一个 bundle），补丁装的是这个 realm 的全局对象，
 * 插件代码（`new Function`）也在同一个 realm 里跑，所以能看见。
 *
 * 第一版测试分别加载两个模块（各自一个 vm），补丁装到了**另一个 vm** 上，
 * 于是插件照样报 `URLSearchParams is not defined` —— 那是测试写法的问题，
 * 不是实现的问题。所以这里把两个模块放进**同一个沙箱**再测。
 */
function loadTogether(relPaths, stubs, exportFrom) {
  const sandbox = Object.assign({
    module: { exports: {} },
    console: console,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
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
    TypeError: TypeError,
    Symbol: Symbol,
    Uint8Array: Uint8Array,
    isFinite: isFinite,
    isNaN: isNaN,
    encodeURIComponent: encodeURIComponent,
    decodeURIComponent: decodeURIComponent
  }, stubs || {})
  sandbox.global = sandbox

  let last = null
  for (const rel of relPaths) {
    const file = path.join(__dirname, '..', 'ui', 'src', rel)
    const raw = fs.readFileSync(file, 'utf8')
    const js = raw
      .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
      .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
      .replace(/^export default\s*\{/m, 'var __defaultObject = {')
      .replace(/^export default[^\n]*$/gm, '')
      .replace(/\bexport\s*\{[^}]*\}\s*;?/g, '')

    const names = []
    const seen = Object.create(null)
    const collect = (re) => {
      let m
      while ((m = re.exec(js)) !== null) {
        if (!seen[m[1]]) { seen[m[1]] = true; names.push(m[1]) }
      }
    }
    collect(/^(?:async\s+)?function\s+(\w+)/gm)
    collect(/^(?:const|let|var)\s+(\w+)\s*=/gm)

    const lines = names.map((n) => JSON.stringify(n) + ': ' + n).join(', ')
    const tail = '\n;(function(){var __e = {' + lines + '};' +
      'if (typeof __defaultObject !== "undefined") { for (var k in __defaultObject) { if (!(k in __e)) __e[k] = __defaultObject[k]; } }' +
      'module.exports = __e;})();\n'

    vm.runInContext(raw ? js + tail : '', vm.createContext(sandbox), { filename: rel })
    last = sandbox.module.exports
    /* 下一个模块要能 import 到上一个模块的导出：把它们挂到沙箱全局上 */
    const keys = Object.keys(last)
    for (const k of keys) sandbox[k] = last[k]
    sandbox.module = { exports: {} }
  }
  void exportFrom
  return last
}

const together = loadTogether(['core/polyfills.js', 'core/plugin.js'], {
  /* 两个模块的 import 都被剥掉了，这里把它们的依赖补进同一个沙箱 */
  hashLib: hashMod,
  createRequire: function () { return function () { return {} } }
})

/* 插件的 search 里就用 URLSearchParams —— 真机上正是这一步炸的 */
const PLUGIN_CODE = [
  "module.exports = {",
  "  platform: 'url-test',",
  "  search: async function (query, page) {",
  "    var params = new URLSearchParams()",
  "    params.append('q', query)",
  "    params.append('page', String(page))",
  "    params.append('type', 'music')",
  "    var u = new URL('https://api.example.com/search')",
  "    u.search = params.toString()",
  "    return { isEnd: true, data: [{ id: '1', title: u.href, artist: params.get('q') }] }",
  "  }",
  "}"
].join('\n')

const plugin = together.createPlugin({ code: PLUGIN_CODE })
plugin.mount()
ok('插件挂载成功（沙箱里已补上 URLSearchParams）', plugin.state === 'Mounted', plugin.error)

let searchError = ''
let row = null
try {
  const res = await plugin.search('晴天', 1)
  row = res.data[0]
} catch (err) {
  searchError = (err && err.message) || String(err)
}
ok('插件 search 不再报 URLSearchParams is not defined', searchError === '', searchError)
ok('插件用 URLSearchParams 拼出来的地址正确',
  row && row.title === 'https://api.example.com/search?q=%E6%99%B4%E5%A4%A9&page=1&type=music',
  row ? row.title : '（没有结果）')
ok('URLSearchParams.get 能取回中文', row && row.artist === '晴天', row ? row.artist : '')

/*
 * 双保险的第二条：**不装全局，只靠沙箱参数**也必须能用。
 * 有的运行时不允许往 globalThis 上加属性，那时就只剩参数这条路了。
 */
const paramOnly = loadModule('core/plugin.js', {
  createRequire: function () { return function () { return {} } },
  installPolyfills: function () { return [] }, /* 故意一个全局都不装 */
  polyfillValues: function () {
    return {
      URLSearchParams: mod.URLSearchParamsPolyfill,
      URL: mod.URLPolyfill
    }
  }
})
const paramPlugin = paramOnly.createPlugin({ code: PLUGIN_CODE })
paramPlugin.mount()
let paramError = ''
let paramRow = null
try {
  const res = await paramPlugin.search('晴天', 1)
  paramRow = res.data[0]
} catch (err) {
  paramError = (err && err.message) || String(err)
}
ok('装不上全局时，靠沙箱参数也能跑（双保险）', paramError === '', paramError)
ok('参数注入那条路拼出来的地址同样正确',
  paramRow && paramRow.title === 'https://api.example.com/search?q=%E6%99%B4%E5%A4%A9&page=1&type=music',
  paramRow ? paramRow.title : '（没有结果）')

/* ================================================================== */
section('五、crypto / global / setImmediate 等同类缺口')
/* ================================================================== */

const cryptoImpl = mod.makeCrypto ? mod.makeCrypto(hashMod) : null
ok('能造出 crypto 实现', !!cryptoImpl)
if (cryptoImpl) {
  /* 摘要与 Node 的 crypto 对照 */
  const payloads = ['', 'abc', '中文测试', 'a'.repeat(200)]
  for (const algo of ['SHA-256', 'SHA-1', 'MD5']) {
    const nodeName = algo === 'MD5' ? 'md5' : algo.toLowerCase()
    let allOk = true
    for (const text of payloads) {
      const buf = await cryptoImpl.subtle.digest(algo, new (require('util').TextEncoder)().encode(text))
      const hex = Buffer.from(new Uint8Array(buf)).toString('hex')
      const expect = require('crypto').createHash(nodeName).update(text, 'utf8').digest('hex')
      if (hex !== expect) {
        allOk = false
        console.log('  XX   ' + algo + ' 不一致：' + JSON.stringify(text) + ' 得到 ' + hex + ' 期望 ' + expect)
      }
    }
    ok('crypto.subtle.digest ' + algo + ' 与 Node 一致（' + payloads.length + ' 个样本）', allOk)
  }

  /* 字符串输入也认（有的插件直接喂字符串） */
  const strRes = await cryptoImpl.subtle.digest('SHA-256', 'abc')
  ok('digest 接受字符串输入',
    Buffer.from(new Uint8Array(strRes)).toString('hex') ===
    require('crypto').createHash('sha256').update('abc').digest('hex'))

  let algoError = ''
  try {
    await cryptoImpl.subtle.digest('SHA-512', 'abc')
  } catch (err) {
    algoError = err && err.message
  }
  ok('不支持的算法给出明确错误（而不是静默返回空）',
    algoError.indexOf('SHA-512') >= 0 && algoError.indexOf('支持') >= 0, algoError)

  const rnd = new Uint8Array(8)
  cryptoImpl.getRandomValues(rnd)
  ok('getRandomValues 填满数组且是字节',
    Array.prototype.every.call(rnd, function (v) { return v >= 0 && v <= 255 }) &&
    Array.prototype.some.call(rnd, function (v) { return v !== 0 }))
  const uuid = cryptoImpl.randomUUID()
  ok('randomUUID 形状正确', /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(uuid), uuid)
}

/* ---- 插件里真的能用 crypto（真机上 `crypto is not defined` 那类） ---- */
const CRYPTO_PLUGIN = [
  "module.exports = {",
  "  platform: 'crypto-test',",
  "  search: async function (query) {",
  "    var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(query))",
  "    var bytes = new Uint8Array(buf)",
  "    var hex = ''",
  "    for (var i = 0; i < bytes.length; i++) { hex += ('0' + bytes[i].toString(16)).slice(-2) }",
  "    return { isEnd: true, data: [{ id: '1', title: hex }] }",
  "  }",
  "}"
].join('\n')

const cryptoPlugin = together.createPlugin({ code: CRYPTO_PLUGIN })
cryptoPlugin.mount()
let cryptoError = ''
let cryptoRow = null
try {
  const res = await cryptoPlugin.search('abc')
  cryptoRow = res.data[0]
} catch (err) {
  cryptoError = (err && err.message) || String(err)
}
ok('插件里用 crypto.subtle + TextEncoder 不再报未定义', cryptoError === '', cryptoError)
ok('摘要结果与 Node 一致',
  cryptoRow && cryptoRow.title === require('crypto').createHash('sha256').update('abc').digest('hex'),
  cryptoRow ? cryptoRow.title : '（没有结果）')

}

Promise.resolve()
  .then(main)
  .then(function () {
    console.log('')
    console.log(fail === 0
      ? '[test-polyfills] 全部通过（' + pass + ' 项）'
      : '[test-polyfills] ' + fail + ' 项不通过（通过 ' + pass + '）')
    process.exit(fail === 0 ? 0 : 1)
  })
  .catch(function (err) {
    console.error('测试自身出错：', err)
    process.exit(2)
  })

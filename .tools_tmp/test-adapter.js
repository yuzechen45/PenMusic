/**
 * 适配层测试：hash / CryptoJS 外观 / axios / storage / 沙箱 require / 响应归一化。
 *
 * 这些代码全是「平台无关的纯逻辑」，所以能在这里跑；而它们又是插件运行时的地基，
 * 一旦错就是「插件全都跑不起来」。重点验三件事：
 *   1. 摘要与 HMAC 必须与 Node 的标准实现逐位一致（含长密钥分支）；
 *   2. axios 的 JSON 自动解析、params 序列化、非 2xx 抛错要像 axios；
 *   3. storage 必须是「同步读、异步写、前缀隔离」。
 *
 * 用法：node .tools_tmp/test-adapter.js      退出码 1 = 有用例不通过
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

/**
 * 把一个 src 下的 ES 模块加载进 vm。
 *
 * 关键在于**把导出接上**：源码用的是 ESM 具名/默认导出，
 * 剥掉 `import` / `export` 之后必须自己把顶层声明挂到 module.exports 上，
 * 否则拿到的是个空对象（第一版就是这样，测试全报 `xxx is not a function`）。
 * 默认导出若是对象（axios 就是），把它的属性也摊到 module.exports 上，
 * 方便像 `require('axios')` 那样直接用。
 */
function loadModule(relPath, stubs) {
  const file = path.join(__dirname, '..', 'ui', 'src', relPath)
  const raw = fs.readFileSync(file, 'utf8')

  /* 先抓默认导出的标识符（可能是个名字，也可能是对象字面量 → 抓不到就忽略） */
  const defaultMatch = raw.match(/^export default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/m)
  const defaultName = defaultMatch ? defaultMatch[1] : ''

  let js = raw
    .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
    /* `export default { ... }` 是多行的：只删这一行会把对象体留下（语法错） */
    .replace(/^export default\s*\{/m, 'var __defaultObject = {')
    .replace(/^export default[^\n]*$/gm, '')
    .replace(/\bexport\s*\{[^}]*\}\s*;?/g, '')

  /* 顶层声明名（行首无缩进才算顶层） */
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
section('一、CryptoJS 外观（HMAC 与 Node crypto 对比）')
/* ================================================================== */

const hashMod = loadModule('vendor/hash.js', {})
/* require.js 里用了 hash 的字节级入口，这里把真实模块注进去 */
const requireMod = loadModule('adapter/require.js', {
  axios: { defaults: {}, interceptors: { request: { use: function () {} }, response: { use: function () {} } } },
  hash: hashMod,
  qs: { stringify: function () { return '' }, parse: function () { return {} } },
  he: { decode: function (s) { return s } }
})

/* CryptoJS 是通过沙箱 require 拿的（插件就是这么拿的） */
const req = requireMod.createRequire ? requireMod.createRequire({}) : null
const cryptoJs = req ? req('crypto-js') : null

ok('createRequire 能取出 crypto-js', !!cryptoJs)
if (cryptoJs) {
  ok('MD5 与 Node 一致',
    cryptoJs.MD5('abc').toString() === crypto.createHash('md5').update('abc').digest('hex'),
    cryptoJs.MD5('abc').toString())

  ok('SHA256 与 Node 一致',
    cryptoJs.SHA256('abc').toString() === crypto.createHash('sha256').update('abc').digest('hex'))

  /* HMAC：短密钥、长密钥（>64 字节，走「先摘要密钥」那条分支）、中文消息 */
  const hmacCases = [
    { msg: 'The quick brown fox jumps over the lazy dog', key: 'key' },
    { msg: '', key: 'key' },
    { msg: 'a'.repeat(200), key: 'k'.repeat(100) },
    { msg: '中文消息内容', key: 'secret' }
  ]
  hmacCases.forEach(function (c, i) {
    const expect = crypto.createHmac('sha256', c.key).update(c.msg, 'utf8').digest('hex')
    const got = cryptoJs.HmacSHA256(c.msg, c.key).toString()
    ok('HmacSHA256 用例 ' + i + '（msg ' + c.msg.length + ' 字节 / key ' + c.key.length + '）',
      got === expect, '得到 ' + got + ' 期望 ' + expect)
  })

  ok('enc.Base64 与 Node 一致',
    cryptoJs.enc.Base64.stringify(cryptoJs.enc.Utf8.parse('中文abc')) ===
      Buffer.from('中文abc', 'utf8').toString('base64'),
    cryptoJs.enc.Base64.stringify(cryptoJs.enc.Utf8.parse('中文abc')))

  ok('未提供的能力抛明确错误（AES）', (function () {
    try {
      cryptoJs.AES.encrypt('x', 'k')
      return false
    } catch (e) {
      return String(e.message).indexOf('没有提供') >= 0
    }
  })(), 'typeof AES = ' + (typeof cryptoJs.AES) + '，键：' + Object.keys(cryptoJs).join(','))
}

section('二、沙箱 require 的白名单')
if (req) {
  ok('axios 可 require', !!req('axios'))
  ok('qs 可 require', !!req('qs'))
  ok('he 可 require', !!req('he'))
  ok('dayjs 可 require 且能格式化', (function () {
    const d = req('dayjs')(new Date(2026, 8, 30, 7, 5, 9))
    return d.format('YYYY-MM-DD HH:mm:ss') === '2026-09-30 07:05:09'
  })())
  ok('未提供的包抛出中文错误并列出可用包', (function () {
    try { req('cheerio'); return false } catch (e) {
      return String(e.message).indexOf('cheerio') >= 0 && String(e.message).indexOf('axios') >= 0
    }
  })())
  ok('外部的 extras 能注入', !!requireMod.createRequire({ storage: { x: 1 } })('storage'))
}

/* ================================================================== */
section('三、axios 外观（JSON / params / 头 / 错误）')
/* ================================================================== */

const calls = []
const axios = loadModule('adapter/axios.js', {
  httpRequest: function (options) {
    calls.push(options)
    const url = String(options.url)
    /* 注意顺序：先判 badjson，否则它会被 'bad' 这条规则先命中 */
    if (url.indexOf('badjson') >= 0) return Promise.resolve({ status: 200, ok: true, headers: { 'content-type': 'application/json' }, body: '{oops' })
    if (url.indexOf('/bad') >= 0) return Promise.resolve({ status: 404, ok: false, headers: { 'content-type': 'application/json' }, body: '{"code":404}' })
    if (url.indexOf('text') >= 0) return Promise.resolve({ status: 200, ok: true, headers: { 'content-type': 'text/plain' }, body: 'not json' })
    return Promise.resolve({
      status: 200,
      ok: true,
      headers: { 'content-type': 'application/json; charset=utf-8', 'set-cookie': 'a=1\nb=2' },
      body: '{"code":200,"data":{"n":1}}'
    })
  },
  getTransportInfo: function () { return 'custom.Fetch(async)' }
})

async function testAxios() {
  calls.length = 0
  const res = await axios.get('https://example.com/api', { params: { kw: '中文', page: 1, tags: ['a', 'b'] } })
  ok('params 被拼进 URL（含中文编码与数组重复键）',
    calls[0].url.indexOf('kw=%E4%B8%AD%E6%96%87') >= 0 &&
    calls[0].url.indexOf('page=1') >= 0 &&
    calls[0].url.indexOf('tags=a&tags=b') >= 0,
    calls[0].url)
  ok('JSON 响应自动 parse 成对象', res.data && res.data.code === 200 && res.data.data.n === 1)
  ok('status / headers 透传', res.status === 200 && res.headers['content-type'].indexOf('json') >= 0)
  ok('响应头名已小写（插件按小写取值）', res.headers['set-cookie'] === 'a=1\nb=2')
  ok('能看出走的是哪条链路', res.request.transport === 'custom.Fetch(async)')

  calls.length = 0
  await axios.post('https://example.com/api', { a: 1, b: 'x' })
  ok('对象 body 被 JSON 序列化', calls[0].body === '{"a":1,"b":"x"}', calls[0].body)
  ok('自动补 Content-Type: application/json',
    calls[0].headers['Content-Type'] === 'application/json', JSON.stringify(calls[0].headers))
  ok('method 转大写', calls[0].method === 'POST')

  calls.length = 0
  const textRes = await axios.get('https://example.com/text')
  ok('text/plain 不做 JSON.parse', textRes.data === 'not json', String(textRes.data))

  const badJson = await axios.get('https://example.com/badjson')
  ok('坏 JSON 原样返回字符串（不抛错）', badJson.data === '{oops')

  let caught = null
  try {
    await axios.get('https://example.com/bad')
  } catch (err) {
    caught = err
  }
  ok('非 2xx 抛出错误', !!caught, caught ? '' : '没有抛错')
  ok('错误对象带 response.status（axios 语义）', caught && caught.response && caught.response.status === 404)

  /* ------------------------------------------------------------------ */
  /*
   * 回归：axios 必须**自己能被调用**。
   *
   * 起因（真机 bug）：元力QQ 插件里写的是 `axios({url, method, data, ...})`，
   * 经 TypeScript + Babel 压成 `(0, _Zw.default)({...})` —— Babel 的
   * `_interopRequireDefault` 对没有 `__esModule` 的模块取 `{ default: obj }`，
   * 所以 `.default` 就是整个 axios 对象，那一句等于**直接把 axios 当函数调**。
   * 我们原来只给它挂了 `.get/.post/.request` 方法（对象本身不可调用），
   * 于是插件第一句请求就炸：`(0 , _Zw.default) is not a function`。
   */
  ok('默认导出本身是可调用的（插件把 axios 当函数调）', typeof axios === 'function',
    '实际 typeof = ' + typeof axios)
  ok('axios.default 指回自己（require("axios").default(...) 也通）', axios.default === axios)

  calls.length = 0
  const direct = await axios({ url: 'https://example.com/direct', method: 'POST', data: { q: 1 }, headers: { 'X-A': '1' } })
  ok('axios(config) 直接调用能发出请求（等价 axios.request）',
    calls.length === 1 && String(calls[0].url).indexOf('/direct') >= 0, JSON.stringify(calls[0] || null))
  ok('axios(config) 里 config.url/method/headers 都生效',
    calls[0] && calls[0].method === 'POST' && calls[0].headers['X-A'] === '1' && calls[0].body === '{"q":1}',
    JSON.stringify(calls[0] || null))
  ok('axios(config) 的返回值与 .get 同形（data/status/headers）',
    direct && direct.data && direct.data.code === 200 && direct.status === 200)

  calls.length = 0
  const created = axios.create({ baseURL: 'https://example.com' })
  await created({ url: 'https://example.com/api', method: 'GET' })
  ok('create() 出来的实例同样可调用', typeof created === 'function' && calls.length === 1)

  /* 拦截器：插件靠它注入 Cookie */
  const inst = axios.create({ headers: { 'User-Agent': 'test-ua' } })
  inst.interceptors.request.use(function (config) {
    config.headers.Cookie = 'sid=1'
    return config
  })
  calls.length = 0
  await inst.get('https://example.com/api')
  ok('create() 的默认头生效', calls[0].headers['User-Agent'] === 'test-ua')
  ok('请求拦截器注入的 Cookie 生效', calls[0].headers.Cookie === 'sid=1')

  section('四、响应归一化（http.js 的纯函数）')
  const httpMod = loadModule('adapter/http.js', {
    getPlatform: function () { return Promise.resolve({}) }
  })
  const n1 = httpMod.normalizeResponse({ status: 200, ok: true, body: 'x', headers: { 'Content-Type': 'a', 'Set-Cookie': 'c=1' } })
  ok('头名小写化', n1.headers['content-type'] === 'a' && n1.headers['set-cookie'] === 'c=1')
  const n2 = httpMod.normalizeResponse('raw-body')
  ok('字符串响应也能归一化', n2.ok === true && n2.body === 'raw-body' && n2.status === 200)
  const n3 = httpMod.normalizeResponse(null)
  ok('空响应不炸', n3.status === 0 && n3.ok === false && n3.body === '')
  const n4 = httpMod.normalizeResponse({ status: 500, body: 'e' })
  ok('缺 ok 字段时按 status 推断', n4.ok === false)
}

/* ================================================================== */
section('五、插件存储（同步读 / 异步写 / 前缀隔离）')
/* ================================================================== */

const persisted = {}
const storageMod = loadModule('adapter/storage.js', {
  store: {
    getJson: function (key) { return Promise.resolve(persisted[key] === undefined ? null : persisted[key]) },
    setJson: function (key, value) { persisted[key] = JSON.parse(JSON.stringify(value)); return Promise.resolve(true) },
    storeBackend: function () { return 'file' }
  }
})

async function testStorage() {
  await storageMod.load()
  const kv = storageMod.createStorage('pluginA')
  kv.set('cookie', 'x=1')
  ok('同步读回（写后立刻可读）', kv.getString('cookie') === 'x=1')
  ok('contains / getAllKeys', kv.contains('cookie') && kv.getAllKeys().indexOf('cookie') >= 0)
  ok('数字与布尔读取', kv.set('n', 5) && kv.set('b', true) && kv.getNumber('n') === 5 && kv.getBoolean('b') === true)
  ok('对象存取', kv.setObject('u', { a: 1 }) && kv.getObject('u').a === 1)

  const other = storageMod.createStorage('pluginB')
  ok('前缀隔离：另一个插件读不到', other.getString('cookie') === '')
  ok('前缀隔离：键名对外不带前缀', kv.getAllKeys().indexOf('cookie') >= 0 && other.getAllKeys().length === 0)

  await storageMod.flush(true)
  const blob = persisted['mlp_plugin_kv_v1']
  ok('落盘用的是带前缀的真实键', blob && blob['pluginA::cookie'] === 'x=1', JSON.stringify(blob))

  kv.delete('cookie')
  ok('删除立即生效', kv.getString('cookie') === '')
  ok('存储状态可查（后端 / 键数）', (function () {
    const info = storageMod.getStorageInfo()
    return info.backend === 'file' && info.durable === true && info.keys > 0
  })())
}

/* ================================================================== */
section('五、网络阶梯：轮询取结果与硬超时（修「一直显示下载中」）')
/* ================================================================== */

/**
 * 造一个假的 custom.Fetch。
 *
 * 这组用例盯的是**「一直显示下载中」那个 bug**：
 * 后台线程的事件推送在这台设备上不可靠，旧实现只等事件 → 永远等下去；
 * 现在的实现改成「受理 + 轮询 pollResult」，并且每一层都有硬超时。
 */
function createFakeFetch(options) {
  const opts = options || {}
  const calls = { fetchAsync: 0, pollResult: 0, pollDownload: 0, fetch: 0, downloadSync: 0, downloadAsync: 0 }
  const pending = Object.create(null)
  const downloads = Object.create(null)

  const fake = {
    calls: calls,
    /** 手动放一个结果进取件箱（模拟后台线程干完活） */
    complete: function (id, payload) { pending[id] = payload },
    fetch: async function (request) {
      calls.fetch++
      if (opts.syncHang) return new Promise(function () {})
      return { status: 200, ok: true, headers: {}, body: 'SYNC:' + request.url }
    },
    fetchAsync: async function (request) {
      calls.fetchAsync++
      if (opts.acceptHang) return new Promise(function () {})
      /* 受理：按 opts.autoCompleteAfter 次轮询之后放结果 */
      const id = request.id
      const result = { id: id, status: 200, ok: true, headers: {}, body: 'ASYNC:' + request.url }
      if (opts.autoCompleteAfter !== undefined) {
        setTimeout(function () { pending[id] = result }, opts.autoCompleteAfter)
      }
      return { accepted: true, id: id }
    },
    pollResult: async function (request) {
      calls.pollResult++
      const id = request && request.id ? String(request.id) : ''
      if (pending[id]) {
        const payload = pending[id]
        delete pending[id]
        return Object.assign({}, payload, { ready: true })
      }
      return { ready: false }
    },
    pollDownload: async function (request) {
      calls.pollDownload++
      const id = request && request.id ? String(request.id) : ''
      const state = downloads[id] || { received: 0, total: 0 }
      return { active: true, received: state.received, total: state.total }
    },
    download: async function (request) {
      calls.downloadSync++
      if (opts.downloadFail) return { ok: false, status: 403, path: request.path, size: 0, error: 'HTTP 403' }
      if (opts.downloadHang) return new Promise(function () {})
      return { ok: true, status: 200, path: request.path, size: 123, error: '' }
    },
    downloadAsync: async function (request) {
      calls.downloadAsync++
      const id = request.id
      const result = { id: id, ok: true, status: 200, path: request.path, size: 456, error: '' }
      /* 进度：先报一半，再完成 */
      downloads[id] = { received: 200, total: 400 }
      setTimeout(function () {
        downloads[id] = { received: 400, total: 400 }
        pending[id] = result
      }, opts.autoCompleteAfter === undefined ? 300 : opts.autoCompleteAfter)
      return { accepted: true, id: id }
    },
    getModuleInfo: async function () {
      return { name: 'Fetch', version: '1.2.0', build: '2026-10-01 probe-fetch', arch: 'aarch64' }
    }
  }

  /*
   * 模拟「旧 .so」：**压根没有 pollResult 这个方法**
   * （不是「有但报错」—— 那样代码只能干等到超时）。
   */
  if (opts.noPoll) delete fake.pollResult

  return fake
}

/** 用假的 custom 模块加载一份 http.js */
function loadHttpWith(fake) {
  const mod = loadModule('adapter/http.js', {
    getPlatform: async function () { return { fs: null } }
  })
  mod.setNamespaceLoader(async function () { return { Fetch: fake } })
  mod.resetTransport()
  return mod
}

async function testHttpLadder() {
  /* ---- ① 硬超时：一个永远不返回的 Promise 必须在期限上失败 ---- */
  const probe = loadModule('adapter/http.js', { getPlatform: async function () { return {} } })
  const began = Date.now()
  let timeoutError = ''
  try {
    await probe.withTimeout(new Promise(function () {}), 200, '测试超时', 'TEST_TIMEOUT')
  } catch (err) {
    timeoutError = err && err.code
  }
  ok('withTimeout 在期限上抛错（不会永远挂着）', timeoutError === 'TEST_TIMEOUT', timeoutError)
  ok('withTimeout 没有提前抛（等满了 200ms）', Date.now() - began >= 180, String(Date.now() - began))

  /* ---- ② 异步 + 轮询：结果是轮询取回来的，不靠事件 ---- */
  const fakePoll = createFakeFetch({ autoCompleteAfter: 250 })
  const httpPoll = loadHttpWith(fakePoll)
  const resPoll = await httpPoll.httpRequest({ url: 'http://example.com/a', timeout: 5 })
  ok('轮询拿到了结果', resPoll.body === 'ASYNC:http://example.com/a', resPoll.body)
  ok('走的是异步 + 轮询（不是同步 fetch）',
    fakePoll.calls.fetchAsync === 1 && fakePoll.calls.pollResult >= 1 && fakePoll.calls.fetch === 0,
    JSON.stringify(fakePoll.calls))
  ok('链路信息里标出了「可轮询」',
    httpPoll.getTransportInfo().indexOf('可轮询') >= 0, httpPoll.getTransportInfo())

  /* ---- ③ 异步永远不给结果：必须在超时后**自动改走同步**，不能卡住 ---- */
  const fakeHang = createFakeFetch({})
  const httpHang = loadHttpWith(fakeHang)
  const beganHang = Date.now()
  const resHang = await httpHang.httpRequest({ url: 'http://example.com/hang', timeout: 1 })
  const hangMs = Date.now() - beganHang
  ok('异步不给结果时自动改走同步（结果仍然拿到）',
    resHang.body === 'SYNC:http://example.com/hang', resHang.body)
  ok('这次等待是有上限的（1 秒超时 + 3 秒余量）',
    hangMs >= 3500 && hangMs <= 12000, String(hangMs))
  ok('改走同步后，后面的请求不再重复等异步',
    (await httpHang.httpRequest({ url: 'http://example.com/after', timeout: 1 })).body === 'SYNC:http://example.com/after' &&
    fakeHang.calls.fetchAsync === 1,
    JSON.stringify(fakeHang.calls))
  ok('链路信息里说明了「异步不通，已走同步」',
    httpHang.getTransportInfo().indexOf('走同步') >= 0, httpHang.getTransportInfo())

  /* ---- ④ fetchAsync 连受理都不给：同样落到同步，不卡住 ---- */
  const fakeNoAccept = createFakeFetch({ acceptHang: true })
  const httpNoAccept = loadHttpWith(fakeNoAccept)
  const beganAccept = Date.now()
  const resAccept = await httpNoAccept.httpRequest({ url: 'http://example.com/x', timeout: 1 })
  ok('fetchAsync 不受理时改走同步（结果仍然拿到）',
    resAccept.body === 'SYNC:http://example.com/x', resAccept.body)
  ok('受理超时也是 5 秒内就判出来', Date.now() - beganAccept <= 10000, String(Date.now() - beganAccept))

  /* ---- ⑤ 没有 pollResult（旧 .so）：只等 3 秒就改走同步 ---- */
  const fakeOld = createFakeFetch({ noPoll: true, autoCompleteAfter: 200 })
  const httpOld = loadHttpWith(fakeOld)
  const beganOld = Date.now()
  const resOld = await httpOld.httpRequest({ url: 'http://example.com/old', timeout: 30 })
  const oldMs = Date.now() - beganOld
  ok('旧 .so（没有 pollResult）仍然能拿到结果', !!resOld.body, resOld.body)
  ok('旧 .so 上不会按请求超时干等（只等 3 秒）', oldMs <= 8000, String(oldMs))

  /* ---- ⑥ 私有模块加载不出来：明确报错，不干等 ---- */
  const httpNone = loadModule('adapter/http.js', {
    getPlatform: async function () { return {} }
  })
  httpNone.setNamespaceLoader(async function () { return null })
  httpNone.resetTransport()
  let noneError = ''
  try {
    await httpNone.httpRequest({ url: 'http://example.com/y', timeout: 1 })
  } catch (err) {
    noneError = err && err.message
  }
  ok('custom 模块加载不到时报明确错误', noneError.indexOf('没有可用的网络能力') >= 0, noneError)

  /* ---- ⑦ 下载：结果轮询取，进度轮询读 ---- */
  const fakeDl = createFakeFetch({})
  const httpDl = loadHttpWith(fakeDl)
  const progress = []
  const dl = await httpDl.downloadFile({
    url: 'http://cdn.example.com/a.mp3',
    path: '/userdisk/musicfree/a.mp3',
    timeout: 5,
    onProgress: function (received, total) { progress.push([received, total]) }
  })
  ok('下载成功并拿到路径', dl.ok === true && dl.path === '/userdisk/musicfree/a.mp3', JSON.stringify(dl))
  ok('下载走的是异步 + 轮询', fakeDl.calls.downloadAsync === 1 && fakeDl.calls.pollResult >= 1,
    JSON.stringify(fakeDl.calls))
  ok('进度是从 pollDownload 读出来的（不靠事件）',
    fakeDl.calls.pollDownload >= 1 && progress.length >= 1,
    JSON.stringify({ polls: fakeDl.calls.pollDownload, progress: progress }))

  /* ---- ⑧ 下载可以强制同步（装插件那条路要的就是一步到位） ---- */
  const fakeDlSync = createFakeFetch({})
  const httpDlSync = loadHttpWith(fakeDlSync)
  const dlSync = await httpDlSync.downloadFile({
    url: 'http://cdn.example.com/plugin.js',
    path: '/userdisk/musicfree/tmp.js',
    sync: true,
    timeout: 5
  })
  ok('sync:true 时走同步下载', dlSync.ok === true && fakeDlSync.calls.downloadSync === 1,
    JSON.stringify(fakeDlSync.calls))
  ok('同步下载时不动异步那条', fakeDlSync.calls.downloadAsync === 0)

  /* ---- ⑨ 同步下载卡住：硬超时兜住（不会永远「下载中」） ---- */
  const fakeDlHang = createFakeFetch({ downloadHang: true })
  const httpDlHang = loadHttpWith(fakeDlHang)
  let dlHangError = ''
  const beganDlHang = Date.now()
  try {
    await httpDlHang.downloadFile({
      url: 'http://cdn.example.com/x.mp3',
      path: '/tmp/x.mp3',
      sync: true,
      timeout: 1
    })
  } catch (err) {
    dlHangError = err && err.code
  }
  ok('同步下载卡住时按超时失败', dlHangError === 'DOWNLOAD_TIMEOUT', dlHangError)
  ok('同步下载的兜底超时没有等太久', Date.now() - beganDlHang <= 20000, String(Date.now() - beganDlHang))
}

/* ================================================================== */
Promise.resolve()
  .then(testAxios)
  .then(testStorage)
  .then(testHttpLadder)
  .then(function () {
    console.log('')
    console.log(fail === 0
      ? '[test-adapter] 全部通过（' + pass + ' 项）'
      : '[test-adapter] ' + fail + ' 项不通过（通过 ' + pass + '）')
    process.exit(fail === 0 ? 0 : 1)
  })
  .catch(function (err) {
    console.error('测试自身出错：', err)
    process.exit(2)
  })

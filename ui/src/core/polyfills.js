/**
 * 运行时补丁（polyfill）—— 把 QuickJS 20200705 里缺、但插件普遍在用的东西补上。
 *
 * 为什么需要：MusicFree 的插件是照着 React Native（大概相当于现代浏览器）写的，
 * 它们默认这些全局对象存在。这台设备的 JS 引擎是 QuickJS **20200705**，
 * 缺的东西会直接让插件在搜索时抛错，例如：
 *
 *   所有音源都搜失败了 —— リ-QQ: 'URLSearchParams' is not defined
 *
 * 这类错误特别容易被误判成「网络不通 / 插件坏了」，其实是引擎少东西。
 * 所以补丁要在**执行插件代码之前**装好（见 core/plugin.js 的 mount）。
 *
 * 原则：
 *   1. **只补缺的**：已经有的（比如引擎自带的）一律不动，免得把好的换坏；
 *   2. **按标准实现**：URLSearchParams / URL 的编码规则、set/append/delete
 *      的语义都照规范来 —— 插件是拿它拼请求参数的，差一个字符就可能 403；
 *   3. 装不上（拿不到全局对象）就静默跳过，不影响别的东西。
 */
import hashLib from '../vendor/hash.js'

/** 取全局对象（不同运行时叫法不一样） */
function globalObject() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis) return globalThis
  } catch (err) { /* 继续试 */ }
  try {
    if (typeof global !== 'undefined' && global) return global
  } catch (err) { /* 继续试 */ }
  try {
    if (typeof self !== 'undefined' && self) return self
  } catch (err) { /* 继续试 */ }
  return null
}

/** 毫秒时间戳（`performance.now()` 用它） */
function nowMs() {
  return new Date().getTime()
}

/* ------------------------------------------------------------------ */
/* URLSearchParams                                                     */
/* ------------------------------------------------------------------ */

/*
 * 编码规则（application/x-www-form-urlencoded）：
 *   空格 → `+`；字母数字与 `*  -  .  _` 原样；其余百分号转义。
 * encodeURIComponent 不转义 `! ' ( ) ~`，所以这几个要手工补上；
 * 而 `*` 它也不转义 —— 正好符合规范，保持原样即可。
 */
function formEncode(value) {
  return encodeURIComponent(String(value))
    .replace(/%20/g, '+')
    .replace(/[!'()~]/g, function (ch) {
      return '%' + ch.charCodeAt(0).toString(16).toUpperCase()
    })
}

function formDecode(value) {
  const text = String(value).replace(/\+/g, ' ')
  try {
    return decodeURIComponent(text)
  } catch (err) {
    return text
  }
}

function URLSearchParamsPolyfill(init) {
  const pairs = []

  function appendPair(key, value) {
    pairs.push([String(key), String(value)])
  }

  if (typeof init === 'string') {
    const text = init.charAt(0) === '?' ? init.slice(1) : init
    if (text) {
      const parts = text.split('&')
      for (let i = 0; i < parts.length; i++) {
        if (!parts[i]) continue
        const at = parts[i].indexOf('=')
        if (at < 0) appendPair(formDecode(parts[i]), '')
        else appendPair(formDecode(parts[i].slice(0, at)), formDecode(parts[i].slice(at + 1)))
      }
    }
  } else if (init && typeof init === 'object') {
    if (typeof init.length === 'number' && typeof init !== 'function' && !init.append) {
      /* 数组形式：[[k, v], ...] */
      for (let i = 0; i < init.length; i++) {
        const pair = init[i]
        if (!pair || pair.length < 2) continue
        appendPair(pair[0], pair[1])
      }
    } else {
      const keys = Object.keys(init)
      for (let i = 0; i < keys.length; i++) appendPair(keys[i], init[keys[i]])
    }
  }

  function indexOfKey(key) {
    const wanted = String(key)
    for (let i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === wanted) return i
    }
    return -1
  }

  const api = {
    append: function (key, value) {
      appendPair(key, value)
    },
    delete: function (key) {
      const wanted = String(key)
      for (let i = pairs.length - 1; i >= 0; i--) {
        if (pairs[i][0] === wanted) pairs.splice(i, 1)
      }
    },
    get: function (key) {
      const at = indexOfKey(key)
      return at < 0 ? null : pairs[at][1]
    },
    getAll: function (key) {
      const wanted = String(key)
      const out = []
      for (let i = 0; i < pairs.length; i++) {
        if (pairs[i][0] === wanted) out.push(pairs[i][1])
      }
      return out
    },
    has: function (key) {
      return indexOfKey(key) >= 0
    },
    set: function (key, value) {
      const wanted = String(key)
      const at = indexOfKey(wanted)
      if (at < 0) {
        appendPair(wanted, value)
        return
      }
      pairs[at][1] = String(value)
      for (let i = pairs.length - 1; i > at; i--) {
        if (pairs[i][0] === wanted) pairs.splice(i, 1)
      }
    },
    sort: function () {
      /* 规范要求按 key 稳定排序 */
      const indexed = pairs.map(function (pair, i) { return { pair: pair, at: i } })
      indexed.sort(function (a, b) {
        if (a.pair[0] < b.pair[0]) return -1
        if (a.pair[0] > b.pair[0]) return 1
        return a.at - b.at
      })
      for (let i = 0; i < indexed.length; i++) pairs[i] = indexed[i].pair
    },
    forEach: function (callback, thisArg) {
      for (let i = 0; i < pairs.length; i++) {
        callback.call(thisArg, pairs[i][1], pairs[i][0], api)
      }
    },
    keys: function () {
      let at = 0
      return {
        next: function () {
          if (at >= pairs.length) return { value: undefined, done: true }
          return { value: pairs[at++][0], done: false }
        }
      }
    },
    values: function () {
      let at = 0
      return {
        next: function () {
          if (at >= pairs.length) return { value: undefined, done: true }
          return { value: pairs[at++][1], done: false }
        }
      }
    },
    entries: function () {
      let at = 0
      return {
        next: function () {
          /*
           * 注意 `at++`：第一版这里漏了自增，`next()` 每次都返回第一对，
           * 于是「for (let s = it.next(); !s.done; ...)」永远不结束 ——
           * 测试跑到这一步直接把 Node 的内存吃爆（OOM）。
           */
          if (at >= pairs.length) return { value: undefined, done: true }
          const pair = pairs[at++]
          return { value: [pair[0], pair[1]], done: false }
        }
      }
    },
    toString: function () {
      const parts = []
      for (let i = 0; i < pairs.length; i++) {
        parts.push(formEncode(pairs[i][0]) + '=' + formEncode(pairs[i][1]))
      }
      return parts.join('&')
    },
    /** 供 URL 用：拿到底层键值对（顺序敏感） */
    __pairs: function () {
      return pairs.slice()
    }
  }

  /* for...of 支持：有的插件会直接遍历它 */
  try {
    if (typeof Symbol !== 'undefined' && Symbol.iterator) {
      api[Symbol.iterator] = api.entries
    }
  } catch (err) { /* 没有 Symbol 就算了 */ }

  return api
}

/* ------------------------------------------------------------------ */
/* URL                                                                 */
/* ------------------------------------------------------------------ */

const URL_PATTERN = /^([a-zA-Z][a-zA-Z0-9+.-]*):(\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/

function splitAuthority(authority, out) {
  let rest = authority || ''
  const at = rest.lastIndexOf('@')
  if (at >= 0) {
    const userinfo = rest.slice(0, at)
    rest = rest.slice(at + 1)
    const colon = userinfo.indexOf(':')
    out.username = colon < 0 ? userinfo : userinfo.slice(0, colon)
    out.password = colon < 0 ? '' : userinfo.slice(colon + 1)
  }
  const colon = rest.lastIndexOf(':')
  if (colon >= 0 && rest.indexOf(']') < colon) {
    out.hostname = rest.slice(0, colon)
    out.port = rest.slice(colon + 1)
  } else {
    out.hostname = rest
    out.port = ''
  }
}

/** 把相对路径按 base 解析（够插件用：绝对路径、./、../、纯 query/hash） */
function resolvePath(basePath, relative) {
  if (!relative) return basePath || '/'
  if (relative.charAt(0) === '/') return normalizePath(relative)

  const baseParts = String(basePath || '/').split('/')
  baseParts.pop() /* 去掉文件名 */
  const parts = relative.split('/')
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (baseParts.length) baseParts.pop()
      continue
    }
    baseParts.push(part)
  }
  const joined = baseParts.join('/')
  return joined.charAt(0) === '/' ? joined : '/' + joined
}

function normalizePath(path) {
  const parts = String(path || '/').split('/')
  const out = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part === '' || part === '.') continue
    if (part === '..') {
      out.pop()
      continue
    }
    out.push(part)
  }
  return '/' + out.join('/')
}

/**
 * URL 里的路径 / 查询串要按规范百分号编码（空格最典型：`/a b` → `/a%20b`）。
 * 已经存在的 `%XX` 转义原样保留（不能二次编码），所以白名单里带上 `%`。
 */
function encodeUrlPart(text, extraAllowed) {
  const pattern = new RegExp('[^A-Za-z0-9\\-._~!$&\'()*+,;=:@/%' + (extraAllowed || '') + ']', 'g')
  return String(text).replace(pattern, function (ch) {
    return encodeURIComponent(ch)
  })
}

function URLPolyfill(input, base) {
  const raw = String(input == null ? '' : input)
  const baseText = base === undefined || base === null ? '' : String(base)

  const state = {
    protocol: '',
    username: '',
    password: '',
    hostname: '',
    port: '',
    pathname: '',
    search: '',
    hash: '',
    hasAuthority: false
  }

  function applyParts(match, relative) {
    state.protocol = match[1].toLowerCase()
    state.hasAuthority = !!match[2]
    const authority = match[3] || ''
    let path = match[4] || ''
    let search = match[5] || ''
    let hash = match[6] || ''

    if (relative) {
      /* 相对地址：只在 base 的基础上替换该换的部分 */
      const basePath = match[4] || ''
      const baseSearch = match[5] || ''
      if (relative.charAt(0) === '#') {
        path = basePath
        search = baseSearch
        hash = relative
      } else if (relative.charAt(0) === '?') {
        path = basePath
        search = relative
        hash = ''
      } else {
        path = resolvePath(basePath, relative.split('?')[0].split('#')[0])
        const q = relative.indexOf('?')
        const h = relative.indexOf('#')
        search = q >= 0 ? relative.slice(q, h > q ? h : undefined) : ''
        hash = h >= 0 ? relative.slice(h) : ''
      }
    } else if (!state.hasAuthority && path && path.charAt(0) !== '/') {
      path = '/' + path
    }

    const parts = { username: '', password: '', hostname: '', port: '' }
    if (state.hasAuthority) splitAuthority(authority, parts)
    state.username = parts.username
    state.password = parts.password
    state.hostname = parts.hostname
    state.port = parts.port

    /* 路径与查询串按规范做百分号编码（空格等），已转义的 %XX 原样保留 */
    state.pathname = encodeUrlPart(path || (state.hasAuthority ? '/' : ''), '')
    state.search = search ? '?' + encodeUrlPart(search.slice(1), '?') : ''
    state.hash = hash
  }

  let match = URL_PATTERN.exec(raw)
  if (!match) {
    if (!baseText) throw new TypeError('Invalid URL: ' + raw)
    const baseMatch = URL_PATTERN.exec(baseText)
    if (!baseMatch) throw new TypeError('Invalid base URL: ' + baseText)
    applyParts(baseMatch, raw)
  } else {
    applyParts(match, '')
  }

  function href() {
    let out = state.protocol + ':'
    if (state.hasAuthority) {
      out += '//'
      if (state.username) {
        out += state.username
        if (state.password) out += ':' + state.password
        out += '@'
      }
      out += state.hostname
      if (state.port) out += ':' + state.port
    }
    out += state.pathname
    out += state.search
    out += state.hash
    return out
  }

  const api = {
    toString: function () { return href() },
    toJSON: function () { return href() }
  }

  /*
   * 全部按**访问器**定义。
   *
   * 为什么不能是普通属性：插件最常见的写法就是
   *   `const u = new URL(api); u.search = params.toString()`
   * 普通属性只是改了个值，`href` 还是老样子（第一版就是这样，
   * 测试里插件拼出来的地址丢了查询串）。真机上这会让所有带参数的接口全挂。
   */
  function accessor(name, getter, setter) {
    try {
      Object.defineProperty(api, name, {
        get: getter,
        set: setter,
        enumerable: true,
        configurable: true
      })
    } catch (err) {
      /* 极端情况下 defineProperty 不可用：退回普通属性（至少读能读） */
      api[name] = getter()
    }
  }

  accessor('href', href, function (value) {
    const next = URL_PATTERN.exec(String(value))
    if (!next) throw new TypeError('Invalid URL: ' + value)
    applyParts(next, '')
  })
  accessor('protocol', function () { return state.protocol + ':' }, function (value) {
    const text = String(value).replace(/:$/, '').toLowerCase()
    if (text) state.protocol = text
  })
  accessor('username', function () { return state.username }, function (value) { state.username = String(value) })
  accessor('password', function () { return state.password }, function (value) { state.password = String(value) })
  accessor('hostname', function () { return state.hostname }, function (value) { state.hostname = String(value) })
  accessor('port', function () { return state.port }, function (value) { state.port = String(value).replace(/\D/g, '') })
  accessor('host', function () {
    return state.port ? state.hostname + ':' + state.port : state.hostname
  }, function (value) {
    const parts = { username: '', password: '', hostname: '', port: '' }
    splitAuthority(String(value), parts)
    state.hostname = parts.hostname
    state.port = parts.port
  })
  accessor('pathname', function () { return state.pathname }, function (value) {
    const text = String(value)
    state.pathname = encodeUrlPart(text.charAt(0) === '/' ? text : '/' + text, '')
  })
  accessor('search', function () { return state.search }, function (value) {
    const text = String(value)
    if (!text) { state.search = ''; return }
    state.search = '?' + encodeUrlPart(text.charAt(0) === '?' ? text.slice(1) : text, '?')
  })
  accessor('hash', function () { return state.hash }, function (value) {
    const text = String(value)
    if (!text) { state.hash = ''; return }
    state.hash = text.charAt(0) === '#' ? text : '#' + text
  })
  accessor('origin', function () {
    if (!state.hasAuthority) return 'null'
    return state.protocol + '://' + (state.port ? state.hostname + ':' + state.port : state.hostname)
  }, function () { /* origin 只读 */ })
  accessor('searchParams', function () {
    return URLSearchParamsPolyfill(state.search ? state.search.slice(1) : '')
  }, function () { /* searchParams 只读：要改就赋 search */ })

  return api
}

/* ------------------------------------------------------------------ */
/* 编解码 / 其它常用全局                                                */
/* ------------------------------------------------------------------ */

function makeTextEncoder() {
  function TextEncoderPolyfill() {}
  TextEncoderPolyfill.prototype.encode = function (text) {
    const str = String(text == null ? '' : text)
    const bytes = []
    for (let i = 0; i < str.length; i++) {
      let code = str.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = str.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
          i++
        }
      }
      if (code < 0x80) bytes.push(code)
      else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
      else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
      else {
        bytes.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        )
      }
    }
    return bytes
  }
  return TextEncoderPolyfill
}

function makeTextDecoder() {
  function TextDecoderPolyfill(label) {
    this.encoding = 'utf-8'
    this.__label = label || 'utf-8'
  }
  TextDecoderPolyfill.prototype.decode = function (input) {
    if (input === undefined || input === null) return ''
    const bytes = input.BYTES_PER_ELEMENT ? input : (input.buffer ? new Uint8Array(input.buffer) : input)
    let out = ''
    let i = 0
    while (i < bytes.length) {
      const b0 = bytes[i++]
      let code = 0
      let extra = 0
      if (b0 < 0x80) code = b0
      else if ((b0 & 0xe0) === 0xc0) { code = b0 & 0x1f; extra = 1 }
      else if ((b0 & 0xf0) === 0xe0) { code = b0 & 0x0f; extra = 2 }
      else if ((b0 & 0xf8) === 0xf0) { code = b0 & 0x07; extra = 3 }
      else { code = 0xfffd; extra = 0 }
      for (let k = 0; k < extra; k++) {
        if (i >= bytes.length) { code = 0xfffd; break }
        const b = bytes[i++]
        if ((b & 0xc0) !== 0x80) { code = 0xfffd; i--; break }
        code = (code << 6) | (b & 0x3f)
      }
      if (code > 0xffff) {
        code -= 0x10000
        out += String.fromCharCode(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff))
      } else {
        out += String.fromCharCode(code)
      }
    }
    return out
  }
  return TextDecoderPolyfill
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function base64Encode(text) {
  const str = String(text == null ? '' : text)
  let out = ''
  let i = 0
  while (i < str.length) {
    /*
     * 按规范，btoa 只接受「每个字符就是一个字节」的字符串（0~255）。
     * 超出就抛错 —— **不能悄悄按低字节截断**：那会编出一个能解码、
     * 但内容是错的串，比报错更难查。要编中文请先 TextEncoder().encode()。
     */
    const c1 = str.charCodeAt(i++)
    if (c1 > 0xff) throw new TypeError('btoa 只接受 0~255 的字符（中文请先 TextEncoder 编码）')
    const c2 = i < str.length ? str.charCodeAt(i++) : NaN
    const c3 = i < str.length ? str.charCodeAt(i++) : NaN
    if (c2 > 0xff) throw new TypeError('btoa 只接受 0~255 的字符（中文请先 TextEncoder 编码）')
    if (c3 > 0xff) throw new TypeError('btoa 只接受 0~255 的字符（中文请先 TextEncoder 编码）')
    const e1 = c1 >> 2
    const e2 = ((c1 & 3) << 4) | (isNaN(c2) ? 0 : c2 >> 4)
    const e3 = isNaN(c2) ? 64 : (((c2 & 15) << 2) | (isNaN(c3) ? 0 : c3 >> 6))
    const e4 = isNaN(c3) ? 64 : (c3 & 63)
    out += BASE64_CHARS.charAt(e1) + BASE64_CHARS.charAt(e2) +
      (e3 === 64 ? '=' : BASE64_CHARS.charAt(e3)) +
      (e4 === 64 ? '=' : BASE64_CHARS.charAt(e4))
  }
  return out
}

function base64Decode(text) {
  const str = String(text == null ? '' : text).replace(/[^A-Za-z0-9+/=]/g, '')
  let out = ''
  let i = 0
  while (i < str.length) {
    const e1 = BASE64_CHARS.indexOf(str.charAt(i++))
    const e2 = BASE64_CHARS.indexOf(str.charAt(i++))
    const e3 = BASE64_CHARS.indexOf(str.charAt(i++))
    const e4 = BASE64_CHARS.indexOf(str.charAt(i++))
    if (e1 < 0 || e2 < 0) break
    out += String.fromCharCode((e1 << 2) | (e2 >> 4))
    if (e3 >= 0) out += String.fromCharCode(((e2 & 15) << 4) | (e3 >> 2))
    if (e4 >= 0) out += String.fromCharCode(((e3 & 3) << 6) | e4)
  }
  return out
}

/* ------------------------------------------------------------------ */
/* crypto（WebCrypto 的最小子集）                                       */
/* ------------------------------------------------------------------ */

/**
 * `crypto.subtle.digest` / `crypto.getRandomValues` 的最小实现。
 *
 * 为什么要它：有些音源接口的签名走 `await crypto.subtle.digest('SHA-256', bytes)`，
 * 而 QuickJS 里**没有 WebCrypto**；插件在 React Native 上跑得好好的，
 * 到这台设备就报 `crypto is not defined`（跟 `URLSearchParams` 是同一类坑）。
 * 摘要用自带的实现（vendor/hash.js，已与 Node 逐条对齐）。
 *
 * 注意：`getRandomValues` 用的是 `Math.random`，**不是密码学安全的**。
 * 插件拿它一般只做 nonce / 请求 id，够用；但别拿它当密钥生成器。
 */
function makeCrypto(hash) {
  const ALGOS = {
    'SHA-256': function (bytes) { return hash.sha256Bytes(bytes) },
    'SHA-1': function (bytes) { return hash.sha1Bytes(bytes) },
    MD5: function (bytes) { return hash.md5Bytes(bytes) }
  }

  function toBytes(data) {
    if (data === undefined || data === null) return []
    if (typeof data === 'string') return hash.utf8Bytes(data)
    if (data instanceof ArrayBuffer) return Array.prototype.slice.call(new Uint8Array(data))
    if (data.buffer instanceof ArrayBuffer) {
      return Array.prototype.slice.call(new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength))
    }
    if (typeof data.length === 'number') {
      const out = []
      for (let i = 0; i < data.length; i++) out.push(Number(data[i]) & 0xff)
      return out
    }
    return []
  }

  function hexToBytes(hex) {
    const out = []
    const text = String(hex || '')
    for (let i = 0; i + 1 < text.length; i += 2) out.push(parseInt(text.substr(i, 2), 16) & 0xff)
    return out
  }

  return {
    getRandomValues: function (array) {
      if (!array || typeof array.length !== 'number') return array
      for (let i = 0; i < array.length; i++) {
        array[i] = Math.floor(Math.random() * 256) & 0xff
      }
      return array
    },
    randomUUID: function () {
      const bytes = []
      for (let i = 0; i < 16; i++) bytes.push(Math.floor(Math.random() * 256) & 0xff)
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      let hex = ''
      for (let i = 0; i < bytes.length; i++) {
        const part = bytes[i].toString(16)
        hex += part.length < 2 ? '0' + part : part
      }
      return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' +
        hex.slice(16, 20) + '-' + hex.slice(20)
    },
    subtle: {
      digest: function (algorithm, data) {
        const name = String((algorithm && algorithm.name) || algorithm || '').toUpperCase()
        const fn = ALGOS[name]
        return new Promise(function (resolve, reject) {
          if (!fn) {
            reject(new Error('crypto.subtle.digest 不支持这个算法：' + name +
              '（本运行时支持 SHA-256 / SHA-1 / MD5）'))
            return
          }
          try {
            /*
             * 注意：vendor/hash.js 的 xxxBytes() 返回的是**十六进制字符串**
             * （函数名叫 Bytes 指的是「输入按字节」），所以这里要再转成字节。
             * 第一版直接 `new Uint8Array(hexString)` —— 字符串会被当成长度，
             * 结果摘要永远是空的（测试里 13 条断言当场报出来）。
             */
            const hex = fn(toBytes(data))
            resolve(new Uint8Array(hexToBytes(hex)).buffer)
          } catch (err) {
            reject(err)
          }
        })
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 安装                                                                */
/* ------------------------------------------------------------------ */

/**
 * 取一份补丁实现（不装全局），供沙箱**以函数参数的形式**注入。
 *
 * 为什么还要有这条路：装全局依赖「运行时允许往 globalThis 上加属性」，
 * 而插件代码是 `new Function` 起的，参数名会**遮蔽**同名全局 ——
 * 把 URL / URLSearchParams 直接作为参数传进去，无论全局能不能写都一定可见。
 * 两条都做，等于双保险（真机上踩过 `'URLSearchParams' is not defined`）。
 */
export function polyfillValues(hash) {
  const digestLib = hash || hashLib || null
  return {
    URLSearchParams: URLSearchParamsPolyfill,
    URL: URLPolyfill,
    TextEncoder: makeTextEncoder(),
    TextDecoder: makeTextDecoder(),
    btoa: base64Encode,
    atob: base64Decode,
    crypto: digestLib ? makeCrypto(digestLib) : null
  }
}

/** 装上缺的东西；返回装了哪些（诊断页/日志用） */
export function installPolyfills() {
  const g = globalObject()
  const installed = []
  if (!g) return installed

  function put(name, value) {
    if (typeof g[name] !== 'undefined') return
    try {
      g[name] = value
      installed.push(name)
    } catch (err) { /* 只读就算了 */ }
  }

  put('URLSearchParams', URLSearchParamsPolyfill)
  put('URL', URLPolyfill)
  put('TextEncoder', makeTextEncoder())
  put('TextDecoder', makeTextDecoder())
  put('btoa', base64Encode)
  put('atob', base64Decode)
  put('crypto', makeCrypto(hashLib))
  /*
   * `global`：React Native 那边全局对象就叫 `global`，有些插件直接写 `global.xxx`。
   * 指回同一个对象即可（不覆盖已有的）。
   */
  try {
    if (typeof g.global === 'undefined') {
      g.global = g
      installed.push('global')
    }
  } catch (err) { /* 忽略 */ }
  put('setImmediate', function (fn) {
    return setTimeout(fn, 0)
  })
  put('clearImmediate', function (id) {
    clearTimeout(id)
  })
  put('performance', {
    now: function () { return nowMs() },
    timeOrigin: nowMs()
  })
  put('queueMicrotask', function (fn) {
    Promise.resolve().then(fn)
  })

  /* ---- 引擎版本较老时缺的内建方法（都是插件常用的） ---- */
  try {
    if (typeof Object.fromEntries !== 'function') {
      g.Object.fromEntries = function (entries) {
        const out = {}
        const list = entries || []
        for (let i = 0; i < list.length; i++) out[list[i][0]] = list[i][1]
        return out
      }
      installed.push('Object.fromEntries')
    }
    if (typeof Object.hasOwn !== 'function') {
      g.Object.hasOwn = function (target, key) {
        return Object.prototype.hasOwnProperty.call(target, key)
      }
      installed.push('Object.hasOwn')
    }
    if (typeof Promise.allSettled !== 'function') {
      g.Promise.allSettled = function (list) {
        return Promise.all((list || []).map(function (item) {
          return Promise.resolve(item).then(
            function (value) { return { status: 'fulfilled', value: value } },
            function (reason) { return { status: 'rejected', reason: reason } }
          )
        }))
      }
      installed.push('Promise.allSettled')
    }
    if (typeof String.prototype.replaceAll !== 'function') {
      g.String.prototype.replaceAll = function (search, replacement) {
        return String(this).split(String(search)).join(String(replacement))
      }
      installed.push('String.replaceAll')
    }
    if (typeof String.prototype.at !== 'function') {
      g.String.prototype.at = function (index) {
        const text = String(this)
        const at = Number(index) || 0
        return text.charAt(at < 0 ? text.length + at : at)
      }
      installed.push('String.at')
    }
    if (typeof Array.prototype.at !== 'function') {
      g.Array.prototype.at = function (index) {
        const at = Number(index) || 0
        return this[at < 0 ? this.length + at : at]
      }
      installed.push('Array.at')
    }
  } catch (err) {
    /* 有的运行时不允许改内建原型：不影响其它补丁 */
  }

  return installed
}

export default { installPolyfills: installPolyfills }

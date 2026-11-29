/**
 * 插件沙箱里的 `require` —— 白名单包映射。
 *
 * MusicFree 插件只有 `require`，没有 `import`，且只能拿到宿主给的这几个包。
 * 这里把它们映射到本地实现（或打包内置的库）：
 *
 *   axios         -> adapter/axios.js（底座是 custom.Fetch 的传输阶梯）
 *   crypto-js     -> vendor/hash.js 的 CryptoJS 外观（MD5 / SHA256 / HmacSHA256 / 编码）
 *   qs            -> vendor/qs.js（MIT，原样搬运）
 *   he            -> vendor/he.js（MIT，原样搬运）
 *   dayjs         -> 自写的常用子集（格式化 / 加减 / 时间戳）
 *
 * **没提供的包会抛出明确的中文错误**（而不是 undefined 让插件在后面炸），
 * 这样插件作者一眼能看出缺什么：目前不提供 `big-integer`、`cheerio`、
 * 以及 crypto-js 里除上述之外的部分（AES / SHA1 / SHA3 …）。
 */
import axios from './axios.js'
import hash from '../vendor/hash.js'
import qs from '../vendor/qs.js'
import he from '../vendor/he.js'

/* ------------------------------------------------------------------ */
/* Base64 / Hex（CryptoJS 的 enc 用到）                                 */
/* ------------------------------------------------------------------ */

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function bytesToBase64(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
    out += BASE64_CHARS.charAt(b0 >> 2)
    out += BASE64_CHARS.charAt(((b0 & 3) << 4) | (b1 >> 4))
    out += i + 1 < bytes.length ? BASE64_CHARS.charAt(((b1 & 15) << 2) | (b2 >> 6)) : '='
    out += i + 2 < bytes.length ? BASE64_CHARS.charAt(b2 & 63) : '='
  }
  return out
}

function base64ToBytes(text) {
  const clean = String(text).replace(/[^A-Za-z0-9+/]/g, '')
  const bytes = []
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_CHARS.indexOf(clean.charAt(i))
    const c1 = BASE64_CHARS.indexOf(clean.charAt(i + 1))
    const c2 = BASE64_CHARS.indexOf(clean.charAt(i + 2))
    const c3 = BASE64_CHARS.indexOf(clean.charAt(i + 3))
    bytes.push(((c0 << 2) | (c1 >> 4)) & 0xff)
    if (c2 >= 0) bytes.push(((c1 & 15) << 4 | (c2 >> 2)) & 0xff)
    if (c3 >= 0) bytes.push(((c2 & 3) << 6 | c3) & 0xff)
  }
  return bytes
}

function bytesToHex(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] & 0xff
    out += (b < 16 ? '0' : '') + b.toString(16)
  }
  return out
}

function hexToBytes(text) {
  const clean = String(text).replace(/[^0-9a-fA-F]/g, '')
  const bytes = []
  for (let i = 0; i + 1 < clean.length; i += 2) {
    bytes.push(parseInt(clean.substr(i, 2), 16))
  }
  return bytes
}

/* ------------------------------------------------------------------ */
/* CryptoJS 外观                                                       */
/* ------------------------------------------------------------------ */

/**
 * CryptoJS 的返回值是 WordArray，`toString()` 默认给 hex。
 * 插件几乎只用 `CryptoJS.MD5(x).toString()` 这一种写法，
 * 所以这里用一个「带 toString 的字符串包装」顶上，行为一致。
 */
function digestResult(hex) {
  return {
    _hex: hex,
    toString: function (encoder) {
      if (encoder === CryptoJS.enc.Base64) return bytesToBase64(hexToBytes(hex))
      if (encoder === CryptoJS.enc.Utf8) return hex
      return hex
    }
  }
}

/**
 * HmacSHA256 —— 按 RFC 2104 用字节级 sha256 拼（块长 64 字节）。
 *
 * 注意必须走 `hash.sha256Bytes`：HMAC 的填充字节里有 ≥0x80 的值，
 * 如果先把字节转成字符串再摘要，UTF-8 会把它们重新编码，结果一定错。
 */
function hmacSha256(message, key) {
  const blockSize = 64
  let keyBytes = hash.utf8Bytes(key)
  if (keyBytes.length > blockSize) keyBytes = hexToBytes(hash.sha256Bytes(keyBytes))
  while (keyBytes.length < blockSize) keyBytes.push(0)

  const inner = []
  const outer = []
  for (let i = 0; i < blockSize; i++) {
    inner.push(keyBytes[i] ^ 0x36)
    outer.push(keyBytes[i] ^ 0x5c)
  }

  const innerDigest = hexToBytes(hash.sha256Bytes(inner.concat(hash.utf8Bytes(message))))
  return hash.sha256Bytes(outer.concat(innerDigest))
}

/** 字节数组 -> 每字节一字符的字符串（仅用于把二进制喂给按字符串实现的摘要） */
function bytesToUtf8String(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i] & 0xff)
  return out
}

/**
 * 「这个能力没提供」的占位。
 *
 * 必须**既可直接调用、又带常用方法**：
 *   CryptoJS.SHA1('x')             ← 当函数用
 *   CryptoJS.AES.encrypt('x','k')  ← 当对象用
 * 第一版只返回了一个裸函数，于是 `AES.encrypt` 是 undefined，
 * 插件看到的是「encrypt is not a function」——压根没提「本运行时没提供 AES」，
 * 反而更难查（这是测试逮住的）。现在两种用法抛同一句明确的话。
 */
function missingFeature(name) {
  const boom = function () {
    throw new Error('crypto-js 的这个能力本运行时没有提供：' + name +
      '（已提供 MD5 / SHA256 / HmacSHA256 / enc.Hex / enc.Utf8 / enc.Base64）')
  }
  const methods = ['encrypt', 'decrypt', 'create', 'update', 'finalize', 'stringify', 'parse', 'reset', 'toString']
  for (let i = 0; i < methods.length; i++) boom[methods[i]] = boom
  return boom
}

const CryptoJS = {
  MD5: function (message) { return digestResult(hash.md5(message)) },
  SHA256: function (message) { return digestResult(hash.sha256(message)) },
  HmacSHA256: function (message, key) { return digestResult(hmacSha256(message, key)) },
  SHA1: missingFeature('SHA1'),
  SHA3: missingFeature('SHA3'),
  AES: missingFeature('AES'),
  enc: {
    Hex: { stringify: function (wordArray) { return wordArray._hex }, parse: function (hex) { return digestResult(String(hex)) } },
    Utf8: { stringify: function (wordArray) { return wordArray._hex }, parse: function (text) { return digestResult(bytesToHex(hash.utf8Bytes(text))) } },
    Base64: { stringify: function (wordArray) { return bytesToBase64(hexToBytes(wordArray._hex)) }, parse: function (text) { return digestResult(bytesToHex(base64ToBytes(text))) } }
  }
}

/* ------------------------------------------------------------------ */
/* dayjs 常用子集                                                      */
/* ------------------------------------------------------------------ */

function pad2(n) { return (n < 10 ? '0' : '') + n }

function formatDate(date, pattern) {
  const p = String(pattern || 'YYYY-MM-DDTHH:mm:ssZ')
  const map = {
    YYYY: String(date.getFullYear()),
    MM: pad2(date.getMonth() + 1),
    DD: pad2(date.getDate()),
    HH: pad2(date.getHours()),
    mm: pad2(date.getMinutes()),
    ss: pad2(date.getSeconds()),
    SSS: (date.getMilliseconds() < 100 ? (date.getMilliseconds() < 10 ? '00' : '0') : '') + date.getMilliseconds(),
    M: String(date.getMonth() + 1),
    D: String(date.getDate()),
    H: String(date.getHours()),
    m: String(date.getMinutes()),
    s: String(date.getSeconds())
  }
  return p.replace(/YYYY|MM|DD|HH|mm|ss|SSS|M|D|H|m|s/g, function (token) {
    return map[token] === undefined ? token : map[token]
  })
}

function createDayjs(input) {
  const date = input === undefined || input === null ? new Date()
    : (input instanceof Date ? input : new Date(typeof input === 'number' ? input : String(input)))

  const api = {
    _date: date,
    isValid: function () { return !isNaN(date.getTime()) },
    valueOf: function () { return date.getTime() },
    unix: function () { return Math.floor(date.getTime() / 1000) },
    format: function (pattern) { return formatDate(date, pattern) },
    year: function () { return date.getFullYear() },
    month: function () { return date.getMonth() },
    date: function () { return date.getDate() },
    toDate: function () { return date },
    clone: function () { return createDayjs(new Date(date.getTime())) },
    add: function (amount, unit) {
      const next = new Date(date.getTime())
      const n = Number(amount) || 0
      if (unit === 'day' || unit === 'days' || unit === 'd') next.setDate(next.getDate() + n)
      else if (unit === 'hour' || unit === 'hours' || unit === 'h') next.setHours(next.getHours() + n)
      else if (unit === 'minute' || unit === 'minutes' || unit === 'm') next.setMinutes(next.getMinutes() + n)
      else if (unit === 'second' || unit === 'seconds' || unit === 's') next.setSeconds(next.getSeconds() + n)
      else if (unit === 'month' || unit === 'months' || unit === 'M') next.setMonth(next.getMonth() + n)
      else if (unit === 'year' || unit === 'years' || unit === 'y') next.setFullYear(next.getFullYear() + n)
      else next.setMilliseconds(next.getMilliseconds() + n)
      return createDayjs(next)
    },
    startOf: function (unit) {
      const next = new Date(date.getTime())
      if (unit === 'day') next.setHours(0, 0, 0, 0)
      return createDayjs(next)
    }
  }
  api.subtract = function (amount, unit) { return api.add(-Number(amount || 0), unit) }
  return api
}

function dayjs(input) { return createDayjs(input) }
dayjs.unix = function (seconds) { return createDayjs(Number(seconds) * 1000) }

/* ------------------------------------------------------------------ */
/* 白名单 require                                                      */
/* ------------------------------------------------------------------ */

const WHITELIST = {
  axios: axios,
  'crypto-js': CryptoJS,
  qs: qs,
  he: he,
  dayjs: dayjs
}

/** 供 UI/诊断显示：白名单里有哪些、哪些明确没提供 */
export const AVAILABLE_PACKAGES = Object.keys(WHITELIST)
export const MISSING_PACKAGES = ['cheerio', 'big-integer', 'crypto-js/AES', 'crypto-js/SHA1']

/**
 * 造一个沙箱用的 require。
 * @param {Object} [extras] 额外可注入的包（宿主内部用，例如 'storage'）
 */
export function createRequire(extras) {
  const table = Object.assign({}, WHITELIST, extras || {})

  function sandboxRequire(name) {
    const key = String(name)
    if (Object.prototype.hasOwnProperty.call(table, key)) return table[key]
    throw new Error('插件 require 了未提供的包：' + key +
      '（本运行时提供：' + Object.keys(table).join(' / ') + '）')
  }

  /* MusicFree 的插件有时用 __musicfree_require 这个名字，两个都指向同一份 */
  sandboxRequire.resolve = function (name) { return sandboxRequire(name) }
  return sandboxRequire
}

export default createRequire

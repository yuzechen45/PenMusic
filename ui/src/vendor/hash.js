/**
 * 纯 JS 的 MD5 / SHA-256（音源插件用得上）。
 *
 * 为什么自己写而不是用 crypto-js：
 *   1. `crypto-js` 不在本仓库依赖里，离线环境装不进来；
 *   2. QuickJS 20200705 不支持 `?.` / `??`，现成的打包版本未必干净；
 *   3. 插件真正需要的只有这两个摘要：**插件身份哈希**（装/卸/查重）
 *      与**接口签名**（B 站那类 `sign = md5(query + appsec)`）。
 *
 * 支持 `hash.md5(str)` / `hash.sha256(str)`，都返回**小写十六进制字符串**。
 * 输入按 UTF-8 编码（中文、emoji 都不会出错）。
 *
 * 正确性由单元测试用标准测试向量锁住（空串 / "abc" / 中文 / 长文本）。
 */

/** 字符串 -> UTF-8 字节数组（不依赖 TextEncoder，那个在 QuickJS 里不一定有） */
export function utf8Bytes(text) {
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
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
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

function toHex(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] & 0xff
    out += (b < 16 ? '0' : '') + b.toString(16)
  }
  return out
}

/** 32 位循环左移 */
function rol(value, bits) {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0
}

/* ------------------------------------------------------------------ */
/* SHA-256                                                             */
/* ------------------------------------------------------------------ */

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]

export function sha256(text) {
  return sha256Bytes(utf8Bytes(text))
}

/**
 * 按**字节**做 SHA-256。
 *
 * 单独暴露出来是因为 HMAC 要摘要的是原始字节（内含 ≥0x80 的填充字节），
 * 不能走「字节 → 字符串 → UTF-8」那条路 —— 那样 ≥0x80 的字节会被重新编码成多字节，
 * 结果必然错（第一版就是这么写的，被测试逮住）。
 */
export function sha256Bytes(input) {
  const bytes = input.slice()
  const bitLength = bytes.length * 8

  /* 补位：0x80 + 若干 0 + 8 字节长度（大端） */
  bytes.push(0x80)
  while (bytes.length % 64 !== 56) bytes.push(0)
  const high = Math.floor(bitLength / 0x100000000)
  const low = bitLength >>> 0
  bytes.push((high >>> 24) & 0xff, (high >>> 16) & 0xff, (high >>> 8) & 0xff, high & 0xff)
  bytes.push((low >>> 24) & 0xff, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff)

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19

  const w = new Array(64)
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4
      w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0
    }
    for (let i = 16; i < 64; i++) {
      const s0 = (rol(w[i - 15], 25) ^ rol(w[i - 15], 14) ^ (w[i - 15] >>> 3)) >>> 0
      const s1 = (rol(w[i - 2], 15) ^ rol(w[i - 2], 13) ^ (w[i - 2] >>> 10)) >>> 0
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = (rol(e, 26) ^ rol(e, 21) ^ rol(e, 7)) >>> 0
      const ch = ((e & f) ^ (~e & g)) >>> 0
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = (rol(a, 30) ^ rol(a, 19) ^ rol(a, 10)) >>> 0
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  const out = []
  const words = [h0, h1, h2, h3, h4, h5, h6, h7]
  for (let i = 0; i < 8; i++) {
    out.push((words[i] >>> 24) & 0xff, (words[i] >>> 16) & 0xff, (words[i] >>> 8) & 0xff, words[i] & 0xff)
  }
  return toHex(out)
}

/* ------------------------------------------------------------------ */
/* MD5                                                                 */
/* ------------------------------------------------------------------ */

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
]

const MD5_K = (function () {
  const table = []
  for (let i = 0; i < 64; i++) {
    table.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0)
  }
  return table
})()

function md5Words(bytes, bitLength) {
  bytes.push(0x80)
  while (bytes.length % 64 !== 56) bytes.push(0)
  const low = bitLength >>> 0
  const high = Math.floor(bitLength / 0x100000000)
  bytes.push(low & 0xff, (low >>> 8) & 0xff, (low >>> 16) & 0xff, (low >>> 24) & 0xff)
  bytes.push(high & 0xff, (high >>> 8) & 0xff, (high >>> 16) & 0xff, (high >>> 24) & 0xff)
}

export function md5(text) {
  return md5Bytes(utf8Bytes(text))
}

/** 按字节做 MD5（与 sha256Bytes 同理，给需要原始字节的场景用） */
export function md5Bytes(input) {
  const bytes = input.slice()
  md5Words(bytes, bytes.length * 8)

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476

  for (let offset = 0; offset < bytes.length; offset += 64) {
    const m = new Array(16)
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4
      m[i] = (bytes[j] | (bytes[j + 1] << 8) | (bytes[j + 2] << 16) | (bytes[j + 3] << 24)) >>> 0
    }

    let a = a0, b = b0, c = c0, d = d0
    for (let i = 0; i < 64; i++) {
      let f, g
      if (i < 16) {
        f = (b & c) | (~b & d)
        g = i
      } else if (i < 32) {
        f = (d & b) | (~d & c)
        g = (5 * i + 1) % 16
      } else if (i < 48) {
        f = b ^ c ^ d
        g = (3 * i + 5) % 16
      } else {
        f = c ^ (b | ~d)
        g = (7 * i) % 16
      }
      f = (f + a + MD5_K[i] + m[g]) >>> 0
      a = d
      d = c
      c = b
      b = (b + rol(f, MD5_S[i])) >>> 0
    }

    a0 = (a0 + a) >>> 0
    b0 = (b0 + b) >>> 0
    c0 = (c0 + c) >>> 0
    d0 = (d0 + d) >>> 0
  }

  const out = []
  const words = [a0, b0, c0, d0]
  for (let i = 0; i < 4; i++) {
    out.push(words[i] & 0xff, (words[i] >>> 8) & 0xff, (words[i] >>> 16) & 0xff, (words[i] >>> 24) & 0xff)
  }
  return toHex(out)
}

/* ------------------------------------------------------------------ */
/* SHA-1                                                               */
/* ------------------------------------------------------------------ */

/**
 * 按字节做 SHA-1。
 *
 * 为什么补上它：有些音源接口的签名用的是 SHA-1（`sha1(...)`），
 * 而 QuickJS 里没有 WebCrypto（`crypto.subtle`），插件在 RN 上能跑、
 * 到这台设备就报「crypto is not defined」或「subtle is undefined」。
 * 有了它，polyfills.js 就能给插件提供一个能用的 `crypto.subtle.digest`。
 */
export function sha1Bytes(input) {
  const bytes = input.slice()
  const bitLength = bytes.length * 8

  bytes.push(0x80)
  while (bytes.length % 64 !== 56) bytes.push(0)
  const high = Math.floor(bitLength / 0x100000000)
  const low = bitLength >>> 0
  bytes.push((high >>> 24) & 0xff, (high >>> 16) & 0xff, (high >>> 8) & 0xff, high & 0xff)
  bytes.push((low >>> 24) & 0xff, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff)

  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0
  const w = new Array(80)

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4
      w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0
    }
    for (let i = 16; i < 80; i++) {
      w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1)
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4
    for (let i = 0; i < 80; i++) {
      let f, k
      if (i < 20) {
        f = (b & c) | (~b & d)
        k = 0x5a827999
      } else if (i < 40) {
        f = b ^ c ^ d
        k = 0x6ed9eba1
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = 0x8f1bbcdc
      } else {
        f = b ^ c ^ d
        k = 0xca62c1d6
      }
      const temp = (rol(a, 5) + f + e + k + w[i]) >>> 0
      e = d
      d = c
      c = rol(b, 30)
      b = a
      a = temp
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
  }

  const out = []
  const words = [h0, h1, h2, h3, h4]
  for (let i = 0; i < 5; i++) {
    out.push((words[i] >>> 24) & 0xff, (words[i] >>> 16) & 0xff, (words[i] >>> 8) & 0xff, words[i] & 0xff)
  }
  return toHex(out)
}

export function sha1(text) {
  return sha1Bytes(utf8Bytes(text))
}

export default {
  md5: md5,
  sha1: sha1,
  sha256: sha256,
  md5Bytes: md5Bytes,
  sha1Bytes: sha1Bytes,
  sha256Bytes: sha256Bytes,
  utf8Bytes: utf8Bytes
}

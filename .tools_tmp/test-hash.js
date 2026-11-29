/**
 * vendor/hash.js 的正确性验证：与 Node 内置 crypto 逐条对比。
 *
 * 为什么必须这么验：摘要算法自己手写，肉眼是看不出对错的 ——
 * 边界（55/56/57/63/64/65 字节）、多块、UTF-8 多字节都最容易写错，
 * 而错了以后表现是「插件装不上/签名不对」，排查成本极高。
 * 这里直接拿 Node 的标准实现当参照物，跑一批长度与内容都刁钻的样本。
 *
 * 用法：node .tools_tmp/test-hash.js     退出码 1 = 不一致
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const crypto = require('crypto')

const FILE = path.join(__dirname, '..', 'ui', 'src', 'vendor', 'hash.js')
let js = fs.readFileSync(FILE, 'utf8')
  .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
  /* `export default { ... }` 是多行的：只删这一行会把对象体留下（语法错） */
  .replace(/^export default\s*\{/m, 'var __defaultObject = {')
  .replace(/^export default .*$/m, '')
js += '\nmodule.exports = { md5: md5, sha1: sha1, sha256: sha256, md5Bytes: md5Bytes,' +
  ' sha1Bytes: sha1Bytes, sha256Bytes: sha256Bytes, utf8Bytes: utf8Bytes,' +
  ' default: (typeof __defaultObject !== "undefined") ? __defaultObject : null }\n'

const sandbox = { module: { exports: {} }, console: console }
sandbox.global = sandbox
vm.runInNewContext(js, sandbox, { filename: 'hash.js' })
const hash = sandbox.module.exports

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++ }
  else { fail++; console.log('  XX   ' + label + (extra ? '   ' + extra : '')) }
}

/* 样本：空串、短串、块边界各档、多字节、长文本 */
const samples = [
  '',
  'a',
  'abc',
  'message digest',
  'The quick brown fox jumps over the lazy dog',
  '中文',
  '中文和 English 混排 + emoji 🎵🚀',
  'a'.repeat(55),
  'a'.repeat(56),
  'a'.repeat(57),
  'a'.repeat(63),
  'a'.repeat(64),
  'a'.repeat(65),
  'a'.repeat(119),
  'a'.repeat(120),
  'a'.repeat(1000),
  '抖音神曲 - 某歌手.mp3',
  '{"platform":"test","version":"1.0.0"}'
]

const vectors = {
  sha256: {
    '': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    abc: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq':
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
  },
  md5: {
    '': 'd41d8cd98f00b204e9800998ecf8427e',
    abc: '900150983cd24fb0d6963f7d28e17f72',
    'The quick brown fox jumps over the lazy dog': '9e107d9d372bb6826bd81d3542a419d6'
  }
}

console.log('固定测试向量（标准值）')
Object.keys(vectors.sha256).forEach(function (input) {
  const got = hash.sha256(input)
  ok('sha256("' + input.slice(0, 20) + '")', got === vectors.sha256[input], '得到 ' + got)
})
Object.keys(vectors.md5).forEach(function (input) {
  const got = hash.md5(input)
  ok('md5("' + input.slice(0, 20) + '")', got === vectors.md5[input], '得到 ' + got)
})

console.log('')
console.log('与 Node crypto 逐条对比（' + samples.length + ' 个样本，含块边界与多字节）')
samples.forEach(function (s) {
  const expectSha = crypto.createHash('sha256').update(s, 'utf8').digest('hex')
  const expectMd5 = crypto.createHash('md5').update(s, 'utf8').digest('hex')
  const gotSha = hash.sha256(s)
  const gotMd5 = hash.md5(s)
  const label = 'len=' + s.length + ' ' + JSON.stringify(s.slice(0, 12))
  ok('sha256 ' + label, gotSha === expectSha, '得到 ' + gotSha + ' 期望 ' + expectSha)
  ok('md5    ' + label, gotMd5 === expectMd5, '得到 ' + gotMd5 + ' 期望 ' + expectMd5)
})

console.log('')
console.log('utf8Bytes 的字节长度（中文 3 字节、emoji 4 字节）')
ok('中文 -> 6 字节', hash.utf8Bytes('中文').length === 6, String(hash.utf8Bytes('中文').length))
ok('emoji -> 4 字节', hash.utf8Bytes('🎵').length === 4, String(hash.utf8Bytes('🎵').length))
ok('ASCII -> 1 字节', hash.utf8Bytes('a').length === 1)

console.log('')
console.log('SHA-1（为 crypto.subtle 补的）与 Node 对比')
samples.forEach(function (s) {
  const expect = crypto.createHash('sha1').update(s, 'utf8').digest('hex')
  const got = hash.sha1(s)
  ok('sha1 len=' + s.length + ' ' + JSON.stringify(s.slice(0, 12)), got === expect,
    '得到 ' + got + ' 期望 ' + expect)
})

/* 字节级入口：喂 ≥0x80 的原始字节（HMAC / 二进制摘要走的就是它） */
const rawBytes = [0x00, 0x80, 0xff, 0x01, 0x7f, 0xab, 0xcd, 0xef]
ok('sha1Bytes 与 Node 一致（原始字节）',
  hash.sha1Bytes(rawBytes) === crypto.createHash('sha1').update(Buffer.from(rawBytes)).digest('hex'),
  hash.sha1Bytes(rawBytes))
ok('sha256Bytes 与 Node 一致（原始字节）',
  hash.sha256Bytes(rawBytes) === crypto.createHash('sha256').update(Buffer.from(rawBytes)).digest('hex'))

console.log('')
console.log(fail === 0
  ? '[test-hash] 全部通过（' + pass + ' 项）'
  : '[test-hash] ' + fail + ' 项不通过（通过 ' + pass + '）')
process.exit(fail === 0 ? 0 : 1)

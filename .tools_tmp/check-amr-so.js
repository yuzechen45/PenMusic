/**
 * 检查打出来的 .amr 里那两个原生模块是不是新的。
 *
 * 由来：`build-ui.js --pack` 只是把 `ui/libs/` 拷进包（见构建输出
 * 「libs 同步成功」）。如果只改了 C++ 源码而没重新交叉编译，
 * 包里躺着的仍然是上一版 `.so`，蓝牙采样率不会变 —— 这是一个
 * 「源码对了但行为没变」的典型坑，所以直接读包里的字节来验。
 *
 * 用法：node .tools_tmp/check-amr-so.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
/*
 * 包名现算（`<appid>.<version 的点换成下划线>.amr`）：写死某个版本的话，
 * 这个脚本会在作者升级之后**悄悄检查旧包**，看着是绿的其实什么都没验。
 */
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'ui', 'package.json'), 'utf8'))
const AMR_NAME = PKG.appid + '.' + String(PKG.version).split('.').join('_') + '.amr'
const AMR = path.join(ROOT, 'ui', AMR_NAME)
const ENTRIES = ['libs/arm64/libjsapi_baigei.so', 'libs/arm/libjsapi_baigei.so']

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  OK   ' + label) }
  else { fail++; console.log('  XX   ' + label + (extra ? '   ' + extra : '')) }
}

/**
 * 手写一个最小 ZIP 读取：只走中央目录，拿「压缩后字节区间 → 本地头」，
 * 不做解压（.so 是 deflate 存的，必须解开才能查字符串）。
 */
function zipEntries(buf) {
  /* 找 EOCD（0x06054b50），从尾部往前扫，注释最多 64K */
  let eocd = -1
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 22 - 65536; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('找不到 ZIP 结尾记录')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = {}
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('中央目录损坏 @' + p)
    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOff = buf.readUInt32LE(p + 42)
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8')
    /* 本地头长度不固定（extra 可能和中央目录里不一样），按本地头重新算 */
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const dataOff = localOff + 30 + lNameLen + lExtraLen
    out[name] = { method, compSize, dataOff, name }
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

const zlib = require('zlib')

console.log(AMR.replace(ROOT + path.sep, ''))
if (!fs.existsSync(AMR)) {
  ok('产物存在', false, '先跑 node tools/build-ui.js --pack')
} else {
  const buf = fs.readFileSync(AMR)
  console.log('  体积 ' + buf.length + ' 字节')
  const entries = zipEntries(buf)
  for (const name of ENTRIES) {
    const e = entries[name]
    if (!e) { ok(name + ' 在包里', false); continue }
    let raw
    if (e.method === 0) raw = buf.slice(e.dataOff, e.dataOff + e.compSize)
    else if (e.method === 8) raw = zlib.inflateRawSync(buf.slice(e.dataOff, e.dataOff + e.compSize))
    else { ok(name + ' 压缩方式可识别', false, 'method=' + e.method); continue }
    const text = raw.toString('latin1')
    const c441 = (text.match(/44100/g) || []).length
    const c480 = (text.match(/48000/g) || []).length
    console.log('  ' + name + '：解出 ' + raw.length + ' 字节，44100×' + c441 + '，48000×' + c480)
    ok(name + ' 里的 aplay 是 48000', text.indexOf('aplay -q -r 48000') >= 0)
    ok(name + ' 里没有 44100', c441 === 0)
    ok(name + ' 里 48000 至少两处', c480 >= 2, '实际 ' + c480)
  }
}

console.log('')
if (fail) console.log('不通过 ' + fail + ' 项（通过 ' + pass + '）')
else console.log('全部通过（' + pass + ' 项）')
process.exit(fail === 0 ? 0 : 1)

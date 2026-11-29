#!/usr/bin/env node
/**
 * 生成应用图标 ui/app_icon.png（256x256）。
 * 纯 Node 实现（zlib + 手写 PNG chunk），无需任何依赖。
 *
 * 图形：深色底 + 青色同心圆（唱片造型）
 */

const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

const SIZE = 256

const BG = [0x0f, 0x13, 0x18, 0xff]
const RING = [0x55, 0xd6, 0xbe, 0xff]
const INNER = [0x10, 0x3a, 0x37, 0xff]
const HOLE = [0x55, 0xd6, 0xbe, 0xff]

const cx = (SIZE - 1) / 2
const cy = (SIZE - 1) / 2
const R_OUT = 92
const R_MID = 74
const R_HOLE = 20

function pick(x, y) {
  const dx = x - cx
  const dy = y - cy
  const d2 = dx * dx + dy * dy
  if (d2 <= R_HOLE * R_HOLE) return HOLE
  if (d2 <= R_MID * R_MID) return INNER
  if (d2 <= R_OUT * R_OUT) return RING
  return BG
}

function crc32(buf) {
  let c
  const table = crc32.table || (crc32.table = (() => {
    const t = new Int32Array(256)
    for (let n = 0; n < 256; n++) {
      c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      t[n] = c
    }
    return t
  })())
  let crc = -1
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xff]
  return (crc ^ -1) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const body = Buffer.concat([typeBuf, data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}

// 原始扫描线：每行 1 字节 filter(0) + RGBA
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1))
let p = 0
for (let y = 0; y < SIZE; y++) {
  raw[p++] = 0
  for (let x = 0; x < SIZE; x++) {
    const c = pick(x, y)
    raw[p++] = c[0]
    raw[p++] = c[1]
    raw[p++] = c[2]
    raw[p++] = c[3]
  }
}

const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(SIZE, 0)
ihdr.writeUInt32BE(SIZE, 4)
ihdr[8] = 8   // bit depth
ihdr[9] = 6   // color type RGBA
ihdr[10] = 0  // compression
ihdr[11] = 0  // filter
ihdr[12] = 0  // interlace

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
])

// 只在没有图标时生成占位图，绝不覆盖已有素材
const target = path.resolve(__dirname, '..', 'ui', 'icon.png')
if (fs.existsSync(target) && fs.statSync(target).size > 0) {
  console.log('[make-icon] 已存在图标，跳过：' + target)
  console.log('            （如需替换，请直接覆盖该文件）')
  process.exit(0)
}
fs.writeFileSync(target, png)
console.log('[make-icon] 已生成占位图标 ' + target + '（' + png.length + ' 字节，' + SIZE + 'x' + SIZE + '）')

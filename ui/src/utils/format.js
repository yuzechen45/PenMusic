/**
 * 通用格式化与小工具函数。
 * 不依赖任何原生能力，纯 JS，任何环境都能安全执行。
 */

/** 数字裁剪到 [min, max] 区间。 */
export function clamp(value, min, max) {
  const n = Number(value)
  if (!isFinite(n)) return min
  if (n < min) return min
  if (n > max) return max
  return n
}

/** 秒 -> mm:ss（超过一小时显示 h:mm:ss）。 */
export function formatTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const s = total % 60
  const m = Math.floor(total / 60) % 60
  const h = Math.floor(total / 3600)
  const two = (n) => (n < 10 ? '0' + n : String(n))
  if (h > 0) return h + ':' + two(m) + ':' + two(s)
  return two(m) + ':' + two(s)
}

/** 字节 -> 人类可读体积。 */
export function formatSize(bytes) {
  const n = Number(bytes) || 0
  if (n <= 0) return '--'
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB'
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB'
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB'
}

/** 时间戳（毫秒）-> YYYY-MM-DD HH:mm。无法解析时返回占位符。 */
export function formatDate(ms) {
  const t = Number(ms)
  if (!t || !isFinite(t) || t <= 0) return '--'
  const d = new Date(t)
  if (isNaN(d.getTime())) return '--'
  const two = (n) => (n < 10 ? '0' + n : String(n))
  return (
    d.getFullYear() +
    '-' + two(d.getMonth() + 1) +
    '-' + two(d.getDate()) +
    ' ' + two(d.getHours()) +
    ':' + two(d.getMinutes())
  )
}

/**
 * 从文件名推断「歌名 / 歌手」（**仅在文件没有 ID3 标签时兜底**）。
 *
 * 中文曲库以「歌名 - 歌手.mp3」为主，所以默认把左边当歌名。
 * 之前方向写反了，导致这类文件把歌手显示成标题。
 * 准确的标题以 ID3 标签为准（services/library.js 会读 TIT2 / TPE1）。
 */
export function parseFileName(rawName) {
  const name = String(rawName || '')
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const parts = base.split(/\s+-\s+/)
  if (parts.length >= 2) {
    const left = parts[0].trim()
    const right = parts.slice(1).join(' - ').trim()
    return { title: left || right, artist: right }
  }
  return { title: base.trim(), artist: '' }
}

/** 取路径最后一段。 */
export function baseName(path) {
  const p = String(path || '')
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i >= 0 ? p.slice(i + 1) : p
}

/** 去掉路径最后一段，保留目录（不含结尾斜杠）。 */
export function dirName(path) {
  const p = String(path || '')
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i > 0 ? p.slice(0, i) : ''
}

/** 去掉扩展名。 */
export function stripExt(name) {
  const s = String(name || '')
  const i = s.lastIndexOf('.')
  return i > 0 ? s.slice(0, i) : s
}

/**
 * 按字典序比较，中文优先按拼音（依赖运行时的 localeCompare 实现，
 * 若运行时不支持 locale 参数则自动退化为码点比较）。
 */
export function compareText(a, b) {
  const sa = String(a == null ? '' : a)
  const sb = String(b == null ? '' : b)
  try {
    const r = sa.localeCompare(sb, 'zh-Hans-CN')
    if (r !== 0) return r
  } catch (e) {
    // 运行时不支持 locale 参数，忽略
  }
  if (sa === sb) return 0
  return sa < sb ? -1 : 1
}

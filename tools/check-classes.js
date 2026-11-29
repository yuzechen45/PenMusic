#!/usr/bin/env node
/**
 * 样式类名体检：找出「同一个类名在多处定义」与「模板用了但没人定义」。
 *
 * 为什么需要它：本平台把样式**按类名全局注册，重复定义谁最后注册谁生效**
 * （README 里 `.page` 踩过一次）。后果是页面之间会互相污染，而且**和加载顺序有关**：
 * 「先进设置页再进关于页，设置页的行高就变了」这种问题靠肉眼几乎查不出来。
 *
 * 于是页面骨架、分组、行这些名字必须**一个名字只有一处定义**。
 * 这个脚本把违例列出来，构建前跑一遍。
 *
 * 用法：node tools/check-classes.js
 * 退出码：有「页面之间」的冲突 -> 1，只有提示性信息 -> 0
 */
const fs = require('fs')
const path = require('path')

const SRC = path.resolve(__dirname, '..', 'ui', 'src')

/** 平台 / 第三方提供，不算「没人定义」 */
const EXTERNAL = new Set([
  'page', 'scroller', 'text', 'image', 'div', 'span'
])

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name)
    const st = fs.statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (/\.(vue|less)$/.test(name)) out.push(p)
  }
  return out
}

/** 去掉注释、折叠空白 —— 用来判断「两份定义内容是否相同」 */
function normalize(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 取出一个文件里所有「单类名选择器」的规则体。
 * 返回 [{ cls, body, line, props }]
 */
function rulesOf(file) {
  const raw = fs.readFileSync(file, 'utf8')
  let css = raw
  if (file.endsWith('.vue')) {
    const m = raw.match(/<style[^>]*>([\s\S]*?)<\/style>/)
    css = m ? m[1] : ''
  }
  const lines = css.split(/\r?\n/)
  const out = []
  // 选择器行 -> 之后第一个 { ... } 平衡块
  for (let i = 0; i < lines.length; i++) {
    const sel = lines[i].trim()
    const m = sel.match(/^\.([A-Za-z][\w-]*)(:[\w-]+)?\s*\{$/)
    if (!m) continue
    const body = []
    let depth = 1
    let j = i + 1
    for (; j < lines.length && depth > 0; j++) {
      const l = lines[j]
      depth += (l.match(/\{/g) || []).length
      depth -= (l.match(/\}/g) || []).length
      if (depth > 0) body.push(l)
    }
    const text = normalize(body.join(' '))
    out.push({
      cls: m[1],
      pseudo: m[2] || '',
      body: text,
      line: i + 1,
      props: text ? text.split(';').filter(Boolean).length : 0
    })
  }
  return out
}

/** 模板里静态 class="a b c" 用到的类名 */
function usedClasses(file) {
  if (!file.endsWith('.vue')) return []
  const raw = fs.readFileSync(file, 'utf8')
  const m = raw.match(/<template>([\s\S]*?)<\/template>/)
  if (!m) return []
  const used = new Set()
  const re = /class="([^"]*)"/g
  let x
  while ((x = re.exec(m[1])) !== null) {
    x[1].split(/\s+/).forEach((c) => {
      if (/^[A-Za-z][\w-]*$/.test(c)) used.add(c)
    })
  }
  return Array.from(used)
}

const files = walk(SRC, [])
const defs = new Map()          // cls -> [{file, line, body, props, pseudo}]
const used = new Map()          // cls -> [file]

for (const file of files) {
  for (const r of rulesOf(file)) {
    if (r.pseudo) continue     // :active / :hover 单独看，不参与「内容是否相同」判断
    if (!defs.has(r.cls)) defs.set(r.cls, [])
    defs.get(r.cls).push({ file, line: r.line, body: r.body, props: r.props })
  }
  for (const c of usedClasses(file)) {
    if (!used.has(c)) used.set(c, [])
    used.get(c).push(file)
  }
}

const rel = (p) => path.relative(path.resolve(__dirname, '..'), p).replace(/\\/g, '/')

let pageConflicts = 0
const conflicts = []
const overrides = []

for (const [cls, list] of defs) {
  if (list.length < 2) continue
  const bodies = new Set(list.map((d) => d.body))
  if (bodies.size === 1) continue          // 内容完全一样 -> 注册顺序无关，安全
  const pageFiles = list.filter((d) => d.file.includes(path.sep + 'pages' + path.sep))
  const shared = list.filter((d) => d.file.includes(path.sep + 'styles' + path.sep))
  const item = { cls, list }
  if (pageFiles.length >= 2) {
    conflicts.push(item)
    pageConflicts++
  } else if (shared.length >= 1 && pageFiles.length === 1) {
    overrides.push(item)
  } else {
    overrides.push(item)
  }
}

console.log('=== 一、页面之间抢同一个类名（内容不同，谁最后加载谁生效）===')
if (!conflicts.length) {
  console.log('  无')
} else {
  for (const it of conflicts) {
    console.log('  .' + it.cls)
    for (const d of it.list) {
      console.log('      ' + rel(d.file) + ':' + d.line + '   ' + d.props + ' 条属性')
    }
  }
}

console.log('')
console.log('=== 二、页面改写公共类（styles/ 或组件里的定义被页面覆盖）===')
if (!overrides.length) {
  console.log('  无')
} else {
  for (const it of overrides) {
    const where = it.list.map((d) => rel(d.file) + ':' + d.line).join(' , ')
    console.log('  .' + it.cls + '  ->  ' + where)
  }
}

console.log('')
console.log('=== 三、模板用了、但全项目没有任何地方定义 ===')
const dangling = []
for (const [cls, files2] of used) {
  if (defs.has(cls)) continue
  if (EXTERNAL.has(cls)) continue
  dangling.push(cls + '  ->  ' + files2.map(rel).join(' , '))
}
if (!dangling.length) console.log('  无')
else dangling.forEach((t) => console.log('  ' + t))

console.log('')
console.log(pageConflicts === 0
  ? '[check-classes] 页面之间没有类名冲突'
  : '[check-classes] ' + pageConflicts + ' 个类名被多个页面重复定义，必须改成各页独立的名字')
process.exit(pageConflicts === 0 ? 0 : 1)

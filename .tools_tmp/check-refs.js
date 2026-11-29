/**
 * 轻量引用检查：找出「调用了但没有定义」的标识符。
 *
 * 起因：整文件重写 store.js 时漏掉了 tryWrite / tryRead / normalizeRead，
 * **构建照样成功**（rollup 不做这层检查），装到机器上一扫曲库就
 * `ReferenceError: tryWrite is not defined`。
 * 这个脚本补偿这一步：在构建前跑一遍，把这类错误挡在装机器之前。
 *
 * 用法：node .tools_tmp/check-refs.js
 */
const fs = require('fs')
const path = require('path')

const ROOT = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, '..', 'ui', 'src')

/** 语言关键字 / 内建对象 / 平台全局，不算「未定义」 */
const ALLOW = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'function', 'new',
  'do', 'else', 'try', 'of', 'in', 'async', 'await', 'delete', 'void', 'instanceof',
  'String', 'Number', 'Boolean', 'Object', 'Array', 'JSON', 'Date', 'Promise',
  'Math', 'Map', 'Set', 'RegExp', 'Error', 'Symbol', 'WeakMap',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'setTimeout', 'clearTimeout', 'setInterval',
  'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame',
  'require', 'console', 'globalThis', 'undefined', 'NaN',
  'super', 'import', 'this', 'arguments', 'eval',
  // 平台全局
  '$falcon', '$page', '$appid', '$workspace', '$dataDir'
])

function collectSource(file) {
  const raw = fs.readFileSync(file, 'utf8')
  if (file.endsWith('.vue')) {
    const m = raw.match(/<script>([\s\S]*?)<\/script>/)
    return m ? m[1] : ''
  }
  return raw
}

/** 收集「定义了」的标识符 */
function collectDefined(src) {
  const names = new Set()
  const add = (re) => {
    let m
    while ((m = re.exec(src)) !== null) names.add(m[1])
  }
  add(/(?:async\s+)?function\s+(\w+)/g)          // function foo(
  add(/\b(?:const|let|var)\s+(\w+)/g)            // const foo =
  add(/\bclass\s+(\w+)/g)                        // class Foo
  add(/import\s+(\w+)\s+from/g)                  // import Vue from
  add(/import\s+\*\s+as\s+(\w+)/g)               // import * as ns
  /*
   * 方法简写：`async toggleAutoSave() {` —— Vue 的 methods 就是这么写的。
   * 必须要求「右括号后面紧跟 {」，否则 `tryWrite(api, ...)` 这种**调用**
   * 也会被当成定义 —— 上一版正是栽在这里，检查器对故意写坏的文件报「通过」，
   * 等于给了我假信心。
   */
  add(/(?:^|[{,;\s])(\w+)\s*\([^()]*\)\s*\{/g)

  // 解构 import 里的逐个名字
  let m
  const impRe = /import\s*\{([^}]*)\}/g
  while ((m = impRe.exec(src)) !== null) {
    m[1].split(',').forEach((part) => {
      const name = part.trim().split(/\s+as\s+/).pop().trim()
      if (/^\w+$/.test(name)) names.add(name)
    })
  }

  // 函数参数： function foo(a, b)  与  (a, b) => ...  与方法简写 foo(a, b) {
  const paramRes = [
    /function\s*\w*\s*\(([^()]*)\)/g,
    /\(([^()]*)\)\s*=>/g,
    /(?:^|[{,;\s])\w+\s*\(([^()]*)\)\s*\{/g
  ]
  for (const re of paramRes) {
    const rx = new RegExp(re.source, 'g')
    while ((m = rx.exec(src)) !== null) {
      m[1].split(',').forEach((part) => {
        const name = part.trim().replace(/=.*$/, '').replace(/^\.\.\./, '').trim()
        if (/^\w+$/.test(name)) names.add(name)
      })
    }
  }

  // 单参数箭头函数： x => ...
  add(/(?:^|[,(=\s])(\w+)\s*=>/g)

  // 对象字面量的键： { foo: 1 }
  add(/(?:^|[{,\s])(\w+)\s*:/g)

  return names
}

/** 收集「被调用了」的标识符 */
function collectCalled(src) {
  const out = new Set()
  // 去掉字符串与注释，避免误报
  const cleaned = src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``')
  const re = /(?<![\w.$])(\w+)\s*\(/g
  let m
  while ((m = re.exec(cleaned)) !== null) out.add(m[1])
  return out
}

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name)
    const st = fs.statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (/\.(js|vue)$/.test(name)) out.push(p)
  }
  return out
}

/*
 * 第三方整包（UMD 打包产物）不参与这项检查。
 *
 * 它们合法地引用 `define` / `module` / `exports` —— 那是 AMD/CommonJS 的运行时约定，
 * 不是「忘了定义」；为了它们往 ALLOW 里加词，会把真正要盯的名字一起放过。
 * 注意只豁免这几个打包文件：`ui/src/vendor/hash.js` 是我们自己写的，照样要查。
 */
const VENDOR_BUNDLES = new Set(['he.js', 'qs.js'])

let problems = 0
const files = walk(ROOT, []).filter((f) => !VENDOR_BUNDLES.has(path.basename(f)))
for (const file of files) {
  const src = collectSource(file)
  if (!src) continue
  const defined = collectDefined(src)
  const called = collectCalled(src)
  const missing = []
  for (const name of called) {
    if (ALLOW.has(name)) continue
    if (defined.has(name)) continue
    if (/^[A-Z]/.test(name)) continue   // 组件名 / 构造器，交给运行时报错
    missing.push(name)
  }
  if (missing.length) {
    problems++
    console.log('  ' + path.relative(path.join(__dirname, '..'), file))
    console.log('      未定义却被调用: ' + missing.join(', '))
  }
}

console.log('')
console.log(problems === 0
  ? '引用检查通过：没有「调用了但没定义」的标识符'
  : problems + ' 处可疑引用（请人工确认）')

/* ------------------------------------------------------------------ */
/* 原生侧不变量：中断证据必须先抄下来，再清现场                        */
/* ------------------------------------------------------------------ */

/**
 * 起因（真事）：reapLocked() 里既置 endReason_="aborted"，又把 device_ 清空；
 * 而 JS 正是靠「中断前是不是蓝牙」决定停在本首还是切下一首。
 * 一度写成了「先清后抄」，于是 JS 永远读到空串 -> 蓝牙断开照样跳下一首，
 * 症状和「代码没生效」一模一样，白白怀疑了半天是不是包没装上。
 *
 * 这个顺序没有任何编译期保护（两行都合法、都编译得过），只能在构建前静态盯住。
 * 用法：node .tools_tmp/check-refs.js [uiSrcDir] [AudioBridge.cpp]
 */
function checkAbortSnapshot(cppPath) {
  let src
  try {
    src = fs.readFileSync(cppPath, 'utf8')
  } catch (err) {
    console.log('（跳过原生不变量检查：读不到 ' + cppPath + '）')
    return 0
  }

  /*
   * 截取某个成员函数的函数体：从它的签名行之后，到下一个顶层定义之前。
   *
   * 这里**必须按行来**。第一版是「在整份源码里 exec 出签名位置，再从它后面
   * 找下一个定义」，结果 nextRe 在 `oid AudioBridge::reapLocked(` 上又匹配了
   * 同一行（`oid ` 正好能吃进 `[\w:<>,&* ]*`），于是切出长度 0 的函数体，
   * 对**正确**的源码报「找不到 reapLocked()」—— 检查器自己坏了。
   * 这就是为什么新增检查一定要拿「正确的源码」和「故意写坏的源码」各跑一遍：
   * 只会报错的检查器和只会通过的检查器一样没用。
   */
  const lines = src.split(/\r?\n/)
  function bodyOf(name) {
    const defRe = new RegExp('^[A-Za-z_][\\w:<>,&* ]*AudioBridge::' + name + '\\s*\\(')
    const anyDefRe = /^[A-Za-z_][\w:<>,&* ]*AudioBridge::\w+\s*\(/
    let start = -1
    for (let i = 0; i < lines.length; i++) {
      if (defRe.test(lines[i])) {
        start = i
        break
      }
    }
    if (start < 0) return ''
    const body = []
    for (let i = start + 1; i < lines.length; i++) {
      if (anyDefRe.test(lines[i])) break
      body.push(lines[i])
    }
    return body.join('\n')
  }

  const bad = []

  const reap = bodyOf('reapLocked')
  if (!reap) {
    bad.push('找不到 reapLocked() —— 检查器本身可能失效了（函数被改名？）')
  } else {
    const snapshotAt = reap.indexOf('endWasBluetooth_ =')
    const clearAt = reap.indexOf('device_.clear()')
    if (snapshotAt < 0) {
      bad.push('reapLocked() 不再记录中断快照 endWasBluetooth_ —— JS 拿不到' +
        '「中断前是不是蓝牙」，蓝牙断开会被当成普通退出切歌')
    } else if (clearAt >= 0 && snapshotAt > clearAt) {
      bad.push('reapLocked() 里 device_.clear() 出现在 endWasBluetooth_ 之前 —— ' +
        '证据先被清掉了，JS 读到的永远是空串（这正是那个 bug）')
    }
  }

  const launch = bodyOf('launchLocked')
  if (!launch) {
    bad.push('找不到 launchLocked() —— 检查器本身可能失效了')
  } else if (launch.indexOf('endWasBluetooth_ = false') < 0) {
    bad.push('launchLocked() 没有把中断快照复位 —— 上一次的中断会误伤下一次播放')
  }

  if (bad.length) {
    problems++
    console.log('')
    console.log('  jsapi/src/Media/AudioBridge.cpp')
    bad.forEach((t) => console.log('      ' + t))
  } else {
    console.log('原生不变量通过：中断快照先抄后清，且每次播放都复位')
  }
  return bad.length
}

const cpp = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.join(__dirname, '..', 'jsapi', 'src', 'Media', 'AudioBridge.cpp')
checkAbortSnapshot(cpp)

console.log('')
console.log(problems === 0 ? '全部检查通过' : problems + ' 处问题，见上')
process.exit(problems === 0 ? 0 : 1)

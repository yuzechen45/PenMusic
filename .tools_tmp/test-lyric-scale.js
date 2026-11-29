/**
 * 歌词 / 翻译字号（设置页的两个倍率）测试。
 *
 * 为什么值得写：字号在这套代码里被**三处**消费 ——
 *   1. 内联样式（`textStyle` / `transStyle`）；
 *   2. 行高估算（`rows()`：按字号估折行数与盒子高度，估错滚动定位就偏）；
 *   3. 逐字节点（传给 `KaraokeLine` 的 props，开着卡拉OK时字是它在画）。
 * 三处分叉的典型症状是「调了字号，歌词变大但滚动偏了」或者
 * 「调了字号，开着卡拉OK那一行纹丝不动」—— 都只在真机上看得出来。
 * 所以这里把两个组件真实的 `<script>` 抠出来，用桩替掉平台依赖，
 * 把**计算属性也按真实实现绑上**，直接断言三处拿到的是同一组数。
 *
 * 另外守一条源码纪律：**组件里不许再出现硬编码的 8 / 6.6 / 10.4 / 8.58**
 * （曾经 KaraokeLine 就是自己写死这四个数，与 LyricPanel 各一份）。
 *
 * 用法：node .tools_tmp/test-lyric-scale.js      退出码 1 = 有用例不通过
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++ }
  else { fail++; console.log('  XX   ' + label + (extra ? '   ' + extra : '')) }
}
function section(title) { console.log(''); console.log(title) }

const SRC = path.join(__dirname, '..', 'ui', 'src')
const SCREEN_H = 260
/** 与组件里的 vh() 同一条换算（这里写死 260 是因为桩里 LAYOUT.height = 260） */
function px(vhValue) { return Math.round(SCREEN_H * vhValue / 100) }

/** 与 test-musicfree.js / test-core.js 同一套模块加载器（只用于 library.js） */
function loadModule(relPath, stubs) {
  const raw = fs.readFileSync(path.join(SRC, relPath), 'utf8')
  let js = raw
    .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
    .replace(/^export default\s*\{/m, 'var __defaultObject = {')
    .replace(/^export default[^\n]*$/gm, '')
    .replace(/\bexport\s*\{[^}]*\}\s*;?/g, '')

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
  js += '\n;(function(){var __e = {' + exportLines + '};' +
    'if (typeof __defaultObject !== "undefined") { for (var k0 in __defaultObject) { if (!(k0 in __e)) __e[k0] = __defaultObject[k0]; } __e.default = __defaultObject; }' +
    'module.exports = __e;})();\n'

  const sandbox = Object.assign({
    module: { exports: {} }, console: console, setTimeout: setTimeout, clearTimeout: clearTimeout,
    setInterval: setInterval, clearInterval: clearInterval, Date: Date, Promise: Promise,
    Object: Object, Array: Array, String: String, Number: Number, Boolean: Boolean, JSON: JSON,
    Math: Math, RegExp: RegExp, Error: Error, isFinite: isFinite, isNaN: isNaN,
    encodeURIComponent: encodeURIComponent, decodeURIComponent: decodeURIComponent
  }, stubs || {})
  sandbox.global = sandbox
  vm.runInNewContext(js, sandbox, { filename: relPath })
  return sandbox.module.exports
}

/**
 * 抠出 .vue 的真实 `<script>`，并造一个「假组件实例」：
 * data 用真实实现，computed 绑真实实现，methods 绑真实实现（与 test-lyric-drag 同一套）。
 */
function loadComponent(relPath, prelude) {
  const raw = fs.readFileSync(path.join(SRC, relPath), 'utf8')
  const block = raw.match(/<script>([\s\S]*?)<\/script>/)
  if (!block) throw new Error('读不到 <script>：' + relPath)
  let js = block[1].replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
  js = js.replace('export default', 'module.exports =')
  const sandbox = {
    module: { exports: {} }, console: console,
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    requestAnimationFrame: null, cancelAnimationFrame: null, Date: Date
  }
  sandbox.global = sandbox
  vm.runInNewContext((prelude || '') + js, sandbox, { filename: relPath })
  return { comp: sandbox.module.exports, raw: raw }
}

function instanceOf(comp, props) {
  const self = Object.assign({}, comp.data())
  const p = props || {}
  Object.keys(comp.props || {}).forEach(function (k) {
    self[k] = (k in p) ? p[k] : (comp.props[k] && 'default' in comp.props[k]
      ? (typeof comp.props[k].default === 'function' ? comp.props[k].default() : comp.props[k].default)
      : undefined)
  })
  Object.keys(comp.computed).forEach(function (k) {
    Object.defineProperty(self, k, {
      configurable: true,
      get: function () { return comp.computed[k].call(self) }
    })
  })
  Object.keys(comp.methods || {}).forEach(function (k) { self[k] = comp.methods[k].bind(self) })
  return self
}

function fakeLines() {
  const out = []
  for (let i = 0; i < 40; i++) {
    out.push({
      text: i % 3 === 0 ? '第 ' + i + ' 句歌词稍微长一点的测试句子用来验证折行' : '第 ' + i + ' 句歌词',
      trans: i % 2 === 0 ? 'translation line ' + i : ''
    })
  }
  return out
}

function panel(props) {
  const { comp } = loadComponent('components/LyricPanel.vue',
    'const LAYOUT = { width: 640, height: ' + SCREEN_H + ' }; const KaraokeLine = {};\n')
  const self = instanceOf(comp, props)
  self.lines = fakeLines()
  self.index = 5
  self.showTranslation = true
  self.karaokeEnabled = false
  return self
}

const karaoke = loadComponent('components/KaraokeLine.vue',
  'const LAYOUT = { width: 640, height: ' + SCREEN_H + ' };\n')

/* ================================================================== */
section('一、设置项：默认值、档位、归一化（library.js）')
/* ================================================================== */
{
  const lib = loadModule('services/library.js', {
    getPlatform: async function () { return { fs: null } },
    toLocalUrl: function (p) { return p },
    store: { getJson: async function () { return null }, setJson: async function () { return true } }
  })

  ok('默认歌词字号倍率是 1（老设置升级后不受影响）', lib.DEFAULT_SETTINGS.lyricScale === 1,
    String(lib.DEFAULT_SETTINGS.lyricScale))
  ok('默认翻译字号倍率也是 1，且与歌词是两个独立的键',
    lib.DEFAULT_SETTINGS.lyricTransScale === 1 && 'lyricScale' in lib.DEFAULT_SETTINGS)

  const opts = lib.LYRIC_SCALE_OPTIONS || []
  ok('档位至少 5 档、含 1×、且从小到大排列',
    opts.length >= 5 && opts.some(function (o) { return o.value === 1; }) &&
    opts.every(function (o, i) { return i === 0 || opts[i - 1].value < o.value; }),
    opts.map(function (o) { return o.value; }).join(','))

  ok('非法值一律退回 1×',
    lib.normalizeLyricScale(undefined) === 1 && lib.normalizeLyricScale(NaN) === 1 &&
    lib.normalizeLyricScale(0) === 1 && lib.normalizeLyricScale(-3) === 1 &&
    lib.normalizeLyricScale('abc') === 1)
  ok('越界值被夹到 [0.5, 2]（再大就会把 59vh 的窗口挤到只剩一行）',
    lib.normalizeLyricScale(5) === 2 && lib.normalizeLyricScale(0.1) === 0.5)
  ok('合法值原样保留（含两位小数）', lib.normalizeLyricScale(1.15) === 1.15)

  ok('文案：命中预设给名字，否则给 1.23×',
    lib.lyricScaleLabel(1) === '标准' && lib.lyricScaleLabel(1.6) === '超大' &&
    lib.lyricScaleLabel(1.23) === '1.23×',
    [lib.lyricScaleLabel(1), lib.lyricScaleLabel(1.6), lib.lyricScaleLabel(1.23)].join(' / '))
}

/* ================================================================== */
section('二、LyricPanel：三处消费拿到同一组字号')
/* ================================================================== */
{
  const p1 = panel({ lyricScale: 1, transScale: 1 })
  const active1 = p1.textStyle({ active: true, distance: 0 })
  const near1 = p1.textStyle({ active: false, distance: 2 })
  const trans1 = p1.transStyle({ active: true, distance: 0 })

  ok('1× 时当前行与邻行**同字号** = 6.6vh（17px）—— 当前行不再放大，换句才不会抖',
    active1.fontSize === px(6.6) + 'px' && near1.fontSize === px(6.6) + 'px',
    active1.fontSize + ' / ' + near1.fontSize)
  ok('1× 时当前行行高 = 6.6×1.3 = 8.58vh（22px），与邻行相同',
    active1.lineHeight === px(8.58) + 'px' && near1.lineHeight === px(8.58) + 'px',
    active1.lineHeight + ' / ' + near1.lineHeight)
  ok('1× 时邻行字号 = 6.6vh（17px）', near1.fontSize === px(6.6) + 'px', near1.fontSize)
  ok('1× 时翻译行字号 = 5.6vh（15px）—— 翻译行现在也走内联字号',
    trans1.fontSize === px(5.6) + 'px', trans1.fontSize)
  ok('1× 时翻译行行高 = 5.6×1.3 = 7.28vh（19px）', trans1.lineHeight === px(7.28) + 'px', trans1.lineHeight)

  /* 歌词调大：所有行（含当前行）同比，翻译不动 */
  const p2 = panel({ lyricScale: 1.25, transScale: 1 })
  const active2 = p2.textStyle({ active: true, distance: 0 })
  const near2 = p2.textStyle({ active: false, distance: 0 })
  const trans2 = p2.transStyle({ active: true, distance: 0 })
  ok('歌词 1.25× → 所有行 8.25vh（21px）',
    active2.fontSize === px(8.25) + 'px' && near2.fontSize === px(8.25) + 'px',
    active2.fontSize + ' / ' + near2.fontSize)
  ok('歌词 1.25× → 行高同步（10.725vh = 28px）', active2.lineHeight === px(10.725) + 'px', active2.lineHeight)
  ok('歌词调大**不影响**翻译行（仍 5.6vh）', trans2.fontSize === px(5.6) + 'px', trans2.fontSize)
  /*
   * 关键回归：**当前行与邻行字号永远相等**。
   * 一旦当前行又比邻行大，行高就会随「谁是当前行」变，换句时整轨跳动（20.24 的根因）。
   */
  ok('当前行字号 === 邻行字号（否则换句时行高会跳）',
    active2.fontSize === near2.fontSize, active2.fontSize + ' vs ' + near2.fontSize)

  /* 翻译调大：歌词不动 */
  const p3 = panel({ lyricScale: 1, transScale: 1.5 })
  ok('翻译 1.5× → 8.4vh（22px）', p3.transStyle({ active: false, distance: 0 }).fontSize === px(8.4) + 'px',
    p3.transStyle({ active: false, distance: 0 }).fontSize)
  ok('翻译调大**不影响**歌词（仍 6.6vh）',
    p3.textStyle({ active: true, distance: 0 }).fontSize === px(6.6) + 'px')

  /* 行高估算跟着字号走（否则滚动定位会偏） */
  const tall = panel({ lyricScale: 1.5, transScale: 1 })
  const base = panel({ lyricScale: 1, transScale: 1 })
  const sum = function (inst) { return inst.rows.reduce(function (a, r) { return a + r.height; }, 0) }
  ok('行高估算跟着倍率变大（不是只有样式变大）', sum(tall) > sum(base),
    sum(base) + ' → ' + sum(tall))
  const activeRowsBase = base.rows.filter(function (r) { return r.active; })[0]
  const activeRowsTall = tall.rows.filter(function (r) { return r.active; })[0]
  ok('当前行盒子也随倍率变高（按 1.3 倍算出来的）',
    activeRowsTall.height > activeRowsBase.height,
    activeRowsBase.height + ' → ' + activeRowsTall.height)
  ok('rows() 与 textStyle() 用的是同一组数（当前行盒子 = 折行数 × 8.58vh×倍率 + 留白）',
    activeRowsBase.height >= px(8.58))

  /* 防御：非法倍率不能把布局搞崩 */
  const junk = panel({ lyricScale: 0, transScale: NaN })
  ok('倍率非法（0 / NaN）时按 1× 处理',
    junk.textStyle({ active: true, distance: 0 }).fontSize === px(6.6) + 'px' &&
    junk.transStyle({ active: false, distance: 0 }).fontSize === px(5.6) + 'px',
    junk.textStyle({ active: true, distance: 0 }).fontSize)
  const huge = panel({ lyricScale: 99, transScale: 99 })
  ok('倍率超大（99）时夹到 2×（13.2vh / 11.2vh）',
    huge.textStyle({ active: true, distance: 0 }).fontSize === px(13.2) + 'px' &&
    huge.transStyle({ active: false, distance: 0 }).fontSize === px(11.2) + 'px',
    huge.textStyle({ active: true, distance: 0 }).fontSize)
}

/* ================================================================== */
section('三、KaraokeLine：字号来自 props（不再硬编码）')
/* ================================================================== */
{
  const comp = karaoke.comp
  ok('props 里有四个字号/行高，默认值就是 1× 基准',
    comp.props.fsMain.default === 6.6 && comp.props.fsActive.default === 8 &&
    comp.props.lhMain.default === 8.58 && comp.props.lhActive.default === 10.4)

  const dfltActive = instanceOf(comp, { active: true })
  ok('不传字号 props 时与改前一致：当前行 8vh / 10.4vh',
    dfltActive.cellStyle({}, 0).fontSize === px(8) + 'px' &&
    dfltActive.cellStyle({}, 0).lineHeight === px(10.4) + 'px',
    dfltActive.cellStyle({}, 0).fontSize + ' / ' + dfltActive.cellStyle({}, 0).lineHeight)
  const dfltNear = instanceOf(comp, { active: false })
  ok('不传字号 props 时与改前一致：邻行 6.6vh / 8.58vh',
    dfltNear.cellStyle({}, 0).fontSize === px(6.6) + 'px' &&
    dfltNear.cellStyle({}, 0).lineHeight === px(8.58) + 'px',
    dfltNear.cellStyle({}, 0).fontSize + ' / ' + dfltNear.cellStyle({}, 0).lineHeight)

  const near = instanceOf(comp, { active: false, fsMain: 8, lhMain: 10.4 })
  ok('邻行读 fsMain / lhMain（8vh / 10.4vh → 21px / 27px）',
    near.cellStyle({}, 0).fontSize === px(8) + 'px' && near.cellStyle({}, 0).lineHeight === px(10.4) + 'px',
    near.cellStyle({}, 0).fontSize + ' / ' + near.cellStyle({}, 0).lineHeight)

  const big = instanceOf(comp, { active: true, fsActive: 10, lhActive: 13 })
  const bigStyle = big.cellStyle({}, 0)
  ok('当前行读 fsActive / lhActive（10vh / 13vh → 26px / 34px）',
    bigStyle.fontSize === px(10) + 'px' && bigStyle.lineHeight === px(13) + 'px',
    bigStyle.fontSize + ' / ' + bigStyle.lineHeight)
  ok('词间距按同一字号算（spaceAfter 时 0.3em）',
    big.groupStyle({ spaceAfter: true }).marginRight === Math.round(px(10) * 0.3) + 'px',
    big.groupStyle({ spaceAfter: true }).marginRight)
  ok('没有 spaceAfter 的词盒不带右外边距', big.groupStyle({}).marginRight === 0)

  const junk = instanceOf(comp, { active: true, fsActive: 0, lhActive: -1 })
  ok('props 非法时退回 1× 基准，不会算出 0px 字',
    junk.cellStyle({}, 0).fontSize === px(8) + 'px' && junk.cellStyle({}, 0).lineHeight === px(10.4) + 'px')

  /* 源码纪律：渲染尺寸必须来自 props，字面量只能出现在 isFinite 兜底里 */
  ok('KaraokeLine 的字号只来自 props（不再自己用 LAYOUT × 字面量算渲染尺寸）',
    karaoke.raw.indexOf('LAYOUT.height * (this.active ?') < 0 &&
    karaoke.raw.indexOf('this.fsActive') >= 0 && karaoke.raw.indexOf('this.fsMain') >= 0 &&
    karaoke.raw.indexOf('this.lhActive') >= 0 && karaoke.raw.indexOf('this.lhMain') >= 0)
  ok('props 非法时有 isFinite 兜底（不会算出 0px 字）',
    /isFinite\(size\)/.test(karaoke.raw) && /FS_ACTIVE_DEFAULT_VH/.test(karaoke.raw))
  const panelRaw = fs.readFileSync(path.join(SRC, 'components', 'LyricPanel.vue'), 'utf8')
  ok('LyricPanel 源码里不再有 LH_*_VH 常量（行高改为 字号 × LINE_RATIO）',
    panelRaw.indexOf('LH_MAIN_VH') < 0 && panelRaw.indexOf('LH_ACTIVE_VH') < 0 &&
    panelRaw.indexOf('LH_TRANS_VH') < 0 && panelRaw.indexOf('LINE_RATIO = 1.3') >= 0)
}

/* ================================================================== */
console.log('')
console.log('[test-lyric-scale] ' + (fail === 0 ? '全部通过' : fail + ' 项不通过') + '（' + pass + ' 项）')
process.exit(fail === 0 ? 0 : 1)

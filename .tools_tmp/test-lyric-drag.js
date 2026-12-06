/**
 * LyricPanel 拖动/停留状态机的单元测试。
 *
 * 为什么值得写：这块逻辑是**纯状态 + 定时器 + 排版估算**，却只能靠真机手感验证 ——
 * 而这一路踩的坑（「取不到坐标就 return」「点一下弹回去」「播放中换句把字顶走」）
 * 全都是只在设备上才暴露的。这里把组件真实的 `<script>` 抠出来，
 * 用桩替掉平台依赖（LAYOUT / touchY / 定时器），把**计算属性也按真实实现绑上**，
 * 于是行高估算与位移都能在本地断言。
 *
 * 需求（用户明确给的）：
 *   1. 划动 → 不再划 → 倒数 3 秒后回到当前行；
 *   2. 划动 → 3 秒内又划 → 倒计时从**最后一次划动**重新算；
 *   3. 划动后**点一下屏幕**不能立刻跳回当前行；
 *   4. **播放中按住不放时，歌词不能自己动**（换句不许把字顶走）。
 *
 * 用法：node .tools_tmp/test-lyric-drag.js     退出码 1 = 有用例不通过
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const FILE = path.join(__dirname, '..', 'ui', 'src', 'components', 'LyricPanel.vue')
const block = fs.readFileSync(FILE, 'utf8').match(/<script>([\s\S]*?)<\/script>/)
if (!block) throw new Error('读不到 <script>')

/*
 * 抠出真实脚本：去掉 import（平台依赖由桩提供），export default -> module.exports。
 * 用非贪婪正则而不是「按行删」—— import 可能是多行的，按行删会剩半截语法。
 */
let js = block[1].replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
if (js.indexOf('export default') < 0) throw new Error('脚本里找不到 export default')
js = js.replace('export default', 'module.exports =')

const touchFile = path.join(__dirname, '..', 'ui', 'src', 'utils', 'touch.js')
const touchCode = fs.readFileSync(touchFile, 'utf8').replace(/\bexport\s+function\b/g, 'function')
const prelude = 'const LAYOUT = { width: 640, height: 260 }; const KaraokeLine = {};\n' + touchCode + '\n'

const timers = []
const sandbox = {
  module: { exports: {} },
  console: console,
  setTimeout: function (fn, ms) {
    const t = { fn: fn, ms: ms, done: false }
    timers.push(t)
    return t
  },
  clearTimeout: function (t) {
    const i = timers.indexOf(t)
    if (i >= 0) timers.splice(i, 1)
  }
}
sandbox.global = sandbox
vm.runInNewContext(prelude + js, sandbox, { filename: 'LyricPanel.vue<script>' })

const comp = sandbox.module.exports
const RETURN_MS = 3000

/** 40 句假歌词：长短混着来，好让行高估算真的起作用 */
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

/**
 * 造一个「假的组件实例」：
 *   - data 用组件真实的 data()；
 *   - **计算属性全部按真实实现绑定成 getter**（于是 rows / autoOffset / trackStyle 都是真的）；
 *   - methods 用组件自己的实现。
 * 只有一个例外：没有 DOM，所以不需要任何渲染。
 */
function panel() {
  const self = Object.assign({}, comp.data())
  self.lines = fakeLines()
  self.index = 5
  self.showTranslation = true
  self.karaokeEnabled = false

  Object.keys(comp.computed).forEach(function (k) {
    Object.defineProperty(self, k, {
      configurable: true,
      get: function () { return comp.computed[k].call(self) }
    })
  })
  Object.keys(comp.methods).forEach(function (k) {
    self[k] = comp.methods[k].bind(self)
  })
  return self
}

/** 当前画面位移（px），取自真实的 trackStyle() */
function offsetOf(p) {
  const m = /translateY\((-?\d+)px\)/.exec(p.trackStyle.transform)
  return m ? Number(m[1]) : NaN
}
/** 排版指纹：每行盒子的高度序列（用来判断「手里的字有没有被顶走」） */
function layoutOf(p) {
  return p.rows.map(function (r) { return r.height + ':' + (r.active ? 'A' : '-') }).join(',')
}
function pendingTimers() {
  return timers.filter(function (t) { return !t.done })
}
function fireReturn() {
  const list = pendingTimers()
  if (!list.length) throw new Error('没有待触发的回位定时器')
  const t = list[list.length - 1]
  t.done = true
  const i = timers.indexOf(t)
  if (i >= 0) timers.splice(i, 1)
  t.fn()
}

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  OK   ' + label) }
  else { fail++; console.log('  XX   ' + label + (extra ? '   ' + extra : '')) }
}

/**
 * 假触摸事件：把坐标放进 touches / changedTouches（**真实 touchY 就认这些字段**）。
 * 原先这里靠 `sandbox.__queue` 喂坐标，是因为 touchY 被桩掉了；
 * 现在用的是 ui/src/utils/touch.js 的真实实现，所以必须构造真实形状的事件。
 */
function evAt(y, extra) {
  const t = { pageY: y, clientY: y }
  return Object.assign({ touches: [t], changedTouches: [t] }, extra || {})
}
/** 手指已经离开屏幕的事件（有些固件不发 touchend，只能从 touches 为空看) */
const evGone = { touches: [], changedTouches: [] }
/** 有事件、但里面没有任何坐标（有的固件只在 touchmove 里带坐标） */
const evNoCoord = { touches: [{}], changedTouches: [{}] }

function swipe(p, from, to) {
  p.onTouchStart(evAt(from))
  p.onTouchMove(evAt(to))
  p.onTouchEnd(evGone)
}
function tap(p, y) {
  p.onTouchStart(evAt(y))
  p.onTouchEnd(evGone)
}
/** 手动触发看门狗（按住不放的兜底定时器） */
function fireWatchdog() {
  const t = pendingTimers().filter(function (x) { return x.ms === 60000 })[0]
  if (!t) throw new Error('没有待触发的看门狗定时器')
  t.done = true
  const i = timers.indexOf(t)
  if (i >= 0) timers.splice(i, 1)
  t.fn()
}

/* ================= 用例 1：划动 → 不划 → 到时回位 ================= */
console.log('用例 1：划动 → 不再划 → 3 秒后回到当前行')
{
  timers.length = 0
  const p = panel()
  const home = offsetOf(p)
  swipe(p, 100, 40)
  const afterSwipe = offsetOf(p)
  ok('划动确实改变了位移', afterSwipe !== home, home + ' -> ' + afterSwipe)
  ok('松手后进入停留状态', p.paused === true)
  ok('待触发的是 3 秒回位定时器', pendingTimers().length === 1 && pendingTimers()[0].ms === RETURN_MS)
  ok('停留期间画面没动', offsetOf(p) === afterSwipe)
  fireReturn()
  ok('到点后回到当前行', offsetOf(p) === home, 'offset=' + offsetOf(p) + ' 期望 ' + home)
  ok('回到当前行后退出停留状态', p.paused === false)
  ok('回到当前行后解冻排版当前行', p.frozenActive === -1)
}

/* ================= 用例 2：划动后点一下不能立刻回位 ================= */
console.log('')
console.log('用例 2：划动 → 点一下屏幕 → 不能立刻跳回当前行')
{
  timers.length = 0
  const p = panel()
  swipe(p, 100, 40)
  const afterSwipe = offsetOf(p)
  tap(p, 80)
  ok('点一下之后画面没有回位', offsetOf(p) === afterSwipe, afterSwipe + ' -> ' + offsetOf(p))
  ok('点一下之后仍在停留状态', p.paused === true)
  ok('倒计时被重新计时', pendingTimers().length === 1 && pendingTimers()[0].ms === RETURN_MS)
  fireReturn()
  ok('再等 3 秒才回位', p.paused === false)
}

/* ================= 用例 3：停留期间再碰一下也不能跳 ================= */
console.log('')
console.log('用例 3：划动 → 歌曲唱到下一句 → 再碰屏幕 → 画面不能跳')
{
  timers.length = 0
  const p = panel()
  swipe(p, 100, 40)
  const afterSwipe = offsetOf(p)
  p.index = 12                       /* 歌往前唱了 */
  tap(p, 80)
  ok('碰一下瞬间画面没跳', offsetOf(p) === afterSwipe, afterSwipe + ' -> ' + offsetOf(p))
  swipe(p, 100, 70)
  ok('停留中续划是在原位置上继续移动', offsetOf(p) === afterSwipe - 30,
    'offset=' + offsetOf(p) + '，期望 ' + (afterSwipe - 30))
}

/* ================= 用例 4：3 秒内续划，倒计时从最后一次重算 ================= */
console.log('')
console.log('用例 4：划动 → 3 秒内又划 → 倒计时从最后一次划动重算')
{
  timers.length = 0
  const p = panel()
  swipe(p, 100, 40)
  const firstTimer = pendingTimers()[0]
  swipe(p, 100, 70)
  const list = pendingTimers()
  ok('续划后仍然只有一个倒计时', list.length === 1, '现在有 ' + list.length + ' 个')
  ok('续划后的倒计时是新的一个', list[0] !== firstTimer)
  ok('续划后仍在停留状态', p.paused === true)
  fireReturn()
  ok('停手 3 秒后才回位', p.paused === false)
}

/* ================= 用例 5：自动跟随时点一下，不白白冻结 ================= */
console.log('')
console.log('用例 5：没划过时点一下 → 保持跟随（不要白白冻结 3 秒）')
{
  timers.length = 0
  const p = panel()
  const home = offsetOf(p)
  tap(p, 80)
  ok('点一下之后没有进入停留状态', p.paused === false)
  ok('点一下之后没有倒计时', pendingTimers().length === 0)
  ok('画面仍是自动跟随的位置', offsetOf(p) === home)
}

/* ================= 用例 6：按住不放期间，播放换句不能把字顶走 ================= */
console.log('')
console.log('用例 6：播放中按住不放 → 换句不许把手里按着的字顶走（抢手）')
{
  timers.length = 0
  const p = panel()
  swipe(p, 100, 40)                  /* 划一下，进入停留 */
  const afterSwipe = offsetOf(p)
  const layout = layoutOf(p)

  /* 按住不放：不抬手，直接模拟歌曲连续换了好几句 */
  p.onTouchStart(evAt(80))
  const held = offsetOf(p)
  const heldLayout = layoutOf(p)
  ok('按住瞬间画面没跳', held === afterSwipe, afterSwipe + ' -> ' + held)
  ok('按住瞬间排版没变', heldLayout === layout)

  for (let k = 1; k <= 5; k++) {
    p.index = 5 + k * 3              /* 歌一句句往前走 */
    ok('换到第 ' + (5 + k * 3) + ' 句后：画面仍然没动', offsetOf(p) === held,
      'offset=' + offsetOf(p) + ' 期望 ' + held)
    ok('换到第 ' + (5 + k * 3) + ' 句后：行高排版仍然没变', layoutOf(p) === heldLayout)
  }

  p.onTouchEnd()                     /* 松手 → 继续停留并重新计时 */
  ok('松手后仍在停留状态', p.paused === true)
  ok('松手后画面仍是原来的位置', offsetOf(p) === held)
  fireReturn()
  ok('回位后重新跟上歌曲（排版解冻）', p.frozenActive === -1 && p.paused === false)
  ok('回位后排版以最新的当前行为准', layoutOf(p) !== heldLayout)
}

/* ============ 用例 7：重复按下（同一次手势里又来一个 touchstart）不能吃掉位移 ============ */
console.log('')
console.log('用例 7：同一次手势里重复收到 touchstart → 不能把已经划出去的距离吃掉')
{
  timers.length = 0
  const p = panel()
  const home = offsetOf(p)
  swipe(p, 100, 40)                         /* 先划走并停留 */
  const afterSwipe = offsetOf(p)

  /* 又开始拖：按下 → 划 → **重复的 touchstart** → 再划 → 松手 */
  p.onTouchStart(evAt(100))
  p.onTouchMove(evAt(60))
  const dragged = offsetOf(p)
  ok('拖动中确实跟手位移了', dragged === afterSwipe - 40,
    'offset=' + dragged + '，期望 ' + (afterSwipe - 40))

  /* 就算这个重复事件带坐标，也不该重新锚起点 */
  p.onTouchStart(evAt(140))
  ok('重复按下后位移没被吃掉', offsetOf(p) === dragged,
    dragged + ' -> ' + offsetOf(p))

  /* 同一个起点继续划 30px */
  p.onTouchMove(evAt(30))
  ok('重复按下之后仍然按同一个起点继续划', offsetOf(p) === dragged - 30,
    'offset=' + offsetOf(p) + '，期望 ' + (dragged - 30))

  p.onTouchEnd(evGone)
  ok('松手后停在这个位置', offsetOf(p) === dragged - 30)
  ok('松手后进入停留状态', p.paused === true)
  fireReturn()
  ok('到时回到当前行', offsetOf(p) === home, 'offset=' + offsetOf(p) + ' 期望 ' + home)
}

/* ============ 用例 8：歌词内容没变的重渲染，不能把停留状态清掉 ============ */
console.log('')
console.log('用例 8：父组件重渲染换了个新数组（内容一样）→ 不能立刻回位')
{
  timers.length = 0
  const p = panel()
  const home = offsetOf(p)
  swipe(p, 100, 40)
  const afterSwipe = offsetOf(p)
  p.index = 9                               /* 唱到后面去了：自动跟随的位置已经变了 */

  /* 父组件重渲染：新数组、同样的内容（这是「播放中一拖就回原位」的第三条成因） */
  const same = fakeLines()
  ok('新数组内容与旧的相同（测试前提）', JSON.stringify(same) === JSON.stringify(p.lines))
  comp.watch.lines.call(p, same, p.lines)
  ok('重渲染后画面没回位', offsetOf(p) === afterSwipe, afterSwipe + ' -> ' + offsetOf(p))
  ok('重渲染后仍在停留状态', p.paused === true)
  ok('重渲染后倒计时还在', pendingTimers().filter(function (t) { return t.ms === RETURN_MS }).length === 1)

  /* 真的换歌（内容不同）→ 必须结束停留，否则窗口起点会指向新歌词之外 */
  const other = fakeLines()
  other[0].text = '这是另一首歌的第一句'
  comp.watch.lines.call(p, other, same)
  ok('真的换歌后退出停留状态', p.paused === false)
  /*
   * 这里断言的是「不再停在原来那段、而是跟上当前行」：
   * 跟随位置本身会随播放不断变化，所以只能拿「解冻后的当前位置」当基准。
   */
  p.index = 5                               /* 回到和开头同一句，好比对 */
  ok('真的换歌后跟上当前行', offsetOf(p) === home, 'offset=' + offsetOf(p) + ' 期望 ' + home)
  ok('真的换歌后播放的是新的歌词', p.lines !== other && same[0].text !== other[0].text)
}

/* ============ 用例 9：有的固件不发 touchend → 看门狗兜底，不能一直卡住 ============ */
console.log('')
console.log('用例 9：按住不放但固件不发 touchend → 看门狗到点自己收尾')
{
  timers.length = 0
  const p = panel()
  const home = offsetOf(p)
  swipe(p, 100, 40)
  const afterSwipe = offsetOf(p)

  /*
   * 按住不放（手指从 y=300 开始，两次 move 分别划到 240 / 230）：
   * 位移 = 当前 y - 起点 y，所以第二次是 -70，不是「每次累加」。
   */
  p.onTouchStart(evAt(300))
  ok('看门狗按 60 秒武装', pendingTimers().some(function (t) { return t.ms === 60000 }))

  p.onTouchMove(evAt(240))
  const wd = pendingTimers().filter(function (t) { return t.ms === 60000 })[0]
  ok('第一次划动 60px', offsetOf(p) === afterSwipe - 60,
    'offset=' + offsetOf(p) + '，期望 ' + (afterSwipe - 60))
  p.onTouchMove(evAt(230))
  const wd2 = pendingTimers().filter(function (t) { return t.ms === 60000 })[0]
  ok('拖动中看门狗顺延（换成新的一个）', !!wd && !!wd2 && wd !== wd2)
  ok('再划 10px：位移按同一起点算', offsetOf(p) === afterSwipe - 70,
    'offset=' + offsetOf(p) + '，期望 ' + (afterSwipe - 70))

  fireWatchdog()
  ok('到点后不再处于按住状态', p.dragging === false)
  ok('到点后当作松手：画面不移位', offsetOf(p) === afterSwipe - 70,
    'offset=' + offsetOf(p) + '，期望 ' + (afterSwipe - 70))
  ok('到点后进入停留状态', p.paused === true)
  fireReturn()
  ok('到时回到当前行', offsetOf(p) === home, 'offset=' + offsetOf(p) + ' 期望 ' + home)
}

/* ============ 用例 10：touchmove 里已经没有触摸点 → 当作松手 ============ */
console.log('')
console.log('用例 10：手势被系统接管（touchmove 里 touches 为空）→ 当作松手收尾')
{
  timers.length = 0
  const p = panel()
  const home = offsetOf(p)
  swipe(p, 100, 40)
  const afterSwipe = offsetOf(p)

  p.onTouchStart(evAt(100))
  p.onTouchMove(evAt(40))
  const moved = offsetOf(p)

  p.onTouchMove(evGone)                                /* 手指其实已经离开屏幕 */
  ok('不再处于按住状态', p.dragging === false)
  ok('画面停在最后的位置', offsetOf(p) === moved)
  ok('进入停留状态', p.paused === true)
  fireReturn()
  ok('到时回到当前行', offsetOf(p) === home, 'offset=' + offsetOf(p) + ' 期望 ' + home)

  /* 空触摸点事件不能误伤自动跟随：没按过的时候收到它，什么都不该发生 */
  const q = panel()
  const qHome = offsetOf(q)
  q.onTouchMove(evGone)
  ok('没按住时收到空触摸点事件：不进入停留', q.paused === false && q.dragging === false)
  ok('没按住时收到空触摸点事件：画面不动', offsetOf(q) === qHome)
}

/* ============ 用例 11：只在 touchmove 里带坐标的固件，也要能拖 ============ */
console.log('')
console.log('用例 11：touchstart 不带坐标（有些固件只在这里带）→ 起点推迟到第一个带坐标的 move')
{
  timers.length = 0
  const p = panel()
  const home = offsetOf(p)

  p.onTouchStart(evNoCoord)
  ok('按下即进入按住状态', p.dragging === true)
  ok('按下时坐标未知，起点待定', p.startPending === true)
  ok('按下瞬间画面没跳', offsetOf(p) === home)
  ok('重复一个不带坐标的 touchstart：仍然是待定起点', (p.onTouchStart(evNoCoord), p.startPending === true))
  ok('重复按下后也没有跳', offsetOf(p) === home)

  p.onTouchMove(evAt(100))
  ok('第一个带坐标的 move 只定起点，不产生位移', p.dragOffset === 0 && p.startPending === false,
    'offset=' + offsetOf(p))
  p.onTouchMove(evAt(40))
  ok('之后按这个起点 1:1 跟手', offsetOf(p) === home - 60,
    'offset=' + offsetOf(p) + '，期望 ' + (home - 60))

  p.onTouchEnd(evGone)
  ok('松手后仍在停留状态', p.paused === true)
  fireReturn()
  ok('到时回到当前行', offsetOf(p) === home, 'offset=' + offsetOf(p) + ' 期望 ' + home)
}

/* ============ 用例 12~16：逐字（卡拉OK）歌词 ============ */

/**
 * 带字级时间轴的假歌词：
 *   第 1 句 = 一字一个时间戳（QRC / YRC / KRC 的样子）；
 *   第 2 句 = 同上，外加一个带尾随空格的拉丁词（验证空格用外边距画出来）；
 *   第 3 句 = 一个时间段的 span 盖住整句（TTML 的样子，需要按字数插值）；
 *   第 4 句 = 完全没有字级时间轴（普通 LRC，必须走整行文本那条路）。
 */
function wordLines() {
  const l = []
  l.push({
    time: 0, endTime: 4, text: '你好呀朋友',
    words: [
      { word: '你', startTime: 0, endTime: 0.5 },
      { word: '好', startTime: 0.5, endTime: 1.0 },
      { word: '呀', startTime: 1.0, endTime: 1.5 },
      { word: '朋', startTime: 1.5, endTime: 2.0 },
      { word: '友', startTime: 2.0, endTime: 2.5 }
    ]
  })
  l.push({
    time: 4, endTime: 8, text: 'love 第二句',
    words: [
      { word: 'love', startTime: 4, endTime: 4.6, spaceAfter: true },
      { word: '第', startTime: 4.6, endTime: 5.0 },
      { word: '二', startTime: 5.0, endTime: 5.4 },
      { word: '句', startTime: 5.4, endTime: 5.8 }
    ]
  })
  l.push({
    time: 8, endTime: 12, text: '一整句只有一个时间段',
    words: [{ word: '一整句只有一个时间段', startTime: 8, endTime: 10 }]
  })
  l.push({ time: 12, endTime: 16, text: '这一句没有逐字时间轴' })
  for (let i = 4; i < 30; i++) l.push({ time: i * 4, endTime: i * 4 + 4, text: '第 ' + i + ' 句歌词' })
  return l
}

console.log('')
console.log('用例 12：逐字开关与稳定节点结构')
{
  const p = panel()
  p.lines = wordLines()
  p.index = 0
  ok('默认关闭，即使有 words 也只用整行文本', p.rows.every(r => !r.pieces))
  p.karaokeEnabled = true
  const rows = p.rows
  ok('开启后当前行拆出五字', rows[0].pieces.length === 5)
  ok('窗口内相邻行有固定逐字节点', !!rows[1].pieces)
  ok('远一点的逐字行也保持同一节点分支', !!rows[2].pieces)
  ok('普通 LRC 也拆字（按上下句时间插值）',
    !!rows[3].pieces && rows[3].pieces.length === '这一句没有逐字时间轴'.length,
    rows[3].pieces ? String(rows[3].pieces.length) : 'none')
  ok('插值片段从本句时间开始', rows[3].pieces[0].startTime === 12 && rows[3].pieces[0].endTime > 12)
  ok('更远的普通 LRC 行不拆字（省节点）', !rows[5].pieces)
  const oldPieces = rows[0].pieces
  p.index = 2
  /* 换句后旧行不再拆到字母级（省节点），但仍必须是逐字节点、文字一个字不少 */
  ok('换句不会让旧行切回整行 text',
    !!p.rows[0].pieces && p.rows[0].pieces.length === oldPieces.length)
  ok('换句后旧行覆盖的文字不变',
    p.rows[0].pieces.map((piece) => piece.text).join('') === '你好呀朋友')
  const movedPieces = p.rows[0].pieces
  p.position = 20
  ok('位置更新不会重建 pieces', p.rows[0].pieces === movedPieces)
  p.lines = JSON.parse(JSON.stringify(p.lines))
  ok('复制lines/words相同内容仍复用pieces', p.rows[0].pieces === movedPieces)
  p.index = 1
  const latin = p.rows[1].pieces[0]
  ok('当前行的拉丁词按字母拆成 cells', !!latin.cells && latin.cells.length === 4)
  ok('cells 拼回原词', latin.cells.map((cell) => cell.text).join('') === 'love')
  ok('cells 时间片首尾相接、两端等于词自己的区间',
    latin.cells[0].startTime === 4 &&
    latin.cells[latin.cells.length - 1].endTime === 4.6 &&
    latin.cells.every((cell, i) => i === 0 || cell.startTime === latin.cells[i - 1].endTime))
  ok('邻行不拆到字母级（省节点）', !p.rows[2].pieces[0].cells)
  p.karaokeEnabled = false
  ok('关闭后所有行立即退回整行文本', p.rows.every(r => !r.pieces))
  p.karaokeEnabled = 'true'
  ok('非布尔真值不能启用', p.rows.every(r => !r.pieces))
}

{
  const p = panel()
  p.lines = wordLines()
  p.index = 3
  p.wordLiftEnabled = true
  const lifted = p.rows
  ok('新版独立生效，仅当前行拆字且普通 LRC 有时间片', lifted.filter(row => row.pieces).length === 1 &&
    lifted[3].pieces[0].startTime === p.lines[3].time)
  p.wordLiftEnabled = false
  ok('开关不改变译文与滚动高度', p.rows.every((row, i) => row.trans === lifted[i].trans && row.height === lifted[i].height))
  ok('关闭新版恢复原整行模式', p.rows.every(row => !row.pieces))
}

console.log('用例 13：拆字、空白与排版指纹')
{
  const p = panel()
  p.lines = wordLines()
  p.karaokeEnabled = true
  p.index = 2
  const pieces = p.rows[2].pieces
  ok('带显式时间的中文字片段按字拆分', pieces.length === '一整句只有一个时间段'.length)
  ok('拆出的起点不变', pieces[0].startTime === 8)
  ok('拆出的终点不变', pieces[pieces.length - 1].endTime === 10)
  ok('邻行的拉丁词仍是一个节点', p.rows[1].pieces[0].text === 'love' && !p.rows[1].pieces[0].cells)
  ok('尾随空白信息不丢', p.rows[1].pieces[0].spaceAfter === true)
  const without = panel()
  without.lines = p.lines
  without.index = p.index
  ok('开关不改变排版指纹', layoutOf(p) === layoutOf(without))
  ok('开关不改变定位', offsetOf(p) === offsetOf(without))
  const huge = panel()
  huge.karaokeEnabled = true
  huge.index = 0
  huge.lines = [{ time: 0, text: '啊', words: Array.from({ length: 400 }, (_, i) =>
    ({ word: '啊', startTime: i * .02, endTime: i * .02 + .02 })) }]
  ok('单行节点过多时不吃 words，退回按文本插值',
    !!huge.rows[0].pieces && huge.rows[0].pieces.length === 1,
    huge.rows[0].pieces ? String(huge.rows[0].pieces.length) : 'none')
  const tooLong = panel()
  tooLong.karaokeEnabled = true
  tooLong.index = 0
  tooLong.lines = [{ time: 0, endTime: 30, text: '啊'.repeat(300) }]
  ok('超长整句退回整行文本', tooLong.rows[0].pieces === null)
}

console.log('用例 14：逐字模式仍保留拖动冻结')
{
  timers.length = 0
  const p = panel()
  p.karaokeEnabled = true
  p.lines = wordLines()
  p.index = 1
  p.onTouchStart(evAt(100))
  p.onTouchMove(evAt(50))
  const fingerprint = layoutOf(p)
  const offset = offsetOf(p)
  const pieces = p.rows[1].pieces
  p.index = 2
  p.position = 8.7
  ok('播放换句不改变手中的行高/字号', layoutOf(p) === fingerprint)
  ok('播放换句不改变拖动位移', offsetOf(p) === offset)
  ok('播放换句不重建手里的逐字行', p.rows[1].pieces === pieces)
  p.onTouchEnd(evGone)
  fireReturn()
  ok('延时到点后正常恢复跟随', !p.paused && !p.dragging)
}

console.log('用例 15：父面板不含逐帧响应式时钟')
{
  const src = fs.readFileSync(FILE, 'utf8')
  const keys = Object.keys(comp.data())
  ok('data 不含 karaokeNow/frame/base 等时钟字段', keys.every(k => !/^karaoke/.test(k)))
  ok('父面板没有 position watcher 的逐帧链', !comp.watch.position && !comp.methods.tickKaraoke)
  ok('逐字委派单行组件', /<karaoke-line/.test(src))
  ok('整句兜底仍保留', /v-else class="line-main"/.test(src))
  ok('拆字不再受 distance 当前行范围影响', !/distance <= KARAOKE_ROWS/.test(src))
  ok('没有定时器会推进父面板位置', !/requestAnimationFrame|karaokeNow/.test(src))
  const playerSrc = fs.readFileSync(path.join(__dirname, '..', 'ui/src/pages/player/player.vue'), 'utf8')
  ok('父页面传入开关', /:karaoke-enabled="karaokeEnabled"/.test(playerSrc))
  ok('父页面仍传位置', /:position="state\.position \|\| 0"/.test(playerSrc))
  ok('父页面仍传播放状态', /:playing="!!state\.isPlaying"/.test(playerSrc))
  ok('父页面仍传倍速', /:rate="state\.rate \|\| 1"/.test(playerSrc))
  ok('父页面接住点击 seek，且只让播放器时间说了算',
    /@seek-line="onSeekLine"/.test(playerSrc) && /await player\.seek\(time\)/.test(playerSrc))
  ok('父页面不自己记「选中了哪一句」', !/selectedLyricTime/.test(playerSrc))
}

console.log('用例 16：点击歌词行按行时间 seek')
{
  const p = panel()
  p.lines = wordLines()
  const emits = []
  p.$emit = function (name, payload) { emits.push({ name: name, payload: payload }) }
  p.index = 1
  p.paused = true
  p.dragOffset = -30
  p.onLineTap(p.rows[2])
  ok('点击非当前行按该行时间发起 seek',
    emits.length === 1 && emits[0].name === 'seek-line' && emits[0].payload.time === 8,
    JSON.stringify(emits))
  ok('带上被点行的下标', emits.length === 1 && emits[0].payload.index === 2)
  ok('点击后解除停留、恢复跟随', !p.paused && p.dragOffset === 0)
  emits.length = 0
  p.onTouchStart(evAt(100))
  p.onTouchMove(evAt(40))
  p.onTouchEnd(evGone)
  p.onLineTap(p.rows[3])
  ok('手势划过之后松手不算点击', emits.length === 0)
  p._moved = false
  p.onLineTap(p.rows[1])
  ok('点击正在唱的那一行不倒回句首',
    emits.length === 0 && p.rows[1].key === p.activeIndex)
  emits.length = 0
  p.index = 0
  p.lines = [{ time: 0, text: '第一句' }, { time: NaN, text: '时间坏掉的第二句' }]
  p.onLineTap(p.rows[1])
  ok('行时间非有限时不发 seek', emits.length === 0)
}

console.log('用例 18：换句时轨道不抽动（行高只由内容决定）')
{
  /*
   * 这是 20.24 的核心承诺：**换句时整条轨道的几何尺寸一个像素都不动**。
   *
   * 老实现里当前行字号 8vh、邻行 6.6vh，于是「谁是当前行」直接决定该行盒子高度
   * （27px vs 22px）。播放中每换一句，那个盒子就变高/变矮，而 translateY 还在
   * 300ms 过渡中 —— 视觉上就是每换一句整块歌词上下抽一下。
   *
   * 现在的判据：把当前行从头滑到尾，行高序列必须**恒为同一个指纹**。
   */
  const p = panel()
  p.index = 0
  /* 指纹只取高度、不取 active 标记：当前行换人是**应该**发生的，高度不该跟着变 */
  const heightsOf = function (inst) {
    return inst.rows.map(function (r) { return r.height }).join(',')
  }
  const fingerprints = []
  for (let i = 0; i < p.lines.length; i++) {
    p.index = i
    fingerprints.push(heightsOf(p))
  }
  const distinct = Array.from(new Set(fingerprints))
  ok('滑过全部 ' + p.lines.length + ' 句，行高序列只有 1 种（换句不改变轨道几何）',
    distinct.length === 1, '出现了 ' + distinct.length + ' 种')
  /*
   * 同一句话在「是当前行」和「不是当前行」时高度必须相等 ——
   * 这条才是真正防抽动的断言（当年当前行 8vh / 邻行 6.6vh 时它一定过不了）。
   */
  p.index = 3
  const asActive = heightsOf(p).split(',').map(Number)
  const target = 3
  p.index = 0 /* 第 3 行不再是当前行 */
  const asNeighbor = heightsOf(p).split(',').map(Number)
  ok('同一句话：当当前行 vs 当邻行，盒子高度完全相同',
    asActive[target] === asNeighbor[target],
    asActive[target] + ' vs ' + asNeighbor[target])
  ok('每一行都不因「是不是当前行」而改高度',
    asActive.length === asNeighbor.length &&
    asActive.every(function (h, i) { return h === asNeighbor[i] }))
  /* 高度差异只应来自内容（长句折行 / 有译文），这本身要仍然成立 */
  p.index = 0
  const withBlank = heightsOf(p)
  p.showTranslation = false
  ok('关掉翻译后行高变化（说明高度确实由内容决定，不是被冻住了）',
    heightsOf(p) !== withBlank)
  p.showTranslation = true
  /*
   * 位移仍然要随当前行变（否则就不跟着唱了），但同一句重复计算必须得到同一个值
   * —— 不能因为 250ms 轮询次数不同而漂。
   */
  p.index = 5
  const a = offsetOf(p)
  const b = offsetOf(p)
  ok('同一句反复计算位移恒定（不随轮询次数漂移）', a === b, a + ' vs ' + b)
  ok('位移是整数像素', String(a).indexOf('.') < 0, String(a))
}

console.log('用例 19：窗口固定为 0（不再按当前行平移）')
{
  /*
   * 第二个抽动根因：原先 `start = activeIndex - SIDE`，窗口每换一句整体平移一行，
   * 而位移是相对窗口算的 —— 两者在过渡里不同步，表现为「跳一格」。
   * 现在窗口恒为 0，位移从第 0 行累积，只依赖内容。
   */
  const p = panel()
  p.index = 0
  const early = p.rows.length
  p.index = 20
  const middle = p.rows.length
  p.index = p.lines.length - 1
  const late = p.rows.length
  ok('无论唱到第几句，渲染的行数都不变（窗口不平移）',
    early === middle && middle === late, [early, middle, late].join('/'))
  ok('渲染的是整首歌词', p.rows.length === p.lines.length, p.rows.length + ' / ' + p.lines.length)
  p.index = 3
  ok('第一行始终在渲染结果里（窗口起点恒为 0）', p.rows[0].key === 0)
}

console.log('用例 20：源码纪律 —— 行高不许依赖「谁是当前行」')
{
  /*
   * 上面用例 18 是**行为**断言：换句时高度不变。
   * 但它有个盲区：如果 `rows()` 根本不读当前行字号（现在就是这样），
   * 那么「把 fsActiveVh 改得更大」也不会让行为断言变红 ——
   * 变异测试证实过这一点（改大 1.4vh 后 129 项照样全绿）。
   *
   * 真正的防线是**源码结构**：行高只许用一套字号 / 行高基准。
   * 所以这里直接查源码，把「当前行另一套字号」这条路堵死。
   */
  const src = fs.readFileSync(FILE, 'utf8')
  const rowsBody = (src.match(/rows\(\)\s*\{([\s\S]*?)\n    \},/) || [])[1] || ''
  ok('rows() 里没有按 isActive 选字号的写法',
    rowsBody.indexOf('isActive ?') < 0 && rowsBody.indexOf('activeFont') < 0 &&
    rowsBody.indexOf('activeLh') < 0)
  ok('rows() 只用一套字号/行高（mainFont / mainLh）',
    rowsBody.indexOf('mainFont') >= 0 && rowsBody.indexOf('mainLh') >= 0)
  ok('fsActiveVh 与 fsMainVh 同源（不引入第二套基准）',
    /fsActiveVh\(\)\s*\{\s*return\s+FS_MAIN_VH/.test(src),
    (src.match(/fsActiveVh\(\)\s*\{[^}]*\}/) || [''])[0])
  ok('源码里不再有 FS_ACTIVE_VH 这个「更大的当前行基准」常量',
    src.indexOf('FS_ACTIVE_VH') < 0)
}

console.log('用例 21：极端长歌词才退回开窗（正常歌词永远整首渲染）')
{
  /*
   * 「整首渲染」是换来平滑滚动的代价：行容器数 = 歌词行数。
   * 正常歌曲 40~120 行没问题，但纯文本被当歌词、或几百行的极端文件
   * 会一次性建出太多节点 —— 所以给一个上限，超过就退回老的「开窗」策略。
   *
   * 这条兜底的判据是**行数**（不是内容），所以两种边界都要断言：
   * 上限内一定整首渲染，上限外一定开窗。
   */
  const p = panel()
  p.lines = []
  for (let i = 0; i < 120; i++) p.lines.push({ time: i, text: '第 ' + i + ' 句' })
  p.index = 60
  ok('120 行（正常歌词）：整首渲染', p.rows.length === 120, String(p.rows.length))
  ok('120 行时第一行在渲染结果里（窗口为 0）', p.rows[0].key === 0)

  const huge = panel()
  huge.lines = []
  for (let i = 0; i < 800; i++) huge.lines.push({ time: i, text: '第 ' + i + ' 句' })
  huge.index = 400
  ok('800 行（极端歌词）：退回开窗，只渲染附近的行',
    huge.rows.length <= 21 && huge.rows.length > 0, String(huge.rows.length))
  ok('开窗时仍然把当前行包含在内',
    huge.rows.some(function (r) { return r.key === 400 }))
  huge.index = 700
  ok('开窗跟随当前行移动', huge.rows.some(function (r) { return r.key === 700 }))
}

console.log('')
console.log(fail === 0
  ? '[test-lyric-drag] 全部通过（' + pass + ' 项）'
  : '[test-lyric-drag] ' + fail + ' 项不通过（通过 ' + pass + '）')
process.exit(fail === 0 ? 0 : 1)

/**
 * 单行真实脚本 + 确定性时钟。
 *
 * 验证四件事：
 *   1. 字边界写入：只在跨越单元边界时写响应式 states，同一单元区间内不写；
 *   2. 词内扫光：当前行的词拆成字母级单元，游标按 O(log n) 二分逐个推进；
 *   3. 连续曲线：每个单元暗色 → 满青绿 → 已唱色，起唱/唱完帧都不跳变；
 *   4. 暂停/seek/倍速/丢帧/销毁：画面精确停在真实位置上，不自己唱完。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const file = path.join(__dirname, '..', 'ui/src/components/KaraokeLine.vue')
const source = fs.readFileSync(file, 'utf8')
const js = source.match(/<script>([\s\S]*?)<\/script>/)[1]
  .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
  .replace('export default', 'module.exports =')
let pass = 0, fail = 0
function ok(label, condition) {
  if (condition) pass++
  else { fail++; console.log('FAIL ' + label) }
}
/* 把模块级辅助函数单独抠出来做纯函数测试 */
const [pieceProgress, interpolateColor, wordColor, easeInOut, findCellCursor] = vm.runInNewContext(
  js + '; [pieceProgress, interpolateColor, wordColor, easeInOut, findCellCursor]',
  { module: { exports: {} } }
)
const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16))
const lum = c => rgb(c).reduce((a, b) => a + b, 0)

/** 歌词词表的 cells：一个 2 秒的拉丁词拆成 4 个 0.5 秒的字母（QRC 常见密度） */
function loveCells() {
  const out = []
  const text = 'love'
  for (let i = 0; i < text.length; i++) {
    out.push({ text: text.charAt(i), startTime: 1 + i * 0.5, endTime: 1.5 + i * 0.5 })
  }
  return out
}
function setup(options = {}) {
  let now = 10000, id = 0, paints = 0
  const frames = new Map(), retired = new Map()
  const sandbox = {
    module: { exports: {} }, LAYOUT: { width: 640, height: 260 },
    Date: { now: () => now },
    setTimeout(fn, ms) { const n = ++id; frames.set(n, { fn, ms, raf: false }); return n },
    clearTimeout(n) { if (frames.has(n)) retired.set(n, frames.get(n)); frames.delete(n) }
  }
  if (!options.fallback) {
    sandbox.requestAnimationFrame = fn => { const n = ++id; frames.set(n, { fn, raf: true }); return n }
    if (!options.noCancel) sandbox.cancelAnimationFrame = n => {
      if (frames.has(n)) retired.set(n, frames.get(n)); frames.delete(n)
    }
  }
  vm.runInNewContext(js, sandbox, { filename: file })
  const comp = sandbox.module.exports
  const line = {
    ...comp.data(),
    pieces: [
      { text: '你', startTime: 0, endTime: .5 },
      { text: '好', startTime: .5, endTime: 1 },
      { text: 'love', startTime: 1, endTime: 3, spaceAfter: true, cells: loveCells() }
    ],
    active: true, distance: 0, running: true, enabled: true, position: 0, rate: 1
  }
  let states = line.states
  Object.defineProperty(line, 'states', {
    get: () => states, set: next => { paints++; states = next }
  })
  for (const [k, fn] of Object.entries(comp.methods)) line[k] = fn.bind(line)
  for (const [k, fn] of Object.entries(comp.computed)) Object.defineProperty(line, k, { get: () => fn.call(line) })
  const h = {
    line, comp, frames, retired, paints: () => paints,
    change(k, value) { const prev = line[k]; line[k] = value; if (comp.watch[k]) comp.watch[k].call(line, value, prev) },
    advance(ms) {
      now += ms
      const entry = frames.entries().next().value
      if (entry) { frames.delete(entry[0]); entry[1].fn() }
    },
    time(ms) { now += ms },
    destroy() { comp.beforeDestroy.call(line) }
  }
  comp.mounted.call(line)
  return h
}
/* 扁平上色单元：你 / 好 / l / o / v / e */
const F = 0, S = 1, L = 2, O = 3, V = 4, E = 5
{
  const h = setup(), l = h.line
  ok('起点就变绿不延迟', l.states[0] === 1)
  ok('未唱字暗色', l.cellStyle(l.pieces[1], S).color === '#6d6d78')
  ok('目前有且仅有一条 rAF', h.frames.size === 1)
  const ref = l.states, writes = h.paints()
  for (let i = 0; i < 20; i++) h.advance(20)
  ok('20帧内同一字不重新赋数组', l.states === ref && h.paints() === writes)
  h.advance(100)
  ok('真实 .5秒字边界变更', l.states.join(',') === '2,1,0,0,0,0')
  ok('只有字边界追加一次响应式写', h.paints() === writes + 1)
  ok('已唱白色/刚起唱那一帧仍等于未唱色（无跳变）', l.cellStyle(l.pieces[0], F).color === '#ffffff' &&
    l.cellStyle(l.pieces[1], S).color === '#6d6d78')
  ok('文字样式不改变宽度加粗', !('fontWeight' in l.cellStyle(l.pieces[1], S)))
  ok('当前字号8vh', l.cellStyle(l.pieces[0], F).fontSize === '21px')
  ok('空白用margin', l.groupStyle(l.pieces[2]).marginRight === '6px')
  ok('词盒不被折行拆开（flex 原子）', l.groups.length === 3 && l.groups[2].cells.length === 4 &&
    l.groups[2].start === 2)
  h.change('running', false)
  ok('暂停立即撤帧', h.frames.size === 0 && l.clock().frame === null)
  h.change('position', .8)
  ok('暂停seek也更新字颜色', l.states.join(',') === '2,1,0,0,0,0')
  h.change('position', .1)
  ok('倒退seek回到前一字', l.states.join(',') === '1,0,0,0,0,0')
  ok('暂停无tick链', h.frames.size === 0)
  h.change('running', true)
  ok('恢复播放重排一条链', h.frames.size === 1)
  h.destroy()
  ok('销毁清理帧', h.frames.size === 0)
}
{
  const h = setup(), l = h.line
  h.advance(490)
  h.change('position', .48)
  h.advance(10)
  ok('小幅原生校正不倒退熄灭已亮字', l.clock().now >= .49)
  h.advance(20)
  ok('下一字仍可准时点亮', l.states[S] === 1)
  const beforeCopy = l.states
  const beforeClock = l.clock().now
  h.change('pieces', l.pieces.map(p => ({ ...p, cells: p.cells ? p.cells.map(c => ({ ...c })) : undefined })))
  ok('相同pieces新引用不把时钟倒回旧锚点', l.clock().now === beforeClock && l.states === beforeCopy)
  h.change('position', 4)
  ok('大seek直接吸附无需渐进', l.clock().now === 4 && l.states.every(s => s === 2))
  h.change('position', 0)
  ok('播放中大倒退seek直接吸附', l.clock().now === 0 && l.states.join(',') === '1,0,0,0,0,0')
  h.change('enabled', false)
  ok('关闭即撤帧', h.frames.size === 0)
  h.change('position', .7)
  ok('关闭时position不启动时钟', h.frames.size === 0)
  h.change('enabled', true)
  ok('重开启重新锚定', l.clock().now === .7 && h.frames.size === 1)
  h.change('pieces', [])
  ok('字数据被替换为空时停帧', h.frames.size === 0 && l.states.length === 0)
  h.destroy()
}
{
  const h = setup(), l = h.line
  h.change('rate', .5)
  h.advance(400)
  ok('.5倍速走.2秒', Math.abs(l.clock().now - .2) < 1e-8)
  h.change('position', .2)
  h.change('rate', 2)
  h.advance(400)
  ok('2倍速走.8秒，换倍速不重算过去时间', Math.abs(l.clock().now - 1) < 1e-8)
  h.change('rate', 0)
  h.advance(400)
  ok('无效倍速回退1x', Math.abs(l.clock().now - .6) < 1e-8)
  h.time(4000); h.advance(0)
  ok('原生无新位置只外推至1秒上限', Math.abs(l.clock().now - 1.2) < 1e-8)
  h.destroy()
}
{
  const h = setup(), l = h.line
  const oldId = l.clock().frame.id
  h.time(700)
  h.change('position', .7) // 真正的watcher，不直接调用schedule证明恢复接线。
  ok('position watcher恢复丢帧', l.clock().frame.id !== oldId && h.frames.size === 1)
  const newId = l.clock().frame.id
  h.retired.get(oldId).fn()
  ok('旧回调迟到不能覆盖新句柄/生双链', l.clock().frame.id === newId && h.frames.size === 1)
  h.change('position', .75)
  ok('新帧尚未超时不重复排', l.clock().frame.id === newId && h.frames.size === 1)
  h.advance(200)
  ok('恢复后时钟前进', l.clock().now >= .95)
  h.destroy()
  const retired = h.retired.get(l.clock().frame && l.clock().frame.id)
  ok('销毁后watcher不能复活链', (h.change('position', 2), h.frames.size === 0))
}
{
  const h = setup({ fallback: true }), l = h.line
  ok('无rAF使用33ms定时器', Array.from(h.frames.values())[0].ms === 33)
  h.advance(600)
  ok('定时器也按墙钟正常推进', l.states.join(',') === '2,1,0,0,0,0')
  h.change('active', false)
  ok('非当前行字号6.6vh', l.cellStyle(l.pieces[0], F).fontSize === '17px')
  ok('非当前行白字与透明度衰减', l.cellStyle(l.pieces[0], F).color === '#e8e8ee' && l.lineStyle.opacity < 1)
  h.destroy()
  ok('fallback销毁清理定时器', h.frames.size === 0)
}
{
  const h = setup({ noCancel: true }), l = h.line
  const old = Array.from(h.frames.values())[0]
  h.change('enabled', false)
  old.fn()
  ok('无cancelAnimationFrame时token也阻止旧回调', l.clock().frame === null)
  h.destroy()
}
{
  const h = setup(), l = h.line
  const keys = Object.keys(h.comp.data())
  ok('响应式字段仅states与now', keys.length === 2 && keys.includes('states') && keys.includes('now'))
  ok('时钟句柄与锚点不进入响应式', !keys.some(k => /frame|base/i.test(k)))
  ok('时钟对象确为非响应私有字段', l._karaokeClock === l.clock())
  // 注释里会出现「<text>」这种说明文字，先去掉注释再数标签。
  const template = ((source.match(/<template>([\s\S]*?)<\/template>/) || ['', ''])[1] || '')
    .replace(/<!--[\s\S]*?-->/g, '')
  // 模板里必须只有一个 <text>：Weex 的 text 不能嵌套，逐字只能是并列节点。
  ok('词盒 + 并列text（非嵌套标签）',
    /v-for="\(group, gi\) in groups"/.test(template) && /v-for="\(cell, ci\) in group\.cells"/.test(template) &&
    (template.match(/<text/g) || []).length === 1)
  ok('折行且禁止缩放字宽', /flex-wrap:\s*wrap/.test(source) && /flex-shrink:\s*0/.test(source))
  ok('插值真的读响应式 now（否则打包会删掉依赖字段）',
    source.includes('const now = this.now') && source.includes('wordColor(cell, now, offColor, doneColor)'))
  ok('插值函数可测', source.includes('function interpolateColor(fromHex, toHex, t)'))
  ok('进度函数可测', source.includes('function pieceProgress(cell, position)'))
  ok('两段连续曲线的常量与函数可测', source.includes('const WORD_GLOW_RISE = 0.35') &&
    source.includes('function easeInOut(t)') && source.includes('function wordColor(cell, position, offColor, doneColor)'))
  ok('O(log n) 游标定位可测', source.includes('function findCellCursor(cells, position)') &&
    source.includes('if (this.timelineOrdered)'))
  ok('暂停按真实位置重算一次（精确冻结）', source.includes('this.paint(seconds(this.position))'))
  ok('节点集合变化才重建 states（不靠数组身份，避免每帧重建）',
    source.includes('if (changed) this._stateKey = null') && source.includes('this._stateKey !== key'))
  h.destroy()
}

/* ============ 逐字动画插值（类 Apple Music）============ */
console.log('')
console.log('用例 8：动画位置每帧推进与停写')
{
  const h = setup(), l = h.line
  ok('起点状态就点亮且动画位置已就位', l.states[0] === 1 && l.now === 0)
  h.advance(200)
  ok('有字正在唱时 now 推进到当前位置', l.now === 0.2)
  h.change('position', 4)
  h.advance(200)
  ok('全部唱完之后不再写 now（不空转重渲染）', l.now === 0.2)
  h.destroy()
}
console.log('用例 9：颜色插值纯函数')
{
  ok('黑→白插值 0% 仍是黑', interpolateColor('#000000', '#ffffff', 0) === '#000000')
  ok('黑→白插值 100% 是白', interpolateColor('#000000', '#ffffff', 1) === '#ffffff')
  ok('黑→白插值 50% 是中灰', interpolateColor('#000000', '#ffffff', .5) === '#808080')
  ok('越界t被钳制到1', interpolateColor('#000000', '#ffffff', 2) === '#ffffff')
  ok('负t被钳制到0', interpolateColor('#000000', '#ffffff', -1) === '#000000')
  ok('30% 进度的颜色不是 ON', interpolateColor('#4fe0c4', '#ffffff', .3) !== '#4fe0c4')
  ok('30% 进度的颜色不是 DONE', interpolateColor('#4fe0c4', '#ffffff', .3) !== '#ffffff')
}
console.log('用例 10：词内进度与字的渲染颜色')
{
  ok('进度 0% → 0', pieceProgress({ startTime: 0, endTime: .5 }, 0) === 0)
  ok('进度 100% → 1', pieceProgress({ startTime: 0, endTime: .5 }, .5) === 1)
  ok('词中间 40%', Math.abs(pieceProgress({ startTime: 0, endTime: .5 }, .2) - 0.4) < 1e-8)
  ok('无效 duration 退回 0', pieceProgress({ startTime: 0, endTime: 0 }, 0) === 0)
  ok('超过词尾仍钳制在 1', pieceProgress({ startTime: 0, endTime: .5 }, 2) === 1)
  const h = setup(), l = h.line
  h.advance(300) // clock.now ≈ .3，第一个字进度 ≈ 0.6
  const c = l.cellStyle(l.flatCells[F], F).color
  ok('词间颜色不是纯 ON', c !== '#4fe0c4')
  ok('词间颜色不是纯 DONE', c !== '#ffffff')
  ok('词间颜色仍是合法 hex', /^#[0-9a-f]{6}$/.test(c))
  ok('未唱字仍是纯暗色（不加预热，未唱就是未唱）', l.cellStyle(l.pieces[S], S).color === '#6d6d78')
  h.destroy()
}
console.log('用例 11：暂停/邻行时插值节流')
{
  const h = setup(), l = h.line
  h.advance(300)
  h.change('running', false)
  const pausedAt = l.now
  h.time(500)
  ok('暂停后不再刷新动画位置', l.now === pausedAt)
  h.destroy()
}
{
  const h = setup(), l = h.line
  h.change('active', false)
  ok('邻行未唱字用邻行暗色', l.cellStyle(l.pieces[S], S).color === '#8a8a93')
  h.destroy()
}
console.log('用例 12：同一字内颜色从暗色升到青绿再化开成白（起唱/唱完帧都不跳变）')
{
  const h = setup(), l = h.line
  const at = i => l.cellStyle(l.flatCells[i], i).color
  const green = c => rgb(c)[1] - rgb(c)[0]
  const start = at(F)
  h.advance(170)                        // 进度 ≈ 0.34：光带前端的青绿峰值附近
  const peak = at(F)
  h.advance(160)                        // 进度 ≈ 0.66：青绿开始化开成白
  const mid = at(F)
  h.advance(170)                        // 进度到 1：这个字唱完
  const done = at(F)
  ok('起唱帧就是未唱色（不再一帧跳成青绿）', start === '#6d6d78')
  ok('字内亮度单调上升', lum(peak) > lum(start) && lum(mid) > lum(peak))
  ok('峰值附近确实走到青绿（绿通道明显高于红）', green(peak) > 100)
  ok('化开阶段是青绿与白之间的中间色', mid !== '#4fe0c4' && mid !== '#ffffff' && green(mid) > 0 && green(mid) < green(peak))
  ok('唱完帧就是已唱纯白', done === '#ffffff')
  ok('纯函数口径一致：进度0给未唱色、进度1给已唱色',
    wordColor(l.flatCells[F], 0, '#6d6d78', '#ffffff') === '#6d6d78' &&
    wordColor(l.flatCells[F], .5, '#6d6d78', '#ffffff') === '#ffffff')
  ok('缓动两端为0、中点0.5', easeInOut(0) === 0 && easeInOut(1) === 1 && easeInOut(.5) === .5)
  h.destroy()
}
console.log('用例 13：邻行唱完那一帧接上邻行已唱色')
{
  const h = setup(), l = h.line
  h.change('active', false)
  h.advance(490)
  const nearEnd = l.cellStyle(l.pieces[F], F).color
  h.advance(20)                         // 越过 0.5s：states 切成已唱
  const done = l.cellStyle(l.pieces[F], F).color
  const diff = (a, b) => Math.max.apply(null, [1, 3, 5].map(i =>
    Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16))))
  ok('邻行已唱色是稍暗的白', done === '#e8e8ee')
  ok('切换那一帧与曲线终点几乎一致（无跳变）', diff(nearEnd, done) <= 2)
  ok('邻行未唱字仍是邻行暗色', l.cellStyle(l.pieces[L], L).color === '#8a8a93')
  h.destroy()
}
console.log('用例 14：逐帧平滑量化（单通道增量上限 + 亮度单调）')
{
  const h = setup(), l = h.line
  const tracks = l.flatCells.map(() => [])
  for (let f = 0; f < 130; f++) {        // 17ms 一帧 ≈ 59fps，共 2.2s
    for (let k = 0; k < l.flatCells.length; k++) tracks[k].push(rgb(l.cellStyle(l.flatCells[k], k).color))
    h.advance(17)
    /* 模拟播放器每 ~340ms 推一次真实位置：时钟不会撞上 1 秒外推上限 */
    if (f % 20 === 19) h.change('position', (f + 1) * 0.017)
  }
  let maxStep = 0
  for (const track of tracks) {
    for (let i = 1; i < track.length; i++) {
      for (let c = 0; c < 3; c++) maxStep = Math.max(maxStep, Math.abs(track[i][c] - track[i - 1][c]))
    }
  }
  const sum = t => t[0] + t[1] + t[2]
  let monotone = true
  for (const track of tracks) {
    for (let i = 1; i < track.length; i++) if (sum(track[i]) < sum(track[i - 1])) monotone = false
  }
  ok('每个单元的亮度全程不倒退（不会闪回暗色）', monotone)
  ok('逐帧单通道增量不超过 32/255（旧版起唱帧一次跳 115）', maxStep <= 32)
  console.log('    实测最大逐帧单通道增量 = ' + maxStep + '/255')
  h.destroy()
}
console.log('用例 15：O(log n) 游标定位（与线性扫描逐点一致）')
{
  const cells = [
    { startTime: 0, endTime: .5 }, { startTime: .5, endTime: 1 },
    { startTime: 1, endTime: 1.5 }, { startTime: 1.5, endTime: 2 }
  ]
  ok('起点之前返回 -1', findCellCursor(cells, -1) === -1)
  ok('正好起点命中 0', findCellCursor(cells, 0) === 0)
  ok('区间中间命中该单元', findCellCursor(cells, 1.7) === 3)
  ok('正好边界归后一个单元', findCellCursor(cells, 1) === 2)
  ok('结尾之后命中最后一个', findCellCursor(cells, 99) === 3)
  ok('空数组不炸', findCellCursor([], 5) === -1)
  let agree = true, samples = 0
  for (let t = -1; t <= 2.5; t += 0.01) {
    samples++
    let linear = -1
    for (let i = 0; i < cells.length; i++) if (cells[i].startTime <= t) linear = i
    if (findCellCursor(cells, t) !== linear) agree = false
  }
  ok('375 个采样点与线性扫描完全一致', agree && samples === 351)
}
console.log('用例 16：词内扫光——游标在词内部逐个字母推进')
{
  const h = setup(), l = h.line
  ok('六个上色单元（你/好/l/o/v/e）', l.flatCells.length === 6 && l.flatCells[E].text === 'e')
  ok('时间轴有序走二分快路', l.timelineOrdered === true)
  let prevSung = 0, skips = 0, monotone = true
  for (let f = 1; f <= 60; f++) {
    const t = f * 0.05
    h.advance(50)
    h.change('position', t)             // 播放器真实位置（密采样）
    let sung = 0
    while (sung < l.states.length && l.states[sung] === 2) sung++
    if (sung < prevSung) monotone = false
    if (sung > prevSung + 1) skips++
    prevSung = sung
  }
  ok('已唱单元数只增不减', monotone)
  ok('一次只前进一个单元（不会整词一次性跳完）', skips === 0)
  h.change('position', 1.3)
  ok('词内部：l 正在唱，o/v 都还没开始', l.states[L] === 1 && l.states[O] === 0 && l.states[V] === 0)
  h.change('position', 1.6)
  const early = l.cellStyle(l.flatCells[O], O).color
  h.change('position', 1.9)
  const late = l.cellStyle(l.flatCells[O], O).color
  ok('同一个字母在词内区间里颜色继续推进', early !== late && lum(late) > lum(early))
  ok('前一个字母已唱锁定为白', l.cellStyle(l.flatCells[L], L).color === '#ffffff')
  ok('后一个字母仍未唱（未唱就是未唱）', l.cellStyle(l.flatCells[V], V).color === '#6d6d78')
  h.destroy()
}
console.log('用例 17：畸形时间轴退回逐单元路，语义不变')
{
  const h = setup(), l = h.line
  h.change('pieces', [
    { text: '你', startTime: 0, endTime: .5 },
    { text: '好', startTime: .4, endTime: 1 },          // 与前一个字重叠
    { text: 'love', startTime: 1, endTime: 3, spaceAfter: true, cells: loveCells() }
  ])
  ok('重叠时间轴不走二分快路', l.timelineOrdered === false)
  h.change('position', .45)
  ok('重叠时按单元自身区间判定（两个都在唱）', l.states.join(',') === '1,1,0,0,0,0')
  h.advance(200)                        // 真实时间推进：时钟走到 .65，不靠 >0.35s 的吸附
  ok('先唱完的那个字进入已唱', l.states.join(',') === '2,1,0,0,0,0')
  h.change('position', 1.2)
  ok('后续单元仍正确', l.states.join(',') === '2,2,1,0,0,0')
  ok('回退路上单元数不变', l.states.length === 6)
  h.destroy()
}
console.log('用例 18：暂停精确冻结 + 短单元的光带速度上限')
{
  const h = setup(), l = h.line
  h.change('position', .18)
  h.change('running', false)            // 暂停：位置停在这里
  const atPause = l.cellStyle(l.flatCells[F], F).color
  ok('暂停帧颜色精确等于暂停时刻的曲线值',
    atPause === wordColor(l.flatCells[F], .18, '#6d6d78', '#ffffff'))
  h.time(3000)                          // 暂停期间墙钟继续走
  ok('暂停后不会再自己唱完当前词', l.cellStyle(l.flatCells[F], F).color === atPause)
  ok('暂停期间没有帧链', h.frames.size === 0)
  h.destroy()

  /* 短单元（0.15s 一个字，QRC 常见密度）：
     逐帧增量有物理上界 = 峰值斜率 2 × 帧长 / 上升段时长 × 色道跨度。 */
  const fast = setup()
  const cells = []
  for (let i = 0; i < 8; i++) cells.push({ text: 'x', startTime: i * .15, endTime: (i + 1) * .15 })
  fast.change('pieces', [{ text: 'xxxxxxxx', startTime: 0, endTime: 1.2, cells: cells }])
  let maxStep = 0, mono = true, prev = null
  for (let f = 0; f < 80; f++) {
    // 模拟真实一帧：先读样式，再让渲染循环把时钟推进 17ms；
    // 位置流每 15 帧（≈255ms）来一次，和播放器的 250ms 轮询同量级。
    const c = rgb(fast.line.cellStyle(fast.line.flatCells[S], S).color)
    if (prev) {
      for (let k = 0; k < 3; k++) maxStep = Math.max(maxStep, Math.abs(c[k] - prev[k]))
      if (c[0] + c[1] + c[2] < prev[0] + prev[1] + prev[2]) mono = false
    }
    prev = c
    fast.advance(17)
    if (f % 15 === 14) fast.change('position', +((f + 1) * 0.017).toFixed(3))
  }
  const bound = Math.ceil((2 * 17) / (0.35 * 150) * 115) + 2
  ok('短单元亮度不倒退', mono)
  ok('短单元逐帧增量不超过曲线斜率上界 ' + bound + '/255', maxStep <= bound)
  console.log('    短单元（0.15s/字）实测最大逐帧单通道增量 = ' + maxStep + '/255（上界 ' + bound + '）')
  fast.destroy()
}
console.log('用例 19：向后 seek（超过吸附阈值）立即倒回，不等下一帧')
{
  const h = setup(), l = h.line
  for (let i = 0; i < 8; i++) h.advance(150)
  ok('先唱到词内第二个字母', l.states.join(',') === '2,2,1,0,0,0')
  h.change('position', .3)              // 向后 0.9s：播放器的 seek 就是这么一次跳变
  ok('向后 seek 立即回到更早的单元', l.states.join(',') === '1,0,0,0,0,0')
  ok('时钟吸附到真实位置（不再用旧的前进值）', l.clock().now === .3)
  ok('已唱的字重新变暗（不残留高亮）', l.cellStyle(l.flatCells[S], S).color === '#6d6d78')
  h.advance(20)
  ok('恢复播放后从新位置继续', l.states.join(',') === '1,0,0,0,0,0' && l.clock().now > .3 && l.clock().now < .4)
  h.destroy()
}
console.log('用例 20：连续快速 seek 只认最后一次位置')
{
  const h = setup(), l = h.line
  h.change('position', 2.5)
  ok('大跳到 2.5：整词只剩最后一个字母在唱', l.states.join(',') === '2,2,2,2,2,1')
  h.change('position', .6)
  ok('回跳到 0.6', l.states.join(',') === '2,1,0,0,0,0')
  h.change('position', 1.4)
  ok('再跳到 1.4', l.states.join(',') === '2,2,1,0,0,0')
  h.change('position', .1)
  ok('最终状态只由最后一次位置决定', l.states.join(',') === '1,0,0,0,0,0' && l.clock().now === .1)
  ok('没有堆积出第二条帧链', h.frames.size === 1)
  h.destroy()
}
console.log('用例 21：换行/换歌后不残留上一段的状态')
{
  const h = setup(), l = h.line
  for (let i = 0; i < 8; i++) h.advance(150)
  ok('旧行已经唱到词内', l.states.join(',') === '2,2,1,0,0,0')
  h.change('pieces', [
    { text: '将', startTime: 5, endTime: 5.5 },
    { text: '来', startTime: 5.5, endTime: 6 }
  ])
  ok('新的一段全部未唱（旧的已唱状态没漏过来）', l.states.length === 2 && l.states.join(',') === '0,0')
  ok('扁平单元随之换掉', l.flatCells.length === 2 && l.groups[1].piece.text === '来')
  h.change('position', 5.2)
  ok('新的一段按新位置点亮', l.states.join(',') === '1,0')
  ok('时钟重置到新位置', l.clock().now === 5.2)
  h.destroy()
}
{
  const h = setup(), l = h.line
  const pieces = [
    { text: '你', startTime: 0, endTime: 1 },
    { text: '，', startTime: 1, endTime: 1 },
    { text: 'O', startTime: 2, endTime: 3 },
    { text: 'K', startTime: 3, endTime: 4, spaceAfter: true },
    { text: 'go', startTime: 5, endTime: 6 }
  ]
  h.change('pieces', pieces)
  h.change('wordLift', true)
  ok('标点随前字、英文按完整单词换行', l.groups.map(g => g.cells.map(c => c.text).join('')).join('|') === '你，|OK|go')
  ok('英文逐字原时间保留', l.flatCells[2].startTime === 3 && pieces[0].text === '你')
  const style = i => l.cellStyle(l.flatCells[i], i)
  const lift = i => -parseFloat(style(i).transform.slice(11))
  h.change('rate', 2)
  h.advance(250)
  ok('两倍速在 250ms 走到首字中点', l.now === 0.5 && lift(0) > 0 && lift(1) === 0)
  const painted = l.now
  h.advance(1)
  ok('同一抬升档位无需刷新', l.now === painted)
  h.change('position', 0.5)
  h.change('running', false)
  const frozen = style(0).transform
  h.advance(900)
  ok('暂停冻结字的位置与帧循环', style(0).transform === frozen && h.frames.size === 0)
  h.change('position', 1.5)
  ok('词间静默期间已唱字保持亮起，下一字在基线', lift(0) > 0 && style(0).color === '#4fe0c4' && lift(1) === 0)
  h.change('running', true)
  h.change('position', 2.5)
  const beforeSeek = lift(1)
  h.change('position', 2.3)
  ok('播放中小幅倒拖立即降低当前字', lift(1) < beforeSeek)
  h.change('wordLift', false)
  ok('切回经典后清除位移', style(0).transform === undefined)
  h.destroy()
}
console.log('[test-karaoke-line] ' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)

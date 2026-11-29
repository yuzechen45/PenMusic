#!/usr/bin/env node
/**
 * 布局耦合体检：播放页的样式尺寸 vs 各处 JS 里「必须与之一致」的常量。
 *
 * 为什么需要它：这个项目里有几处**跨文件的数值耦合**，两边不一致时
 * 不会报错、也不会崩，只会「看起来有点不对」：
 *
 *   1. LyricPanel 的 LEFT_COL_VW / MAIN_PAD_VH / RIGHT_PAD_VH / VIEWPORT_VH
 *      必须等于 player.vue 里 .pb-left 宽、.pb-body 内边距、.pb-right 内边距、
 *      .viewport 高 —— 它是给「歌词折行估算」用的，错了会让长句被误判成一行，
 *      真机折成两三行后互相压字（README 第 8 节记过这个坑）。
 *   2. ProgressBar 的 SEEK_PAD_VH / BTN_W_VH / BTN_GAP_VH 必须等于
 *      player.vue 的 .pb-seek 内边距、本组件的 .pbar-btn 宽、.pbar-track 外边距
 *      —— 它是给「点击跳转」定位轨道用的，错了就是点哪儿都不跳对地方。
 *      （旧版这里用的是 estimatedVw = 34vw 的估算，改版后早就对不上了。）
 *   3. CoverArt 的 hero 尺寸是「屏高的百分比」，要装进「屏宽的百分比」做的
 *      .pb-left 里 —— 横屏上 vw 比 vh 大得多（本机 640×260 是 2.46 倍），
 *      列宽不够时封面两侧会被 overflow: hidden 裁掉（正方形被裁成竖条）。
 *      所以：列宽 ≥ hero × 屏高/屏宽，且 hero 本身要放得进 .pb-body。
 *
 * 这些都是「改一处必须改另一处」的约定，靠注释提醒迟早会漏，所以做成检查。
 *
 * 用法：node tools/check-layout.js        （退出码 1 = 有对不上的地方）
 */
const fs = require('fs')
const path = require('path')

const SRC = path.resolve(__dirname, '..', 'ui', 'src')
const P = {
  player: path.join(SRC, 'pages', 'player', 'player.vue'),
  lyric: path.join(SRC, 'components', 'LyricPanel.vue'),
  pbar: path.join(SRC, 'components', 'ProgressBar.vue'),
  cover: path.join(SRC, 'components', 'CoverArt.vue')
}

function read(p) {
  return fs.readFileSync(p, 'utf8')
}
function styleOf(vue) {
  const m = vue.match(/<style[^>]*>([\s\S]*?)<\/style>/)
  return m ? m[1] : ''
}
function scriptOf(vue) {
  const m = vue.match(/<script>([\s\S]*?)<\/script>/)
  return m ? m[1] : ''
}
/** 把所有 `.cls { ... }` 单类名规则的属性拼起来（同一个类可能分成两条写） */
function props(styleText, cls) {
  const re = new RegExp('\\.' + cls + '\\s*\\{([^}]*)\\}', 'g')
  let out = ''
  let m
  while ((m = re.exec(styleText)) !== null) out += m[1] + ';'
  return out
}
function value(propText, name) {
  const m = propText.match(new RegExp('(?:^|[;{\\s])' + name + '\\s*:\\s*([^;}]+)'))
  return m ? m[1].trim() : ''
}
/**
 * 取某个方向的 padding / margin —— **必须先看简写**。
 * 样式里 `padding: 0 3vh` 这种简写很常见，只读 `padding-left` 会读成空，
 * 检查器就会对着**正确的**源码喊「对不上」（第一版正是这样误报的）。
 */
function side(propText, box, which) {
  const direct = value(propText, box + '-' + which)
  if (direct) return direct

  const sh = value(propText, box)
  if (!sh) return ''

  const p = sh.split(/\s+/)
  if (p.length === 1) return p[0]
  if (p.length === 2) return (which === 'top' || which === 'bottom') ? p[0] : p[1]
  if (p.length === 3) return which === 'top' ? p[0] : (which === 'bottom' ? p[2] : p[1])
  return { top: p[0], right: p[1], bottom: p[2], left: p[3] }[which]
}
/** "56vh" -> 56；不是 vh 就返回 null */
function vh(text) {
  const m = String(text).match(/^(-?[\d.]+)vh$/)
  return m ? parseFloat(m[1]) : null
}
function vw(text) {
  const m = String(text).match(/^(-?[\d.]+)vw$/)
  return m ? parseFloat(m[1]) : null
}
/** JS 里的 `const NAME = 12.3` */
function jsNum(scriptText, name) {
  const m = scriptText.match(new RegExp('const\\s+' + name + '\\s*=\\s*(-?[\\d.]+)'))
  return m ? parseFloat(m[1]) : null
}

const playerVue = read(P.player)
const P_STYLE = styleOf(playerVue)
const lyricVue = read(P.lyric)
const L_STYLE = styleOf(lyricVue)
const L_SCRIPT = scriptOf(lyricVue)
const pbarVue = read(P.pbar)
const B_STYLE = styleOf(pbarVue)
const B_SCRIPT = scriptOf(pbarVue)
const C_SCRIPT = scriptOf(read(P.cover))
/*
 * 设计分辨率：用来把「vh 尺寸」换算成「vw」，才能判断封面装不装得进封面列。
 * 只读 screen.js 里的两个常量，不碰运行时的 $falcon.env。
 */
const SCREEN = read(path.join(SRC, 'utils', 'screen.js'))
const DESIGN_W = jsNum(SCREEN, 'DESIGN_WIDTH')
const DESIGN_H = jsNum(SCREEN, 'DESIGN_HEIGHT')

let bad = 0
function same(label, a, b, unit) {
  const ok = a !== null && b !== null && Math.abs(a - b) < 0.001
  if (!ok) bad++
  console.log('  ' + (ok ? 'OK  ' : 'XX  ') + label + '   ' +
    (a === null ? '(读不到)' : a + (unit || '')) + ' vs ' +
    (b === null ? '(读不到)' : b + (unit || '')))
}
function fits(label, need, have) {
  const ok = need !== null && have !== null && need <= have + 0.001
  if (!ok) bad++
  console.log('  ' + (ok ? 'OK  ' : 'XX  ') + label + '   ' + need + 'vh <= ' + have + 'vh')
}

/* ---------- 一、LyricPanel 的四个常量 ---------- */
console.log('歌词折行估算的常量（LyricPanel <-> player.vue）')
same('.pb-left 宽 vs LEFT_COL_VW',
  vw(value(props(P_STYLE, 'pb-left'), 'width')), jsNum(L_SCRIPT, 'LEFT_COL_VW'), 'vw')
same('.pb-body 左内边距 vs MAIN_PAD_VH',
  vh(side(props(P_STYLE, 'pb-body'), 'padding', 'left')), jsNum(L_SCRIPT, 'MAIN_PAD_VH'), 'vh')
same('.pb-right 左内边距 vs RIGHT_PAD_VH',
  vh(side(props(P_STYLE, 'pb-right'), 'padding', 'left')), jsNum(L_SCRIPT, 'RIGHT_PAD_VH'), 'vh')
same('.viewport 高 vs VIEWPORT_VH',
  vh(value(props(L_STYLE, 'viewport'), 'height')), jsNum(L_SCRIPT, 'VIEWPORT_VH'), 'vh')

/* ---------- 二、ProgressBar 的点击跳转几何 ---------- */
console.log('')
console.log('点击跳转的轨道几何（ProgressBar <-> player.vue）')
same('.pb-seek 左内边距 vs SEEK_PAD_VH',
  vh(side(props(P_STYLE, 'pb-seek'), 'padding', 'left')), jsNum(B_SCRIPT, 'SEEK_PAD_VH'), 'vh')
same('.pbar-btn 宽 vs BTN_W_VH',
  vh(value(props(B_STYLE, 'pbar-btn'), 'width')), jsNum(B_SCRIPT, 'BTN_W_VH'), 'vh')
same('.pbar-track 左外边距 vs BTN_GAP_VH',
  vh(side(props(B_STYLE, 'pbar-track'), 'margin', 'left')), jsNum(B_SCRIPT, 'BTN_GAP_VH'), 'vh')

/*
 * 上面那条几何假设「进度行里只有进度条本身」：
 * 一旦同行里再放个时间文本之类的东西，轨道就会被挤窄几十像素，
 * 点击定位整体偏移（写这一版时差点就这么错：时间原本就放在进度行右边）。
 */
const seekBlock = (playerVue.match(/<div class="pb-seek">([\s\S]*?)<\/div>/) || [])[1] || ''
const seekClean = seekBlock.length > 0 && !/<text/.test(seekBlock)
if (!seekClean) bad++
console.log('  ' + (seekClean ? 'OK  ' : 'XX  ') +
  '进度行里只有进度条（多一个元素就会挤窄轨道，点击定位就偏）')

/* ---------- 三、封面 ---------- */
console.log('')
console.log('封面尺寸（CoverArt <-> player.vue 的封面列）')
const heroMatch = C_SCRIPT.match(/hero:\s*\{\s*size:\s*'([\d.]+)vh'/)
const heroVh = heroMatch ? parseFloat(heroMatch[1]) : null
const leftW = vw(value(props(P_STYLE, 'pb-left'), 'width'))
/*
 * 封面边长是「屏高的 hero%」，列宽是「屏宽的 leftW%」：
 * 换算成同一单位比较 —— heroVh 换算成 vw = heroVh × 屏高/屏宽。
 * 用屏宽/屏高而不是实测像素，是因为这两个常量就是布局使用的设计分辨率。
 */
const heroVw = (heroVh !== null && DESIGN_W && DESIGN_H) ? heroVh * (DESIGN_H / DESIGN_W) : null
fits('封面装得进封面列（列宽 ≥ 封面换算成 vw）', heroVw, leftW)
if (heroVw !== null && leftW !== null) {
  console.log('      封面 ' + heroVh + 'vh 在 ' + DESIGN_W + '×' + DESIGN_H +
    ' 上 = ' + heroVw.toFixed(1) + 'vw；列宽 ' + leftW + 'vw，单侧余量 ' +
    ((leftW - heroVw) / 2).toFixed(1) + 'vw')
}

/* ---------- 四、竖向预算：别把内容挤出屏幕 ---------- */
console.log('')
console.log('竖向预算（加起来不能超过 100vh）')
const seekH = vh(value(props(P_STYLE, 'pb-seek'), 'height'))
const barH = vh(value(props(P_STYLE, 'pb-bar'), 'height'))
const barMb = vh(side(props(P_STYLE, 'pb-bar'), 'margin', 'bottom'))
const headH = vh(value(props(P_STYLE, 'pb-head'), 'height'))
const viewH = jsNum(L_SCRIPT, 'VIEWPORT_VH')

const chrome = (seekH || 0) + (barH || 0) + (barMb || 0)
const bodyH = 100 - chrome
const lyricNeed = (headH || 0) + (viewH || 0)
/* 封面列现在只有封面本身（倒影已删除），所以竖向需求就是 hero */
const coverNeed = heroVh || 0

console.log('  底部固定占用 = 进度行 ' + seekH + ' + 控制条 ' + barH + ' + 下边距 ' + barMb +
  ' = ' + chrome + 'vh，主体 = ' + bodyH + 'vh')
fits('右列（标题行 + 歌词窗）', lyricNeed, bodyH)
fits('左列（封面）', coverNeed, bodyH)

/*
 * 条内按钮不能比条还高：控制条高度是写死的，按钮超了会被裁掉一角，
 * 而且「播放键比别的按钮大一号」也得留出上下留白才好看。
 * 文字按钮与图标按钮两套类都要看（.pb-btn / .pb-ibtn / *-main）。
 */
const btnH = vh(value(props(P_STYLE, 'pb-btn'), 'height'))
const ibtnH = vh(value(props(P_STYLE, 'pb-ibtn'), 'height'))
const mainH = Math.max(
  vh(value(props(P_STYLE, 'pb-btn-main'), 'height')) || 0,
  vh(value(props(P_STYLE, 'pb-ibtn-main'), 'height')) || 0
)
if (barH !== null) {
  fits('条内普通按钮（文字/图标）≤ 控制条高', Math.max(btnH || 0, ibtnH || 0), barH)
  fits('条内主按钮（播放）≤ 控制条高', mainH, barH)
}

console.log('')
console.log(bad === 0
  ? '[check-layout] 布局耦合全部对得上'
  : '[check-layout] ' + bad + ' 处对不上：改了一处忘了另一处，界面会「看着有点不对」但不会报错')
process.exit(bad === 0 ? 0 : 1)

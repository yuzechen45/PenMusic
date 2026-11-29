#!/usr/bin/env node
/**
 * 官网静态守卫：114.html（PenMusic 官网）改主题、改文案之后，
 * 最容易悄悄坏掉的不是文字，而是**动效**与**图片路径** —— 这类问题在浏览器里
 * 不打开页面根本发现不了。所以这个脚本不渲染，只做「结构性对比」：
 *
 *   1. 主题色：:root / 暗色媒体查询里的每一行变量值与改造前逐字一致；
 *   2. 动效：@keyframes 名字集合、每条 animation 简写、过渡与钉住滚动的高度；
 *   3. 脚本钩子：JS 里 $ / $$ 选的每个选择器，在 HTML 里都真的存在（且数量对）；
 *   4. 资源：页面引用的每张图/每个链接目标都在磁盘上存在；
 *   5. 文案：不该再出现的旧站文案（笔上哔哩、¥5、购买…）一个都不剩；
 *      官网地址与版本号必须出现。
 *
 * 用法：node .tools_tmp/check-site.js      （退出码 1 = 有检查不通过）
 */

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const SITE = path.join(ROOT, '114.html')

let pass = 0
const fails = []
function ok(label, cond, extra) {
  if (cond) {
    pass++
    console.log('  ✓ ' + label)
  } else {
    fails.push(label)
    console.log('  ✗ ' + label + (extra ? '  —— ' + extra : ''))
  }
}

function readText(p) {
  return fs.readFileSync(p, 'utf8')
}

const html = readText(SITE)
const head = html.slice(0, html.indexOf('</head>'))
const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>'))
const script = html.slice(html.lastIndexOf('<script>'), html.lastIndexOf('</script>'))
const body = html.slice(html.indexOf('<body>'))

/* 版本号与产物名从 ui/package.json 现读：升版本时守卫不用跟着改（改 1.1.7 → 1.1.8 那轮踩过） */
const pkg = JSON.parse(readText(path.join(ROOT, 'ui', 'package.json')))
const VER = String(pkg.version)
const AMR = pkg.appid + '.' + VER.split('.').join('_') + '.amr'

console.log('[check-site] 文件：' + path.relative(ROOT, SITE) + '（' + html.length + ' 字符）')

/* ---------- 一、主题色：与改造前逐字一致 ---------- */
console.log('\n主题色（:root 与暗色覆盖）')
const THEME = {
  light: [
    '--pink: #fb7299;',
    '--pink-d: #d92f68;',
    '--pink-l: #ff9db9;',
    '--blue: #23ade5;',
    '--violet: #8b7bff;',
    '--ink: #1c2233;',
    '--muted: #667089;',
    '--line: rgba(28, 34, 51, .1);',
    '--bg: #f5f6fb;',
    '--card: rgba(255, 255, 255, .72);',
    '--card-solid: #fff;',
    '--field: rgba(255, 255, 255, .9);',
    '--field-line: rgba(28, 34, 51, .16);',
    '--ease: cubic-bezier(.2, .8, .2, 1);',
    '--spring: cubic-bezier(.34, 1.56, .64, 1);',
    'color-scheme: light dark;'
  ],
  dark: [
    '--ink: #eceef6;',
    '--muted: #9aa3bb;',
    '--line: rgba(255, 255, 255, .1);',
    '--bg: #0b0d15;',
    '--card: rgba(255, 255, 255, .055);',
    '--card-solid: #151826;',
    '--field: rgba(255, 255, 255, .06);',
    '--field-line: rgba(255, 255, 255, .16);',
    '--pink-d: #ff6b97;'
  ]
}
const rootBlock = style.slice(style.indexOf(':root {'), style.indexOf('}', style.indexOf(':root {')))
for (const line of THEME.light) {
  ok('亮色 ' + line, rootBlock.indexOf(line) >= 0)
}
const darkBlock = style.slice(style.indexOf('@media (prefers-color-scheme: dark)'))
const darkVars = darkBlock.slice(darkBlock.indexOf(':root {'), darkBlock.indexOf('}', darkBlock.indexOf(':root {')))
for (const line of THEME.dark) {
  ok('暗色 ' + line, darkVars.indexOf(line) >= 0)
}
// 极光三色光斑也属于主题色，逐条比对
ok('极光光斑 1（粉 .42）', style.indexOf('rgba(251, 114, 153, .42)') >= 0)
ok('极光光斑 2（蓝 .34）', style.indexOf('rgba(35, 173, 229, .34)') >= 0)
ok('极光光斑 3（紫 .3）', style.indexOf('rgba(139, 123, 255, .3)') >= 0)
ok('指针跟随光晕 .13', style.indexOf('rgba(251, 114, 153, .13)') >= 0)

/* ---------- 二、动效：keyframes 集合 + 每条 animation 简写 ---------- */
console.log('\n动效（@keyframes 与 animation 简写）')
const KEYFRAMES = ['drift1', 'drift2', 'drift3', 'floatLogo', 'titleIn', 'rippleGo', 'cue', 'marquee', 'spin']
const found = (style.match(/@keyframes\s+([A-Za-z0-9_-]+)/g) || [])
  .map(s => s.replace(/@keyframes\s+/, ''))
ok('@keyframes 恰好是原来那 ' + KEYFRAMES.length + ' 条', found.length === KEYFRAMES.length &&
  KEYFRAMES.every(k => found.indexOf(k) >= 0) && found.length === new Set(found).size,
  '实际：' + found.join(', '))

const ANIM = [
  'animation: drift1 26s ease-in-out infinite alternate;',
  'animation: drift2 32s ease-in-out infinite alternate;',
  'animation: drift3 38s ease-in-out infinite alternate;',
  'animation: floatLogo 5s ease-in-out infinite;',
  'animation: titleIn .7s var(--spring) both;',
  'animation: rippleGo .6s ease-out forwards;',
  'animation: cue 1.8s ease-in-out infinite;',
  'animation: marquee 22s linear infinite;',
  'animation: spin .7s linear infinite;'
]
for (const line of ANIM) ok(line, style.indexOf(line) >= 0)

const KF_BODY = [
  '@keyframes drift1 { to { transform: translate3d(14vmax, 10vmax, 0) scale(1.15); } }',
  '@keyframes drift2 { to { transform: translate3d(-12vmax, 14vmax, 0) scale(.9); } }',
  '@keyframes drift3 { to { transform: translate3d(-16vmax, -8vmax, 0) scale(1.2); } }',
  '@keyframes rippleGo { to { transform: scale(2.6); opacity: 0; } }',
  '@keyframes marquee { to { transform: translateX(-50%); } }',
  '@keyframes spin { to { transform: rotate(360deg); } }'
]
for (const line of KF_BODY) ok(line, style.indexOf(line) >= 0)
ok('hero 标题入场关键帧未变',
  style.indexOf('from { opacity: 0; transform: translateY(30px) rotate(6deg); }') >= 0 &&
  style.indexOf('to { opacity: 1; transform: translateY(0) rotate(0); }') >= 0)
ok('滚动提示关键帧未变',
  style.indexOf('0%, 100% { transform: translateY(0); opacity: 1; }') >= 0 &&
  style.indexOf('60% { transform: translateY(14px); opacity: .2; }') >= 0)

// 钉住式滚动区高度（滚动驱动动画的行程）
ok('story 行程 420vh', style.indexOf('min-height: 420vh;') >= 0)
ok('manifesto 行程 300vh', style.indexOf('min-height: 300vh;') >= 0)
ok('story-stage 仍是 sticky 满屏', style.indexOf('position: sticky; top: 0; height: 100vh;') >= 0)
ok('slide 不叠加 transition', /\.slide \{[^}]*will-change: transform, opacity, filter;/.test(style) &&
  !/\.slide \{[^}]*transition:/.test(style))
// 揭示动画与减弱动效
ok('揭示动画未变', style.indexOf('transition: opacity .85s var(--ease), transform .85s var(--ease);') >= 0)
ok('减弱动效分支仍在', style.indexOf('@media (prefers-reduced-motion: reduce)') >= 0 &&
  style.indexOf('animation-duration: .001ms !important;') >= 0)
ok('倾斜动效选择器未变', script.indexOf("const tiltSelector = '.step, .purchase-form'") >= 0 &&
  script.indexOf('perspective(900px) rotateX(') >= 0)
ok('统一 rAF 滚动更新仍在', script.indexOf('if (!ticking) {') >= 0 && script.indexOf('requestAnimationFrame(onScroll);') >= 0)
ok('指针跟随用 rAF 合并', script.indexOf('if (!frame) frame = requestAnimationFrame(paint);') >= 0)
ok('波纹仍挂在 pointerdown 上', script.indexOf("document.addEventListener('pointerdown'") >= 0 &&
  script.indexOf("ripple.className = 'ripple'") >= 0)
ok('表单 loading 动画仍是 15s 后复位', script.indexOf('}, 15000);') >= 0 &&
  style.indexOf('.purchase-form button.is-loading::after') >= 0)

/* ---------- 三、脚本钩子：JS 选的选择器在 HTML 里都存在 ---------- */
console.log('\n脚本钩子（选择器 ↔ 标记）')
function countInBody(pattern, flags) {
  const m = body.match(new RegExp(pattern, flags || 'g'))
  return m ? m.length : 0
}
/**
 * 数「类名恰好是 name 的元素」。
 * 不能直接拿 `\bname\b` 去 grep：`story-stage` / `story-dots` 里也有 `story`，
 * 词边界在连字符处是成立的，会把它们一起数进来（第一版守卫就栽在这里）。
 * 所以按 class 属性拆成 token 再精确比对。
 */
function countClass(name) {
  let n = 0
  const clsRe = /class="([^"]*)"/g
  let c
  while ((c = clsRe.exec(body)) !== null) {
    const tokens = c[1].split(/\s+/)
    for (const t of tokens) if (t === name) n++
  }
  return n
}
const HOOKS = [
  { sel: '.aurora', n: 1 },
  { sel: 'header', n: 1 },
  { sel: '.hero-stage', n: 1 },
  { sel: '.story', n: 1 },
  { sel: '.slide', n: 4 },
  { sel: '.story-dots li', n: 4 },
  { sel: '.manifesto', n: 1 },
  { sel: '#manifesto', n: 1 }
]
for (const h of HOOKS) {
  if (h.sel === 'header') {
    ok('JS 选中 header 且页面里有 1 个', /<header[\s>]/.test(body) && script.indexOf("$('header')") >= 0)
    continue
  }
  if (h.sel === '.story-dots li') {
    ok('JS 选中 .story-dots li ×4', countInBody('<li></li>|<li class="on"></li>') === 4 &&
      script.indexOf("$$('.story-dots li')") >= 0)
    continue
  }
  if (h.sel === '#manifesto') {
    ok('JS 选中 #manifesto 且 .ch 数量 > 20', countInBody('class="ch"') > 20 &&
      script.indexOf("$('#manifesto')") >= 0,
      '实际 .ch = ' + countInBody('class="ch"'))
    continue
  }
  const cls = h.sel.replace('.', '')
  const n = countClass(cls)
  ok('JS 选中 ' + h.sel + ' 且页面里有 ' + h.n + ' 个（实际 ' + n + '）', n === h.n &&
    script.indexOf("$('" + h.sel + "')") >= 0)
}
ok('data-reveal 元素存在且被 JS 观察', countInBody('data-reveal') > 8 &&
  script.indexOf("$$('[data-reveal]').forEach(el => io.observe(el));") >= 0,
  '实际 ' + countInBody('data-reveal') + ' 个')
ok('极光 3 个光斑 + 指针跟随', body.indexOf('<i></i><i></i><i></i>') >= 0 &&
  script.indexOf("const aurora = $('.aurora');") >= 0 &&
  script.indexOf("addEventListener('pointermove'") >= 0)
ok('跑马灯 2 行 × 2 段（无缝循环）',
  countInBody('class="marquee-row') === 2 &&
  countInBody('<span>完全免费 · 曲库扫描 · 逐字歌词 · 蓝牙输出 · 倍速播放 ·&nbsp;</span>') === 2 &&
  countInBody('<span>PenMusic · 词典笔 · 离线可用 · v' + VER + ' ·&nbsp;</span>') === 2)
ok('hero 标题 8 个字母 + 8 条延迟',
  countInBody('aria-hidden="true">[A-Za-z]</span>') === 8 &&
  (style.match(/\.hero-title span:nth-child\((\d)\) \{ animation-delay/g) || []).length === 8)
ok('下载按钮挂在 form[data-download] 上', body.indexOf('data-download="ui/' + AMR + '"') >= 0 &&
  script.indexOf('const href = form.dataset.download;') >= 0)
ok('提交时用 <a download> 触发下载（不跳走页面）',
  script.indexOf("a.download = '';") >= 0 && script.indexOf('e.preventDefault();') >= 0)

/* ---------- 四、资源：引用的图都在磁盘上 ---------- */
console.log('\n资源（图片与图标）')
const refs = []
const re = /(?:src|href)="(screenshot\/[^"]+)"/g
let m
while ((m = re.exec(html)) !== null) {
  if (refs.indexOf(m[1]) < 0) refs.push(m[1])
}
ok('页面引用了截图/图标（' + refs.length + ' 个不同路径）', refs.length >= 9, refs.join(', '))
for (const r of refs) {
  const p = path.join(ROOT, r)
  const exists = fs.existsSync(p)
  ok('存在 ' + r + (exists ? '（' + fs.statSync(p).size + ' 字节）' : ''), exists)
}
const shotsUsed = refs.filter(r => /capture_\d{8}_\d{6}\.png$/.test(r))
ok('8 张真机截图都被用上', shotsUsed.length === 8, '实际 ' + shotsUsed.length + ' 张：' + shotsUsed.join(', '))
ok('截图区每张图都有 alt 与可点原图链接',
  countInBody('<img class="shot-img"') === 8 && countInBody('alt="') >= 10 &&
  countInBody('class="shot-link"') === 8)
ok('favicon 指向应用图标', head.indexOf('<link rel="icon" href="screenshot/app-icon.png">') >= 0)

/* ---------- 五、文案：旧站内容清干净，新站信息到位 ---------- */
console.log('\n文案')
const GONE = ['笔上哔哩', 'bilibili', '购买授权', '立即购买', '设备授权', '一机一授权', '管理后台',
  '设备 S/N', '登记订单', '登记设备', 'Ed25519', '买断制', '永久授权', '指纹', '发票']
for (const t of GONE) ok('旧文案已清除：' + t, html.indexOf(t) < 0)
// 软件免费：页面上不许出现任何跟「要钱」有关的字眼（用户要求，见 m10019）。
// 但「没有内购、没有会员」这种**否定句**是必须允许的 —— 否则连澄清免费都写不了，
// 所以逐个命中回看前一个词，前面是否定词就放行。
const NO_PAY = ['购买', '付费', '收费', '价格', '售价', '¥', '￥', '元', '授权', '订单', '发票',
  '买断', '解锁', '会员', '订阅', '支付', '付款', '充值', '试用', '激活', '内购', '限时', '优惠',
  '促销', '折扣', '专业版', '付费版']
const NEGATORS = ['没有', '无需', '绝不', '无', '不', '免']
function payHits(term) {
  const hits = []
  let i = html.indexOf(term)
  while (i >= 0) {
    const before = html.slice(Math.max(0, i - 6), i)
    if (!NEGATORS.some(n => before.endsWith(n))) {
      hits.push(html.slice(Math.max(0, i - 10), i + term.length + 6).replace(/\s+/g, ' '))
    }
    i = html.indexOf(term, i + 1)
  }
  return hits
}
for (const t of NO_PAY) {
  const hits = payHits(t)
  ok('无付费相关内容：' + t, hits.length === 0, hits.join(' | '))
}
ok('明确写了「免费」（至少 4 处：副标题/下载区 eyebrow/标题/下载卡/页脚/跑马灯）',
  (html.match(/免费/g) || []).length >= 4, '实际 ' + (html.match(/免费/g) || []).length + ' 处')
ok('品牌名 PenMusic 出现', html.indexOf('PenMusic') >= 0)
ok('标题是 PenMusic 官网', head.indexOf('<title>PenMusic · 词典笔上的离线音乐播放器</title>') >= 0)
ok('主题色 meta 未变（#fb7299）', head.indexOf('<meta name="theme-color" content="#fb7299">') >= 0)
ok('官网地址出现在页脚', body.indexOf('studio.furina1314.top') >= 0)
ok('og:url 指向官网', head.indexOf('<meta property="og:url" content="https://studio.furina1314.top">') >= 0)
ok('版本号 ' + VER + ' 至少出现 3 次（导航/跑马灯/下载卡）',
  (html.match(new RegExp(VER.replace(/\./g, '\\.'), 'g')) || []).length >= 3,
  '实际 ' + (html.match(new RegExp(VER.replace(/\./g, '\\.'), 'g')) || []).length + ' 次')
ok('下载卡的产物名与包文件对得上（ui/' + AMR + '）',
  fs.existsSync(path.join(ROOT, 'ui', AMR)), 'ui/' + AMR + ' 不存在（先跑 tools/build-ui.js --pack）')
ok('下载卡写明应用 ID', body.indexOf('8001749598192572') >= 0)

/* ---------- 六、结构完整性：标签配对、样式括号、脚本能不能解析 ---------- */
console.log('\n结构完整性')
// 只查「必须配对」的容器标签；br/img/meta/link/input 这类空元素不在其中
const PAIRED = ['html', 'head', 'body', 'style', 'script', 'div', 'section', 'article', 'header',
  'footer', 'nav', 'ol', 'li', 'p', 'span', 'b', 'em', 'label', 'form', 'a', 'h1', 'h2', 'h3']
let unbalanced = []
for (const tag of PAIRED) {
  const open = (html.match(new RegExp('<' + tag + '(?=[\\s>])', 'g')) || []).length
  const close = (html.match(new RegExp('</' + tag + '>', 'g')) || []).length
  if (open !== close) unbalanced.push(tag + ' 开 ' + open + ' / 闭 ' + close)
}
ok('成对标签数量一致', unbalanced.length === 0, unbalanced.join('；'))
const styleOpen = (style.match(/\{/g) || []).length
const styleClose = (style.match(/\}/g) || []).length
ok('样式花括号配对（' + styleOpen + ' 对）', styleOpen === styleClose &&
  (style.match(/\(/g) || []).length === (style.match(/\)/g) || []).length)
let scriptOk = true
let scriptErr = ''
try {
  // 只解析不执行：语法错误会让整页动效直接失效，这是最该守住的一条
  new Function(script.replace(/^<script>/, '').replace(/<\/script>$/, ''))
} catch (err) {
  scriptOk = false
  scriptErr = String(err && err.message)
}
ok('脚本语法可解析', scriptOk, scriptErr)
ok('页面只有一个 <script> 块', (html.match(/<script/g) || []).length === 1)

/* ---------- 汇总 ---------- */
console.log('')
if (fails.length) {
  console.log('[check-site] ' + fails.length + ' 项不通过（通过 ' + pass + '）：')
  for (const f of fails) console.log('    - ' + f)
  process.exit(1)
}
console.log('[check-site] 全部通过（' + pass + ' 项）')

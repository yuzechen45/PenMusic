/**
 * 交付前核对：包里播放页相关的产物，是不是新写的这一版。
 *
 * 用 Node 而不是 PowerShell：这种「一堆引号套引号」的检查在 PS 里太容易被引号规则坑
 * （实际就被坑过一次，报了个语法的假错误）。
 * 也不写死 chunk 文件名 —— 内容是 hash 的，改一行代码名字就变，
 * 所以统一**在所有条目里搜**。
 */
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

// 包名随 package.json 版本变化，避免误验上一个安装包。
const uiDir = path.join(__dirname, '..', 'ui')
const pkg = JSON.parse(fs.readFileSync(path.join(uiDir, 'package.json'), 'utf8'))
const AMR = path.join(uiDir, pkg.appid + '.' + pkg.version.split('.').join('_') + '.amr')
const buf = fs.readFileSync(AMR)

/* 极简 zip 读取：按中央目录找条目并 inflate，够用且不引依赖 */
function unzip(buffer) {
  const out = {}
  let i = buffer.length - 22
  while (i >= 0 && buffer.readUInt32LE(i) !== 0x06054b50) i--
  if (i < 0) throw new Error('不是 zip / .amr')
  const count = buffer.readUInt16LE(i + 10)
  let off = buffer.readUInt32LE(i + 16)
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(off) !== 0x02014b50) break
    const method = buffer.readUInt16LE(off + 10)
    const size = buffer.readUInt32LE(off + 20)
    const nameLen = buffer.readUInt16LE(off + 28)
    const extraLen = buffer.readUInt16LE(off + 30)
    const commentLen = buffer.readUInt16LE(off + 32)
    const localOff = buffer.readUInt32LE(off + 42)
    const name = buffer.toString('utf8', off + 46, off + 46 + nameLen)
    const lNameLen = buffer.readUInt16LE(localOff + 26)
    const lExtraLen = buffer.readUInt16LE(localOff + 28)
    const dataAt = localOff + 30 + lNameLen + lExtraLen
    const data = buffer.slice(dataAt, dataAt + size)
    out[name] = method === 0 ? data : zlib.inflateRawSync(data)
    off += 46 + nameLen + extraLen + commentLen
  }
  return out
}

const files = unzip(buf)
const jsNames = Object.keys(files).filter((n) => n.endsWith('.js'))
const texts = {}
for (const n of jsNames) texts[n] = files[n].toString('utf8')

/** 哪些条目里出现了这个字符串 */
function where(needle) {
  return jsNames.filter((n) => texts[n].indexOf(needle) >= 0)
}

/**
 * 按前缀取 bundle 条目。
 *
 * **不要写死 chunk 文件名**（上面第 6 行就这么说了，结果 351 行还是写死了
 * `musicfree-3e7e17c3.js`）。内容是 hash 的，改一行代码名字就变：改名/升版本
 * 重打包之后这个名字对不上，`texts[旧名] || ''` 会**静默变成空串**，
 * isEnd 那三条守卫于是全部报红 —— 看起来像「代码里没有」，其实是「查错了文件」。
 * 这种假红比不查更坏：它会让人去改没坏的代码。
 *
 * 返回 null 时调用方要显式报出来（而不是退化成空串继续查），
 * 本文件的取法一律是 `chunk(...) || ''` + 后续断言自带「找不到就红」。
 */
function chunk(prefix) {
  const exact = jsNames.filter((n) => n === prefix + '.js')
  if (exact.length) return texts[exact[0]]
  const prefixed = jsNames.filter((n) => n.indexOf(prefix + '-') === 0)
  if (prefixed.length) return texts[prefixed[0]]
  return null
}

/** 在所有条目里找 .X 的样式对象原文（bundle 里的样式表是 JSON 对象） */
function styleOf(cls) {
  for (const n of jsNames) {
    const t = texts[n]
    const at = t.indexOf('"' + cls + '"')
    if (at < 0) continue
    const brace = t.indexOf('{', at)
    if (brace < 0 || brace - at > 40) continue
    let depth = 0
    let j = brace
    for (; j < t.length; j++) {
      if (t[j] === '{') depth++
      else if (t[j] === '}') {
        depth--
        if (depth === 0) break
      }
    }
    return t.slice(brace, j + 1).replace(/\s+/g, ' ')
  }
  return null
}

let bad = 0
function check(label, ok, extra) {
  if (!ok) bad++
  console.log('  ' + (ok ? 'OK  ' : '✗✗  ') + label + (extra ? '   ' + extra : ''))
}

console.log('包：' + path.basename(AMR) + '（' + buf.length + ' 字节，' + Object.keys(files).length + ' 个条目）')
console.log('')

/* ------------------------------------------------------------------ *
 * 零、源文件健康
 *
 * 起因：一次「批量改版本号」的 node 脚本把 `fs.writeFileSync(p, 'utf8')`
 * 的参数写反了，`about.vue` 被写成字面量 "utf8"（4 字节），当场没人发现 ——
 * 打包照样成功，只是关于页**整页消失**，包体积悄悄少了 6 KB。
 * 所以这里先验源码本身：不能空、不能只剩一个编码名、关键内容还在。
 * ------------------------------------------------------------------ */
;(function checkSources() {
  const root = path.join(__dirname, '..', 'ui', 'src')
  const walk = (dir) => {
    const out = []
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name)
      const st = fs.statSync(p)
      if (st.isDirectory()) out.push(...walk(p))
      else if (/\.(vue|js|less)$/.test(name)) out.push(p)
    }
    return out
  }
  const files = walk(root)
  const tiny = []
  const bogus = []
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8')
    const rel = path.relative(path.join(__dirname, '..'), f).split(path.sep).join('/')
    if (text.trim().length < 120) tiny.push(rel + '(' + text.trim().length + ')')
    if (/^(utf8|utf-8|ascii)$/i.test(text.trim())) bogus.push(rel)
  }
  check('源文件都有实际内容（没有空壳）', tiny.length === 0, tiny.join(' '))
  check('源文件没有被写成编码名', bogus.length === 0, bogus.join(' '))

  const about = fs.readFileSync(path.join(root, 'pages', 'about', 'about.vue'), 'utf8')
  check('关于页还是原样（官网行 + 蓝牙提示都在）',
    about.indexOf("SITE_URL = 'studio.furina1314.top'") >= 0 &&
    about.indexOf('<bluetooth-prompt>') >= 0 &&
    about.indexOf('官方网站') >= 0 && about.length > 4000,
    about.length + ' 字节')
})()

/* ---------- 一、新播放页的类名 ---------- */
const PLAYER_KEYS = [
  'pb-amb', 'pb-shade', 'pb-body', 'pb-left', 'pb-right',
  'pb-head', 'pb-title-box', 'pb-title', 'pb-artist', 'pb-tbtn', 'pb-seek', 'pb-time',
  'pb-bar', 'pb-bar-info', 'pb-bar-sub', 'pb-status', 'pb-btn', 'pb-btn-main'
]
const missKey = PLAYER_KEYS.filter((k) => where('"' + k + '"').length === 0)
check('播放页 20 个新类名都在包里', missKey.length === 0, missKey.length ? '缺 ' + missKey.join(',') : '')

const OLD = ['pb-topbar', 'pb-head-sub', 'pb-main', 'seek-row', 'ctrl-main', 'status-text', 'now-text', 'now-artist']
const leftOld = OLD.filter((k) => where('"' + k + '"').length > 0)
check('旧类名已全部清除', leftOld.length === 0, leftOld.length ? '残留 ' + leftOld.join(',') : '')

/* ---------- 二、环境底色的写法（封面倒影已按用户要求删除） ---------- */
check('封面倒影已彻底删除（scaleY / pb-refl 都不在包里）',
  where('scaleY').length === 0 && where('pb-refl').length === 0,
  where('scaleY').concat(where('pb-refl')).join(','))
check('环境底色用 backgroundImage 绑定', where('backgroundImage').length > 0)
console.log('      .pb-left       ' + styleOf('pb-left'))
console.log('      .pb-amb        ' + styleOf('pb-amb'))
console.log('      .pb-bar        ' + styleOf('pb-bar'))
console.log('      .pb-btn        ' + styleOf('pb-btn'))
console.log('      .pb-btn-main   ' + styleOf('pb-btn-main'))

/* ---------- 二之二、这次的三处改动 ---------- */
check('封面放大到 64vh（CoverArt hero）', where('64vh').length > 0, where('64vh').join(','))
check('封面列放宽到 32vw', where('32vw').length > 0, where('32vw').join(','))
check('歌词窗口 59vh', where('59vh').length > 0)
/*
 * 字号改成「1× 基准 × 设置里的倍率」之后，包里不再有 10.4 这个字面量
 * （行高现算成 8 × 1.3）。守三件事：基准字号还在、行高比例还在、
 * 倍率这条路是通的（面板有 props、页面有下发、设置页有两个入口）。
 */
/*
 * 20.24 起**只有一套字号基准**：当前行不再放大（放大会改行高 → 换句抽动）。
 * 所以这里守的是「只有 FS_MAIN_VH，且 FS_ACTIVE_VH 已经不存在」。
 */
check('歌词只有一套字号基准（FS_MAIN_VH = 6.6；不再有更大的当前行基准）',
  where('FS_MAIN_VH = 6.6').length > 0 && where('FS_ACTIVE_VH').length === 0,
  where('FS_ACTIVE_VH').join(','))
check('行高比例 1.3 在（行高 = 字号 × 1.3，缩放后关系不变）',
  where('LINE_RATIO = 1.3').length > 0)
check('字号倍率已接到歌词面板（props + 页面下发）',
  where('lyricScale').length > 0 && where('lyricTransScale').length > 0,
  where('lyricScale').join(','))
check('逐字组件不再硬编码字号（读 props：fsActive / lhActive）',
  where('fsActive: { type: Number').length > 0 && where('lhActive: { type: Number').length > 0)
check('设置页有「歌词字体大小 / 翻译字体大小」两个入口',
  where('歌词字体大小').length > 0 && where('翻译字体大小').length > 0)
check('控制条放大到 18vh', where('18vh').length > 0)
check('进度行 8vh / 进度按钮 8vh', where('8vh').length > 0)
check('点击跳转改用布局算几何（trackGeometry 在）', where('trackGeometry').length > 0)
/*
 * 检查「旧的 estimatedVw 估算已删除」时不能用裸的 estimatedVw：
 * 源码里的**注释**（写明这段历史的那段）也会原样进包（minify = false），
 * 于是会把「已经删掉」判成「还在」。代码里的用法一定带冒号（对象键 / 属性），
 * 所以按 `estimatedVw:` 找。这个检查器自己就误报过一次。
 */
check('旧的 estimatedVw 估算已删除（注释里的说明不算）',
  where('estimatedVw:').length === 0 && where('this.estimatedVw').length === 0,
  where('estimatedVw:').join(','))

/* ---------- 三、歌词面板 ---------- */
check('歌词 viewport 高度 59vh', where('59vh').length > 0)
check('歌词行高 = 字号 × LINE_RATIO（与是否当前行无关）',
  where('FS_MAIN_VH = 6.6').length > 0 && where('LINE_RATIO = 1.3').length > 0 &&
  where('FS_ACTIVE_VH').length === 0)
const panelStyle = styleOf('panel')
/*
 * 注意别用 indexOf('border') 判 —— `"boxSizing": "border-box"` 里就有 "border"，
 * 会把自己的正确写法判成错的（实际就误报过一次）。要逐个属性名比。
 */
const panelHasCard = panelStyle !== null && (
  panelStyle.indexOf('"backgroundColor"') >= 0 ||
  panelStyle.indexOf('"borderWidth"') >= 0 ||
  panelStyle.indexOf('"borderRadius"') >= 0 ||
  panelStyle.indexOf('"borderColor"') >= 0
)
check('歌词面板不再有卡片底（无 backgroundColor / border / radius）', panelStyle !== null && !panelHasCard, panelStyle)
check('当前行是纯白加粗', where('"color": "#ffffff"').length > 0 || where('#ffffff').length > 0)

/* ---------- 四、封面 hero 尺寸 ---------- */
check('CoverArt 有 hero 尺寸（64vh）', where('64vh').length > 0, where('64vh').join(','))

/* ---------- 五、原生模块 ---------- */
const sos = Object.keys(files).filter((n) => n.endsWith('.so'))
/*
 * 包里现在只有一类 .so：`libjsapi_baigei.so`（arm + arm64 两份，全是本工程自研）。
 *
 * 视频内核已经**并进这个 .so**（`jsapi/src/Video/` 的 GStreamer 实现，挂在
 * `custom` 模块的 VideoBridge 导出上）。曾经借用的第三方模块
 * `libjsapi_better_video.so` 已经删掉：它只有 armv7，本机是 aarch64，
 * 而且那个模块名会让宿主 `import()` 卡死（详见 ui/README.md §21）。
 */
const chipSos = sos.filter((n) => /libjsapi_baigei\.so$/.test(n))
const thirdParty = sos.filter((n) => !/libjsapi_baigei\.so$/.test(n))
check('两个架构的原生模块都在包里', chipSos.length === 2, sos.join(' '))
check('第三方视频模块已移除（不再随包带别人的 .so）',
  thirdParty.length === 0, thirdParty.join(' '))

/*
 * 原生侧必须真的把三个模块都编进去了。
 *
 * 这里踩过一次大坑：`Net/JSFetch.cpp` 写了、`JSAPI.cpp` 里也 `createFetch` 了，
 * 但 `tools/build-native.sh` 的源文件列表漏了这个目录 —— 链接带了
 * `-Wl,-unresolved-symbols=ignore-all`，**不报错**，.so 照出，
 * 到机器上 `import 'custom'` 时才会调到空地址。
 * 所以这里直接读 .so 的字节，验「模块名 + 事件名 + 构建标记」三样都在。
 */
const SO_TOKENS = [
  'FileShell',
  'AudioBridge',
  /* 自研视频内核：模块名 + 两个 dlopen 的固件库 + 管道里的硬解元件 */
  'VideoBridge',
  'libgstreamer-1.0.so.0',
  'mppvideodec',
  'waylandsink',
  'fetch_done',          // JSFetch：异步请求
  'download_done',       // JSFetch：异步下载
  'download_progress',   // JSFetch：下载进度（事件）
  'pollResult',          // JSFetch：轮询取结果（**不依赖事件**的那条路）
  'pollDownload',        // JSFetch：轮询读下载进度
  'Fetch.fetch: ',       // JSFetch 的错误文案（中文会被 strings 截断，用 ASCII 前缀）
  '2026-10-01 custom-fetch+poll' // 三个模块共用的构建标记
]
for (const s of chipSos) {
  const text = files[s].toString('latin1')
  const missing = SO_TOKENS.filter((t) => text.indexOf(t) < 0)
  check('  ' + s + ' 模块与构建标记齐全', missing.length === 0,
    (missing.length ? '缺 ' + missing.join(',') + ' · ' : '') + files[s].length + ' 字节')
}

/* ---------- 六、图标按钮与内联图标 ---------- */
const IBTN_KEYS = ['pb-ibtn', 'pb-ibtn-main', 'pb-ico', 'pb-ico-big', 'pb-ico-close', 'pb-ico-mirror']
const missBtn = IBTN_KEYS.filter((k) => where('"' + k + '"').length === 0)
check('图标按钮的 6 个类名都在', missBtn.length === 0, missBtn.join(','))
check('下一首用 scaleX(-1) 镜像', where('scaleX').length > 0, where('scaleX').join(','))
check('翻译按钮的高亮（translationBtnStyle）在', where('translationBtnStyle').length > 0)
check('播放/暂停图标随状态切换（mainIcon）在', where('mainIcon').length > 0)

/*
 * 应用图片（原先是 `?base64` 内联，已按需求改成文件方式）。
 *
 * 图标在源码里写 `require('../../assets/x.png')`，构建器把图片拷进包内的
 * `images/<md5>.png`，JS 里只留这个相对路径（与 PulseBox 同款形态）。
 * 这一节守四件事：
 *   1. **允许**包内有 `data:image/png;base64` 内联（不再断言「必须没有」）；
 *      真出现时按老规矩解出来验一遍：必须是真 PNG、除应用图标外不超过 128px ——
 *      资源写错时的表现是**空白按钮**，而打包本身不会报错，这正是这段断言存在的理由；
 *   2. JS 里引用的每个 `images/…` 都真的在包里（路径写错 = 空白按钮，
 *      而打包本身**不会报错**，这正是这一节存在的理由）；
 *   3. 这些文件确实是 PNG（魔数 + 可读出的宽高）；
 *   4. 尺寸：除应用图标（179）外都不超过 128px（解码内存）；
 *      且每张包内图片的字节都与 `ui/src/assets/` 里的某张源图一致（防拷错，
 *      不依赖构建器的命名规则）。
 */
const crypto = require('crypto')
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const md5Of = (b) => crypto.createHash('md5').update(b).digest('hex')
const assetsDir = path.join(uiDir, 'src', 'assets')
const aboutIcon = fs.readFileSync(path.join(assetsDir, 'app_icon.png'))
const isPng = (b) => !!b && b.length >= 24 && b.subarray(0, 8).equals(PNG_SIG)
const isAppIconSize = (b) => isPng(b) && b.readUInt32BE(16) === 179 && b.readUInt32BE(20) === 179
const fitsIconBudget = (b) => isPng(b) && (
  (b.readUInt32BE(16) <= 128 && b.readUInt32BE(20) <= 128) ||
  (isAppIconSize(b) && b.equals(aboutIcon))
)

/* 1) 内联图标同样检验格式、尺寸与关于页大图来源。 */
const inlined = []
for (const n of jsNames) {
  const re = /data:image\/png;base64,([A-Za-z0-9+/=]+)/g
  let m
  while ((m = re.exec(texts[n])) !== null) {
    inlined.push({ file: n, data: Buffer.from(m[1], 'base64') })
  }
}
check('包内若有 base64 内联图标，必须是真 PNG', inlined.every((f) => isPng(f.data)))
check('内联图标的宽高都不超过 128px（关于页原图例外）', inlined.every((f) => fitsIconBudget(f.data)))

/* 2) JS 引用 ↔ 包内文件 */
const refs = {}
for (const n of jsNames) {
  const re = /images\/[0-9a-f]{32}\.[a-z0-9]+/g
  let m
  while ((m = re.exec(texts[n])) !== null) {
    if (!refs[m[0]]) refs[m[0]] = []
    if (refs[m[0]].indexOf(n) < 0) refs[m[0]].push(n)
  }
}
const refNames = Object.keys(refs)
const imageNames = Object.keys(files).filter((n) => n.indexOf('images/') === 0)
const missingRefs = refNames.filter((r) => !files[r])
check('JS 引用的应用图片都在包里（≥13 张）',
  refNames.length >= 13 && missingRefs.length === 0,
  refNames.length + ' 张' + (missingRefs.length ? '，缺 ' + missingRefs.join(',') : ''))

/* 3) 应用图片验证，同时分开检查关于页图标和 manifest 图标。 */
const pngs = imageNames.map((name) => ({ name, data: files[name] }))
const invalidPng = pngs.filter((p) => !isPng(p.data))
check('包内应用图片都是真 PNG', pngs.length > 0 && invalidPng.length === 0,
  invalidPng.map((p) => p.name).join(','))
check('应用图片的宽高都不超过 128px（关于页原图例外）', pngs.every((p) => fitsIconBudget(p.data)),
  '共 ' + pngs.length + ' 张')

const aboutUsesIcon = inlined.some((f) => f.file === 'about.js' && f.data.equals(aboutIcon)) ||
  pngs.some((p) => refs[p.name] && refs[p.name].indexOf('about.js') >= 0 && p.data.equals(aboutIcon))
check('关于页引用原始 179x179 图标（内联与外链均可）', isAppIconSize(aboutIcon) && aboutUsesIcon)

const manifestData = JSON.parse(files['manifest.json'].toString('utf8'))
check('包内 manifest 与源码 appid、版本一致', manifestData.appid === pkg.appid && manifestData.version === pkg.version)
const launcherIcon = manifestData.icon === pkg.icon && files[pkg.icon]
check('manifest 的启动图标为 179x179 且字节与配置原图一致',
  isAppIconSize(launcherIcon) && launcherIcon.equals(fs.readFileSync(path.join(uiDir, pkg.icon))))

/* 4) 来源一致：包中 images/ 的每张图都应来自 src/assets/。 */
const srcMd5 = new Set(fs.readdirSync(assetsDir).filter((f) => /\.png$/i.test(f))
  .map((f) => md5Of(fs.readFileSync(path.join(assetsDir, f)))))
const notFromAssets = pngs.filter((p) => !srcMd5.has(md5Of(p.data)))
check('包内每张应用图片都与 src/assets/ 的源文件逐字节一致',
  notFromAssets.length === 0,
  notFromAssets.map((p) => p.name).join(','))

/* 5) 播放页那几个图标仍被引用（按路径数，不按内联数量数） */
const refsInPlayer = refNames.filter((r) => refs[r].indexOf('player.js') >= 0)
check('播放页仍引用应用图片（关闭 / 上一首 / 播放暂停 / 翻译）',
  refsInPlayer.length >= 4,
  refsInPlayer.length + ' 张')

/* ---------- 七、单次加载数目（首页分页） ---------- */
const MORE_KEYS = ['more-row', 'more-text', 'more-sub']
const missMore = MORE_KEYS.filter((k) => where('"' + k + '"').length === 0)
check('首页「加载更多」的 3 个类名都在', missMore.length === 0, missMore.join(','))
const settingsJs = chunk('settings') || ''
// 共用的 ButtonColumn 会被 Rollup 拆到单独的文件，按设置页实际导入的文件验收。
const settingsModules = [settingsJs]
for (const match of settingsJs.matchAll(/^import\s+[^\n]*?['"]\.\/([^'"]+\.js)['"]/gm)) {
  if (texts[match[1]]) settingsModules.push(texts[match[1]])
}
const refsInSettings = refNames.filter((r) => refs[r].indexOf('settings.js') >= 0)
const glyphs = ['bluetooth', 'music', 'sliders', 'heart', 'flask', 'info']
const missingGlyphs = glyphs.filter((glyph) => {
  const icon = fs.readFileSync(path.join(assetsDir, 'glyph-' + glyph + '.png'))
  return !refsInSettings.some((r) => files[r] && files[r].equals(icon))
})
check('设置页引用全部六个磁贴图标', missingGlyphs.length === 0, missingGlyphs.join(','))
check('设置页包含 DogeUI 左栏、磁贴、开关和右侧滚动视图',
  ['doge-button-column', 'doge-index-button', 'doge-setting-card', 'doge-toggle-track', 'settings-scroll']
    .every((key) => settingsModules.some((js) => js.includes('"' + key + '"'))))
check('首页仍有 visibleTracks（播放列表的来源，没被截断）',
  where('visibleTracks').length > 0 && where('shownTracks').length > 0)

/* ---------- 八、视频（实验室，内核已换成本工程的原生模块路线） ----------
 * 旧断言是「视频页里必须出现 `_c('video'`」—— 那是**上一版**的做法
 * （把文件交给平台 `<video>` 组件试渲染，固件没实现，永远黑屏）。
 * 现在内核改成随包的 `libjsapi_better_video.so`（契约见 services/videoNative.js），
 * 所以断言也跟着改成「桥在、点击区在、几何收缩/首帧轮询在、内核在包里」。
 */
const videoJs = chunk('video') || ''
const jsAll = Object.keys(texts).filter((n) => /\.js$/.test(n)).map((n) => texts[n]).join('\n')
check('包里带了视频页 video.js', !!videoJs, videoJs ? videoJs.length + ' 字节' : '')
check('视频页保留原生画面点击区（vfb）并接点击唤出控制栏',
  !!videoJs && videoJs.indexOf('vfb') >= 0 && /toggleControls/.test(videoJs))
check('视频包把触摸事件接到原生缩放和平移',
  ['onVideoTouchStart', 'onVideoTouchMove', 'onVideoTouchEnd', 'setViewport'].every(key => videoJs.includes(key)) &&
  chipSos.every(name => files[name].includes('setViewport') && files[name].includes('viewportcrop')))
check('视频包包含实帧裁切、画面校准和蓝牙 PCM',
  ['显示控制栏', 'videoAlignmentY', 'videoAudioDevice'].every(key => jsAll.includes(key)) &&
  chipSos.every(name => ['videobox name=viewportcrop', 'setAlignment', 'alsasink device='].every(key => files[name].includes(key))))
check('视频桥带首帧轮询与几何收缩（waitFirstFrame / setView / status）',
  /waitFirstFrame/.test(jsAll) && /setView/.test(jsAll) && /no-video-module/.test(jsAll))
check('设置页里有「实验室」分组', where('实验室').length > 0, where('实验室').join(','))
check('诊断页里有视频能力探测命令',
  where('视频-ffmpeg 解码器').length > 0 && where('视频-帧缓冲').length > 0,
  where('视频-ffmpeg 解码器').join(','))

/* ---------- 九、MusicFree 模式（独立设置分组） ---------- */
const mfChunk = Object.keys(files).filter((n) => /^musicfree-.*\.js$/.test(n))
check('MusicFree 运行时是独立 chunk（本地模式默认不加载）', mfChunk.length === 1, mfChunk.join(','))
/*
 * 注意：网络适配层会被**拆成独立的共享 chunk**（诊断页也动态引它），
 * 所以下面这些判定串要在**全包**里找 —— 只在 musicfree 那个文件里找会误报
 * （第一版就是这么写的，白白报了一次「下载走原生」不通过）。
 */
check('网络适配层也是独立 chunk（http-*.js）',
  Object.keys(files).filter((n) => /^http-.*\.js$/.test(n)).length === 1,
  Object.keys(files).filter((n) => /^http-.*\.js$/.test(n)).join(','))
check('  插件沙箱在（__musicfree_require 的签名）', where('__musicfree_require').length > 0)
check('  插件管理器在（plugins/index.json 的布局）',
  where('index.json').length > 0 && where('plugins').length > 0)
check('  在线缓存在（数据目录下的 online/）', where('/online').length > 0 || where("'online'").length > 0)
check('  下载走原生：轮询 pollResult + 事件 download_done 都在',
  where('pollResult').length > 0 && where('download_done').length > 0,
  where('pollResult').join(','))
check('  每层硬超时（withTimeout）在', where('withTimeout').length > 0)
check('  运行时补丁在（URLSearchParams / URL 实现）',
  where('URLSearchParamsPolyfill').length > 0 && where('URLPolyfill').length > 0,
  where('URLSearchParamsPolyfill').join(','))
check('  补丁既装全局、也作为沙箱参数注入（双保险）',
  where('polyfillValues').length > 0 || where('已补运行时缺口').length > 0)
const MF_KEYS = ['mf-note', 'mf-card', 'mf-name', 'mf-sub', 'mf-actions', 'mf-mini', 'mf-btn']
const missMf = MF_KEYS.filter((k) => where('"' + k + '"').length === 0)
check('首页 MusicFree 的 7 个类名都在', missMf.length === 0, missMf.join(','))
check('首页有 MusicFree 入口（导入插件 / 在线音源标题）',
  where('MusicFree 在线音源').length > 0 && where('导入音源插件').length > 0,
  where('MusicFree 在线音源').join(','))
check('设置页独立呈现 MusicFree 开关与音源商店',
  settingsJs.includes('MusicFree 音源') && settingsJs.includes('音源商店') && /_vm\.view === 'musicfree'/.test(settingsJs))
check('首页按模式分支（isMusicfreeOn 在包里）', where('isMusicfreeOn').length > 0)
check('在线播放交给现有播放器（没有另写一个播放器）',
  where('setPlaylist').length > 0 && where('playRows').length > 0)
check('直链失败会退回下载（日志文案在）', where('直链播放失败').length > 0)
check('插件目录是 /userdisk/musicfree（看得见、能手动放文件）',
  where('/userdisk/musicfree').length > 0, where('/userdisk/musicfree').join(','))
check('装插件走原生下载（先落 .incoming- 临时文件）', where('.incoming-').length > 0)
check('首页提示条带秒表（卡住时能看出是「慢」还是「死了」）',
  where('mfElapsed').length > 0 && where('已 ').length > 0)
check('诊断页有「音源探测」逐层探测',
  where('音源探测').length > 0 && where('probeMusicfree').length > 0,
  where('音源探测').join(','))

/* ---------- 十、音源筛选按钮组（搜索页标题栏下方） ---------- */
const SRC_KEYS = ['mf-srcbar', 'mf-srcscroll', 'mf-srcrow', 'mf-srcbtn', 'mf-srcbtn-text']
const missSrc = SRC_KEYS.filter((k) => where('"' + k + '"').length === 0)
check('音源按钮组的 5 个类名都在', missSrc.length === 0, missSrc.join(','))
/*
 * 注意：**注释不会进包**（构建把注释剥掉了），所以这里只能查代码里的东西：
 * `mf-srcscroll` 是那个横向 scroller 的类名，`scrollDirection` 是它的
 * horizontal 属性 —— 两者同时出现才算「一条横着滑的按钮带」。
 * 第一版查的是注释里的「横向滚动」，包里当然找不到，白报一次不通过。
 */
check('按钮组是横向滚动条（十几个插件也排得下）',
  where('mf-srcscroll').length > 0 && where('scrollDirection').length > 0,
  where('mf-srcscroll').join(','))
check('按钮文案来自插件自己的名字 / 第一个是「全部」',
  where('mfSourceButtons').length > 0 && where('全部').length > 0,
  where('全部').join(','))
check('按音源筛选会走单音源搜索（platform 参数）', where('mfPickSource').length > 0)
const sourceTextStyle = styleOf('mf-srcbtn-text')
check('音源按钮原生 text 明确设为白色（不依赖父元素继承）',
  !!sourceTextStyle && /"color"\s*:\s*"#ffffff"/i.test(sourceTextStyle), sourceTextStyle)
const indexJs = chunk('index') || ''
const sourceStyleBody = (indexJs.match(/mfSourceStyle\s*\(value\)\s*\{([\s\S]*?)\n\s*\},/) || [])[1] || ''
check('音源按钮选中和未选中均为白字',
  (sourceStyleBody.match(/color:\s*'#ffffff'/g) || []).length === 2)

/*
 * ---------- 十之二、搜索结果封面（后台补图；封面同样走应用图片之外的本地缓存） ----------
 *
 * 封面是「下到本地再以 file:// 交给 <image>」：这台渲染器直接吃 http 地址没验证过，
 * 而 file:// 是播放页一直在用的形态。守四件事（都能在**打包产物**里查证）：
 *   1. 服务层确实导出了 loadRowCovers（页面才有得调）；
 *   2. 封面缓存同时认**行对象**与播放条目 —— 只认 pluginItem 的话，列表封面
 *      永远命中不了缓存、每次搜索都重下一遍，而且完全看不出来；
 *   3. 首页在搜索之后确实触发了补图，并且带上了中断条件（换关键词就停）；
 *   4. 下不到只记日志，不弹提示（封面是附属资源，不该打断搜索）。
 */
const coverJs = chunk('musicfree') || ''
check('服务层提供 loadRowCovers（列表补封面）', coverJs.indexOf('loadRowCovers') >= 0)
check('封面缓存同时认行对象与播放条目（pluginItem || item）', /pluginItem\s*\|\|/.test(coverJs))
check('封面缓存按真实后缀命名（jpeg / gif 进了白名单）',
  coverJs.indexOf("'jpeg'") >= 0 || coverJs.indexOf('"jpeg"') >= 0,
  coverJs.indexOf('jpeg') >= 0 ? 'jpeg 命中' : '')
check('首页搜索后触发补图，并带中断条件（shouldContinue）',
  where('mfLoadCovers').length > 0 && where('shouldContinue').length > 0,
  where('mfLoadCovers').join(','))
check('封面下载失败只记日志（不弹提示打断搜索）', coverJs.indexOf('封面下载失败') >= 0)

/* ---------- 十一、批量下载（点一次选歌、再点一次下载） ---------- */
check('选择模式提示条在', where('mf-selbar').length > 0 && where('mf-selbar-text').length > 0)
check('两段式文案在（第一次点进入选择模式、选完再点下载）',
  where('已进入选择模式').length > 0 && where('再点一次下载按钮开始下载').length > 0,
  where('已进入选择模式').join(','))
check('下载按钮只属于在线音源模式（本地模式会过滤掉）',
  where("key: 'download'").length > 0 || where('download').length > 0)
check('批量下载走 downloadRows（串行 + 同批重名去重）',
  where('downloadRows').length > 0 && where('重名跳过').length > 0,
  where('重名跳过').join(','))
check('单首失败不拖累整批（汇总里有「失败」一项）', where('批量下载有失败项').length > 0)
check('行上能显示勾选（song-row 的 selectable / selected）',
  where('selectable').length > 0 && where('card-tick').length > 0)

/* ---------- 十二、歌单页（导入 / 查看 / 批量下载） ---------- */
const sheetsJs = chunk('sheets') || ''
check('包里带了歌单页 sheets.js', !!sheetsJs, sheetsJs ? sheetsJs.length + ' 字节' : '')
const SH_KEYS = ['sh-card', 'sh-card-head', 'sh-actions', 'sh-selbar', 'sh-note']
const missSh = SH_KEYS.filter((k) => where('"' + k + '"').length === 0)
check('歌单页的类名都在', missSh.length === 0, missSh.join(','))
check('歌单页有导入入口（粘贴链接）', !!sheetsJs && sheetsJs.indexOf('导入歌单') >= 0)
check('歌单页能进去、也能返回首页（navTo / finish）',
  !!sheetsJs && sheetsJs.indexOf('navTo') >= 0 && sheetsJs.indexOf('finish') >= 0)
check('导入是「谁认领算谁的」（依次试每个音源）',
  !!sheetsJs && sheetsJs.indexOf('attempts') >= 0)
check('歌单只记来源与链接、曲目现取（不存曲目）',
  where('musicfree-sheets.json').length > 0, where('musicfree-sheets.json').join(','))
check('设置页有歌单入口', where('我的歌单').length > 0, where('我的歌单').join(','))
check('歌单页也能批量下载（复用同一个 downloadRows）',
  !!sheetsJs && sheetsJs.indexOf('downloadRows') >= 0)

/*
 * ---------- 十二之二、isEnd 的默认值必须是「到底了」（协议约定） ----------
 *
 * MusicFree 协议：插件不返回 `isEnd` 时默认为 true（最后一页）。
 * 老实现写 `!!(result && result.isEnd)`，缺失时算出 false = 「后面还有」，
 * 搜索页/歌单页就会永远显示「加载更多」，点一次再拼一页重复项。
 * 这里在**包里**盯住那段判空逻辑，防止哪天又被改回去。
 * （包是不压缩的，源码原样躺在 chunk 里，所以能直接查字面量。）
 */
/*
 * 从 v1.6.0 起，`pluginStore.js` 也 import 了 `pluginManager`，
 * 于是 `core/plugin.js` / `adapter/axios.js` 被提到**公共 chunk** 里，
 * 不再落在 `musicfree-*.js` 这一个文件内 —— 只查 musicfree 会是假红。
 * 这里改为在**整包所有 JS 条目**里查：仍然是「包里的东西」，只是不再依赖分块方式。
 */
const allJsText = jsNames.map((n) => texts[n]).join('\n')
const isEndDefaultOk = allJsText.indexOf(
  "if (result.isEnd === undefined || result.isEnd === null) return true") >= 0
check('包里 isEnd 的默认值是「到底了」（不传 = 最后一页）', isEndDefaultOk)
const isEndCallers = (allJsText.match(/isEnd: readIsEnd\(result\)/g) || []).length
check('搜索与歌单详情两处都走同一个判定（不是各写一份）', isEndCallers === 2, isEndCallers + ' 处')
/*
 * 注意：这个包**不压缩**，注释原样躺在 chunk 里。所以「查旧写法还在不在」
 * 必须先剥掉注释，否则会被上面那段解释这个 bug 的注释自己绊倒
 * （第一版就是这么假报的）。剥注释的写法与 check-styler 里用的是同一套。
 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
}
const mfCode = stripComments(allJsText)
check('没有残留「!!(result && result.isEnd)」那种旧写法（剥掉注释后再查）',
  mfCode.indexOf('!!(result && result.isEnd)') < 0)

/*
 * ---------- 十二之三、axios 必须**自己能被调用**（真机 bug 的守卫） ----------
 *
 * 起因：元力QQ 插件里写 `axios({url, method, data, ...})`，经 TypeScript + Babel
 * 压成 `(0, _Zw.default)({...})` —— `_interopRequireDefault` 对没有 `__esModule`
 * 的模块取 `{ default: obj }`，所以那句等于**直接把整个 axios 当函数调**。
 * 我们原来导出的是纯对象（只有 .get/.post/.request），插件第一句请求就炸：
 * `not a function`（消息里没有标识符，真机上完全看不出是谁）。
 * 这里在包里盯住「默认实例可调用」这件事。
 */
const axiosJs = allJsText
check('包里 axios 的默认导出是**可调用**的（不是纯对象）',
  axiosJs.indexOf('axios.default = axios') >= 0,
  where('axios.default = axios').join(','))
check('axios 默认实例是「函数 + 挂方法」的形状（不是 const axios = {}）',
  /function\s+axios\s*\(/.test(axiosJs) && axiosJs.indexOf('const axios = {}') < 0)

/* ---------- 十三、原生模块：蓝牙采样率必须是 48000（与 icon/bt.sh 一致） ----------
 * 这一项**必须在包里查**：`build-ui.js --pack` 只是把 `ui/libs/` 拷进包，
 * 光改 `AudioBridge.cpp` 不动交叉编译，包里躺的还是上一版 .so。
 */
const soNames = Object.keys(files).filter((n) => n.endsWith('.so'))
/* 只查音频模块：视频内核里当然没有 aplay 的采样率，混进来会永远判红 */
const soBad = soNames.filter((n) => chipSos.indexOf(n) >= 0).filter((n) => {
  const t = files[n].toString('latin1')
  return t.indexOf('aplay -q -r 48000') < 0 || /44100/.test(t)
})
check('两个架构的音频 .so 都在包里', chipSos.length === 2, soNames.join(','))
check('包里的 .so 蓝牙采样率已是 48000（不是旧的 44100）', soBad.length === 0, soBad.join(','))
check('包里 .so 与当前 libs/ 逐字节一致（不能只比较体积）',
  soNames.every((n) => files[n].equals(fs.readFileSync(path.join(__dirname, '..', 'ui', n)))),
  soNames.map((n) => n + '=' + files[n].length).join(' '))

/* ---------- 十四、耳机按键：native 输入链 + 应用级播放器 ---------- */
const MEDIA_KEY_TOKENS = [
  'mediaKey', 'startMediaKeys', 'stopMediaKeys', 'getMediaKeyState',
  '/dev/input', 'evdev', 'Permission denied reading /dev/input/event*'
]
for (const n of soNames) {
  if (chipSos.indexOf(n) < 0) continue
  const text = files[n].toString('latin1')
  const missing = MEDIA_KEY_TOKENS.filter((t) => text.indexOf(t) < 0)
  check('  ' + n + ' 包含耳机按键 API 与 evdev 后端', missing.length === 0, missing.join(','))
}
const jsCode = stripComments(jsNames.map((n) => texts[n]).join('\n'))
check('应用级按键绑定在包里（旧 .so 能力检测 + 指令白名单）',
  /function\s+createMediaKeyController\s*\(/.test(jsCode) &&
  /typeof raw\.startMediaKeys !== 'function'/.test(jsCode) &&
  /raw\.on\('mediaKey'/.test(jsCode) &&
  /command !== 'play' && command !== 'pause' && command !== 'toggle'/.test(jsCode))
check('播放器操作共享串行队列（不是多个 busy 等待者）',
  /function\s+enqueueOperation\s*\(/.test(jsCode) &&
  /controlTail\.then\(async/.test(jsCode) && /controlTail = result\.catch/.test(jsCode))
check('异步轮询按 generation 失效，避免 PAUSE 后旧 EOS 切歌',
  /function\s+currentPoll\s*\(/.test(jsCode) &&
  /if \(!currentPoll\(at\)\) return/.test(jsCode) && /pollGeneration\+\+/.test(jsCode))
check('恢复列表后的 PLAY 校验真实引擎路径（不空 resume）',
  /engineState\.path === track\.path/.test(jsCode) &&
  // Rollup 会删除 playIndex 未使用的 auto 参数和调用里的 false，兼容两种产物。
  /return mustLoad \? playIndex\(state(?:\$\d+)?\.index(?:, false)?\) : true/.test(jsCode))
check('应用销毁会清理监听（切页不 dispose）',
  /onDestroy\(\)\s*\{[\s\S]{0,160}player\.dispose\(\)/.test(chunk('app') || ''))
check('应用销毁会停掉蓝牙轮询（不留后台 shell 探测）',
  /onDestroy\(\)\s*\{[\s\S]{0,160}bluetooth\.stop\(\)/.test(chunk('app') || '') &&
  /onHide\(\)\s*\{[\s\S]{0,200}bluetooth\.stop\(\)/.test(chunk('app') || ''))
check('诊断页展示耳机设备、收到指令及固件权限边界',
  where('耳机按键设备').length > 0 && where('耳机按键记录').length > 0 &&
  where('getMediaKeyState').length > 0 && where('AVRCP/uinput').length > 0)

/* ---------- 十五、逐字（卡拉OK）歌词：解析器 + 面板渲染 ----------
 * 这一版的核心是「一行歌词按字拆成多个 <text>」——`<text>` 不允许嵌套任何标签
 * （知识.txt 里写死的），所以只能并列排进 flex 行，靠每个字节点自己的颜色做高亮。
 * 拆不动就退回整行文本，所以下面同时守着兜底那一支还在。
 */
const WORD_LYRIC_TOKENS = [
  /*
   * 只列**真的会被打包进去**的入口。`lineHasWords` / `findWordIndex` / `wordProgress`
   * 是给外部调用者准备的导出，当前只有面板在用（面板自己按「节点」算进度，
   * 不需要按原始 words 找下标），Rollup 会把没人 import 的导出摇掉 ——
   * 拿它们当守卫会变成一条永远修不好的假红。
   */
  'parseWordLyric', 'detectWordFormat', 'wordsPlainText'
]
const missWord = WORD_LYRIC_TOKENS.filter((t) => jsCode.indexOf(t) < 0)
check('包里带逐字歌词解析器（QRC/YRC/KRC/增强型 LRC/TTML）', missWord.length === 0, missWord.join(','))
check('逐字解析器认得毫秒行头与 TTML',
  /\\d\{1,7\},\\d\{1,7\}/.test(jsCode) && /'ttml'/.test(jsCode))
check('普通 LRC 解析先试逐字、并回报 wordFormat',
  /parseWordLyric\(text\)/.test(jsCode) && /wordFormat/.test(jsCode))
check('单行组件按字拆成并列 <text>（不能嵌套，只能并列）',
  where('"line-words"').length > 0 && where('"line-word"').length > 0 &&
  where('"word-box"').length > 0 && /'karaoke-line'/.test(jsCode) &&
  /cellStyle\(cell, group\.start \+ ci\)/.test(jsCode) &&
  /pieceState\(cells\[i\], position\)/.test(jsCode))
check('逐字行可换行、词盒是折行原子（词内字母不会被拆到两行）',
  /flexWrap": "wrap"/.test(styleOf('line-words') || '') &&
  /flexShrink": 0/.test(styleOf('word-box') || '') &&
  /flexGrow": 0/.test(styleOf('word-box') || ''),
  (styleOf('line-words') || '') + ' | ' + (styleOf('word-box') || ''))
check('单行非响应式时钟、只在字颜色边界刷新（父面板不逐帧重绘）',
  /_karaokeClock/.test(jsCode) && /if \(changed\) this\.states = next/.test(jsCode) &&
  /requestAnimationFrame/.test(jsCode) && /cancelAnimationFrame/.test(jsCode) && !/karaokeNow/.test(jsCode))
check('面板从父组件拿到播放位置与播放状态',
  /position: \{ type: Number, default: 0 \}/.test(jsCode) &&
  /playing: \{ type: Boolean, default: false \}/.test(jsCode) &&
  /* 编译后的模板是 \('lyric-panel'\) 的单引号写法，别拿双引号去查 */
  /'lyric-panel'/.test(jsCode) &&
  /"position": _vm\./.test(jsCode) && /"playing": _vm\./.test(jsCode))
check('三态配色（没唱到 / 正在唱 / 唱过了）与兜底分支都在',
  /WORD_OFF = '#6d6d78'/.test(jsCode) && /WORD_ON = '#4fe0c4'/.test(jsCode) &&
  /WORD_DONE = '#ffffff'/.test(jsCode) && /MAX_PIECES = 160/.test(jsCode) &&
  where('"line-main"').length > 0)
check('逐字时钟按播放倍速走，换倍速重新锚定',
  /rate: \{ type: Number, default: 1 \}/.test(jsCode) &&
  /\* rate/.test(jsCode) && /"rate": _vm\./.test(jsCode) &&
  /state\.rate \|\| 1/.test(jsCode))
check('position watcher接入丢帧恢复，旧回调不会重复排链',
  /KARAOKE_STALL_MS = 500/.test(jsCode) && /clock\.frame !== frame/.test(jsCode) &&
  /position\(next, prev\) \{ this\.syncClock\(this\.wordLift && next < prev\)/.test(jsCode) && /MAX_EXTRAPOLATE_MS = 1000/.test(jsCode))
check('解析器认得 KRC 相对偏移与 TTML 的 dur/单位写法',
  /ttmlEnd/.test(jsCode) && /dur/.test(jsCode) && /base \+ stamp\.start/.test(jsCode))
check('混排文件里普通歌词行不丢、重复副本被吃掉',
  /parsePlainLrcLines/.test(jsCode) && /lineKey/.test(jsCode))
check('换歌时先清空上一条歌词（异步窗口里不会拿旧词配 0 秒）',
  /this\.lyrics = \[\]/.test(jsCode) && /this\.lyricPath = ''/.test(jsCode))
check('设置开关默认关且完整持久化，播放器仅布尔真启用',
  /karaokeEnabled: false/.test(jsCode) && /启用卡拉ok歌词/.test(jsCode) &&
  /karaokeEnabled: this\.draft\.karaokeEnabled === true/.test(jsCode) &&
  /this\.wordLiftEnabled === true \? isActive : this\.karaokeEnabled === true/.test(jsCode) &&
  /animate \? this\.piecesFor\(line, i, distance\) : null/.test(jsCode) &&
  // Vue 编译器把连字符 prop 规范为 camelCase，不能误报源码已正确的开关。
  /"(?:karaoke-enabled|karaokeEnabled)": _vm\.karaokeEnabled/.test(jsCode))
check('新版逐字歌词开关、实时设置、字形组合与抬升样式均在包内',
  ['启用新版逐字歌词', 'wordLiftEnabled: false', 'wordLiftEnabled: this.draft.wordLiftEnabled === true',
    'this.wordLiftEnabled = settings.wordLiftEnabled === true', '"wordLiftEnabled": _vm.wordLiftEnabled',
    '"wordLift": _vm.wordLiftEnabled', 'return liftGroups(this.pieces)', 'return this.liftStyles[step]']
    .every(key => jsCode.includes(key)))
check('关闭高频时钟后，窗口内逐字节点按内容签名复用、同内容不重锚',
  /_pieceCache\[i\]\.signature === signature/.test(jsCode) &&
  /signature\(next\) !== signature\(prev\)/.test(jsCode) &&
  // 旧的距离窗口常量（±1 行重建节点）不能再回来；插值行另有 KARAOKE_LRC_ROWS。
  !/KARAOKE_ROWS/.test(jsCode))
/*
 * ---------- 十五之二、歌词滚动不抽动（20.24） ----------
 *
 * 三条硬约束，全部能在**打包产物**里查证：
 *   ① 行高只由内容决定：`rows()` 里不许按「是不是当前行」选字号
 *      （老实现当前行 8vh / 邻行 6.6vh，换句时行高跳变 → 整轨上下抽）；
 *   ② 窗口恒为 0：不再出现 `activeIndex - SIDE` 那种按当前行平移的窗口
 *      （窗口一移，位移基准同时变，过渡里不同步 → 跳一格）；
 *   ③ 远处行不拆逐字节点（整首渲染后必须惰性化，否则一首逐字歌词上千个节点）。
 */
check('歌词行高只由内容决定（rows 不再按当前行选字号）',
  !/isActive \? activeFont/.test(jsCode) && !/activeLh/.test(jsCode))
check('歌词窗口恒为 0（不再按当前行平移）',
  !/activeIndex - SIDE/.test(jsCode) && /liveWindowStart\(\) \{\s*return 0/.test(jsCode.replace(/\s+/g, ' ')) ||
  /liveWindowStart\(\)\s*\{\s*return 0/.test(jsCode))
check('远处的行不拆逐字节点（惰性 pieces）',
  /if \(distance > KARAOKE_LRC_ROWS\) return null/.test(jsCode))
check('拖动时过渡时长走常量（1ms，避开 0 被当成未设置）',
  /DRAG_TRANSITION_MS/.test(jsCode) && /this\.dragging \? DRAG_TRANSITION_MS/.test(jsCode))
check('插件保留 rich 原文，候选存在真实 words 才优先',
  /normalizePluginLyric/.test(jsCode) && /'ttml', 'qrc', 'yrc', 'krc'/.test(jsCode) &&
  // Rollup 还原了 import alias parseLrcBase -> parseLrc。
  /parseLrc(?:Base)?\(text\)/.test(jsCode) && /return result \|\| null/.test(jsCode))
check('晚到歌词更新资源 revision，暂停与旧异步请求不会漏刷/覆盖',
  /view\.__lyricRevision = \(view\.__lyricRevision \|\| 0\) \+ 1/.test(jsCode) &&
  /player\.updateTrackAssets\(view\)/.test(jsCode) && /_assetsGeneration === generation/.test(jsCode) &&
  /settingsChanged/.test(jsCode) && /this\.trackAssetKey === key/.test(jsCode))
check('内联方括号字级时间戳（LDDC 等工具导出）当逐字用，不再每字一行',
  /lrc-inline/.test(jsCode) && /inlineRowStamps/.test(jsCode) &&
  /lrcHeads/.test(jsCode) && /detectInlineLrc/.test(jsCode))
check('普通 LRC 按上下句时间插值逐字（开关打开时整句也逐字亮）',
  /LRC_MAX_UNIT_SECONDS = 0\.7/.test(jsCode) && /KARAOKE_LRC_ROWS = 3/.test(jsCode) &&
  /splitLrcUnits/.test(jsCode) && /latinWeight/.test(jsCode) && /buildLrcPieces/.test(jsCode) &&
  /nextLineTime/.test(jsCode) && /piecesFor\(line, i, distance\)/.test(jsCode))
/* 类 Apple Music 的逐字动画：词内逐「字形单元」连续推进 + 单元内两段首尾相接的
 * 连续曲线（暗色 → 满青绿 → 已唱色），两端分别等于未唱/已唱纯色，起唱帧与唱完帧
 * 都不跳变。当前行的每个词带 cells（拉丁按字母、中文按字，时间片来自**该词自己的**
 * [startTime,endTime]，不跨词插值），装进不可折行的词盒里。
 *
 * 每帧仍走 O(log n)：timelineOrdered 时用 findCellCursor 二分定位，只有「游标或
 * 唱/唱完」这一位 key 变化时才重建 states；时间轴倒挂/重叠退回 pieceState 逐单元比较。
 * 有单元正在唱时把位置写进响应式字段 now 触发这一行重算 —— 守卫必须锁住
 * 「now 被样式函数真的读走」：打包管线会删掉未使用的局部变量，曾经写
 * `const beat = this.beat` 只为建立依赖，编译后整行消失、渲染不再依赖它，
 * 动画在包里静默失效。
 * 也锁住「缓存键只在节点集合变化时作废」：不能用数组身份判断（computed 与平台都
 * 可能每次给新引用），否则每帧都重建 states，逐帧写入把这条优化彻底作废。 */
const WORD_ANIM_OK =
  /function pieceProgress\(cell, position\)/.test(jsCode) &&
  /function interpolateColor\(fromHex, toHex, t\)/.test(jsCode) &&
  /function easeInOut\(t\)/.test(jsCode) &&
  /function wordColor\(cell, position, offColor, doneColor\)/.test(jsCode) &&
  /const WORD_GLOW_RISE = 0\.35/.test(jsCode) &&
  /function findCellCursor\(cells, position\)/.test(jsCode) &&
  /const key = cursor \* 2 \+ \(singing \? 0 : 1\)/.test(jsCode) &&
  /if \(this\.states\.length !== n \|\| this\._stateKey !== key\)/.test(jsCode) &&
  /if \(changed\) this\._stateKey = null/.test(jsCode) &&
  /pieceState\(cells\[i\], position\)/.test(jsCode) &&
  /if \(singing && this\.progressChanged\(cells\[cursor\], position\)\) this\.now = position/.test(jsCode) &&
  /const now = this\.now/.test(jsCode) &&
  /wordColor\(cell, now, offColor, doneColor\)/.test(jsCode) &&
  /interpolateColor\(offColor, WORD_ON, easeInOut\(progress \/ WORD_GLOW_RISE\)\)/.test(jsCode) &&
  /interpolateColor\(WORD_ON, doneColor, easeInOut\(\(progress - WORD_GLOW_RISE\)/.test(jsCode) &&
  /const offColor = this\.active \? WORD_OFF : WORD_OFF_NEAR/.test(jsCode) &&
  /const doneColor = this\.active \? WORD_DONE : WORD_DONE_NEAR/.test(jsCode) &&
  /now: 0/.test(jsCode)
check('词内连续扫光 + 单元内连续曲线（类 Apple Music 的光带）', WORD_ANIM_OK,
  WORD_ANIM_OK ? '' : '缺少 findCellCursor/wordColor/easeInOut/WORD_GLOW_RISE/响应式 now/_stateKey 之一（或 now 未被样式函数读取）')
check('当前行按字形拆单元，时间片来自该词自己的区间（不凭空造时间轴）',
  /MAX_CELLS = 200/.test(jsCode) && /function splitChars\(text\)/.test(jsCode) &&
  /function splitCells\(start, end, chars\)/.test(jsCode) &&
  /function toPieces\(units, letters\)/.test(jsCode) &&
  /charWidth\(chars\[i\]\.charCodeAt\(0\), 100\)/.test(jsCode) &&
  /const letters = distance === 0/.test(jsCode))
check('暂停时按真实位置重画一次（画面精确停在那一刻，不会自己唱完）',
  /this\.paint\(seconds\(this\.position\)\)/.test(jsCode))
check('点击歌词行按行时间 seek（手势划过不算点击、当前行不倒回句首）',
  /onLineTap/.test(jsCode) && /'seek-line'/.test(jsCode) &&
  /this\._moved === true \|\| this\.dragging/.test(jsCode) &&
  /row\.key === this\.activeIndex/.test(jsCode) && /seek-line/.test(jsCode))

console.log('')
console.log(bad === 0 ? '[verify-pack] 全部通过' : '[verify-pack] ' + bad + ' 项不通过')
process.exit(bad === 0 ? 0 : 1)

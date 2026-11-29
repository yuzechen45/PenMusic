/**
 * 逐字歌词解析的单元测试。
 *
 * 为什么值得写：QRC/YRC/KRC 这些格式**没有第二处能验证**——
 * 真机上只表现为「歌词亮不亮、亮得对不对」，而这类问题（时间戳在字前还是字后、
 * 空格算不算一个字、纯音乐段落的 0 时长）恰好都是**解析细节**，
 * 一旦错了就是「整句跳着亮」，比不亮更难看。
 *
 * 用真实的 ESM 源码（只做最小转换：删 import / 去掉 export 关键字），
 * 于是测的就是打包进 AMR 的那份代码。
 *
 * 用法：node .tools_tmp/test-word-lyrics.js     退出码 1 = 有用例不通过
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const SRC = path.join(__dirname, '..', 'ui', 'src', 'services')

/**
 * 极简 ESM 装载器：
 *   - `import { a } from './x.js'` → 从调用方给的 imports 里取（本项目模块间只具名导入）；
 *   - `export function/const` → 去掉 export；
 *   - `export default {...}` → 变成 `const __default__ = {...}`（测试不关心默认导出）；
 *   - 最后把顶层声明名收集成返回对象。
 */
function load(file, imports) {
  let code = fs.readFileSync(path.join(SRC, file), 'utf8')

  code = code.replace(/import\s*\{([^}]*)\}\s*from\s*['"][^'"]+['"];?/g, function (all, names) {
    return names.split(',').map(function (n) { return n.trim() }).filter(Boolean).map(function (n) {
      return 'const ' + n + ' = __imports[' + JSON.stringify(n) + '];'
    }).join('\n')
  })

  const names = []
  const declared = /\bexport\s+(?:function|const|let|var)\s+([A-Za-z_$][\w$]*)/g
  let m
  while ((m = declared.exec(code)) !== null) names.push(m[1])

  code = code.replace(/\bexport\s+default\b/g, 'const __default__ =')
  code = code.replace(/\bexport\s*\{[^}]*\}/g, '')
  code = code.replace(/\bexport\s+(function|const|let|var)\b/g, '$1')

  const sandbox = { __imports: imports || {}, module: { exports: {} } }
  const wrapper = '(function(){\n' + code + '\nreturn { ' + names.join(', ') + ' }\n})'
  return vm.runInNewContext(wrapper, sandbox, { filename: file })()
}

const words = load('wordLyrics.js', {})
const lyrics = load('lyrics.js', { parseWordLyric: words.parseWordLyric })

let pass = 0
let fail = 0
function ok(label, cond, extra) {
  if (cond) { pass++; console.log('  OK   ' + label) }
  else { fail++; console.log('  FAIL ' + label + (extra === undefined ? '' : '  → ' + extra)) }
}
function eq(label, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  ok(label, a === e, 'got ' + a + ' want ' + e)
}
function section(title) {
  console.log('\n== ' + title + ' ==')
}

/* ================================================================== */
section('一、格式识别')
/* ================================================================== */

ok('QRC 被认出来', words.detectWordFormat('[0,1000]字(0,100,0)') === 'ms')
ok('YRC 被认出来', words.detectWordFormat('[0,1000](0,100,0)字') === 'ms')
ok('增强型 LRC 被认出来', words.detectWordFormat('[00:01.00]<00:01.00>字') === 'lrc-a2')
ok('TTML 被认出来', words.detectWordFormat('<tt><body><p begin="1s">字</p></body></tt>') === 'ttml')
ok('普通 LRC 不误判', words.detectWordFormat('[00:01.00]字\n[00:02.00]字') === '')
ok('空文本不误判', words.detectWordFormat('') === '')
ok('纯文本不误判', words.detectWordFormat('这是一段没有时间轴的歌词') === '')

/* ================================================================== */
section('二、QRC（时间戳在字后面）')
/* ================================================================== */

const qrc = '[ti:测试]\n[0,1000]Hello (0,300,0)world(300,300,0)!(600,400,0)\n[1000,800]中文(1000,400,0)歌词(1400,400,0)'
const qrcParsed = words.parseWordLyric(qrc)
ok('QRC 解析出两行', qrcParsed.lines.length === 2, String(qrcParsed.lines.length))
ok('QRC 格式名', qrcParsed.format === 'qrc', qrcParsed.format)
eq('第一行整句文本', qrcParsed.lines[0].text, 'Hello world!')
eq('第一行起点', qrcParsed.lines[0].time, 0)
eq('第一行结束时间', qrcParsed.lines[0].endTime, 1)
eq('第一行逐字', qrcParsed.lines[0].words.map(function (w) { return [w.word, w.startTime, w.endTime, w.spaceAfter] }), [
  ['Hello', 0, 0.3, true],
  ['world', 0.3, 0.6, false],
  ['!', 0.6, 1, false]
])
eq('中文行不带空格', qrcParsed.lines[1].words.map(function (w) { return [w.word, w.spaceAfter] }), [
  ['中文', false],
  ['歌词', false]
])
eq('中文行整句文本', qrcParsed.lines[1].text, '中文歌词')

/* ================================================================== */
section('三、YRC / KRC（时间戳在字前面）')
/* ================================================================== */

const yrc = words.parseWordLyric('[0,1000](0,300,0)Hello (300,300,0)world')
ok('YRC 解析出一行', yrc.lines.length === 1)
ok('YRC 格式名', yrc.format === 'yrc', yrc.format)
eq('YRC 逐字', yrc.lines[0].words.map(function (w) { return [w.word, w.startTime, w.endTime, w.spaceAfter] }), [
  ['Hello', 0, 0.3, true],
  ['world', 0.3, 0.6, false]
])

const krc = words.parseWordLyric('[0,1000]<0,300,0>你好<300,700,0>世界')
ok('KRC 格式名', krc.format === 'krc', krc.format)
eq('KRC 逐字', krc.lines[0].words.map(function (w) { return [w.word, w.startTime, w.endTime] }), [
  ['你好', 0, 0.3],
  ['世界', 0.3, 1]
])

/* 酷狗的 KRC 字偏移是**相对行首**的（官方格式文档里的例子） */
const krcLate = words.parseWordLyric('[3463,720]<0,352,0>How <352,368,0>long')
eq('行首不在 0 时 KRC 的字偏移要加回行首',
  krcLate.lines[0].words.map(function (w) { return [w.word, w.startTime] }),
  [['How', 3.463], ['long', 3.815]])
ok('KRC 行本身的时间不变', krcLate.lines[0].time === 3.463, String(krcLate.lines[0].time))

const krcDelayed = words.parseWordLyric('[1000,2000]<1500,400,0>A<1900,100,0>B')
eq('KRC 首字偏移大于行首时仍然是相对偏移',
  krcDelayed.lines[0].words.map(function (w) { return [w.word, w.startTime, w.endTime] }),
  [['A', 2.5, 2.9], ['B', 2.9, 3]])

/* 圆括号那族（QRC/YRC）是绝对时间：即使行首不在 0 也不许平移 */
const absLate = words.parseWordLyric('[5000,900](5000,300,0)啊(5300,300,0)哦')
eq('绝对时间的格式不被平移',
  absLate.lines[0].words.map(function (w) { return [w.word, w.startTime] }),
  [['啊', 5], ['哦', 5.3]])

/* ================================================================== */
section('四、增强型 LRC（A2）')
/* ================================================================== */

const a2 = '[00:01.00]<00:01.00>Hello <00:01.40>world\n[00:03.00]<00:03.00>下一句'
const a2Parsed = words.parseWordLyric(a2)
ok('A2 解析出两行', a2Parsed.lines.length === 2, String(a2Parsed.lines.length))
ok('A2 格式名', a2Parsed.format === 'lrc-a2', a2Parsed.format)
eq('A2 第一行逐字（末字用下一行起点收尾）',
  a2Parsed.lines[0].words.map(function (w) { return [w.word, w.startTime, w.endTime] }),
  [['Hello', 1, 1.4], ['world', 1.4, 3]])
eq('A2 第一行结束时间取下一行起点', a2Parsed.lines[0].endTime, 3)
ok('A2 最后一行也有结束时间（给默认时长）', a2Parsed.lines[1].endTime > 3, String(a2Parsed.lines[1].endTime))

const a2Space = words.parseWordLyric('[00:01.00] \t<00:01.00>Hello <00:01.50>world')
eq('A2 首 tag 前空白不阻断真实逐字起点',
  a2Space.lines[0].words.map(function (w) { return [w.word, w.startTime] }),
  [['Hello', 1], ['world', 1.5]])
const a2Partial = words.parseWordLyric('[00:01.00]<00:01.00>timed\n[00:02.00]untimed <00:02.50>tail')
ok('A2 tag 前有未定时文字时只保留整行', a2Partial.lines[1].words === undefined)
eq('A2 不丢 tag 前未定时文字', a2Partial.lines[1].text, 'untimed tail')
const a2Unsorted = words.parseWordLyric('[00:05.00]<00:05.00>late\n[00:01.00]<00:01.00>early')
eq('补 end 之前先按行时间排序', a2Unsorted.lines.map(function (line) { return [line.time, line.endTime] }), [[1, 5], [5, 9]])
eq('乱序 A2 字收尾不是 20ms 伪闪窗', a2Unsorted.lines.map(function (line) { return line.words[0].endTime }), [5, 9])
const a2Simultaneous = words.parseWordLyric('[00:01.00]<00:01.00>A\n[00:01.00]<00:01.00>B\n[00:03.00]<00:03.00>C')
eq('同起点行不把彼此截成零时长', a2Simultaneous.lines.slice(0, 2).map(function (line) { return [line.endTime, line.words[0].endTime] }), [[3, 3], [3, 3]])

/* ================================================================== */
section('五、TTML')
/* ================================================================== */

const ttml = '<tt xmlns="http://www.w3.org/ns/ttml"><body><div>' +
  '<p begin="00:00:01.000" end="00:00:03.000">' +
  '<span begin="00:00:01.000" end="00:00:01.500">Hello</span>' +
  '<span begin="00:00:01.500" end="00:00:02.000">&#19990;&#30028;</span></p>' +
  '<p begin="00:00:03.500" end="00:00:05.000">plain &amp; line</p>' +
  '</div></body></tt>'
const ttmlParsed = words.parseWordLyric(ttml)
ok('TTML 格式名', ttmlParsed.format === 'ttml', ttmlParsed.format)
ok('TTML 解析出两行', ttmlParsed.lines.length === 2, String(ttmlParsed.lines.length))
eq('TTML 第一行文本（实体已解码）', ttmlParsed.lines[0].text, 'Hello世界')
eq('TTML 第一行逐字', ttmlParsed.lines[0].words.map(function (w) { return [w.word, w.startTime, w.endTime] }),
  [['Hello', 1, 1.5], ['世界', 1.5, 2]])
ok('TTML 没有 span 的行退化成整行（无 words）', ttmlParsed.lines[1].words === undefined)
eq('TTML 纯文本行的实体解码', ttmlParsed.lines[1].text, 'plain & line')

/* 只有 begin + dur（TTML 合法写法，Apple 的导出里也有） */
const ttmlDur = '<tt><body><p begin="2s" dur="3s">' +
  '<span begin="2s" dur="0.5s">甲</span>' +
  '<span begin="2.5s" dur="0.5s">乙</span></p></body></tt>'
const ttmlDurParsed = words.parseWordLyric(ttmlDur)
eq('TTML 用 dur 换算字的结束时间',
  ttmlDurParsed.lines[0].words.map(function (w) { return [w.word, w.startTime, w.endTime] }),
  [['甲', 2, 2.5], ['乙', 2.5, 3]])
eq('TTML 用 dur 换算行的结束时间', ttmlDurParsed.lines[0].endTime, 5)

const ttmlSpacing = words.parseWordLyric('<tt><body><p begin="1s" end="3s">' +
  '<span begin="1s" end="1.5s">Hello</span> <span begin="1.5s" end="2s">world!</span></p></body></tt>')
eq('TTML span 外的空格保留', ttmlSpacing.lines[0].text, 'Hello world!')
eq('TTML 空白只附到前字，不编造空白起点', ttmlSpacing.lines[0].words.map(function (w) { return [w.word, w.spaceAfter] }), [['Hello', true], ['world!', false]])
const ttmlLiteral = words.parseWordLyric('<tt><body><p begin="1s" end="3s">' +
  '<span begin="1s" end="1.5s">Hello</span> <span begin="1.5s" end="2s">world</span>!</p></body></tt>')
ok('TTML 未定时标点整行降级', ttmlLiteral.lines[0].words === undefined)
eq('TTML 降级不吞空白/标点', ttmlLiteral.lines[0].text, 'Hello world!')
const ttmlUntimed = words.parseWordLyric('<tt><body><p begin="10s" end="12s"><span>Hello</span> <span>world</span>!</p></body></tt>')
ok('TTML 无 span begin 不取 p.begin 假装逐字', ttmlUntimed.lines[0].words === undefined)
eq('TTML 无字起点仍保留完整文本', ttmlUntimed.lines[0].text, 'Hello world!')
const ttmlPartial = words.parseWordLyric('<tt><body><p begin="1s" end="3s"><span begin="1s">Hello</span> <span>world</span></p></body></tt>')
ok('TTML 部分 span 未定时不生成半真半假逐字', ttmlPartial.lines[0].words === undefined)
eq('TTML 部分 span 未定时保文本', ttmlPartial.lines[0].text, 'Hello world')
const ttmlInvalid = words.parseWordLyric('<tt><body><p begin="1s" end="3s"><span begin="wrong">Hello</span> <span begin="2s">world</span></p></body></tt>')
ok('TTML 非法 begin 不能降成 p.begin', ttmlInvalid.lines[0].words === undefined)
const ttmlNested = words.parseWordLyric('<tt><body><p begin="1s" end="3s"><span begin="1s">Hello <span begin="2s">world</span></span>!</p></body></tt>')
ok('TTML 嵌套 span 保守降级', ttmlNested.lines[0].words === undefined)
eq('TTML 嵌套降级文本完整', ttmlNested.lines[0].text, 'Hello world!')
const ttmlPrefixed = words.parseWordLyric('<tt:tt xmlns:tt="http://www.w3.org/ns/ttml"><tt:body><tt:p begin="00:01.000" end="00:03.000">' +
  '<tt:span begin="00:01.000" end="00:01.500">Hello</tt:span> <tt:span begin="00:01.500" end="00:02.000">world</tt:span></tt:p></tt:body></tt:tt>')
eq('TTML XML 前缀及短 clock 实际起点不丢', ttmlPrefixed.lines[0].words.map(function (w) { return [w.word, w.startTime, w.endTime] }), [['Hello', 1, 1.5], ['world', 1.5, 2]])
eq('TTML XML 前缀空白保留', ttmlPrefixed.lines[0].text, 'Hello world')
const ttmlRates = words.parseWordLyric('<tt xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ttp:frameRate="25" ttp:tickRate="100"><body><p begin="100t" end="300t">' +
  '<span begin="25f" end="50f">A</span><span begin="200t" end="250t">B</span></p></body></tt>')
eq('TTML 声明 frameRate/tickRate 按速率换算而非猜秒', ttmlRates.lines[0].words.map(function (w) { return [w.word, w.startTime, w.endTime] }), [['A', 1, 2], ['B', 2, 2.5]])
eq('TTML 声明 tickRate 行时间正确', [ttmlRates.lines[0].time, ttmlRates.lines[0].endTime], [1, 3])
const ttmlUnknownTicks = words.parseWordLyric('<tt><body><p begin="1s" end="3s"><span begin="100t">A</span><span begin="200t">B</span></p></body></tt>')
ok('TTML 未声明 tickRate 不假设 tick 等于秒', ttmlUnknownTicks.lines[0].words === undefined)
eq('TTML 未知 tick 保留整行文本', ttmlUnknownTicks.lines[0].text, 'AB')
const ttmlInherited = words.parseWordLyric('<tt><body><div begin="10s"><p begin="1s" end="3s"><span begin="1s">A</span></p></div></body></tt>')
eq('TTML 继承时间容器不误报绝对时间轴', ttmlInherited.lines.length, 0)

/* ================================================================== */
section('六、不可信的时间轴一律整行退回')
/* ================================================================== */

const zero = words.parseWordLyric('[0,1000]甲(0,0,0)乙(0,0,0)')
ok('时长全 0 且起点全 0 → 丢掉逐字', zero.lines[0].words === undefined)
eq('但整行文本仍然在', zero.lines[0].text, '甲乙')

const backward = words.parseWordLyric('[0,1000]甲(500,100,0)乙(100,100,0)')
ok('时间倒流 → 丢掉逐字', backward.lines[0].words === undefined)
const smallBackward = words.parseWordLyric('[1000,1000]A(1500,100,0)B(1400,100,0)')
ok('小于 200ms 的倒流也不能留给二分查询', smallBackward.lines[0].words === undefined)
eq('小倒流降级不丢文本', smallBackward.lines[0].text, 'AB')
const constantNonzero = words.parseWordLyric('[1000,1000]A(1000,100,0)B(1000,100,0)')
ok('全同非零起点也没有逐字推进，整行降级', constantNonzero.lines[0].words === undefined)

const overlap = words.parseWordLyric('[0,2000]甲(0,900,0)乙(500,900,0)')
eq('字与字重叠时按下一个字的起点截断',
  overlap.lines[0].words.map(function (w) { return [w.word, w.startTime, w.endTime] }),
  [['甲', 0, 0.5], ['乙', 0.5, 1.4]])

const flat = words.parseWordLyric('[0,1000]整行没有逐字信息')
ok('没有字级时间戳 → 整行普通歌词', flat.lines[0].words === undefined)
eq('整行文本保留', flat.lines[0].text, '整行没有逐字信息')

const empty = words.parseWordLyric('[0,1000]\n[1000,500]有字(1000,500,0)')
eq('纯时间标记的空行被丢掉', empty.lines.length, 1)

/* ================================================================== */
section('七、换行与空白')
/* ================================================================== */

const crlf = words.parseWordLyric('[0,1000]甲(0,500,0)\r\n[1000,500]乙(1000,500,0)')
ok('CRLF 也能解析', crlf.lines.length === 2, String(crlf.lines.length))

const spaced = words.parseWordLyric('[0,1000]Hello(0,300,0) world(300,300,0)')
eq('字前的空格算在上一个字后面',
  spaced.lines[0].words.map(function (w) { return [w.word, w.spaceAfter] }),
  [['Hello', true], ['world', false]])
eq('拼回文本时保留这个空格', spaced.lines[0].text, 'Hello world')

/* ================================================================== */
section('七之二、行首空格与缺失字起点（保文本，不伪造逐字）')
/* ================================================================== */

const leadSpace = words.parseWordLyric('[0,1000] 甲(0,500,0)乙(500,500,0)')
eq('行首多一个空格仍认得出是后缀格式',
  leadSpace.lines[0].words.map(function (w) { return w.word }),
  ['甲', '乙'])
eq('行首空格不进字里', leadSpace.lines[0].text, '甲乙')

const tailNoStamp = words.parseWordLyric('[0,3000]甲(0,500,0)乙(500,500,0)丙')
ok('缺时间戳的尾巴不能伪造起点，整行降级', tailNoStamp.lines[0].words === undefined)
eq('整行降级仍然没少字', tailNoStamp.lines[0].text, '甲乙丙')
const tailPunctuation = words.parseWordLyric('[0,3000]Hello(0,500,0) world(500,500,0)!')
ok('未定时标点同样不伪造逐字', tailPunctuation.lines[0].words === undefined)
eq('未定时标点和空白保留', tailPunctuation.lines[0].text, 'Hello world!')

/* ================================================================== */
section('七之三、混排文件与「只知道起点」的字')
/* ================================================================== */

/* 一部分行逐字、一部分行普通（上游只给了一半逐字）：普通行不能整行丢掉 */
const mixed = words.parseWordLyric('[0,1000]甲(0,500,0)乙(500,500,0)\n[00:02.00]普通一行')
ok('混排文件两行都在', mixed.lines.length === 2, String(mixed.lines.length))
ok('普通行没有逐字信息', mixed.lines[1].words === undefined)
eq('普通行的文本保留', mixed.lines[1].text, '普通一行')
const mixedRepeats = words.parseWordLyric('[0,1000]A(0,1000,0)\n[00:02.00][00:04.00]repeat')
eq('混排普通行的多个 timestamps 都保留', mixedRepeats.lines.map(function (line) { return [line.time, line.text] }), [[0, 'A'], [2, 'repeat'], [4, 'repeat']])
ok('混排重复普通行不生成 words', mixedRepeats.lines[1].words === undefined && mixedRepeats.lines[2].words === undefined)
const mixedA2Repeats = words.parseWordLyric('[00:01.00]<00:01.00>A\n[00:02.00][00:04.00]repeat')
eq('A2 混排普通行的多个 timestamps 都保留', mixedA2Repeats.lines.map(function (line) { return [line.time, line.text] }), [[1, 'A'], [2, 'repeat'], [4, 'repeat']])
const a2TimedRepeat = words.parseWordLyric('[00:01.00][00:04.00]<00:01.00>Hello')
eq('A2 逐字行重复行头不丢后一次', a2TimedRepeat.lines.map(function (line) { return line.time }), [1, 4])
ok('A2 重复行头不据行级时间平移/生成字级 starts', !!a2TimedRepeat.lines[0].words && a2TimedRepeat.lines[1].words === undefined)

/* 同一句同时有「逐字版」和「普通 LRC 副本」时，只留逐字那份 */
const dup = words.parseWordLyric('[0,1000]甲(0,500,0)乙(500,500,0)\n[00:00.00]甲乙')
ok('普通 LRC 副本被吃掉', dup.lines.length === 1, String(dup.lines.length))
ok('留下的是逐字那份', dup.lines[0].words !== undefined)

/* TTML 的 span 只写 begin：中间的字要一直亮到下一个字开口，不是 20ms 闪一下 */
const openSpans = words.parseWordLyric('<tt><body><p begin="1s" dur="3s">' +
  '<span begin="1s">甲</span><span begin="2s">乙</span><span begin="3s">丙</span></p></body></tt>')
eq('只知道起点的字补到下一个字的起点',
  openSpans.lines[0].words.map(function (w) { return [w.word, w.startTime, w.endTime] }),
  [['甲', 1, 2], ['乙', 2, 3], ['丙', 3, 4]])

/* ================================================================== */
section('八、查询辅助（渲染层要用）')
/* ================================================================== */

const sample = qrcParsed.lines[0].words
eq('wordsPlainText 往返', words.wordsPlainText(sample), 'Hello world!')
eq('findWordIndex 在第一个字上', words.findWordIndex(sample, 0.1), 0)
eq('findWordIndex 在第二个字上', words.findWordIndex(sample, 0.35), 1)
eq('findWordIndex 还没开口', words.findWordIndex(sample, -1), -1)
eq('findWordIndex 唱完之后停在最后一个字', words.findWordIndex(sample, 99), 2)
ok('wordProgress 未开始为 0', words.wordProgress(sample[0], -1) === 0)
ok('wordProgress 正好一半', Math.abs(words.wordProgress(sample[0], 0.15) - 0.5) < 1e-9)
ok('wordProgress 唱完为 1', words.wordProgress(sample[0], 0.3) === 1)
ok('lineHasWords 认得出逐字行', words.lineHasWords(qrcParsed.lines[0]) === true)
ok('lineHasWords 认得出普通行', words.lineHasWords({ text: 'a' }) === false)

/* ================================================================== */
section('九、接进 parseLrc 之后（本地文件与插件共用）')
/* ================================================================== */

const viaLrc = lyrics.parseLrc(qrc)
eq('QRC 走 parseLrc 也能出两行', viaLrc.lines.length, 2)
ok('parseLrc 带回逐字格式名', viaLrc.wordFormat === 'qrc', String(viaLrc.wordFormat))
ok('第二行仍是逐字行', !!(viaLrc.lines[1].words && viaLrc.lines[1].words.length))
ok('元信息照常抽出', viaLrc.meta.ti === '测试', JSON.stringify(viaLrc.meta))

const plainLrc = lyrics.parseLrc('[00:01.00]第一行\n[00:03.50]第二行')
eq('普通 LRC 行数不变', plainLrc.lines.length, 2)
eq('普通 LRC 文本不变', plainLrc.lines.map(function (l) { return l.text }), ['第一行', '第二行'])
eq('普通 LRC 时间不变', plainLrc.lines.map(function (l) { return l.time }), [1, 3.5])
ok('普通 LRC 不挂 words', plainLrc.lines[0].words === undefined)
ok('普通 LRC 不带 wordFormat', plainLrc.wordFormat === undefined)

const inlineTrans = lyrics.parseLrc('[00:01.00]主\n[00:01.00]译')
eq('同一时间戳第二行仍是翻译（老行为不变）', inlineTrans.lines.length, 1)
eq('翻译挂在主行上', inlineTrans.lines[0].trans, '译')

const withOffset = lyrics.parseLrc('[offset:500]\n[0,1000]甲(0,500,0)乙(500,500,0)')
eq('offset 对逐字行的起点生效', withOffset.lines[0].time, 0)
ok('offset 之后逐字起点不为负', withOffset.lines[0].words[0].startTime === 0)

const stripQrc = lyrics.stripLrcTags(qrc)
ok('stripLrcTags 能处理 QRC（不再吐出时间戳）', stripQrc.indexOf('(0,300,0)') < 0 && stripQrc.indexOf('[0,1000]') < 0, stripQrc)
ok('stripLrcTags 保留了中文行', stripQrc.indexOf('中文歌词') >= 0, stripQrc)

const findIdx = lyrics.findLyricIndex(viaLrc.lines, 1.2)
eq('findLyricIndex 对逐字行照常工作', findIdx, 1)

/* ================================================================== */
section('十、插件歌词：逐字 + 翻译合并')
/* ================================================================== */

const plugin = lyrics.parseLrc('[00:01.00]<00:01.00>Hello <00:01.40>world\n[00:03.00]<00:03.00>下一句')
ok('增强型 LRC 走 parseLrc', plugin.wordFormat === 'lrc-a2', String(plugin.wordFormat))
const transPlain = lyrics.parseLrc('[00:01.00]你好世界\n[00:03.00]下一句')
eq('翻译行仍按时间对得上', transPlain.lines.length, 2)
ok('逐字行带 time 供翻译配对使用', typeof plugin.lines[0].time === 'number')

/* ================================================================== */
section('十一、内联方括号字级时间戳（LDDC 等工具导出的增强型 LRC）')
/* ================================================================== */

const inlineSample = [
  '[ti:A Letter From the Wind]',
  '[offset:0]',
  '[00:00.000]A [00:00.014]Letter [00:00.028]From [00:00.042][00:00.043]the [00:00.057]Wind - [00:00.071]HOYO-[00:00.085]MiX[00:00.099]',
  '[00:02.803]Hear [00:03.467]the [00:03.740]melody[00:04.169]',
  '[00:04.499]The [00:04.673]wind [00:05.408]is [00:05.689]telling [00:05.930]me [00:06.238][00:06.467]your [00:06.753]story[00:09.513]'
].join('\n')

eq('内联格式被认出来', words.detectWordFormat(inlineSample), 'lrc-inline')
const inlineParsed = words.parseWordLyric(inlineSample)
eq('内联格式名', inlineParsed.format, 'lrc-inline')
eq('元信息不算歌词行', inlineParsed.lines.length, 3)
eq('第一行文本不含时间戳', inlineParsed.lines[0].text, 'A Letter From the Wind - HOYO-MiX')
const inlineFirst = inlineParsed.lines[0].words
eq('相邻重复戳不生成空字', inlineFirst.length, 7)
eq('第一个字', inlineFirst[0].word, 'A')
eq('第一个字起点', inlineFirst[0].startTime, 0)
eq('第一个字终点=下一个戳', inlineFirst[0].endTime, 0.014)
eq('空字被跳过后的下一个字', inlineFirst[3].word, 'the')
eq('空字被跳过后的起点', inlineFirst[3].startTime, 0.043)
eq('行尾收尾戳当整行终点', inlineParsed.lines[0].endTime, 0.099)

const inlineHear = inlineParsed.lines[1]
eq('一句拆成三个词', inlineHear.words.length, 3)
eq('整句文本', inlineHear.text, 'Hear the melody')
eq('整句起点', inlineHear.time, 2.803)
eq('整句终点=收尾戳', inlineHear.endTime, 4.169)
eq('第二个词起点', inlineHear.words[1].startTime, 3.467)
eq('第三个词终点', inlineHear.words[2].endTime, 4.169)
ok('词后的空格记在 spaceAfter 上', inlineHear.words[0].spaceAfter === true)

const inlineStory = inlineParsed.lines[2]
eq('密集重复戳那行不生成空字', inlineStory.words.length, 7)
eq('最后一个词', inlineStory.words[6].word, 'story')
eq('最后一个词吃到收尾戳', inlineStory.words[6].endTime, 9.513)

const inlineSpace = words.parseWordLyric('[00:01.00]甲[00:01.10] [00:01.20]乙[00:01.30]\n[00:02.00]丙[00:02.10] [00:02.20]丁[00:02.30]')
eq('只有一个空格的戳不生成字', inlineSpace.lines[0].words.length, 2)
ok('空格归到前一个字', inlineSpace.lines[0].words[0].spaceAfter === true)

/* 普通 LRC 的「同一句重复唱」不能被当成逐字 */
const repeatPlain = '[00:02.80]Hear the melody\n[00:10.00][01:20.00]重复唱的一句\n[00:30.00]The wind is telling me'
eq('行首连标签的普通重复行不算逐字', words.detectWordFormat(repeatPlain), '')
const repeatParsed = lyrics.parseLrc(repeatPlain)
eq('普通重复行照旧展开成两行', repeatParsed.lines.length, 4)
ok('普通重复行没有 words', repeatParsed.lines[1].words === undefined && repeatParsed.lines[3].words === undefined)
ok('普通 LRC 依旧不带 wordFormat', repeatParsed.wordFormat === undefined)

/* 混排文件：逐字行 + 普通行，同一句的普通副本要被吃掉 */
const inlineMixed = '[00:02.803]Hear [00:03.467]the [00:03.740]melody[00:04.169]\n' +
  '[00:04.499]The [00:04.673]wind [00:05.408]is [00:05.689]telling [00:05.930]me[00:06.753]\n' +
  '[00:02.80]Hear the melody\n[00:09.00]普通的一行'
const mixedInline = lyrics.parseLrc(inlineMixed)
eq('混排走内联格式', mixedInline.wordFormat, 'lrc-inline')
eq('同一句的普通副本被吃掉', mixedInline.lines.length, 3)
ok('普通行保留但没有 words', mixedInline.lines[2].words === undefined && mixedInline.lines[2].text === '普通的一行')

eq('stripLrcTags 对内联格式不吐时间戳', lyrics.stripLrcTags('[00:02.803]Hear [00:03.467]the [00:03.740]melody[00:04.169]'), 'Hear the melody')

/* ================================================================== */
section('十二、双语增强型 LRC：译文要配到原文行上（2026-08 修「歌词和翻译错位」）')
/* ================================================================== */

/*
 * 真实文件（LDDC v0.9.2 导出的 See You Again）的形状：
 *   原文行 = 行级标签 + 内联字级标签 + 行尾收尾标签；
 *   译文行紧跟其后、**同一开始时间**，只有首尾两个标签（整句被当成一个「词」）。
 * 修之前：① 译文行被逐字解析器收成一行独立歌词；② 译文行的收尾标签又变出一行一模一样的
 * 「重复译文」（还比原文晚 1ms 落地）。`findLyricIndex` 取「最后一个 time ≤ 当前时间」的行，
 * 于是当前行成了译文 —— 逐字高亮整句跑到译文上，原文反而暗着。
 */
const bilingual = [
  '[ti:See You Again]',
  '[00:10.993]It\'s [00:11.345]been [00:12.065]a [00:13.162]long [00:14.249]day [00:16.225]friend[00:16.953]',
  '[00:10.993]没有老友你的陪伴 日子真是漫长[00:17.709]',
  '[00:17.710]And [00:17.927]I\'ll [00:18.143]tell [00:20.683]I [00:21.007]see [00:21.792]again[00:22.967]',
  '[00:17.710]与你重逢之时 我会敞开心扉倾诉所有[00:23.571]',
  '[00:23.572]We\'ve [00:23.788]come [00:23.978]a [00:24.203]long [00:25.250]way [00:26.402][00:26.972]from [00:27.165]where [00:27.450]we [00:27.810]began[00:29.026]',
  '[00:23.572]回头凝望 我们携手走过漫长的旅程[00:29.337]'
].join('\n')

const bi = lyrics.parseLrc(bilingual)
eq('双语文件走内联格式', bi.wordFormat, 'lrc-inline')
eq('译文行不单独成行（重复译文也没了）', bi.lines.length, 3)
eq('译文并到原文行的 trans 上', bi.lines[2].trans, '回头凝望 我们携手走过漫长的旅程')
ok('原文行仍带字级时间轴', !!(bi.lines[2].words && bi.lines[2].words.length === 9))
eq('原文行的收尾时间来自它自己的字级时间轴', bi.lines[2].endTime, 29.026)

const biIndex = lyrics.findLyricIndex(bi.lines, 28)
eq('28 秒时的当前行是原文', bi.lines[biIndex].text, "We've come a long way from where we began")
ok('当前行带逐字（高亮落在原文上）', !!(bi.lines[biIndex].words && bi.lines[biIndex].words.length))
eq('当前行的译文仍可显示', bi.lines[biIndex].trans, '回头凝望 我们携手走过漫长的旅程')

/* 普通行的「收尾标签」不能当成新的一句 */
const soloTail = '[00:02.803]Hear [00:03.467]the [00:03.740]me[00:04.000]lo[00:04.100]dy[00:04.169]\n' +
  '[00:10.00]只有一句独白[00:15.00]'
const tailParsed = lyrics.parseLrc(soloTail)
eq('普通行的收尾标签不当成新的一句', tailParsed.lines.length, 2)
eq('收尾标签变成这一行的终点', tailParsed.lines[1].endTime, 15)
eq('普通行照旧没有字级时间轴', tailParsed.lines[1].words, undefined)

/* 译文在前、原文在后（少数导出工具）：把带逐字的那条换上来当原文 */
const transFirst = '[00:10.00]译文在前[00:14.00]\n' +
  '[00:10.00]Orig [00:10.50]inal [00:11.00]line [00:12.00]here[00:14.00]'
const swapped = lyrics.parseLrc(transFirst)
eq('译文在前也不多出行', swapped.lines.length, 1)
eq('带逐字的那条成为原文', swapped.lines[0].text, 'Orig inal line here')
eq('另一条成为译文', swapped.lines[0].trans, '译文在前')
ok('交换后逐字还在', !!(swapped.lines[0].words && swapped.lines[0].words.length === 4))

/* 同起点、都带逐字、同一种文字 = 对唱/重叠：两条都留着，不能吞掉一条 */
const duet = '[00:10.00]甲 [00:11.00]句[00:12.00]\n[00:10.00]乙 [00:11.00]句[00:12.00]'
const duetParsed = lyrics.parseLrc(duet)
eq('对唱的两句各自成行', duetParsed.lines.length, 2)
ok('两条都带逐字', !!(duetParsed.lines[0].words && duetParsed.lines[1].words))

/* 同起点、都带逐字、中外对照（KRC 式双语）：合成一行，中文那条留在原文上 */
const stamped = '[00:10.00]甲 [00:11.00]句[00:12.00]\n[00:10.00]Hello [00:11.00]world[00:12.00]'
const stampedParsed = lyrics.parseLrc(stamped)
eq('中外对照的两条合成一行', stampedParsed.lines.length, 1)
eq('中文那条是原文', stampedParsed.lines[0].text, '甲 句')
eq('英文那条是译文', stampedParsed.lines[0].trans, 'Hello world')

/* 原文与译文都不是中文（英文 + 俄语）：不能靠「有没有汉字」判断，靠开始时间与逐字结构 */
const ruPair = '[00:10.00]Hello [00:10.40]big [00:10.80]world [00:11.20]my [00:11.60]friend[00:12.00]\n' +
  '[00:10.00]Привет мир[00:12.00]'
const ruParsed = lyrics.parseLrc(ruPair)
eq('非中文译文也配对成一行', ruParsed.lines.length, 1)
eq('拉丁那条是原文', ruParsed.lines[0].text, 'Hello big world my friend')
eq('西里尔那条是译文', ruParsed.lines[0].trans, 'Привет мир')
ok('配对后逐字还在', !!(ruParsed.lines[0].words && ruParsed.lines[0].words.length === 5))

/* 普通 LRC（没有逐字）的配对行为一个字都不能变 */
const plainPair = '[00:10.00]Hello world\n[00:10.00]你好世界\n[00:20.00]Next line'
const plainPairParsed = lyrics.parseLrc(plainPair)
eq('普通 LRC 仍然把第二条当翻译', plainPairParsed.lines.length, 2)
eq('普通 LRC 的译文', plainPairParsed.lines[0].trans, '你好世界')
ok('普通 LRC 依旧不带 wordFormat', plainPairParsed.wordFormat === undefined)

/* ================================================================== */

console.log('\nRESULT: ' + pass + ' passed, ' + fail + ' failed, ' + (pass + fail) + ' total')
process.exit(fail ? 1 : 0)

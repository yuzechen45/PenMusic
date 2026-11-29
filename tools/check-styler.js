#!/usr/bin/env node
/**
 * 校验 falcon-styler 是否真的在工作（用两条已知的非法写法做探针）。
 * 用法：node tools/check-styler.js
 */

const path = require('path')

const cliRoot = path.resolve(__dirname, '..', 'aiot-vue-cli')
const styler = require(path.join(cliRoot, 'cli-libs', 'index.js'))['falcon-styler']

const cases = [
  { name: '后代选择器（应报 Selector 不支持）', css: '.msg-row-self .msg-content { color: #fff; }' },
  { name: '逗号分组选择器（应报 Selector 不支持）', css: '.a, .b { color: #fff; }' },
  { name: 'border-radius 四值（应报 value 不支持）', css: '.x { border-radius: 0px 8px 8px 8px; }' },
  { name: 'display: block（应报枚举不支持）', css: '.y { display: block; }' },
  { name: '合法写法（应无 log）', css: '.ok { display: flex; border-radius: 8px; color: #55d6be; }' }
]

let failed = 0
for (const item of cases) {
  styler.parse(item.css, (err, obj) => {
    const logs = (obj && obj.log) || []
    const text = logs.map((l) => '      ' + l.reason).join('\n')
    console.log('- ' + item.name + '  ->  ' + logs.length + ' 条日志')
    if (text) console.log(text)
    if (err) console.log('      parse error: ' + err.message)
    if (item.name.indexOf('合法写法') === 0 && logs.length > 0) failed++
  })
}

setTimeout(() => {
  console.log(failed === 0 ? '\n[check-styler] 校验器工作正常' : '\n[check-styler] 合法用例被误报，请检查')
  process.exit(failed === 0 ? 0 : 1)
}, 200)

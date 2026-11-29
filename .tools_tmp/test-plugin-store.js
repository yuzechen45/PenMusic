/**
 * `ui/src/services/pluginStore.js` 的单元测试。
 *
 * 加载方式与其它套件一致：把 `import` 整段删掉，再把依赖名注入 sandbox。
 * 所以这里断言的是**真实源码**，不是复制品。
 */
'use strict'

const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const FILE = path.join(ROOT, 'ui/src/services/pluginStore.js')

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  OK  ' + name); return }
  fail++
  console.log('  FAIL ' + name + (detail === undefined ? '' : '  →  ' + detail))
}

/** 载入源码：剥 import/export，注入依赖，返回导出表 */
function load(stubs) {
  const raw = fs.readFileSync(FILE, 'utf8')
  const js = raw
    .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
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

  const lines = names.map((n) => JSON.stringify(n) + ': ' + n).join(', ')
  const sandbox = Object.assign({
    console: { log() {} },
    __out: null
  }, stubs || {})
  vm.createContext(sandbox)
  vm.runInContext(js + '\n;__out = {' + lines + '};', sandbox, { filename: FILE })
  return sandbox.__out
}

/* ---------------- 1 地址与 URL ---------------- */

console.log('\n一、地址规范化')
{
  const m = load({})
  check('normalizeStoreUrl 补 http://', m.normalizeStoreUrl('192.168.1.5:8787') === 'http://192.168.1.5:8787')
  check('normalizeStoreUrl 去末尾斜杠', m.normalizeStoreUrl('http://a.b:1/') === 'http://a.b:1')
  check('normalizeStoreUrl 保留路径', m.normalizeStoreUrl('https://a.b/store/') === 'https://a.b/store')
  check('normalizeStoreUrl 空串 → 空', m.normalizeStoreUrl('   ') === '')
  check('normalizeStoreUrl 拒绝 file://', m.normalizeStoreUrl('file:///etc/passwd') === '')
  check('normalizeStoreUrl 拒绝 javascript:', m.normalizeStoreUrl('javascript:alert(1)') === '')
  check('normalizeStoreUrl 拒绝带空格', m.normalizeStoreUrl('http://a b') === '')
  check('manifestUrl 拼 manifest.json', m.manifestUrl('http://h:1') === 'http://h:1/manifest.json')
  check('manifestUrl 没地址就是空', m.manifestUrl('') === '')
  check('pluginUrl 用 file 拼', m.pluginUrl('http://h:1', { file: 'ab12.js' }) === 'http://h:1/ab12.js')
  check('pluginUrl 允许绝对 url', m.pluginUrl('http://h:1', { url: 'https://cdn/x.js' }) === 'https://cdn/x.js')
  check('pluginUrl 拒绝目录穿越', m.pluginUrl('http://h:1', { file: '../x.js' }) === '')
  check('pluginUrl 拒绝绝对 file', m.pluginUrl('http://h:1', { file: '/etc/passwd' }) === '')
  check('pluginUrl 拒绝 http 以外的绝对地址', m.pluginUrl('http://h:1', { url: 'javascript:x' }) === '')
  check('formatSize 小文件', m.formatSize(512) === '512 B')
  check('formatSize KB', m.formatSize(2048) === '2 KB')
  check('formatSize 非数字 → 空', m.formatSize('abc') === '')
}

/* ---------------- 2 清单解析 ---------------- */

console.log('\n二、清单解析')
{
  const m = load({})
  const good = JSON.stringify({
    name: '老周的店',
    plugins: [
      { name: '音源A', file: 'aa11.js', version: '1.0.0', size: 2048 },
      { name: '音源B', url: 'https://cdn.example/b.js' }
    ]
  })
  const r1 = m.parseManifest(good)
  check('正常清单 ok', r1.ok === true)
  check('店名解析出来', r1.name === '老周的店')
  check('两条都进列表', r1.plugins.length === 2)
  check('file 条目字段齐', r1.plugins[0].file === 'aa11.js' && r1.plugins[0].version === '1.0.0')
  check('绝对 url 条目', r1.plugins[1].url === 'https://cdn.example/b.js')

  check('顶层数组也认', m.parseManifest('[{"name":"X","file":"cc.js"}]').plugins.length === 1)

  const bad = m.parseManifest('{"name":"x"}')
  check('没有 plugins → 报错', bad.ok === false && /plugins/.test(bad.error))

  const broken = m.parseManifest('{oops')
  check('坏 JSON → 报错', broken.ok === false && /JSON/.test(broken.error))

  check('空串 → 报错', m.parseManifest('').ok === false)

  const traversal = m.parseManifest(JSON.stringify([
    { name: '坏', file: '../../etc/passwd' },
    { name: '好', file: 'ok.js' }
  ]))
  check('穿越条目被跳过、其余照用', traversal.plugins.length === 1 && traversal.skipped === 1)

  const dup = m.parseManifest(JSON.stringify([
    { name: '同名', file: 'a1.js' },
    { name: '同名', file: 'a1.js' }
  ]))
  check('重复条目去重', dup.plugins.length === 1)

  const nameless = m.parseManifest(JSON.stringify([{ file: 'zz99.js' }]))
  check('没写 name 就用文件名', nameless.plugins[0].name === 'zz99')

  const big = []
  for (let i = 0; i < 200; i++) big.push({ name: 'p' + i, file: 'f' + i + '.js' })
  check('条目数封顶', m.parseManifest(JSON.stringify(big)).plugins.length === m.STORE_MAX_PLUGINS)

  const huge = 'x'.repeat(m.STORE_MAX_BYTES + 10)
  check('超大清单被拒', m.parseManifest(huge).ok === false)

  const control = m.parseManifest(JSON.stringify([{ name: 'a\nb\tc', file: 'q.js' }]))
  check('名字里的换行被压平', control.plugins[0].name === 'a b c')

  check('导出常量齐全', m.STORE_MANIFEST === 'manifest.json' && m.STORE_MAX_PLUGINS > 0)
}

/* ---------------- 3 网络与安装 ---------------- */

async function main() {
  console.log('\n三、读清单与安装')
  const calls = { requests: [], installs: [], stages: [], uninstalls: [] }
  const m = load({
    httpRequest: async (options) => {
      calls.requests.push(options)
      if (options.url.indexOf('/bad/') >= 0) return { status: 404, ok: false, body: 'nope' }
      if (options.url.indexOf('/boom/') >= 0) throw new Error('网络断了')
      return { status: 200, ok: true, body: JSON.stringify({ name: 'T', plugins: [{ name: 'A', file: 'aa.js' }] }) }
    },
    installPluginFromUrl: async (url, options) => {
      calls.installs.push(url)
      if (options && typeof options.onStage === 'function') { options.onStage('下载中'); calls.stages.push('下载中') }
      return { ok: true, platform: 'A', duplicated: false, error: '' }
    },
    uninstallPlugin: async (platform) => { calls.uninstalls.push(platform); return true },
    getManagerInfo: () => ({ plugins: [{ platform: 'A', version: '1.0.0' }, { platform: 'B', missing: true }] }),
    refreshPluginManager: async () => true,
    fs: fs, path: path
  })

  const okRes = await m.fetchManifest('http://h:1')
  check('fetchManifest 走对的地址', calls.requests[0].url === 'http://h:1/manifest.json')
  check('fetchManifest 解析成功', okRes.ok === true && okRes.plugins.length === 1)
  check('fetchManifest 带超时', calls.requests[0].timeout === m.STORE_TIMEOUT)

  const notFound = await m.fetchManifest('http://h:1/bad')
  check('HTTP 404 → ok:false 且带状态', notFound.ok === false && /404/.test(notFound.error))

  const boom = await m.fetchManifest('http://h:1/boom')
  check('网络异常 → 不抛、给 error', boom.ok === false && /连不上/.test(boom.error))

  check('没填地址 → 直接返回错误', (await m.fetchManifest('')).ok === false)

  const inst = await m.installEntry('http://h:1', { name: 'A', file: 'aa.js' }, (s) => calls.stages.push(s))
  check('installEntry 拼对下载地址', calls.installs[0] === 'http://h:1/aa.js')
  check('installEntry 透传 onStage', calls.stages.indexOf('下载中') >= 0)
  check('installEntry 返回安装结果', inst.ok === true)

  const badUrl = await m.installEntry('http://h:1', { name: 'X', file: '../x.js' })
  check('installEntry 地址不合法就不发请求', badUrl.ok === false && calls.installs.length === 1)

  check('installedMap 跳过 missing', Object.keys(m.installedMap()).join(',') === 'A')
  check('uninstallPlatform 调到管理器', (await m.uninstallPlatform('A')) === true && calls.uninstalls[0] === 'A')
  check('uninstallPlatform 空名不调', (await m.uninstallPlatform('')) === false)
  check('reload 返回 true', (await m.reload()) === true)

/* ---------------- 4 源码纪律 ---------------- */

console.log('\n四、源码纪律')
{
  const src = fs.readFileSync(FILE, 'utf8')
  check('没有内置任何商店地址', !/https?:\/\/(?!h:1|cdn\.example|a\.b|127\.0\.0\.1)[a-z0-9.-]+\.(com|cn|net|io|top)/i.test(src) ||
    /示例|比如|形如/.test(src))
  check('文件名白名单存在', /STORE_FILE_RE/.test(src))
  check('拒绝目录分隔符', !/joinPath\([^)]*file/.test(src))
  check('不直接调 http 下载（走 pluginManager）', !/downloadFile/.test(src))
}

  console.log('\n[test-plugin-store] ' + pass + ' 条通过，' + fail + ' 条失败')
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

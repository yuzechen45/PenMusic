/* DogeUI 布局、组件交互和设置页接线回归。不依赖网络或真机。 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const PAGE = 'ui/src/pages/settings/settings.vue'
const DEFAULT_STORE = 'https://musicfree.furina1314.top'
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')
const section = (src, tag) => src.match(new RegExp('<' + tag + '(?: [^>]*)?>([\\s\\S]*)</' + tag + '>'))[1]
const rule = (src, name) => (src.match(new RegExp('\\.' + name + '\\s*\\{([^}]+)\\}')) || [])[1] || ''
const vh = (css, property) => Number((css.match(new RegExp('(?:^|[;\\n])\\s*' + property + ':\\s*([\\d.]+)vh;')) || [])[1])
let passed = 0
let failed = 0

async function test(name, fn) {
  try {
    await fn()
    passed++
    console.log('  OK  ' + name)
  } catch (err) {
    failed++
    console.error('  FAIL ' + name + '\n       ' + err.message)
  }
}

function instance(file, props = {}, globals = {}) {
  const script = section(read(file), 'script')
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace('export default', 'module.exports =')
  const context = {
    module: { exports: {} }, require: (key) => key, console,
    setTimeout: () => 1, clearTimeout: () => {}, ...globals
  }
  vm.runInNewContext(script, context, { filename: file })
  const def = context.module.exports
  const values = Object.fromEntries(Object.entries(def.props || {}).map(([k, v]) => [k, v.default]))
  const obj = Object.assign(values, def.data ? def.data() : {}, props)
  for (const [key, method] of Object.entries(def.methods || {})) obj[key] = method.bind(obj)
  for (const [key, getter] of Object.entries(def.computed || {})) {
    Object.defineProperty(obj, key, { get: getter.bind(obj) })
  }
  return { obj, def }
}

const component = (name) => 'ui/src/components/' + name + '.vue'
const page = read(PAGE)
const template = section(page, 'template')
const styles = section(page, 'style')
const theme = read('ui/src/styles/settings-theme.less')
const components = Object.fromEntries(['ButtonColumn', 'IndexButton', 'SettingCard', 'Toggle', 'IconButton', 'CoverArt', 'OptionSheet', 'BuiltinKeyboard', 'BluetoothPrompt'].map((name) => [name, {}]))
const model = (props, globals) => instance(PAGE, props, { ...components, ...globals }).obj
const group = (name) => template.slice(template.indexOf('v-if="view === \'' + name + '\'"')).split(/\n        <\/div>/)[0]
const strings = (text, expected) => expected.forEach((item) => assert.ok(text.includes(item), '缺少：' + item))

async function main() {
  await test('主页确实由六组两列组成，不恢复「设置」大标题', () => {
    const state = model()
    assert.deepEqual(Array.from(state.tileRows, (row) => Array.from(row, (tile) => tile.key)), [
      ['bluetooth', 'musicfree'], ['ui', 'prefs'], ['labs', 'about']
    ])
    strings(template, ["v-if=\"view === 'main'\"", 'v-for="(row, i) in tileRows"', 'openView(row[0].key)', 'openView(row[1].key)'])
    assert.doesNotMatch(template, />设置<|stg-title|nav-rail/)
    assert.doesNotMatch(styles, /\.stg-|\.set-|flex-wrap\s*:/)
  })
  await test('正常态三行磁贴在一屏内，图标与两层文字均留出按压内缩余量', () => {
    const grid = rule(styles, 'settings-grid')
    const tile = read(component('IndexButton'))
    const tileHeight = vh(rule(tile, 'doge-index-button'), 'height')
    const rowGap = vh(theme, '@settings-stack-gap')
    const total = vh(grid, 'padding-top') + vh(grid, 'padding-bottom') + 3 * tileHeight + 2 * rowGap
    assert.ok(tileHeight >= 28 && total <= 100, '首屏预算为 ' + total + 'vh')
    const title = rule(tile, 'doge-index-title')
    assert.equal(vh(rule(tile, 'doge-index-icon'), 'width'), 15)
    assert.equal(vh(rule(tile, 'doge-index-icon'), 'height'), 15)
    assert.equal(vh(title, 'font-size'), 10)
    assert.ok(vh(title, 'line-height') + vh(theme, '@settings-caption-line') + 1.1 + 2 * 1.2 < tileHeight)
  })
  await test('固定按钮列、内容独立滚动、子页标题采用 DogeUI 层级', () => {
    strings(template, ['<button-column>', '<icon-button doge', ':key="view"', 'over-scroll="50px"', 'over-fling="50px"', '{{ crumb }}'])
    const column = rule(read(component('ButtonColumn')), 'doge-button-column')
    assert.equal(vh(column, 'width'), 33)
    assert.equal(vh(column, 'height'), 100)
    assert.match(column, /justify-content: space-between/)
    assert.match(rule(styles, 'settings-scroll'), /flex: 1;/)
    assert.match(rule(styles, 'settings-section-head'), /padding: 10vh 2vh 8vh 0;/)
    assert.equal(vh(theme, '@settings-heading'), 12)
  })
  await test('色彩映射使用现有令牌，组件圆角与开关比例按规范', () => {
    const colors = ['primary', 'on-primary', 'neutral', 'on-neutral', 'secondary', 'on-secondary', 'link', 'surface', 'outline']
    for (const name of colors) assert.match(theme, new RegExp('@settings-' + name + ':\\s*@[-a-z0-9]+;'))
    assert.match(theme, /@settings-primary:\s*@accent;/)
    assert.equal(vh(theme, '@settings-tile-radius'), 6)
    assert.equal(vh(theme, '@settings-card-radius'), 8)
    const toggle = read(component('Toggle'))
    assert.equal(vh(rule(toggle, 'doge-toggle'), 'width'), 32)
    assert.equal(vh(rule(toggle, 'doge-toggle'), 'height'), 18)
    assert.equal(vh(rule(toggle, 'doge-toggle-track'), 'height'), 18)
    assert.equal(vh(rule(toggle, 'doge-toggle-track'), 'border-radius'), 9)
    assert.doesNotMatch(section(toggle, 'template'), /<text/)
    assert.equal(vh(rule(toggle, 'doge-toggle-thumb'), 'width'), 16)
    assert.match(theme, /@settings-motion:\s*150ms;/)
  })
  await test('磁贴按下只收底，松手和取消都能复位', () => {
    const { obj } = instance(component('IndexButton'))
    assert.equal(obj.fillStyle.top, undefined)
    obj.pressIn()
    assert.equal(obj.fillStyle.top, '1.2vh')
    assert.equal(obj.fillStyle.right, '1.4vh')
    assert.equal(obj.fillStyle.transform, undefined)
    obj.pressOut()
    assert.equal(obj.fillStyle.top, undefined)
    strings(read(component('IndexButton')), ['@touchend="pressOut"', '@touchcancel="pressOut"', 'opacity: 0.6;'])
    assert.match(read('ui/src/styles/base.less'), /transition-property: top, bottom, left, right;/)
  })
  await test('整卡点击一次；纯展示和禁用卡不发事件；开关由外部 checked 控制', () => {
    const events = []
    const { obj } = instance(component('SettingCard'), { $emit: (event) => events.push(event) })
    obj.onClick()
    obj.action = true
    obj.onClick()
    obj.disabled = true
    obj.onClick()
    assert.deepEqual(events, ['click'])
    const { obj: toggle, def } = instance(component('Toggle'))
    assert.equal(toggle.thumbStyle.left, '1vh')
    toggle.checked = true
    assert.equal(toggle.thumbStyle.left, '15vh')
    assert.equal(def.data, undefined)
    assert.doesNotMatch(read(component('Toggle')), /@click|\$emit/)
  })
  await test('设置的返回按钮图标为 60%，其它页面的默认图标尺寸不变', () => {
    const { obj } = instance(component('IconButton'))
    assert.equal(obj.imgStyle.width, undefined)
    obj.doge = true
    assert.equal(obj.imgStyle.width, '60%')
    assert.match(read('ui/src/styles/var.less'), /@icon-size:\s*45%;/)
  })
  await test('六组既有设置和商店入口均接到对应操作', () => {
    const actions = {
      bluetooth: ['togglePauseOnLost', 'toggleManualBluetooth', 'cycleBtProfile'],
      musicfree: ['toggleMusicfree', 'openStore', 'openSheets'],
      ui: ['toggleTranslation', 'toggleKaraoke', "openSheet('lyric')", "openSheet('trans')", 'toggleBarGlowOff'],
      prefs: ["openSheet('sort')", "openSheet('dir')", "openSheet('page')", 'toggleExcludeAmr', 'toggleCoverRotate', 'toggleAutoSave', 'onRescan', 'savePlace'],
      labs: ['toggleLabs', 'toggleVideoMode', 'toggleNativeVideo', 'cycleVideoSink'],
      about: ['openAbout', 'openDiag'],
      store: ['editStoreUrl', 'refreshStore', 'installStoreRow(row)', 'askUninstall(p)']
    }
    for (const [view, expected] of Object.entries(actions)) strings(group(view), expected)
    assert.doesNotMatch(group('musicfree'), /draft\.labs/)
    assert.match(group('musicfree'), /v-if="draft\.musicfree"[^>]*@click="openStore"/)
    for (const name of ['sort', 'dir', 'page', 'lyric', 'trans']) assert.ok(template.includes(`v-if="sheet === '${name}'"`))
    strings(template, ['<bluetooth-prompt>', '<builtin-keyboard', 'v-if="needsSave"', '@click="onSaveClick()"'])
  })
  await test('开源与鸣谢显示三个指定仓库，返回关于', () => {
    const state = model()
    strings(group('about'), ['item="开源与鸣谢"', "openView('credits')"])
    strings(group('credits'), ['v-for="project in credits"', ':desc="project.url"'])
    state.openView('credits')
    assert.equal(state.crumb, '开源与鸣谢')
    assert.deepEqual(Array.from(state.credits, project => [project.name, project.url]), [
      ['NetEaseMusic', 'https://github.com/jwbb903/NetEaseMusic'],
      ['miniapp-template', 'https://github.com/penosext/miniapp-template'],
      ['本项目地址', 'https://github.com/yuzechen45/PenMusic']
    ])
    state.onBack()
    assert.equal(state.view, 'about')
  })
  await test('返回先关弹层，再按商店、MusicFree、主页的层级退出', () => {
    const state = model()
    let exits = 0
    state.goHome = () => { exits++ }
    state.openView('store')
    state.openSheet('dir')
    state.builtinKeyboard = { title: '输入' }
    state.onBack()
    assert.equal(state.builtinKeyboard, null)
    assert.equal(state.sheet, 'dir')
    state.onBack()
    assert.equal(state.sheet, '')
    assert.equal(state.view, 'store')
    state.onBack()
    assert.equal(state.view, 'musicfree')
    state.onBack()
    assert.equal(state.view, 'main')
    assert.equal(exits, 0)
    state.onBack()
    assert.equal(exits, 1)
  })
  await test('封面可跳转播放页，且只在已开启旋转和播放中同时成立时转动', () => {
    const navigation = []
    const state = model({}, { $falcon: { navTo: (target) => navigation.push(target) } })
    strings(template, ['@click="openPlayer"', ':spin="coverSpin"', '@touchcancel="coverPressed = false"'])
    state.openPlayer()
    assert.deepEqual(navigation, ['player'])
    state.applyCover({ cover: 'a.png', isPlaying: true })
    assert.equal(state.coverSrc, 'a.png')
    assert.equal(state.coverSpin, false)
    state.draft.coverRotate = true
    state.applyCover({ isPlaying: true })
    assert.equal(state.coverSpin, true)
    state.applyCover({ isPlaying: false })
    assert.equal(state.coverSpin, false)
    const { obj: cover } = instance(component('CoverArt'), { src: 'a.png', spin: true, variant: 'card' })
    assert.equal(cover.boxStyle.borderRadius, '50vh')
    assert.equal(cover.imgStyle.top, '-21%')
  })
  await test('手动模式仅在草稿有变更时呈现保存，封面、高亮和蓝牙配置均参与比较', () => {
    const state = model({}, { normalizeLyricScale: Number, normalizePageSize: Number })
    assert.equal(state.needsSave, false)
    state.draft.autoSave = false
    assert.equal(state.needsSave, false)
    for (const [key, value] of [['coverRotate', true], ['barGlowOff', true], ['btProfile', 'hfp']]) {
      state.draft[key] = value
      assert.equal(state.needsSave, true)
      state.draft[key] = state.saved[key]
      assert.equal(state.needsSave, false)
    }
  })
  await test('关闭实验室不影响 MusicFree；开启在线和视频模式仍互斥', async () => {
    const state = model()
    state.afterChange = async () => {}
    state.draft.labs = true
    state.draft.musicfree = true
    await state.toggleLabs()
    assert.equal(state.draft.musicfree, true)
    await state.toggleLabs()
    await state.toggleVideoMode()
    assert.equal(state.draft.musicfree, false)
    await state.toggleMusicfree()
    assert.equal(state.draft.videoMode, false)
    assert.equal(state.draft.musicfree, true)
  })
  await test('商店打开时只读清单，成功安装和二次确认卸载后刷新已安装列表', async () => {
    const records = { 原音源: '1' }
    const calls = []
    const row = { name: '新音源', version: '2', size: 1 }
    const state = model({ storeUrl: DEFAULT_STORE, showToast: () => {} }, {
      installedMap: () => records,
      fetchManifest: async (url) => { calls.push(['读取', url]); return { ok: true, name: '商店', plugins: [row] } },
      installEntry: async (url, entry) => { calls.push(['安装', entry.name]); records[entry.name] = entry.version; return { ok: true } },
      uninstallPlatform: async (name) => { calls.push(['卸载', name]); delete records[name]; return true }
    })
    assert.equal(state.draft.pluginStoreUrl, DEFAULT_STORE)
    assert.equal(state.saved.pluginStoreUrl, DEFAULT_STORE)
    assert.ok(read('ui/src/services/library.js').includes("pluginStoreUrl: '" + DEFAULT_STORE + "'"))
    await state.openStore()
    assert.deepEqual(calls, [['读取', DEFAULT_STORE]])
    assert.equal(state.storeItems.length, 1)
    assert.equal(state.installedList.length, 1)
    await state.installStoreRow(row)
    assert.equal(state.installedList.length, 2)
    const target = state.installedList[1]
    await state.askUninstall(target)
    assert.equal(state.installedList.length, 2)
    await state.askUninstall(target)
    assert.equal(state.installedList.length, 1)
    assert.deepEqual(calls.slice(1), [['安装', '新音源'], ['卸载', '新音源']])
    assert.equal(state.storeBusy, false)
  })
  await test('跨页接线不变：悬浮高亮、蓝牙配置、歌曲与弹层按下态', () => {
    for (const file of ['ui/src/pages/index/index.vue', 'ui/src/pages/sheets/sheets.vue']) {
      strings(read(file), [':highlight="!barGlowOff"', 'settings.barGlowOff === true'])
    }
    strings(read(component('NowPlayingBar')), ['this.isPlaying && this.highlight !== false'])
    strings(read('ui/src/services/bluetooth.js'), ['bluealsaDeviceName(mac, profile)', 'pickWorkingBluetoothDevice(resolved, state.profile)'])
    strings(read(component('SongRow')), ['class="press-bg" :style="pressStyle"', '@touchcancel="pressOut"'])
    strings(read(component('OptionSheet')), ['class="press-bg" :style="optionStyle(item)"', '@touchcancel="pressOut"'])
  })
  console.log('\n[test-settings-ui] ' + passed + ' 组通过，' + failed + ' 组失败')
  if (failed) process.exitCode = 1
}

main().catch((err) => { console.error(err); process.exitCode = 1 })

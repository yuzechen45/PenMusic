#!/usr/bin/env node
'use strict'

/**
 * Real-script regressions for karaoke settings and asynchronous lyric assets.
 * Run: node .tools_tmp/test-karaoke-settings.js
 * No Vue/runtime/dependencies/build are needed: only imports, icons, native calls,
 * persistence and timers are stubbed. Component data/computed/methods/lifecycles,
 * library/player settings logic, emitter and lyric parsers execute real source.
 * Vue is not installed here, so resource-key watchers are explicitly called after
 * changing their input, as in test-index-page.js / test-lyric-drag.js.
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.join(__dirname, '..')
const SRC = path.join(ROOT, 'ui', 'src')
const SETTINGS_FILE = 'pages/settings/settings.vue'
const PLAYER_FILE = 'pages/player/player.vue'
const IMPORTS = /^\s*import\s+(?!\()[\s\S]*?\s+from\s+['"][^'"]+['"];?/gm
const tests = []
let assertions = 0

function check(condition, message) {
  assertions++
  assert.ok(condition, message)
}
function equal(actual, expected, message) {
  assertions++
  assert.strictEqual(actual, expected, message)
}
function deepEqual(actual, expected, message) {
  assertions++
  // Values cross VM realms; compare data, not realm-specific prototypes.
  assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), message)
}
function test(name, run) { tests.push({ name, run }) }
function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)) }
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
async function flush() { for (let i = 0; i < 30; i++) await Promise.resolve() }

function load(file, exports, globals = {}, component = false) {
  const filename = path.join(SRC, file)
  let code = fs.readFileSync(filename, 'utf8')
  if (component) {
    const block = code.match(/<script\b[^>]*>([\s\S]*?)<\/script>/)
    if (!block) throw new Error('Missing <script>: ' + filename)
    code = block[1]
  }
  code = code.replace(IMPORTS, '')
  if (component) code = code.replace(/\bexport\s+default\b/, 'module.exports =')
  else {
    code = code.replace(/\bexport\s+default\b/g, 'const __default__ =')
      .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
    code += '\nmodule.exports = { ' + exports.join(', ') + ' };\n'
  }
  const box = Object.assign({ module: { exports: {} }, console, require: () => 'data:image/png;base64,TEST' }, globals)
  box.global = box
  vm.runInNewContext(code, box, { filename: filename + (component ? '<script>' : '') })
  return box.module.exports
}

const format = load('utils/format.js', ['clamp', 'formatTime', 'formatSize', 'parseFileName', 'baseName', 'stripExt', 'compareText', 'dirName'])
const { createEmitter } = load('utils/emitter.js', ['createEmitter'])
const { parseWordLyric } = load('services/wordLyrics.js', ['parseWordLyric'])
const lyrics = load('services/lyrics.js', ['parseLrc', 'findLyricIndex'], { parseWordLyric })

function instance(component) {
  const page = Object.assign({}, component.data())
  Object.keys(component.computed || {}).forEach(key => {
    Object.defineProperty(page, key, { configurable: true, get: () => component.computed[key].call(page) })
  })
  Object.keys(component.methods || {}).forEach(key => { page[key] = component.methods[key].bind(page) })
  return page
}

function harness(saved, options = {}) {
  const records = new Map()
  if (saved !== undefined) records.set('mlp_settings_v1', clone(saved))
  const calls = { writes: [], reads: [], covers: [], events: [], logs: [], platform: 0, nativeState: 0, refresh: 0 }
  const subscribers = Object.create(null)
  const timers = new Map()
  let timerId = 0
  const quietConsole = { log: (...args) => calls.logs.push(args), warn: (...args) => calls.logs.push(args), error: (...args) => calls.logs.push(args) }
  const store = {
    async getJson(key, fallback) { return records.has(key) ? clone(records.get(key)) : clone(fallback) },
    async setJson(key, value) { calls.writes.push({ key, value: clone(value) }); records.set(key, clone(value)) }
  }
  const nativeTimers = {
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, ms }); return id },
    clearTimeout(id) { timers.delete(id) },
    setInterval(fn, ms) { const id = ++timerId; timers.set(id, { fn, ms, interval: true }); return id },
    clearInterval(id) { timers.delete(id) }
  }
  const audio = {
    engine: 'test.stub', rateSupported: true, seekSupported: true,
    async play() { return true }, async stop() { return true }, async pause() { return true }, async resume() { return true },
    async seek() { return true },
    raw: { async getState() { calls.nativeState++; return { rate: 1, rateMode: 'none', error: '' } } }
  }
  const platform = Object.assign({ hasFile: false, fs: null, audio }, options.platform || {})
  const getPlatform = async () => { calls.platform++; return platform }
  const lib = load('services/library.js', [
    'loadSettings', 'saveSettings', 'getSettingsSync', 'readLyrics', 'resolveCover', 'loadDurationCache', 'loadTagCache',
    'sortModeLabel', 'SORT_MODES', 'CANDIDATE_DIRS', 'scanLibrary', 'PAGE_SIZE_OPTIONS', 'pageSizeLabel', 'normalizePageSize', 'KEY_SETTINGS',
    /* 字号倍率（20.23 新增）：设置页与播放页都从这里取，夹具按真实实现注入 */
    'LYRIC_SCALE_OPTIONS', 'lyricScaleLabel', 'normalizeLyricScale'
  ], Object.assign({ store, getPlatform, toLocalUrl: value => 'file://' + value, parseLrc: lyrics.parseLrc, $falcon: {}, console: quietConsole }, format))
  function trackedEmitter() {
    const emitter = createEmitter()
    const realOn = emitter.on
    const realEmit = emitter.emit
    emitter.on = function (name, fn) {
      subscribers[name] = (subscribers[name] || 0) + 1
      const unbind = realOn.call(emitter, name, fn)
      let active = true
      return () => {
        if (active) { active = false; subscribers[name]--; unbind() }
      }
    }
    emitter.emit = function (name, payload) { calls.events.push({ name, payload }); return realEmit.call(emitter, name, payload) }
    return emitter
  }
  const playerMod = load('services/player.js', ['player', 'RATE_OPTIONS', 'PLAY_MODES'], Object.assign({
    createEmitter: trackedEmitter, getPlatform, loadSettings: lib.loadSettings, store, clamp: format.clamp,
    createMediaKeyController: () => ({ async bind() {}, async dispose() {}, status() { return {} } }),
    console: quietConsole
  }, nativeTimers))
  const player = playerMod.player
  const refresh = player.refreshSettings.bind(player)
  // Observe, then delegate to the real implementation (including settingsChanged).
  player.refreshSettings = async () => { calls.refresh++; return refresh() }
  const common = Object.assign({ $falcon: { env: { appVersion: 'test' }, navTo() {} }, console: quietConsole, player, getPlatform }, nativeTimers)
  const settingsComponent = load(SETTINGS_FILE, [], Object.assign({}, common, lib, {
    ButtonColumn: {}, IconButton: {}, IndexButton: {}, SettingCard: {}, Toggle: {},
    CoverArt: {}, OptionSheet: {}, BuiltinKeyboard: {}, BluetoothPrompt: {}, storeBackend: () => 'file', storeDir: () => '/mock/settings',
    /* settings.vue 的 mounted 会订阅蓝牙状态并主动 refresh 一次 */
    bluetooth: { on: () => () => {}, snapshot: () => ({ ok: false, stack: false, connected: false, mode: 'auto', applied: '', note: '' }), refresh: async () => ({}), answer: async () => ({}) },
    openKeyboard: async () => ({ unsupported: true }),
    /* 音源商店（settings.vue 的商店页会用到；不注入就是 ReferenceError） */
    fetchManifest: async () => ({ ok: false, name: '', plugins: [], error: '测试环境没有网络' }),
    installEntry: async () => ({ ok: false, platform: '', duplicated: false, error: '测试环境不装插件' }),
    uninstallPlatform: async () => false,
    installedMap: () => ({}),
    formatSize: () => '',
    normalizeStoreUrl: (value) => String(value == null ? '' : value).trim()
  }), true)
  let read = options.readLyrics || lib.readLyrics
  let cover = options.resolveCover || lib.resolveCover
  let pageLoadSettings = lib.loadSettings
  const playerComponent = load(PLAYER_FILE, [], Object.assign({}, common, format, lyrics, playerMod, {
    CoverArt: {}, LyricPanel: {}, OptionSheet: {}, ProgressBar: {}, BluetoothPrompt: {}, DOWNLOAD_DIR: '/mock/music',
    downloadView: async () => { throw new Error('Unrelated download called') },
    saveSettings: lib.saveSettings, loadSettings: () => pageLoadSettings(),
    /* 播放页也读字号倍率（20.23）：不注入就会在 applyLyricSettings 里 ReferenceError */
    normalizeLyricScale: lib.normalizeLyricScale,
    readLyrics(track) { calls.reads.push(track); return read(track) },
    resolveCover(track) { calls.covers.push(track); return cover(track) }
  }), true)
  return {
    lib, player, calls, records, subscribers, timers, settingsComponent, playerComponent,
    setReadLyrics(fn) { read = fn }, setResolveCover(fn) { cover = fn }, setPageLoadSettings(fn) { pageLoadSettings = fn },
    writes() { return calls.writes.filter(value => value.key === lib.KEY_SETTINGS) },
    settingsEvents() { return calls.events.filter(value => value.name === 'settingsChanged') },
    settingsPage() { return instance(settingsComponent) },
    playerPage() {
      const page = instance(playerComponent)
      page.__assetLoads = []
      const realLoad = page.loadTrackAssets
      page.loadTrackAssets = function () {
        const pending = realLoad()
        page.__assetLoads.push(pending)
        return pending
      }
      return page
    },
    async mountSettings(page) { await settingsComponent.mounted.call(page); return page },
    async mountPlayer(page) { await playerComponent.mounted.call(page); return page },
    destroyPlayer(page) { playerComponent.beforeDestroy.call(page) },
    destroySettings(page) { settingsComponent.beforeDestroy.call(page) },
    fireAssetWatcher(page, previousKey) {
      const key = page.trackAssetKey
      if (key === previousKey) return false
      const watcher = playerComponent.watch.trackAssetKey
      if (typeof watcher !== 'function') throw new Error('Missing real trackAssetKey watcher')
      watcher.call(page, key, previousKey)
      return true
    },
    async publishAssets(page, track, mutate) {
      const previousKey = page.trackAssetKey
      mutate(track)
      check(player.updateTrackAssets(track), 'current-track asset update must emit stateChanged even while paused')
      return this.fireAssetWatcher(page, previousKey)
    },
    async switchTrack(page, track, autoPlay = true) {
      const previousKey = page.trackAssetKey
      await player.setPlaylist([track], 0, autoPlay)
      // A non-playing setup does not emit stateChanged; snapshots are still real.
      if (!page.unbindPlayer) page.state = player.getState()
      return this.fireAssetWatcher(page, previousKey)
    }
  }
}

function track(name, extras = {}) {
  return Object.assign({ path: '/userdisk/Music/' + name + '.mp3', name: name + '.mp3', title: name, duration: 30, lyricPath: '/userdisk/Music/' + name + '.lrc' }, extras)
}
function result(text, file = '/mock/lyric.lrc') { return { lines: [{ time: 0, text, trans: '' }], meta: {}, path: file, raw: text } }
function lastLoad(page) { return page.__assetLoads[page.__assetLoads.length - 1] }

/* ---------------- Persisted settings, real drafts and consumers ---------------- */
test('library defaults karaoke off for missing storage and old settings without the field', async () => {
  for (const saved of [undefined, {}, { autoSave: false, showTranslation: false }]) {
    const h = harness(saved)
    const value = await h.lib.loadSettings()
    equal(value.karaokeEnabled, false, 'old or absent setting must not opt in')
    equal(h.writes().length, 0, 'reading/migrating defaults must not save')
    equal(value.autoSave, saved && saved.autoSave === false ? false : true, 'old autosave semantics survive')
  }
})

test('settings data starts off, keeps saved/draft separate and shows the default-off hint', () => {
  const h = harness()
  const page = h.settingsPage()
  equal(page.saved.karaokeEnabled, false, 'saved default')
  equal(page.draft.karaokeEnabled, false, 'draft default')
  check(page.saved !== page.draft, 'draft must not alias saved object')
  equal(page.dirty, false, 'fresh page clean')
  check(page.karaokeHint.includes('关（默认）'), 'default-off help text')
  page.draft.karaokeEnabled = true
  equal(page.saved.karaokeEnabled, false, 'draft cannot silently change saved')
  equal(page.dirty, true, 'karaoke-only change makes draft dirty')
})

const normalizations = [
  ['absent', undefined, false], ['false', false, false], ['true', true, true],
  ['string true', 'true', false], ['string false', 'false', false], ['number 1', 1, false],
  ['number 0', 0, false], ['null', null, false], ['object', {}, false], ['array', [], false]
]
for (const [label, value, expected] of normalizations) {
  test('strict consumer normalization: ' + label, async () => {
    const saved = value === undefined ? {} : { karaokeEnabled: value }
    const h = harness(saved)
    const settingsPage = await h.mountSettings(h.settingsPage())
    equal(settingsPage.saved.karaokeEnabled, expected, 'mounted saved strictly normalized')
    equal(settingsPage.draft.karaokeEnabled, expected, 'mounted draft strictly normalized')
    equal(settingsPage.dirty, false, 'normalized saved/draft are clean')
    const playerPage = await h.mountPlayer(h.playerPage())
    equal(playerPage.karaokeEnabled, expected, 'player mount honors literal true only')
    playerPage.applyLyricSettings({ karaokeEnabled: value, showTranslation: false })
    equal(playerPage.karaokeEnabled, expected, 'settings event consumer strictly normalized')
    equal(playerPage.showTranslation, false, 'translation independently applied')
    h.destroyPlayer(playerPage)
  })
}

test('dirty comparison treats absent and non-boolean values as off', () => {
  const page = harness().settingsPage()
  delete page.saved.karaokeEnabled
  equal(page.dirty, false, 'absent old saved value equals false')
  page.draft.karaokeEnabled = 'true'
  equal(page.dirty, false, 'truthy string is not an enabled change')
  page.draft.karaokeEnabled = true
  equal(page.dirty, true, 'literal true is an enabled change')
  page.saved.karaokeEnabled = true
  equal(page.dirty, false, 'matching literal true is clean')
  page.draft.karaokeEnabled = false
  equal(page.dirty, true, 'turning off is a dirty change too')
})

test('auto-save toggle commits true, persists on reopen and refreshes an already mounted player', async () => {
  const h = harness({ dirs: ['/custom/music'], outputDevice: 'bluealsa', showTranslation: false })
  const settingsPage = await h.mountSettings(h.settingsPage())
  const playerPage = await h.mountPlayer(h.playerPage())
  equal(playerPage.karaokeEnabled, false, 'old settings start disabled')
  await settingsPage.toggleKaraoke()
  equal(settingsPage.draft.karaokeEnabled, true, 'toggle updates draft')
  equal(settingsPage.saved.karaokeEnabled, true, 'commit rereads saved')
  equal(settingsPage.dirty, false, 'auto-saved draft clean')
  equal(h.writes().length, 1, 'one real settings write')
  equal(h.writes()[0].value.karaokeEnabled, true, 'stored exact boolean true')
  equal(h.calls.refresh, 1, 'settings commit invokes real player.refreshSettings')
  equal(h.settingsEvents().length, 1, 'refresh broadcasts settingsChanged')
  equal(playerPage.karaokeEnabled, true, 'mounted player reacts without reopening')
  equal(playerPage.showTranslation, false, 'unrelated translation choice retained')
  equal(h.writes()[0].value.outputDevice, 'bluealsa', 'partial settings preserve unrelated preferences')
  deepEqual(h.writes()[0].value.dirs, ['/custom/music'], 'directory retained')
  check(settingsPage.toast.includes('已自动保存'), 'automatic save feedback')
  const reopened = harness(h.records.get(h.lib.KEY_SETTINGS))
  const reopenedPage = await reopened.mountSettings(reopened.settingsPage())
  equal(reopenedPage.draft.karaokeEnabled, true, 'fresh library/settings VM reads persisted opt-in')
  equal(reopenedPage.dirty, false, 'reopened draft clean')
  h.destroyPlayer(playerPage)
  h.destroySettings(settingsPage)
})

test('auto-save disabling persists false and disables an existing player on settingsChanged', async () => {
  const h = harness({ karaokeEnabled: true })
  const settingsPage = await h.mountSettings(h.settingsPage())
  const playerPage = await h.mountPlayer(h.playerPage())
  await settingsPage.toggleKaraoke()
  equal(settingsPage.draft.karaokeEnabled, false, 'draft off')
  equal(settingsPage.saved.karaokeEnabled, false, 'saved off')
  equal(settingsPage.dirty, false, 'saved off is clean')
  equal(h.writes()[0].value.karaokeEnabled, false, 'disable actually persisted')
  equal(h.settingsEvents()[0].payload.karaokeEnabled, false, 'disable event contains persisted false')
  equal(playerPage.karaokeEnabled, false, 'live player disabled')
  const reopened = harness(h.records.get(h.lib.KEY_SETTINGS))
  equal((await reopened.mountSettings(reopened.settingsPage())).draft.karaokeEnabled, false, 'disable survives fresh VM reopen')
  h.destroyPlayer(playerPage)
})

test('manual enabling changes only draft until the actual save-click method runs', async () => {
  const h = harness({ autoSave: false })
  const settingsPage = await h.mountSettings(h.settingsPage())
  const playerPage = await h.mountPlayer(h.playerPage())
  await settingsPage.toggleKaraoke()
  equal(settingsPage.draft.karaokeEnabled, true, 'manual draft enabled')
  equal(settingsPage.saved.karaokeEnabled, false, 'manual saved still disabled')
  equal(settingsPage.dirty, true, 'unsaved karaoke-only change dirty')
  equal(settingsPage.headHint, '有改动未保存', 'manual save affordance state')
  equal(h.writes().length, 0, 'toggle writes nothing in manual mode')
  equal(h.calls.refresh, 0, 'unsaved change does not refresh player')
  equal(h.settingsEvents().length, 0, 'unsaved change does not emit applied settings')
  equal(playerPage.karaokeEnabled, false, 'unsaved draft cannot enable player')
  equal((await h.lib.loadSettings()).karaokeEnabled, false, 'library still holds old applied value')
  check(settingsPage.toast.includes('待保存'), 'pending-save feedback')
  await settingsPage.onSaveClick()
  equal(h.writes().length, 1, 'save click persists once')
  equal(settingsPage.saved.karaokeEnabled, true, 'save click applied value')
  equal(settingsPage.saved.autoSave, false, 'manual mode itself retained')
  equal(settingsPage.dirty, false, 'save click clears dirty')
  equal(settingsPage.toast, '设置已保存', 'explicit save not accidentally treated as silent')
  equal(playerPage.karaokeEnabled, true, 'save click applies to live player')
  const reopened = harness(h.records.get(h.lib.KEY_SETTINGS))
  const value = await reopened.lib.loadSettings()
  equal(value.karaokeEnabled, true, 'manual opt-in survives fresh library load')
  equal(value.autoSave, false, 'manual mode survives fresh library load')
  h.destroyPlayer(playerPage)
})

test('manual disabling remains pending until save click, then false survives reopen', async () => {
  const h = harness({ autoSave: false, karaokeEnabled: true })
  const settingsPage = await h.mountSettings(h.settingsPage())
  const playerPage = await h.mountPlayer(h.playerPage())
  await settingsPage.toggleKaraoke()
  equal(settingsPage.draft.karaokeEnabled, false, 'manual draft off')
  equal(settingsPage.saved.karaokeEnabled, true, 'saved value still on')
  equal(playerPage.karaokeEnabled, true, 'unsaved off cannot change live setting')
  equal(h.writes().length, 0, 'manual off not written yet')
  await settingsPage.onSaveClick()
  equal(h.writes()[0].value.karaokeEnabled, false, 'manual disabling saved as exact false')
  equal(playerPage.karaokeEnabled, false, 'saved manual off applied')
  const reopened = harness(h.records.get(h.lib.KEY_SETTINGS))
  equal((await reopened.mountSettings(reopened.settingsPage())).draft.karaokeEnabled, false, 'manual off survives reopen')
  h.destroyPlayer(playerPage)
})

test('manual double toggle restores clean draft without any persistence or refresh', async () => {
  const h = harness({ autoSave: false })
  const page = await h.mountSettings(h.settingsPage())
  await page.toggleKaraoke()
  equal(page.dirty, true, 'first toggle dirty')
  await page.toggleKaraoke()
  equal(page.dirty, false, 'second toggle restores original value')
  equal(h.writes().length, 0, 'neither toggle writes')
  equal(h.calls.refresh, 0, 'neither toggle applies')
})

test('turning auto-save back on commits a previously pending karaoke draft', async () => {
  const h = harness()
  const settingsPage = await h.mountSettings(h.settingsPage())
  const playerPage = await h.mountPlayer(h.playerPage())
  await settingsPage.toggleAutoSave()
  equal(h.writes().length, 1, 'auto-save off itself persists immediately')
  equal(h.writes()[0].value.autoSave, false, 'auto-save off persisted')
  await settingsPage.toggleKaraoke()
  equal(h.writes().length, 1, 'karaoke change remains pending')
  equal(playerPage.karaokeEnabled, false, 'pending change not applied')
  await settingsPage.toggleAutoSave()
  equal(h.writes().length, 3, 'auto-save on patch then full draft commit')
  equal(h.writes()[2].value.karaokeEnabled, true, 'pending karaoke draft committed')
  equal(settingsPage.saved.karaokeEnabled, true, 'saved reread enabled')
  equal(settingsPage.dirty, false, 'auto-save reenable clears pending dirty')
  equal(playerPage.karaokeEnabled, true, 'reenable applies pending setting to player')
  h.destroyPlayer(playerPage)
})

test('real player.refreshSettings emits loaded settings independently of engine initialization', async () => {
  const h = harness()
  const page = await h.mountPlayer(h.playerPage())
  await h.lib.saveSettings({ karaokeEnabled: true, showTranslation: false })
  equal(page.karaokeEnabled, false, 'saving library alone does not fabricate an event')
  await h.player.refreshSettings()
  equal(h.settingsEvents().length, 1, 'actual refresh emits settingsChanged')
  equal(h.settingsEvents()[0].payload.karaokeEnabled, true, 'actual event value')
  equal(page.karaokeEnabled, true, 'real emitter reaches component listener')
  equal(page.showTranslation, false, 'refresh also updates translation')
  h.destroyPlayer(page)
})

test('player mount/onShow reload settings and teardown unsubscribes both real listeners', async () => {
  const h = harness({ karaokeEnabled: true, showTranslation: false })
  const page = await h.mountPlayer(h.playerPage())
  equal(page.karaokeEnabled, true, 'mount honors saved opt-in')
  equal(page.showTranslation, false, 'mount honors saved translation')
  equal(h.subscribers.settingsChanged, 1, 'mount subscribes settings')
  equal(h.subscribers.stateChanged, 1, 'mount subscribes player state')
  await h.lib.saveSettings({ karaokeEnabled: false, showTranslation: true })
  await page.onShow()
  equal(page.karaokeEnabled, false, 'onShow rereads setting even without refresh event')
  equal(page.showTranslation, true, 'onShow rereads translation')
  h.destroyPlayer(page)
  equal(h.subscribers.settingsChanged, 0, 'teardown unsubscribes settings')
  equal(h.subscribers.stateChanged, 0, 'teardown unsubscribes player state')
  equal(page.unbindSettings, null, 'settings unbinder cleared')
  equal(page.unbindPlayer, null, 'state unbinder cleared')
  await h.lib.saveSettings({ karaokeEnabled: true, showTranslation: false })
  await h.player.refreshSettings()
  equal(page.karaokeEnabled, false, 'destroyed page no longer receives settings')
  equal(page.showTranslation, true, 'destroyed translation also unchanged')
  h.destroyPlayer(page)
  equal(h.subscribers.settingsChanged, 0, 'repeated teardown cannot unsubscribe twice')
})

test('late settings load after teardown cannot re-enable karaoke', async () => {
  const h = harness()
  const page = await h.mountPlayer(h.playerPage())
  const gate = deferred()
  h.setPageLoadSettings(() => gate.promise)
  const pending = page.refreshLyricSettings()
  h.destroyPlayer(page)
  gate.resolve({ karaokeEnabled: true, showTranslation: false })
  await pending
  equal(page.karaokeEnabled, false, 'disposed page ignores late settings')
  equal(page.showTranslation, true, 'disposed page ignores late translation')
})

/* ---------------- Resource-key watchers and async generation races ---------------- */
test('late lyricPath arrives while paused: real snapshot/update event triggers asset watcher', async () => {
  const song = track('late', { lyricPath: '', cover: 'existing-cover' })
  const h = harness({}, { readLyrics: item => item.lyricPath ? result('late lyrics', item.lyricPath) : result('', '') })
  await h.player.setPlaylist([song], 0, false)
  const page = await h.mountPlayer(h.playerPage())
  const before = page.trackAssetKey
  equal(page.state.index, 0, 'starts at index zero')
  equal(page.state.isPlaying, false, 'no polling required for late lyrics')
  equal(h.calls.reads.length, 1, 'initial asset read')
  const fired = await h.publishAssets(page, song, item => { item.lyricPath = '/cache/late.yrc' })
  equal(fired, true, 'actual watcher called because resource key changed')
  await lastLoad(page)
  check(page.trackAssetKey !== before, 'late lyric path changes key without index change')
  equal(page.state.lyricPath, '/cache/late.yrc', 'player snapshot surfaces late path')
  equal(page.lyricPath, '/cache/late.yrc', 'late path displayed')
  equal(page.lyrics[0].text, 'late lyrics', 'late lyrics displayed while paused')
  equal(page.state.index, 0, 'asset update does not change index')
  equal(h.calls.reads.length, 2, 'late update reads again')
  h.destroyPlayer(page)
})

test('same-path revision update preserves visible lyrics while async replacement is pending', async () => {
  const song = track('revision', { cover: 'existing-cover', __lyricRevision: 0 })
  const h = harness({}, { readLyrics: () => result('old visible', song.lyricPath) })
  await h.player.setPlaylist([song], 0, false)
  const page = await h.mountPlayer(h.playerPage())
  const oldLines = page.lyrics
  const oldPath = page.lyricPath
  const oldKey = page.trackAssetKey
  const gate = deferred()
  h.setReadLyrics(() => gate.promise)
  await h.publishAssets(page, song, item => { item.__lyricRevision = 1 })
  check(page.trackAssetKey !== oldKey, 'same lyric path + new revision changes key')
  equal(page.state.lyricRevision, 1, 'real player snapshot includes revision')
  equal(page.lyrics, oldLines, 'pending same-track update does not clear or replace visible array')
  equal(page.lyricPath, oldPath, 'pending same-track update does not clear visible path')
  equal(h.calls.reads.length, 2, 'revision re-read starts')
  gate.resolve(result('updated visible', song.lyricPath))
  await lastLoad(page)
  equal(page.lyrics[0].text, 'updated visible', 'new revision replaces old after it resolves')
  await page.onShow()
  equal(h.calls.reads.length, 2, 'unchanged completed key is not reread onShow')
  h.destroyPlayer(page)
})

test('position, progress and index alone do not change the asset key or reload lyrics', async () => {
  const song = track('position', { cover: 'existing-cover' })
  const h = harness({}, { readLyrics: () => result('steady') })
  await h.player.setPlaylist([song], 0, false)
  const page = await h.mountPlayer(h.playerPage())
  const oldKey = page.trackAssetKey
  await h.player.seek(7)
  equal(page.state.position, 7, 'real stateChanged listener receives position')
  equal(h.fireAssetWatcher(page, oldKey), false, 'position does not dirty resource key')
  page.state.index = 4
  page.state.progress = 75
  equal(page.trackAssetKey, oldKey, 'index/progress not part of asset identity')
  equal(h.calls.reads.length, 1, 'no read on unrelated state changes')
  h.destroyPlayer(page)
})

test('same-index new track uses path identity, clears old lyrics and loads new assets', async () => {
  const first = track('same-index-a', { cover: 'first-cover' })
  const second = track('same-index-b', { cover: 'second-cover' })
  const h = harness({}, { readLyrics: item => result(item.title, item.lyricPath) })
  await h.player.setPlaylist([first], 0, true)
  const page = await h.mountPlayer(h.playerPage())
  equal(page.lyrics[0].text, first.title, 'first lyrics visible')
  const gate = deferred()
  h.setReadLyrics(() => gate.promise)
  equal(await h.switchTrack(page, second), true, 'real watcher runs for new path even at same index')
  equal(page.state.index, 0, 'new playlist still at same index zero')
  equal(page.state.track, second, 'real stateChanged listener now has second track')
  equal(page.lyrics.length, 0, 'actual track switch clears previous lyrics while pending')
  equal(page.lyricPath, '', 'actual track switch clears previous lyric path')
  gate.resolve(result('second lyrics', second.lyricPath))
  await lastLoad(page)
  equal(page.lyrics[0].text, 'second lyrics', 'new track lyrics applied')
  h.destroyPlayer(page)
  await h.player.dispose()
})

test('stale readLyrics completion for previous track cannot overwrite newer lyrics or start old cover load', async () => {
  const first = track('stale-read-a')
  const second = track('stale-read-b')
  const firstGate = deferred()
  const secondGate = deferred()
  const h = harness({}, {
    readLyrics: item => item === first ? firstGate.promise : secondGate.promise,
    resolveCover: item => item === second ? 'fresh-cover' : 'stale-cover'
  })
  await h.player.setPlaylist([first], 0, true)
  const page = h.playerPage()
  const mounting = h.mountPlayer(page)
  await flush()
  equal(h.calls.reads.length, 1, 'first read actually pending')
  await h.switchTrack(page, second)
  secondGate.resolve(result('newest lyrics', second.lyricPath))
  await lastLoad(page)
  equal(page.lyrics[0].text, 'newest lyrics', 'new request completes first')
  equal(page.state.cover, 'fresh-cover', 'new track cover applied')
  firstGate.resolve(result('obsolete lyrics', first.lyricPath))
  await mounting
  equal(page.lyrics[0].text, 'newest lyrics', 'obsolete async read cannot replace new lyrics')
  equal(page.lyricPath, second.lyricPath, 'obsolete read cannot replace new path')
  deepEqual(h.calls.covers.map(item => item.path), [second.path], 'obsolete read does not start old cover resolution')
  equal(page.state.cover, 'fresh-cover', 'obsolete read cannot overwrite cover')
  h.destroyPlayer(page)
  await h.player.dispose()
})

test('lyrics render before cover resolution and stale resolveCover cannot overwrite next track', async () => {
  const first = track('stale-cover-a')
  const second = track('stale-cover-b')
  const coverGate = deferred()
  const h = harness({}, {
    readLyrics: item => result(item.title, item.lyricPath),
    resolveCover: item => item === first ? coverGate.promise : 'new-cover'
  })
  await h.player.setPlaylist([first], 0, true)
  const page = h.playerPage()
  const mounting = h.mountPlayer(page)
  await flush()
  equal(page.lyrics[0].text, first.title, 'lyrics applied without awaiting slow cover')
  equal(h.calls.covers.length, 1, 'cover really pending')
  await h.switchTrack(page, second)
  await lastLoad(page)
  equal(page.state.cover, 'new-cover', 'new cover applied')
  coverGate.resolve('old-cover')
  await mounting
  equal(page.state.cover, 'new-cover', 'old cover completion cannot overwrite new state cover')
  equal(second.cover, 'new-cover', 'new track object cover remains correct')
  equal(page.lyrics[0].text, second.title, 'old cover completion cannot disturb new lyrics')
  h.destroyPlayer(page)
  await h.player.dispose()
})

test('generation protects stale read in A -> B -> A even when original/current asset keys match', async () => {
  const first = track('aba-read-a', { cover: 'cover-a' })
  const second = track('aba-read-b', { cover: 'cover-b' })
  const obsolete = deferred()
  const newest = deferred()
  let readsA = 0
  const h = harness({}, { readLyrics: item => item === first ? (++readsA === 1 ? obsolete.promise : newest.promise) : result('B', second.lyricPath) })
  await h.player.setPlaylist([first], 0, true)
  const page = h.playerPage()
  const mounting = h.mountPlayer(page)
  await flush()
  const originalKey = page.trackAssetKey
  await h.switchTrack(page, second)
  await lastLoad(page)
  await h.switchTrack(page, first)
  equal(page.trackAssetKey, originalKey, 'ABA premise: same original and final key')
  equal(readsA, 2, 'fresh A read started after returning')
  newest.resolve(result('new A', first.lyricPath))
  await lastLoad(page)
  obsolete.resolve(result('old A', first.lyricPath))
  await mounting
  equal(page.lyrics[0].text, 'new A', 'generation, not only path/key, rejects obsolete A request')
  h.destroyPlayer(page)
  await h.player.dispose()
})

test('generation protects stale cover in A -> B -> A with the same final key', async () => {
  const first = track('aba-cover-a')
  const second = track('aba-cover-b', { cover: 'cover-b' })
  const obsolete = deferred()
  let coversA = 0
  const h = harness({}, {
    readLyrics: item => result(item.title, item.lyricPath),
    resolveCover: () => ++coversA === 1 ? obsolete.promise : 'fresh-A-cover'
  })
  await h.player.setPlaylist([first], 0, true)
  const page = h.playerPage()
  const mounting = h.mountPlayer(page)
  await flush()
  const originalKey = page.trackAssetKey
  await h.switchTrack(page, second)
  await lastLoad(page)
  await h.switchTrack(page, first)
  await lastLoad(page)
  equal(page.trackAssetKey, originalKey, 'ABA cover premise: final key matches original')
  equal(page.state.cover, 'fresh-A-cover', 'latest A cover applied')
  obsolete.resolve('obsolete-A-cover')
  await mounting
  equal(page.state.cover, 'fresh-A-cover', 'old same-key cover rejected by generation')
  equal(first.cover, 'fresh-A-cover', 'latest track cover cannot be overwritten')
  h.destroyPlayer(page)
  await h.player.dispose()
})

test('teardown cancels pending lyric read and prevents late render/cover/subscription effects', async () => {
  const song = track('disposed-read')
  const gate = deferred()
  const h = harness({}, { readLyrics: () => gate.promise, resolveCover: () => 'late-cover' })
  await h.player.setPlaylist([song], 0, false)
  const page = h.playerPage()
  const mounting = h.mountPlayer(page)
  await flush()
  const generation = page._assetsGeneration
  h.destroyPlayer(page)
  check(page._assetsGeneration > generation, 'destroy invalidates pending generation')
  equal(h.subscribers.settingsChanged, 0, 'settings unsubscribed while read pending')
  equal(h.subscribers.stateChanged, 0, 'player unsubscribed while read pending')
  gate.resolve(result('late discarded'))
  await mounting
  equal(page.lyrics.length, 0, 'disposed page cannot apply late read')
  equal(page.lyricPath, '', 'disposed page cannot apply late path')
  equal(h.calls.covers.length, 0, 'disposed read never starts cover work')
  equal(page.state.cover, '', 'disposed state cover unchanged')
})

test('teardown cancels pending cover completion without changing existing visible lyrics', async () => {
  const song = track('disposed-cover')
  const gate = deferred()
  const h = harness({}, { readLyrics: () => result('visible before teardown'), resolveCover: () => gate.promise })
  await h.player.setPlaylist([song], 0, false)
  const page = h.playerPage()
  const mounting = h.mountPlayer(page)
  await flush()
  const visible = page.lyrics
  equal(visible[0].text, 'visible before teardown', 'read already visible before slow cover')
  h.destroyPlayer(page)
  gate.resolve('late disposed cover')
  await mounting
  equal(page.state.cover, '', 'disposed cover cannot mutate page state')
  equal(song.cover, undefined, 'disposed completion cannot install track cover')
  equal(page.lyrics, visible, 'teardown does not flash existing lyrics')
})

test('failed late same-track update keeps visible lyrics and onShow retries the invalidated key', async () => {
  const song = track('retry', { cover: 'existing-cover' })
  const h = harness({}, { readLyrics: () => result('still visible', song.lyricPath) })
  await h.player.setPlaylist([song], 0, false)
  const page = await h.mountPlayer(h.playerPage())
  const visible = page.lyrics
  const gate = deferred()
  h.setReadLyrics(() => gate.promise)
  await h.publishAssets(page, song, item => { item.__lyricRevision = 1 })
  equal(page.lyrics, visible, 'pending failed update initially retains lyrics')
  gate.reject(new Error('expected lyric test rejection'))
  await lastLoad(page)
  equal(page.lyrics, visible, 'failed update keeps visible array')
  equal(page.lyricPath, song.lyricPath, 'failed update keeps visible path')
  equal(page.lyricAssetKey, '', 'failure permits same-key retry')
  check(h.calls.logs.some(args => args[0] === '[player] load assets failed:'), 'real catch branch observed')
  h.setReadLyrics(() => result('retried successfully', song.lyricPath))
  await page.onShow()
  equal(h.calls.reads.length, 3, 'onShow retries failed revision')
  equal(page.lyrics[0].text, 'retried successfully', 'successful retry replaces visible lyrics')
  h.destroyPlayer(page)
})

test('first-time local sidecar discovery reaches player without invalidating its own resource key', async () => {
  const lyricPath = '/userdisk/Music/初次.YRC'
  const text = '[1000,1000](1000,400,0)你(1400,600,0)好'
  const reads = []
  const song = track('初次', { lyricPath: '', cover: 'existing-cover' })
  const h = harness({ karaokeEnabled: true }, { platform: { fs: {
    async exists(file) { return file === lyricPath },
    async readText(file) { reads.push(file); return text }
  } } })
  await h.player.setPlaylist([song], 0, false)
  const page = await h.mountPlayer(h.playerPage())
  equal(page.lyrics.length, 1, 'first real library read displays lyrics immediately')
  equal(page.lyrics[0].text, '你好', 'complete visible sidecar text')
  equal(page.lyrics[0].words[1].startTime, 1.4, 'genuine word data reaches page')
  equal(page.lyricPath, lyricPath, 'discovered path is returned to consumer')
  equal(song.lyricPath, '', 'read is pure and does not invalidate its resource key')
  equal(page.lyricAssetKey, page.trackAssetKey, 'loaded resource key remains current')
  await page.onShow()
  deepEqual(reads, [lyricPath], 'onShow does not reread an unchanged discovered sidecar')
  h.destroyPlayer(page)
})

/* ---------------- Optional direct library behavior, not parser imitations ---------------- */
test('library readLyrics uses in-memory late lyrics without filesystem or platform calls', async () => {
  const h = harness()
  const lines = [{ time: 1, endTime: 2, text: '你好', trans: 'hello', words: [{ word: '你', startTime: 1, endTime: 1.4 }, { word: '好', startTime: 1.4, endTime: 2 }] }]
  const song = track('in-memory', { lyricPath: '', __lyricLines: lines, __lyricMeta: { ti: '测试' }, __lrcText: '[1000,1000]你(1000,400,0)好(1400,600,0)' })
  const parsed = await h.lib.readLyrics(song)
  equal(parsed.lines, lines, 'real in-memory words/trans are reused without reparsing')
  equal(parsed.lines[0].trans, 'hello', 'translation preserved')
  equal(parsed.lines[0].words[1].startTime, 1.4, 'real word timestamp preserved')
  equal(parsed.meta.ti, '测试', 'in-memory metadata preserved')
  equal(parsed.path, '', 'failed cache-write path may legitimately remain empty')
  equal(parsed.raw, song.__lrcText, 'raw cache text preserved')
  equal(h.calls.platform, 0, 'in-memory path works without native file capability')
})

test('library discovers uppercase YRC sidecar and reads genuine per-word timestamps', async () => {
  const lyricPath = '/userdisk/Music/副歌.YRC'
  const text = '[1000,1000](1000,400,0)你(1400,600,0)好'
  const exists = []
  const reads = []
  const h = harness({}, { platform: { fs: {
    async exists(file) { exists.push(file); return file === lyricPath },
    async readText(file) { reads.push(file); return text }
  } } })
  const song = track('副歌', { lyricPath: '' })
  const parsed = await h.lib.readLyrics(song)
  equal(parsed.path, lyricPath, 'uppercase sidecar discovered')
  equal(song.lyricPath, '', 'discovered path is returned without mutating observed track')
  equal(parsed.raw, text, 'UTF-8 source preserved')
  equal(parsed.lines[0].text, '你好', 'actual parser produces full visible text')
  deepEqual(parsed.lines[0].words.map(word => [word.word, word.startTime, word.endTime]), [['你', 1, 1.4], ['好', 1.4, 2]], 'actual per-word timestamps read from sidecar')
  deepEqual(reads, [lyricPath], 'only discovered sidecar read')
  check(exists.includes('/userdisk/Music/副歌.lrc'), 'LRC candidate tried first')
  check(exists.includes(lyricPath), 'uppercase YRC candidate actually probed')
})

test('library reads ordinary LRC as full-line lyrics without manufacturing word timestamps', async () => {
  const lyricPath = '/userdisk/Music/plain.lrc'
  const text = '[00:01.00]普通歌词\n[00:01.00]translation\n[00:03.00]下一句'
  let probes = 0
  const h = harness({}, { platform: { fs: { async exists() { probes++; return false }, async readText(file) { equal(file, lyricPath, 'explicit sidecar read'); return text } } } })
  const parsed = await h.lib.readLyrics(track('plain', { lyricPath }))
  equal(probes, 0, 'explicit known path does not probe every extension')
  equal(parsed.lines.length, 2, 'ordinary lines parsed')
  equal(parsed.lines[0].text, '普通歌词', 'full line visible')
  equal(parsed.lines[0].trans, 'translation', 'translation merged by real LRC parser')
  check(parsed.lines.every(line => !line.words), 'ordinary LRC never becomes fake per-word karaoke')
})

test('new word lift persists independently, respects manual save and switches a live player', async () => {
  for (const autoSave of [true, false]) {
    const h = harness({ autoSave, karaokeEnabled: !autoSave })
    const page = await h.mountPlayer(h.playerPage())
    const settings = await h.mountSettings(h.settingsPage())
    equal(page.wordLiftEnabled, false, 'older preference records default to off')
    await settings.toggleWordLift()
    equal(settings.draft.wordLiftEnabled, true, 'new switch enables the draft')
    equal(page.wordLiftEnabled, autoSave, 'only a saved setting reaches the player')
    if (!autoSave) {
      equal(settings.dirty, true, 'only-new-switch change enables Save')
      await settings.onSaveClick()
    }
    equal(page.wordLiftEnabled, true, 'new renderer is applied live')
    const reopened = harness(h.records.get(h.lib.KEY_SETTINGS))
    const restored = await reopened.mountSettings(reopened.settingsPage())
    equal(restored.draft.wordLiftEnabled, true, 'preference survives reopen')
    await settings.toggleWordLift()
    if (!autoSave) await settings.onSaveClick()
    equal(page.wordLiftEnabled, false, 'new renderer switches off live')
    equal(page.karaokeEnabled, !autoSave, 'original mode preference survives both switches')
    h.destroyPlayer(page)
    h.destroySettings(settings)
    reopened.destroySettings(restored)
  }
})

test('supplemental template wiring uses the exact requested label, actual toggle and player prop', () => {
  const settingsSource = fs.readFileSync(path.join(SRC, SETTINGS_FILE), 'utf8')
  const playerSource = fs.readFileSync(path.join(SRC, PLAYER_FILE), 'utf8')
  check(/<setting-card\b[^>]*item="启用卡拉ok歌词"/.test(settingsSource), 'karaoke control has the expected label')
  check(/@click="toggleKaraoke"/.test(settingsSource), 'template invokes tested toggleKaraoke method')
  check(/<toggle :checked="draft\.karaokeEnabled"/.test(settingsSource), 'switch renders actual draft')
  check(/v-if="needsSave"[^>]*class="settings-save-button"/.test(settingsSource) &&
    /return !this\.draft\.autoSave && this\.dirty/.test(settingsSource), 'manual save visible only for unsaved changes')
  check(/@click="onSaveClick\(\)"/.test(settingsSource), 'manual save uses tested zero-argument click method')
  check(/:karaoke-enabled="karaokeEnabled"/.test(playerSource), 'player passes applied setting to LyricPanel')
  const h = harness()
  deepEqual(Object.keys(h.playerComponent.watch), ['trackAssetKey'], 'resource watcher is wired, not old index-only watcher')
})

async function main() {
  let passed = 0
  let failed = 0
  const failures = []
  for (const item of tests) {
    const before = assertions
    let deadline
    try {
      await Promise.race([
        Promise.resolve().then(item.run),
        new Promise((resolve, reject) => { deadline = setTimeout(() => reject(new Error('Test timed out after 5000ms')), 5000) })
      ])
      passed++
      console.log('OK   ' + item.name + ' (' + (assertions - before) + ' assertions)')
    } catch (error) {
      failed++
      failures.push({ name: item.name, error })
      console.error('FAIL ' + item.name + '\n' + (error.stack || error))
    } finally { clearTimeout(deadline) }
  }
  console.log('\n[test-karaoke-settings] ' + passed + '/' + tests.length + ' tests passed; ' + assertions + ' assertions; ' + failed + ' failures')
  if (failures.length) {
    console.error('Failing scenarios: ' + failures.map(value => value.name).join('; '))
    process.exitCode = 1
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1 })

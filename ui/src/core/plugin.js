/**
 * 音源插件对象 —— 沙箱执行 + 方法包装 + 缓存策略。
 *
 * 协议与 MusicFree 保持一致（插件作者无需改动）：
 *
 *   module.exports = {
 *     platform, version, srcUrl, cacheControl, primaryKey, userVariables,
 *     supportedSearchType, defaultSearchType,
 *     search(query, page, type), getMediaSource(musicItem, quality),
 *     getLyric(musicItem), getMusicInfo(musicBase),
 *     importMusicSheet(urlLike), getMusicSheetInfo(sheetItem, page),
 *     getTopLists(), getTopListDetail(topListItem, page), ...
 *   }
 *
 * 沙箱注入（对齐 MusicFree 的 mountPlugin）：
 *
 *   new Function("'use strict'; return function(require, __musicfree_require, module, exports, console, env, process){…}")
 *     (require, require, module, module.exports, console, env, process)
 *
 * 与原生宿主的三处差异（都在这里收敛，插件无感）：
 *   1. 没有 MMKV / RNFS —— 由 adapter/storage.js、adapter/http.js 顶上；
 *   2. 网络要走 custom.Fetch —— 由 adapter/axios.js 顶上；
 *   3. 没有 React Native 的播放器 —— 由 core/trackQueue.js 接（本文件不碰播放）。
 *
 * 本文件**只依赖 adapter 层**，不碰应用已有的播放/页面逻辑。
 */
import { createRequire } from '../adapter/require.js'
import { installPolyfills, polyfillValues } from './polyfills.js'

/** 插件状态机 */
export const PLUGIN_STATE = {
  Initializing: 'Initializing',
  Loading: 'Loading',
  Mounted: 'Mounted',
  Error: 'Error'
}

/**
 * 支持的方法名（与 MusicFree 一致）。
 *
 * 歌单那三个（`importMusicSheet` / `getMusicSheetInfo` / `getTopLists`）
 * 原本就在列表里、但一直没有调用方 —— 歌单页做出来后它们才真正被用上。
 */
export const PLUGIN_METHODS = [
  'search', 'getMediaSource', 'getMusicInfo', 'getLyric',
  'getAlbumInfo', 'getMusicSheetInfo', 'getArtistWorks',
  'getTopLists', 'getTopListDetail', 'importMusicSheet', 'importMusicItem'
]

/** 搜不到可重试的错误码（与 MusicFree 同名，插件按它判断） */
export const NOT_RETRY_CODE = 'NOT RETRY'

/** 媒体源缓存：key -> { url, headers, userAgent, quality, at } */
const mediaCache = Object.create(null)
const MEDIA_CACHE_TTL_MS = 30 * 60 * 1000

function nowMs() {
  return new Date().getTime()
}

/** 条目身份：按插件声明的 primaryKey 拼（默认 ['id']） */
export function itemCacheKey(item, quality) {
  if (!item || typeof item !== 'object') return ''
  const keys = Array.isArray(item.__primaryKey) && item.__primaryKey.length ? item.__primaryKey : ['id']
  const parts = []
  for (let i = 0; i < keys.length; i++) {
    const value = item[keys[i]]
    parts.push(value === undefined || value === null ? '' : String(value))
  }
  const id = parts.join('|') || String(item.id === undefined ? '' : item.id)
  if (!id) return ''
  return (item.platform ? item.platform + '::' : '') + id + '::' + String(quality || 'standard')
}

export function clearMediaCache() {
  const keys = Object.keys(mediaCache)
  for (let i = 0; i < keys.length; i++) delete mediaCache[keys[i]]
  return keys.length
}

export function getMediaCacheSize() {
  return Object.keys(mediaCache).length
}

/**
 * 读插件返回里的「到底了没有」（`isEnd`）。
 *
 * **默认是 true，不是 false** —— 这是 MusicFree 协议的约定：
 * 不写 `isEnd` 就表示「这一页就是最后一页」（见官方协议文档的
 * `isEnd` 条目：「不传时默认为 true」）。
 *
 * 起因（真事）：原来两处都写成 `!!(result && result.isEnd)` ——
 * 插件没返回这个字段时算出 `false`，等于告诉界面「后面还有」。
 * 症状很隐蔽：搜索/歌单页会一直显示「加载更多」，点下去又发一次请求、
 * 拿到同一页、再拼一次 —— 列表越滚越长全是重复项，而且永远不结束。
 * 网易云那种老插件会显式返回 `isEnd`，所以只在「不写这个字段」的插件上翻车。
 *
 * 取「缺失＝到最后一页」还有一层安全考虑：真要分页的插件一定会自己写
 * `isEnd`（它们靠这个翻页），所以这个默认值不会把正常插件截断，
 * 却能把「忘了写」的插件从死循环里救出来。
 */
function readIsEnd(result) {
  if (!result || typeof result !== 'object') return true
  if (result.isEnd === undefined || result.isEnd === null) return true
  return result.isEnd === true
}

/**
 * 造一个插件实例。
 *
 * @param {Object} options
 *   - {string} code       插件源码（已转译成 ES2019，不能出现可选链与空值合并）
 *   - {string} platform   插件标识（也用于存储/缓存前缀）
 *   - {Object} [userVariables] 用户变量（Cookie 之类）
 *   - {Object} [define]   宿主侧的插件元信息（hash / file / enabled / stub）
 *   - {string} [appVersion] 宿主版本（process.env.appVersion）
 */
export function createPlugin(options) {
  const opts = options || {}
  const platform = String(opts.platform || (opts.define && opts.define.platform) || 'unknown')

  const plugin = {
    /* ---------- 元信息 ---------- */
    platform: platform,
    hash: (opts.define && opts.define.hash) || '',
    file: (opts.define && opts.define.file) || '',
    version: String((opts.define && opts.define.version) || ''),
    srcUrl: String((opts.define && opts.define.srcUrl) || ''),
    author: '',
    description: '',
    cacheControl: 'cache',
    primaryKey: ['id'],
    supportedSearchType: ['music'],
    defaultSearchType: 'music',
    userVariables: opts.userVariables || {},

    /* ---------- 状态 ---------- */
    state: PLUGIN_STATE.Initializing,
    error: '',
    instance: null,
    methods: Object.create(null),

    /** 插件是否声明了某个方法 */
    hasMethod: function (name) {
      return typeof plugin.methods[name] === 'function'
    },

    /** 已挂载的插件里，实际支持哪些方法（懒加载时用来省一次读盘） */
    supportedMethods: function () {
      const out = []
      for (let i = 0; i < PLUGIN_METHODS.length; i++) {
        if (plugin.hasMethod(PLUGIN_METHODS[i])) out.push(PLUGIN_METHODS[i])
      }
      return out
    },

    /**
     * 立即执行插件代码（幂等）。
     * 失败不抛出，而是落到 Error 状态并把原因留在 `error` 里 ——
     * 坏插件不该把整个音源列表带崩。
     */
    mount: function () {
      if (plugin.state === PLUGIN_STATE.Mounted && plugin.instance) return plugin
      if (plugin.state === PLUGIN_STATE.Loading) return plugin

      plugin.state = PLUGIN_STATE.Loading
      plugin.error = ''

      try {
        const code = String(opts.code || '')
        if (!code.trim()) throw new Error('插件代码为空')

        /*
         * 执行插件之前先把引擎缺的全局对象补上。
         *
         * 插件是照 React Native 写的，会直接用 `URLSearchParams` / `URL` /
         * `TextEncoder` 这些东西；本机引擎是 QuickJS 20200705，
         * 少了就当场抛 `'URLSearchParams' is not defined` ——
         * 那个错误看起来像「插件坏了」，其实是引擎少东西（真机上就是这么踩的）。
         * 补丁是幂等的，且**只补缺的**。
         */
        const polyfilled = installPolyfills()
        if (polyfilled.length) {
          console.log('[plugin] 已补运行时缺口: ' + polyfilled.join(', '))
        }
        /*
         * 再以**函数参数**的形式注一遍（见 polyfills.js 的 polyfillValues）：
         * 参数会遮蔽同名全局，所以哪怕运行时不让写 globalThis，插件也一定看得见。
         */
        const poly = polyfillValues()

        const module = { exports: {} }
        const require = createRequire({
          /* 宿主额外提供的：插件可直接拿存储（MusicFree 没有这个，是可选增强） */
          storage: opts.storage
        })
        const env = {
          getUserVariables: function () { return plugin.userVariables || {} },
          userVariables: plugin.userVariables || {}
        }
        const process = {
          platform: 'linux',
          env: { appVersion: String(opts.appVersion || '1.1.1') },
          nextTick: function (fn) { setTimeout(fn, 0) }
        }
        const logger = {
          log: function () { log('log', arguments) },
          info: function () { log('info', arguments) },
          warn: function () { log('warn', arguments) },
          error: function () { log('error', arguments) },
          debug: function () {}
        }

        function log(level, args) {
          const parts = []
          for (let i = 0; i < args.length; i++) parts.push(formatArg(args[i]))
          console.log('[plugin:' + platform + '] ' + parts.join(' '))
        }

        /*
         * MusicFree 的沙箱签名，原样照搬（插件里可能用到 __musicfree_require）。
         *
         * 注意这里是**两层**：外层 new Function 返回内层函数，必须再调一次内层，
         * 插件代码才会执行。第一版只调了外层 —— 返回值被丢掉，module.exports
         * 永远是空的，于是所有插件都报「缺少 platform 字段」。
         * （test-core.js 里那 4 条断言就是专门盯这一步的。）
         *
         * 后面那串参数是**运行时补丁**（URLSearchParams / URL / TextEncoder …）。
         * 插件的代码体在内层函数里，参数会遮蔽同名全局 —— 所以无论运行时
         * 允不允许写 globalThis，插件都一定看得见它们。
         * 真机上报过 `リ-QQ: 'URLSearchParams' is not defined`，就是缺这个。
         */
        const factory = new Function(
          "'use strict';\n" +
          'return function(require, __musicfree_require, module, exports, console, env, process,' +
          ' URL, URLSearchParams, TextEncoder, TextDecoder, btoa, atob, crypto) {\n' +
          code +
          '\n};'
        )
        const sandbox = factory()
        sandbox(require, require, module, module.exports, logger, env, process,
          poly.URL, poly.URLSearchParams, poly.TextEncoder, poly.TextDecoder, poly.btoa, poly.atob,
          poly.crypto)

        const exported = module.exports
        if (!exported || typeof exported !== 'object') {
          throw new Error('插件没有导出对象（module.exports 为空）')
        }
        if (!exported.platform) {
          throw new Error('插件缺少必填的 platform 字段')
        }

        plugin.instance = exported
        plugin.platform = String(exported.platform)
        plugin.version = String(exported.version || plugin.version || '')
        plugin.srcUrl = String(exported.srcUrl || plugin.srcUrl || '')
        plugin.author = String(exported.author || '')
        plugin.description = String(exported.description || '')
        plugin.cacheControl = exported.cacheControl === 'no-cache' || exported.cacheControl === 'no-store'
          ? exported.cacheControl : 'cache'
        plugin.primaryKey = Array.isArray(exported.primaryKey) && exported.primaryKey.length
          ? exported.primaryKey : ['id']
        plugin.supportedSearchType = Array.isArray(exported.supportedSearchType) && exported.supportedSearchType.length
          ? exported.supportedSearchType : ['music']
        plugin.defaultSearchType = exported.defaultSearchType || plugin.supportedSearchType[0]

        /* 只搬运协议里列出的方法，别把插件里的任意字段都挂上来 */
        const methods = Object.create(null)
        for (let i = 0; i < PLUGIN_METHODS.length; i++) {
          const name = PLUGIN_METHODS[i]
          if (typeof exported[name] === 'function') methods[name] = exported[name].bind(exported)
        }
        plugin.methods = methods

        plugin.state = PLUGIN_STATE.Mounted
      } catch (err) {
        plugin.state = PLUGIN_STATE.Error
        plugin.error = (err && err.message) ? err.message : String(err)
      }
      return plugin
    },

    /** 懒加载：没挂载就先挂上（调用方不用关心） */
    ensureMounted: function () {
      if (plugin.state !== PLUGIN_STATE.Mounted) plugin.mount()
      return plugin.state === PLUGIN_STATE.Mounted
    },

    /** 统一的调用入口：捕获异常、记录日志，不让插件错误冒到 UI 层 */
    call: async function (method, args) {
      if (!plugin.ensureMounted()) {
        throw new Error('插件未加载成功：' + (plugin.error || '未知原因'))
      }
      const fn = plugin.methods[method]
      if (typeof fn !== 'function') {
        throw new Error('插件 ' + plugin.platform + ' 没有实现 ' + method)
      }
      try {
        return await fn.apply(null, args || [])
      } catch (err) {
        const message = (err && err.message) ? err.message : String(err)
        console.log('[plugin:' + plugin.platform + '] ' + method + ' 失败: ' + message)
        throw err
      }
    },

    /**
     * 取媒体源 —— 五级回退，与 MusicFree 对齐：
     *   1. 本地缓存的 URL 命中（且 cacheControl === 'cache'）→ 直接用；
     *   2. 插件 getMediaSource 解析；
     *   3. 兜底用条目里带的 qualities[quality].url；
     *   4. 失败重试一次（抛 NOT RETRY 的除外）；
     *   5. 成功的结果按策略写回缓存。
     */
    getMediaSource: async function (musicItem, quality) {
      const item = musicItem || {}
      const q = quality || 'standard'
      const key = itemCacheKey(item, q)

      if (key && plugin.cacheControl === 'cache') {
        const hit = mediaCache[key]
        if (hit && hit.url && (nowMs() - hit.at) < MEDIA_CACHE_TTL_MS) {
          return { url: hit.url, headers: hit.headers, userAgent: hit.userAgent, quality: hit.quality, fromCache: true }
        }
      }

      async function tryPlugin() {
        if (!plugin.hasMethod('getMediaSource')) return null
        const result = await plugin.call('getMediaSource', [item, q])
        if (result && result.url) return result
        return null
      }

      function fromQualities() {
        const qualities = item.qualities || {}
        const entry = qualities[q] || qualities.standard || qualities.high || qualities.super || qualities.low
        if (entry && entry.url) return { url: entry.url, quality: q }
        return null
      }

      let source = null
      let lastError = null

      /* 第 2 级 */
      try {
        source = await tryPlugin()
      } catch (err) {
        lastError = err
        const code = err && err.code
        /* 第 4 级：重试一次（NOT RETRY 不重试） */
        if (code !== NOT_RETRY_CODE) {
          try {
            source = await tryPlugin()
          } catch (retryErr) {
            lastError = retryErr
          }
        }
      }

      /* 第 3 级：条目自带的 url */
      if (!source) source = fromQualities()

      if (!source) {
        const err = new Error('没有取到播放地址' + (lastError ? '：' + ((lastError && lastError.message) || lastError) : ''))
        err.code = 'NO_MEDIA_SOURCE'
        throw err
      }

      /* 第 5 级：写回缓存 */
      if (key && plugin.cacheControl === 'cache' && source.url) {
        mediaCache[key] = {
          url: source.url,
          headers: source.headers || null,
          userAgent: source.userAgent || '',
          quality: source.quality || q,
          at: nowMs()
        }
      }
      return source
    },

    /** 搜索（返回 { isEnd, data } ） */
    search: async function (query, page, type) {
      const searchType = type || plugin.defaultSearchType || 'music'
      const result = await plugin.call('search', [String(query || ''), Number(page) || 1, searchType])
      const data = plugin.tagItems((result && Array.isArray(result.data)) ? result.data : [])
      return { isEnd: readIsEnd(result), data: data, platform: plugin.platform, searchType: searchType }
    },

    /** 歌词：保留插件原始返回形态，由 lrcParser 统一选择逐字原文与翻译。 */
    getLyric: async function (musicItem) {
      if (!plugin.hasMethod('getLyric')) return null
      if (musicItem && typeof musicItem === 'object') musicItem.__primaryKey = plugin.primaryKey
      const result = await plugin.call('getLyric', [musicItem])
      // 不能在这里只挑 rawLrc：会丢掉字符串返回值及 qrc/yrc/ttml 等逐字字段。
      return result || null
    },

    /**
     * 从一条链接导入歌单（MusicFree 协议的 `importMusicSheet(urlLike)`）。
     *
     * 插件的实现千差万别（网易云认自己的 playlist?id=、QQ 认 disstid…），
     * 而且**谁也不认识别人的链接**，所以这个方法的用法是「每个插件都试一遍」：
     * 返回空数组的插件不算成功，让调用方去问下一个。
     *
     * 返回的条目**必须补 platform 与主键声明** —— 播放时靠 platform 反查插件，
     * 缺了它这条曲目就成了一首「找不到归属」的歌。
     */
    importMusicSheet: async function (urlLike) {
      if (!plugin.hasMethod('importMusicSheet')) return []
      const result = await plugin.call('importMusicSheet', [String(urlLike == null ? '' : urlLike)])
      const list = Array.isArray(result) ? result : []
      return plugin.tagItems(list)
    },

    /**
     * 歌单详情（分页）。`sheetItem` 通常是 importMusicSheet / getTopLists 给出的对象。
     * @returns {Promise<{isEnd:boolean, sheetItem:Object|null, data:Array}>}
     */
    getMusicSheetInfo: async function (sheetItem, page) {
      if (!plugin.hasMethod('getMusicSheetInfo')) {
        return { isEnd: true, sheetItem: sheetItem || null, data: [] }
      }
      const item = sheetItem && typeof sheetItem === 'object' ? sheetItem : {}
      item.__primaryKey = plugin.primaryKey
      const result = await plugin.call('getMusicSheetInfo', [item, Number(page) > 0 ? Number(page) : 1])
      const data = (result && Array.isArray(result.musicList)) ? result.musicList : []
      return {
        isEnd: readIsEnd(result),
        sheetItem: (result && result.sheetItem) || null,
        data: plugin.tagItems(data)
      }
    },

    /** 榜单目录（`getTopLists()`，一次给全，没有分页） */
    getTopLists: async function () {
      if (!plugin.hasMethod('getTopLists')) return []
      const result = await plugin.call('getTopLists', [])
      return Array.isArray(result) ? result : []
    },

    /**
     * 给插件吐出来的条目补上归属信息（platform + 主键声明）。
     * 与 search 里那段是同一件事，抽出来是因为歌单那条路也要用。
     */
    tagItems: function (list) {
      const out = []
      const items = Array.isArray(list) ? list : []
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (!item || typeof item !== 'object') continue
        if (!item.platform) item.platform = plugin.platform
        item.__primaryKey = plugin.primaryKey
        out.push(item)
      }
      return out
    }
  }

  return plugin
}

function formatArg(value) {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch (err) {
    return String(value)
  }
}

export default createPlugin

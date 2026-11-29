/**
 * 音源商店 —— 读清单、装插件、卸插件。
 *
 * ## 它不做什么
 *
 * 商店**不托管插件**。地址默认指向 `https://musicfree.furina1314.top`
 * （PHP + MySQL 站点，代码在仓库 `server/plugin-store/php/`），也可以改成自己的站点。
 * 这样：
 *   - 谁想分享插件，登录商店网页上传一个 `.js` 就行；
 *   - 地址是明面上的设置项，用户随时能改、能清空。
 *
 * ## 只认两样东西
 *
 *   1. `<地址>/manifest.json` —— 一份 JSON 清单（见下）；
 *   2. 清单里每个 `file`（或绝对地址 `url`）指向的 **.js 插件源码**。
 *
 * 清单格式（`plugins` 也可以是顶层数组）：
 *
 * ```json
 * {
 *   "name": "老周的插件店",
 *   "plugins": [
 *     { "name": "示例音源", "file": "abc123.js", "version": "1.0.0",
 *       "author": "某人", "description": "一句话", "size": 12345,
 *       "sha256": "可选，给了就校验" }
 *   ]
 * }
 * ```
 *
 * ## 安全检查（都在 `parseManifest` 里）
 *
 *   - `file` 只允许 `[A-Za-z0-9][A-Za-z0-9._-]{0,79}.js` —— 没有 `/`、没有 `..`，
 *     拼到地址后面**不可能**跳到别的目录；
 *   - 绝对地址（`url`）必须是 http(s)；
 *   - 清单条目数封顶 `STORE_MAX_PLUGINS`，文本长度封顶 `STORE_MAX_BYTES`；
 *   - 名字去掉换行、截断到 40 字（列表里是要直接显示的）。
 *
 * 插件代码本身仍在应用沙箱里跑（`core/plugin.js` 的挂载流程），
 * 商店只负责「把源码搬进来」，装之前照样要过一次合法性检查。
 */

import { httpRequest } from '../adapter/http.js'
import {
  installPluginFromUrl,
  uninstallPlugin,
  getManagerInfo,
  refresh as refreshPluginManager
} from '../core/pluginManager.js'

/** 清单文件名（服务端也就这么一个约定） */
export const STORE_MANIFEST = 'manifest.json'

/** 读清单的超时（秒） */
export const STORE_TIMEOUT = 12

/** 清单最多认多少个插件（防止有人塞一份几万条的清单把列表撑爆） */
export const STORE_MAX_PLUGINS = 60

/** 清单文本的最大字节数 */
export const STORE_MAX_BYTES = 512 * 1024

/** 文件名白名单：没有斜杠、没有点点，拼到 URL 后面只能落在同一层 */
export const STORE_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.js$/

/**
 * 地址白名单：`http(s)://host[:port][/path][/]`。
 *
 * 故意**不接受** `file://`、`javascript:`、带用户名密码的 URL，
 * 也不接受空串 —— 空串的含义是「还没配」，由调用方自己判。
 */
const STORE_URL_RE = /^https?:\/\/[A-Za-z0-9._~%-]+(:\d{1,5})?(\/[A-Za-z0-9._~%\/-]*)?$/i

/** 把用户输入收拾成可用地址（认不出来就返回 ''） */
export function normalizeStoreUrl(raw) {
  let url = String(raw === undefined || raw === null ? '' : raw).trim()
  if (!url) return ''
  /* 允许「只写主机:端口」——补上 http:// 更像人话 */
  if (!/^[a-z]+:\/\//i.test(url)) url = 'http://' + url
  if (!STORE_URL_RE.test(url)) return ''
  return url.replace(/\/+$/, '')
}

/** 清单地址 = 商店地址 + `/manifest.json` */
export function manifestUrl(base) {
  const root = normalizeStoreUrl(base)
  return root ? root + '/' + STORE_MANIFEST : ''
}

/** 插件地址：给了绝对 `url` 就用它，否则用 `<地址>/<file>` */
export function pluginUrl(base, entry) {
  const item = entry || {}
  const absolute = String(item.url || '').trim()
  if (absolute) return /^https?:\/\//i.test(absolute) ? absolute : ''
  const root = normalizeStoreUrl(base)
  const file = String(item.file || '')
  if (!root || !STORE_FILE_RE.test(file)) return ''
  return root + '/' + file
}

/** 字节数 → 「1.2 KB」这种；不认识就返回空串 */
export function formatSize(bytes) {
  const n = Number(bytes)
  if (!isFinite(n) || n <= 0) return ''
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (Math.round(n / 102.4) / 10) + ' KB'
  return (Math.round(n / 104857.6) / 10) + ' MB'
}

/** 去掉换行/多余空白，截到 40 字（列表里要一行放下） */
function cleanText(value, limit) {
  const text = String(value === undefined || value === null ? '' : value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  const max = Number(limit) > 0 ? Number(limit) : 40
  return text.length > max ? text.slice(0, max) : text
}

/** 文件名去扩展名，给没写 name 的插件兜个底 */
function baseName(file) {
  return String(file || '').replace(/\.js$/i, '')
}

/**
 * 解析清单。**永不抛异常**，坏清单一律 `{ ok: false, error }`。
 *
 * 返回 `{ ok, name, plugins: [{name, file, url, version, author, description, size, sha256}], skipped, error }`
 */
export function parseManifest(text) {
  const out = { ok: false, name: '', plugins: [], skipped: 0, error: '' }
  const body = typeof text === 'string' ? text : ''
  if (!body.trim()) {
    out.error = '清单是空的'
    return out
  }
  if (body.length > STORE_MAX_BYTES) {
    out.error = '清单太大（超过 ' + Math.round(STORE_MAX_BYTES / 1024) + ' KB）'
    return out
  }

  let parsed = null
  try {
    parsed = JSON.parse(body)
  } catch (err) {
    out.error = '清单不是合法 JSON（' + ((err && err.message) || '解析失败') + '）'
    return out
  }

  const list = Array.isArray(parsed)
    ? parsed
    : (parsed && Array.isArray(parsed.plugins) ? parsed.plugins : null)
  if (!list) {
    out.error = '清单里没有 plugins 数组'
    return out
  }

  out.ok = true
  out.name = cleanText(parsed && parsed.name, 24)

  const seen = {}
  const limit = Math.min(list.length, STORE_MAX_PLUGINS)
  for (let i = 0; i < limit; i++) {
    const raw = list[i]
    if (!raw || typeof raw !== 'object') { out.skipped++; continue }

    const file = String(raw.file || '').trim()
    const absolute = String(raw.url || '').trim()
    const hasFile = STORE_FILE_RE.test(file)
    const hasAbs = /^https?:\/\//i.test(absolute)
    /* 两个来源都没有 / 文件名不合法 → 跳过（不报错，整份清单还能用） */
    if (!hasFile && !hasAbs) { out.skipped++; continue }

    const name = cleanText(raw.name, 40) || baseName(file) || '未命名插件'
    const key = name + '|' + (hasFile ? file : absolute)
    if (seen[key]) { out.skipped++; continue }
    seen[key] = true

    out.plugins.push({
      name: name,
      file: hasFile ? file : '',
      url: hasAbs ? absolute : '',
      version: cleanText(raw.version, 16),
      author: cleanText(raw.author, 24),
      description: cleanText(raw.description, 60),
      size: Number(raw.size) > 0 ? Number(raw.size) : 0,
      sha256: cleanText(raw.sha256, 64).toLowerCase()
    })
  }

  if (out.plugins.length === 0) {
    out.ok = false
    out.error = '清单里没有可用的插件'
  }
  return out
}

/**
 * 拉清单（GET `<地址>/manifest.json`）。
 *
 * 返回 `{ ok, name, plugins, skipped, error }`，与 `parseManifest` 同形，
 * 方便 UI 只用一种判法。
 */
export async function fetchManifest(base) {
  const url = manifestUrl(base)
  if (!url) return { ok: false, name: '', plugins: [], skipped: 0, error: '商店地址没填或格式不对' }

  let res = null
  try {
    res = await httpRequest({ url: url, method: 'GET', timeout: STORE_TIMEOUT, headers: { Accept: 'application/json' } })
  } catch (err) {
    return { ok: false, name: '', plugins: [], skipped: 0, error: '连不上商店：' + ((err && err.message) || err) }
  }

  /* 原生链路的返回形状归一过（normalizeResponse），这里只认 status/ok/body */
  const status = Number(res && res.status) || 0
  const body = res && typeof res.body === 'string' ? res.body : ''
  if (!body && !(res && res.ok)) {
    return { ok: false, name: '', plugins: [], skipped: 0, error: '商店没有响应（' + (status || '超时') + '）' }
  }
  if (status && (status < 200 || status >= 300)) {
    return { ok: false, name: '', plugins: [], skipped: 0, error: '商店返回 HTTP ' + status }
  }
  return parseManifest(body)
}

/**
 * 装其中一个条目。
 *
 * `onStage(text)` 会收到「正在下载…」这类进度文案（设置页把它显示在提示行里）。
 * 返回 `{ ok, platform, duplicated, error }` —— 与 `installPluginFromUrl` 同形。
 */
export async function installEntry(base, entry, onStage) {
  const stage = typeof onStage === 'function' ? onStage : function () {}
  const url = pluginUrl(base, entry)
  if (!url) return { ok: false, platform: '', duplicated: false, error: '这个条目的下载地址不合法' }
  stage('开始下载 ' + ((entry && entry.name) || '插件'))
  try {
    const result = await installPluginFromUrl(url, { onStage: stage })
    return result || { ok: false, platform: '', duplicated: false, error: '安装没有返回结果' }
  } catch (err) {
    return { ok: false, platform: '', duplicated: false, error: (err && err.message) || String(err) }
  }
}

/** 卸载（按平台名）。商店列表里「已经装过」的那一栏用它。 */
export async function uninstallPlatform(platform) {
  const name = String(platform || '')
  if (!name) return false
  try {
    const ok = await uninstallPlugin(name)
    return ok !== false
  } catch (err) {
    return false
  }
}

/** 已装的平台名集合（`{ 平台名: 版本 }`），用来在列表里标「已安装」 */
export function installedMap() {
  const map = {}
  let info = null
  try {
    info = getManagerInfo()
  } catch (err) {
    return map
  }
  const list = (info && info.plugins) || []
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    if (!item || !item.platform) continue
    if (item.missing === true) continue
    map[item.platform] = item.version || ''
  }
  return map
}

/** 装完刷一次内存里的插件实例（让首页立刻能搜到新音源） */
export async function reload() {
  try {
    await refreshPluginManager()
    return true
  } catch (err) {
    return false
  }
}

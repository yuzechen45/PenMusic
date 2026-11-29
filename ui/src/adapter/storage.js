/**
 * 音源插件的持久化 —— 同步外观 + 异步落盘（MMKV 的替代品）。
 *
 * MusicFree 插件里常见写法是**同步**读写（`storage.getString('cookie')`），
 * 因为原宿主用的是 MMKV。这台设备没有 MMKV，只有 Promise 形式的存储接口，
 * 所以这里做一层「内存为真、落盘异步」的 KV：
 *
 *   - 读：一律走内存 Map（同步返回，插件无感）；
 *   - 写：立刻改内存 + 标记脏，**防抖 300ms** 合并成一次整块写入
 *     （整块写是原子的，省得一个键写一半掉电变成半截 JSON）；
 *   - 底座直接复用应用自己的 services/store.js —— 那套已经踩过
 *     「系统存储写不进去 → 兜底到文件 → 再不行只留内存」的坑，不必重写。
 *
 * 插件之间的隔离用 `namespaced(prefix)`：每个插件一个前缀，
 * 免得两个插件都用 'cookie' 互相覆盖。
 */
import * as store from '../services/store.js'

const BLOB_KEY = 'mlp_plugin_kv_v1'
const FLUSH_DELAY_MS = 300

let cache = Object.create(null)
let loaded = false
let dirty = false
let flushTimer = null
let durable = true
let lastError = ''

/** 从底座读一次整块数据（幂等） */
export async function load() {
  if (loaded) return cache
  try {
    const saved = await store.getJson(BLOB_KEY, null)
    if (saved && typeof saved === 'object') {
      cache = Object.assign(Object.create(null), saved)
    }
    durable = store.storeBackend() !== 'memory'
  } catch (err) {
    lastError = (err && err.message) ? err.message : String(err)
    console.log('[adapter/storage] 读取失败，本次会话只留在内存:', lastError)
    durable = false
  }
  loaded = true
  return cache
}

async function flushNow() {
  if (!dirty) return
  dirty = false
  try {
    await store.setJson(BLOB_KEY, cache)
    durable = store.storeBackend() !== 'memory'
  } catch (err) {
    lastError = (err && err.message) ? err.message : String(err)
    durable = false
    console.log('[adapter/storage] 写入失败:', lastError)
  }
}

/** 防抖落盘；force=true 立刻写（页面卸载/关键写之后用） */
export function flush(force) {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (force) return flushNow()
  flushTimer = setTimeout(function () {
    flushTimer = null
    flushNow()
  }, FLUSH_DELAY_MS)
  return Promise.resolve()
}

/** 存储状态（诊断用）：能不能持久化、最近一次错误 */
export function getStorageInfo() {
  return {
    durable: durable,
    backend: store.storeBackend(),
    keys: Object.keys(cache).length,
    error: lastError
  }
}

function readValue(key, fallback) {
  const name = String(key)
  if (cache[name] === undefined) return fallback
  return cache[name]
}

/**
 * 造一个 KV 实例（可带前缀做隔离）。
 * @param {string} [prefix] 键前缀，例如插件 platform 名
 */
export function createStorage(prefix) {
  const lead = prefix ? String(prefix) + '::' : ''

  function fullKey(key) {
    return lead + String(key)
  }

  return {
    /** 前缀（诊断用） */
    prefix: lead,

    getString: function (key, fallback) {
      const value = readValue(fullKey(key), fallback === undefined ? '' : fallback)
      return typeof value === 'string' ? value : (value === undefined || value === null ? '' : String(value))
    },
    getNumber: function (key, fallback) {
      const value = Number(readValue(fullKey(key), fallback === undefined ? 0 : fallback))
      return isFinite(value) ? value : 0
    },
    getBoolean: function (key, fallback) {
      const value = readValue(fullKey(key), fallback === undefined ? false : fallback)
      return value === true || value === 'true' || value === 1
    },
    getObject: function (key, fallback) {
      const value = readValue(fullKey(key), fallback === undefined ? null : fallback)
      if (value === null || value === undefined) return fallback === undefined ? null : fallback
      if (typeof value === 'string') {
        try {
          return JSON.parse(value)
        } catch (err) {
          return fallback === undefined ? null : fallback
        }
      }
      return value
    },
    contains: function (key) {
      return cache[fullKey(key)] !== undefined
    },
    set: function (key, value) {
      cache[fullKey(key)] = value
      dirty = true
      flush(false)
      return true
    },
    setObject: function (key, value) {
      return this.set(key, value)
    },
    delete: function (key) {
      delete cache[fullKey(key)]
      dirty = true
      flush(false)
      return true
    },
    /** 只列出本前缀下的键（去掉前缀，插件看到的是自己的键名） */
    getAllKeys: function () {
      const keys = Object.keys(cache)
      const out = []
      for (let i = 0; i < keys.length; i++) {
        if (!lead) {
          out.push(keys[i])
        } else if (keys[i].indexOf(lead) === 0) {
          out.push(keys[i].slice(lead.length))
        }
      }
      return out
    },
    clear: function () {
      const keys = Object.keys(cache)
      for (let i = 0; i < keys.length; i++) {
        if (!lead || keys[i].indexOf(lead) === 0) delete cache[keys[i]]
      }
      dirty = true
      flush(false)
      return true
    }
  }
}

/** 默认实例（无前缀） */
const storage = createStorage('')
export default storage

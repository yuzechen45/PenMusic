/**
 * axios 兼容层 —— 音源插件写的是 `require('axios')`，这里给它一个够用的 axios。
 *
 * 对齐的是 MusicFree 插件的实际用法（不是 axios 全部功能）：
 *   - `axios.get(url, config)` / `axios.post(url, data, config)`
 *   - `config.headers` / `config.params` / `config.timeout` / `config.responseType`
 *   - 返回 `res.data`（**按 content-type 自动 JSON.parse**）、`res.status`、`res.headers`
 *   - 失败时 throw 的对象长得像 axios 错误：`err.response` / `err.config` / `err.message`
 *   - `axios.interceptors.request.use()` / `.response.use()`（插件常用它注入 Cookie/UA）
 *   - `axios.create(config)` 造一个带默认值的实例（网易云那类插件会这么干）
 *
 * 底座是 adapter/http.js 的传输阶梯（custom.Fetch 异步优先），
 * 所以插件**不需要知道**这台机器没有 window/fetch/XHR。
 */
import { httpRequest, getTransportInfo } from './http.js'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** params 序列化（axios 的默认行为：数组用同名重复键，对象用 [key] 展开） */
export function serializeParams(params) {
  if (!params) return ''
  const parts = []
  const keys = Object.keys(params)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    const value = params[key]
    if (value === undefined || value === null) continue
    if (Array.isArray(value)) {
      for (let j = 0; j < value.length; j++) {
        parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(value[j]))
      }
    } else if (isPlainObject(value)) {
      const inner = Object.keys(value)
      for (let j = 0; j < inner.length; j++) {
        parts.push(encodeURIComponent(key + '[' + inner[j] + ']') + '=' + encodeURIComponent(value[inner[j]]))
      }
    } else {
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(value))
    }
  }
  return parts.join('&')
}

function joinUrl(url, params) {
  const query = serializeParams(params)
  if (!query) return url
  return url + (url.indexOf('?') >= 0 ? '&' : '?') + query
}

/** 按 content-type 决定要不要 JSON.parse（axios 的默认 transformResponse） */
export function parseBody(body, contentType) {
  if (typeof body !== 'string' || body === '') return body
  const type = String(contentType || '').toLowerCase()
  const looksJson = type.indexOf('json') >= 0 ||
    /^\s*[\[{]/.test(body)
  if (!looksJson) return body
  try {
    return JSON.parse(body)
  } catch (err) {
    /* 服务端偶尔给个坏 JSON：原样返回字符串，让插件自己去处理 */
    return body
  }
}

/** 头名大小写不敏感地取一个头 */
export function pickHeader(headers, name) {
  if (!headers) return ''
  const lower = String(name).toLowerCase()
  if (headers[lower] !== undefined) return headers[lower]
  const keys = Object.keys(headers)
  for (let i = 0; i < keys.length; i++) {
    if (String(keys[i]).toLowerCase() === lower) return headers[keys[i]]
  }
  return ''
}

/** set-cookie 多条（\n 连接）→ 数组；单条 → 单元素数组（对齐 MusicFree 的拦截器写法） */
export function splitSetCookie(value) {
  if (!value) return []
  const text = String(value)
  if (text.indexOf('\n') >= 0) return text.split('\n').filter(Boolean)
  return [text]
}

/**
 * 默认实例（插件直接 require('axios') 拿到的就是它）。
 *
 * **它必须自己能被调用**，不能只挂方法。原因在插件的打包方式：
 * MusicFree 插件基本都是 TypeScript + Babel 压出来的，里面写 `axios({...})`
 * 会编译成 `(0, _axios.default)({...})`，再加上 Babel 的 interop
 * （`_interopRequireDefault` 对没有 `__esModule` 的模块是
 * `{ default: obj }`）—— 于是**运行时就是在把整个 axios 当函数调**。
 * 只挂 `.get` / `.request` 的话，插件第一句请求就炸
 * `(0, _Zw.default) is not a function`，而且**离开插件上下文完全看不出是谁**。
 * 真机上就是这么翻的车（元力QQ 插件，见 README §20.16）。
 *
 * 对齐 axios 的真实行为：`axios(config)` 等价于 `axios.request(config)`，
 * 所以这里把它造成函数再挂方法；`create()` 出来的实例同样要是可调用的。
 */
function createAxios(defaultConfig) {
  const defaults = Object.assign({
    timeout: 10,
    headers: {},
    responseType: 'json',
    method: 'GET'
  }, defaultConfig || {})

  const requestInterceptors = []
  const responseInterceptors = []

  function mergeConfig(config) {
    const merged = Object.assign({}, defaults, config || {})
    merged.headers = Object.assign({}, defaults.headers || {}, (config && config.headers) || {})
    return merged
  }

  async function dispatch(config) {
    /* 请求拦截器：插件在这里塞 Cookie / UA */
    let cfg = config
    for (let i = 0; i < requestInterceptors.length; i++) {
      const handler = requestInterceptors[i]
      try {
        const next = handler(cfg)
        if (next) cfg = next
      } catch (err) {
        throw buildError(err, cfg)
      }
    }

    let body = cfg.data
    const headers = Object.assign({}, cfg.headers)
    if (isPlainObject(body)) {
      body = JSON.stringify(body)
      if (!pickHeader(headers, 'content-type')) headers['Content-Type'] = 'application/json'
    }

    const url = joinUrl(String(cfg.url), cfg.params)

    let response
    try {
      response = await httpRequest({
        url: url,
        method: String(cfg.method || 'GET').toUpperCase(),
        headers: headers,
        body: typeof body === 'string' ? body : '',
        timeout: Number(cfg.timeout) > 0 ? Number(cfg.timeout) : 10,
        followRedirects: cfg.followRedirects !== false
      })
    } catch (err) {
      throw buildError(err, cfg)
    }

    const contentType = pickHeader(response.headers, 'content-type')
    const isJsonWanted = String(cfg.responseType || 'json').toLowerCase() !== 'text'
    const result = {
      data: isJsonWanted ? parseBody(response.body, contentType) : response.body,
      status: response.status,
      statusText: String(response.status),
      headers: response.headers,
      config: cfg,
      request: { transport: getTransportInfo() }
    }

    /* 响应拦截器：插件在这里解包 / 抛业务错误 */
    let finalResult = result
    for (let i = 0; i < responseInterceptors.length; i++) {
      try {
        const next = responseInterceptors[i](finalResult)
        if (next) finalResult = next
      } catch (err) {
        throw buildError(err, cfg, result)
      }
    }

    /* axios 默认把非 2xx 当错误抛出 */
    if (!response.ok && cfg.validateStatus !== false) {
      const err = new Error('Request failed with status code ' + response.status)
      err.config = cfg
      err.response = finalResult
      throw err
    }

    return finalResult
  }

  function buildError(err, config, response) {
    if (err && err.response) return err
    const wrapped = err instanceof Error ? err : new Error(String(err && err.message ? err.message : err))
    wrapped.config = config
    if (response) wrapped.response = response
    return wrapped
  }

  /*
   * 造一个**可调用**的 axios：`axios(config)` 与 `axios.request(config)` 等价。
   * 注意不能用箭头函数：下面要往它身上挂属性，而且插件可能 `new` 它。
   */
  function axios(config) {
    return dispatch(mergeConfig(config))
  }

  axios.defaults = defaults
  axios.getTransportInfo = getTransportInfo
  axios.interceptors = {
    request: {
      use: function (onFulfilled) { requestInterceptors.push(onFulfilled); return requestInterceptors.length - 1 },
      eject: function (id) { if (id >= 0) requestInterceptors.splice(id, 1) },
      clear: function () { requestInterceptors.length = 0 }
    },
    response: {
      use: function (onFulfilled) { responseInterceptors.push(onFulfilled); return responseInterceptors.length - 1 },
      eject: function (id) { if (id >= 0) responseInterceptors.splice(id, 1) },
      clear: function () { responseInterceptors.length = 0 }
    }
  }
  axios.request = function (config) {
    return dispatch(mergeConfig(config))
  }
  axios.get = function (url, config) {
    return dispatch(mergeConfig(Object.assign({}, config || {}, { url: url, method: 'GET' })))
  }
  axios.delete = function (url, config) {
    return dispatch(mergeConfig(Object.assign({}, config || {}, { url: url, method: 'DELETE' })))
  }
  axios.head = function (url, config) {
    return dispatch(mergeConfig(Object.assign({}, config || {}, { url: url, method: 'HEAD' })))
  }
  axios.post = function (url, data, config) {
    return dispatch(mergeConfig(Object.assign({}, config || {}, { url: url, method: 'POST', data: data })))
  }
  axios.put = function (url, data, config) {
    return dispatch(mergeConfig(Object.assign({}, config || {}, { url: url, method: 'PUT', data: data })))
  }
  axios.patch = function (url, data, config) {
    return dispatch(mergeConfig(Object.assign({}, config || {}, { url: url, method: 'PATCH', data: data })))
  }
  axios.create = function (config) {
    return createAxios(Object.assign({}, defaults, config || {}))
  }
  /*
   * `axios.default` 指回自己：有些插件写成 `require('axios').default(...)`
   * （或者 `(0, _axios.default)` 的产物落在对象上），指回自己这两条路都通。
   */
  axios.default = axios

  return axios
}

/** 默认实例（插件直接 require('axios') 拿到的就是它） */
const axios = createAxios()
export default axios

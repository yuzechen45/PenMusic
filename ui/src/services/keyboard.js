/**
 * 系统输入法桥接（页内调用版本）。
 *
 * 官方文档（「系统输入法调用方法（有道输入法 youdao-im）」）的做法是
 * **在当前页面直接调起**：
 *
 *   const g = new globalModule.Global()
 *   g.textEditFinished.on(handler)           // 通道一：Global 信号
 *   $falcon.on('textEditFinished', handler)  // 通道二：falcon 事件（备用）
 *   g.startTextEdit(JSON.stringify(config))
 *   // 回调里 off 掉两个订阅并 resolve
 *
 * 早期版本走的是「跳转到专用键盘页 → 调起 → closeTextEdit → $page.finish()」，
 * 在真机上直接闪退 —— 文档里既没有 closeTextEdit，也不涉及页面跳转，
 * 说明那套流程超出了原生层的预期。现在完全按文档来。
 *
 * 若固件没有 `global` 模块（老机型），返回 unsupported，由界面改用内置键盘。
 */

import { getPlatform } from './platform.js'

/** 回传载荷里可能承载文本的字段名（按文档给的顺序）。 */
const TEXT_KEYS = [
  'contents', 'jsonData', 'text', 'inputText',
  'currentText', 'content', 'data', 'result', 'value'
]

function findText(node, depth) {
  if (depth > 3) return ''
  if (node === null || node === undefined) return ''
  if (typeof node !== 'object') return ''
  for (let i = 0; i < TEXT_KEYS.length; i++) {
    const v = node[TEXT_KEYS[i]]
    if (v === undefined || v === null) continue
    if (typeof v === 'string') return v
    const nested = findText(v, depth + 1)
    if (nested) return nested
  }
  return ''
}

function isCanceled(node) {
  if (!node || typeof node !== 'object') return false
  return !!(node.editCanceled || node.canceled || node.cancel)
}

/** 归一化回调参数（可能是 FalconEvent / JSON 字符串 / 纯文本 / uuid）。 */
function extractFromArgs(args) {
  const list = args || []
  for (let i = 0; i < list.length; i++) {
    let value = list[i]
    // 解包 FalconEvent 包装 { type, timestamp, data }
    if (value && typeof value === 'object' && 'data' in value) value = value.data
    if (value === null || value === undefined) continue

    if (typeof value === 'string') {
      // 形如 32 位 hex 的 uuid 不是文本，跳过
      if (/^[0-9a-fA-F]{32}$/.test(value)) continue
      try {
        const parsed = JSON.parse(value)
        if (parsed && typeof parsed === 'object') {
          const text = findText(parsed, 0)
          if (text || isCanceled(parsed) || parsed.editConfirmed !== undefined) {
            return {
              matched: true,
              text: text,
              canceled: isCanceled(parsed) || parsed.editConfirmed === false
            }
          }
          continue
        }
      } catch (err) {
        // 非 JSON，按纯文本处理
      }
      return { matched: true, text: value, canceled: false }
    }

    if (typeof value === 'object') {
      const text = findText(value, 0)
      if (text || isCanceled(value) || value.editConfirmed !== undefined) {
        return {
          matched: true,
          text: text,
          canceled: isCanceled(value) || value.editConfirmed === false
        }
      }
    }
  }
  return { matched: false, text: '', canceled: false }
}

/** 是否具备系统输入法能力。 */
export async function hasSystemKeyboard() {
  try {
    const platform = await getPlatform()
    return !!(platform && platform.hasNativeKeyboard)
  } catch (err) {
    return false
  }
}

/**
 * 调起系统输入法并等待结果。
 * @returns {Promise<{ confirmed: boolean, text: string, unsupported: boolean }>}
 *   unsupported 为 true 表示固件没有系统输入法，调用方应改用内置键盘。
 */
export async function openKeyboard(options) {
  const config = {
    inputType: (options && options.inputType) || 'ZhCNPreferred',
    placeholder: (options && options.placeholder) || '',
    autofocus: true,
    maxlength: Number(options && options.maxLength) || 200,
    showCursor: true,
    confirmButtonDisabledOnTextEmpty: false,
    multiLinesEditVisible: true,
    enterButtonText: (options && options.enterButtonText) || '完成'
  }

  let platform = null
  try {
    platform = await getPlatform()
  } catch (err) {
    platform = null
  }

  if (!platform || !platform.hasNativeKeyboard) {
    return { confirmed: false, text: '', unsupported: true }
  }

  return new Promise((resolve) => {
    let settled = false

    let globalInstance = platform.globalInstance
    if (!globalInstance) {
      try {
        globalInstance = platform.KeyboardCtor ? new platform.KeyboardCtor() : null
      } catch (err) {
        globalInstance = null
      }
    }
    if (!globalInstance || typeof globalInstance.startTextEdit !== 'function') {
      resolve({ confirmed: false, text: '', unsupported: true })
      return
    }

    function handler() {
      settle(Array.prototype.slice.call(arguments))
    }

    function falconHandler(event) {
      settle([event])
    }

    function settle(args) {
      if (settled) return
      settled = true
      // 双通道都要及时退订，避免页面销毁后残留回调
      try {
        if (globalInstance.textEditFinished && globalInstance.textEditFinished.off) {
          globalInstance.textEditFinished.off(handler)
        }
      } catch (err) { /* 忽略 */ }
      try {
        $falcon.off('textEditFinished', falconHandler)
      } catch (err) { /* 忽略 */ }

      const result = extractFromArgs(args)
      resolve({
        confirmed: result.matched ? !result.canceled : false,
        text: result.canceled ? '' : (result.text || ''),
        unsupported: false
      })
    }

    try {
      if (globalInstance.textEditFinished && globalInstance.textEditFinished.on) {
        globalInstance.textEditFinished.on(handler)
      }
      $falcon.on('textEditFinished', falconHandler)
    } catch (err) {
      console.log('[keyboard] 订阅输入法回传失败:', err)
    }

    try {
      // 必须传 JSON 字符串：传对象桥接层无法序列化，拉不起键盘
      globalInstance.startTextEdit(JSON.stringify(config))
    } catch (err) {
      console.log('[keyboard] startTextEdit 失败:', err)
      settle([])
    }
  })
}

/** 便捷封装：只关心确认后的文本；取消或不可用返回 null。 */
export async function promptText(options) {
  const result = await openKeyboard(options)
  if (result.unsupported) return null
  return result.confirmed ? result.text : null
}

/**
 * 触摸坐标提取 —— LyricPanel 与 ProgressBar 共用。
 *
 * 为什么要单独一个文件：这两个组件原先各抄了一份「从多个字段兜底取坐标」的代码，
 * 注释里还写着「写法与 XXX 完全一致」——实际上只要有一处改进，另一处就漏了。
 * 现在只有一份实现，两边行为必然一致。
 *
 * 为什么要兜这么多字段：不同固件/渲染器把坐标放在不同的地方，官方文档没写全。
 * 按「最可能是绝对坐标」到「可能是相对坐标」排序：
 *   changedTouches / touches / targetTouches 里的 pageX -> clientX -> screenX -> x
 *   再退到 event.data.*、event.detail.*、最后是事件对象本身。
 *
 * 关键一点：**坐标是绝对还是相对，都不影响「拖动」** ——
 * 拖动只用两点之差，只要一路取到的是同一个字段、同一个坐标系就 1:1 跟手。
 * 只有「点击跳转」才需要绝对坐标，那是 ProgressBar 按布局常量自己算的（见那边的
 * trackGeometry），不依赖这里。
 */

const AXIS_KEYS = {
  x: ['pageX', 'clientX', 'screenX', 'x'],
  y: ['pageY', 'clientY', 'screenY', 'y']
}

/** 从一个「触摸点对象」里取某个轴的值 */
function fromTouch(touch, axis) {
  if (!touch) return NaN
  const keys = AXIS_KEYS[axis]
  for (let i = 0; i < keys.length; i++) {
    const raw = touch[keys[i]]
    if (raw === undefined || raw === null) continue
    const n = Number(raw)
    if (isFinite(n)) return n
  }
  return NaN
}

/** 从 changedTouches / touches 这类列表里取（列表也可能是单个对象） */
function fromList(list, axis) {
  if (!list) return NaN
  const len = Number(list.length) || 0
  if (len > 0) {
    for (let i = 0; i < len; i++) {
      const n = fromTouch(list[i], axis)
      if (isFinite(n)) return n
    }
    return NaN
  }
  return fromTouch(list, axis)
}

/** 取触摸事件的 x / y；取不到返回 NaN */
export function touchAxis(event, axis) {
  if (!event) return NaN

  let n = fromList(event.changedTouches, axis)
  if (isFinite(n)) return n

  n = fromList(event.touches, axis)
  if (isFinite(n)) return n

  n = fromList(event.targetTouches, axis)
  if (isFinite(n)) return n

  const data = event.data
  if (data) {
    n = fromList(data.changedTouches, axis)
    if (isFinite(n)) return n
    n = fromList(data.touches, axis)
    if (isFinite(n)) return n
    n = fromTouch(data, axis)
    if (isFinite(n)) return n
  }

  const detail = event.detail
  if (detail) {
    n = fromTouch(detail, axis)
    if (isFinite(n)) return n
  }

  return fromTouch(event, axis)
}

export function touchX(event) {
  return touchAxis(event, 'x')
}

export function touchY(event) {
  return touchAxis(event, 'y')
}

// Multitouch must use the same point for both axes and preserve both contacts.
export function touchPoints(event, remainingOnly = false) {
  if (!event) return []
  for (const payload of [event, event.data, event.detail]) {
    if (!payload) continue
    const list = payload.touches || payload.targetTouches
    if (list != null) return readPoints(list)
  }
  if (remainingOnly) return []
  for (const payload of [event, event.data, event.detail]) {
    if (!payload) continue
    const points = readPoints(payload.changedTouches || payload)
    if (points.length) return points
  }
  return []
}

function readPoints(list) {
  const result = []
  const points = typeof list.length === 'number' ? list : [list]
  for (let i = 0; i < points.length && result.length < 2; i++) {
    const point = points[i]
    const x = fromTouch(point, 'x')
    const y = fromTouch(point, 'y')
    if (isFinite(x) && isFinite(y)) result.push({ x, y, id: point.identifier })
  }
  return result
}

const MAX_ZOOM = 4
const DRAG_THRESHOLD = 5

function measure(points) {
  const first = points[0]
  if (points.length === 1) return { x: first.x, y: first.y, spacing: 0 }
  const second = points[1]
  const dx = first.x - second.x
  const dy = first.y - second.y
  return {
    x: (first.x + second.x) / 2,
    y: (first.y + second.y) / 2,
    spacing: Math.max(1, Math.sqrt(dx * dx + dy * dy))
  }
}

function clampOffset(value, axisSize, scaledSize) {
  const limit = Math.abs(axisSize - scaledSize) / (2 * axisSize)
  return Math.max(-limit, Math.min(limit, value))
}

export function createVideoGesture(initial = { zoom: 1, x: 0, y: 0 }) {
  let view = initial
  let anchor = null
  let moved = false

  return {
    begin(points) {
      if (!points.length) return
      if (!anchor) moved = false
      if (points.length === 2) moved = true
      anchor = { point: measure(points), view, count: points.length, id: points[0].id }
    },
    move(points, area) {
      if (!anchor || !points.length) return null
      if (points.length !== anchor.count || (points.length === 1 && points[0].id !== anchor.id)) {
        this.begin(points)
        return null
      }
      const point = measure(points)
      const dx = point.x - anchor.point.x
      const dy = point.y - anchor.point.y
      if (!moved && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return null
      moved = true
      const zoom = point.spacing
        ? Math.max(1, Math.min(MAX_ZOOM, anchor.view.zoom * point.spacing / anchor.point.spacing))
        : anchor.view.zoom
      const factor = zoom / anchor.view.zoom
      const x = anchor.view.x * factor + (dx + (1 - factor) * (anchor.point.x - area.w / 2)) / area.w
      const y = anchor.view.y * factor + (dy + (1 - factor) * (anchor.point.y - area.h / 2)) / area.h
      const scale = Math.min(area.w / area.videoW, area.h / area.videoH) * zoom
      view = {
        zoom,
        x: zoom === 1 && point.spacing ? 0 : clampOffset(x, area.w, area.videoW * scale),
        y: zoom === 1 && point.spacing ? 0 : clampOffset(y, area.h, area.videoH * scale)
      }
      return view
    },
    end(remaining) {
      if (remaining.length) this.begin(remaining)
      else anchor = null
      return moved
    },
    cancel() {
      anchor = null
      moved = false
    }
  }
}

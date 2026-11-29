/**
 * 屏幕信息。
 *
 * 注意：**布局不依赖这里读到的数值**。
 * 页面骨架用 `100vw × 100vh`，所有尺寸用 `vh` 表达（见 styles/var.less），
 * 因此即使 $falcon.env 上报的分辨率与实际不符，UI 也不会错位。
 *
 * 本模块只做两件事：
 *   1. 给诊断页展示真实分辨率 / 来源；
 *   2. 给极少数必须是数字型 px 的地方提供换算（例如 <seekbar> 的
 *      track-size / handle-size 是数字参数，不是样式）。
 */

export const DESIGN_WIDTH = 640
export const DESIGN_HEIGHT = 260

function readEnv() {
  try {
    const env = ($falcon && $falcon.env) || {}
    const w = Number(env.screenWidth) || 0
    const h = Number(env.screenHeight) || 0
    if (w > 0 && h > 0) {
      // 竖屏数值自动纠正为横向
      return {
        width: Math.max(w, h),
        height: Math.min(w, h),
        source: 'env'
      }
    }
  } catch (err) {
    console.log('[screen] read env failed:', err)
  }
  return { width: DESIGN_WIDTH, height: DESIGN_HEIGHT, source: 'fallback' }
}

export const LAYOUT = readEnv()

/**
 * 把「屏幕高度的百分比」换算成 px 数字。
 * 仅用于必须传数字的场景，样式一律用 vh。
 */
export function vhToPx(percent) {
  return Math.max(1, Math.round((LAYOUT.height * Number(percent || 0)) / 100))
}

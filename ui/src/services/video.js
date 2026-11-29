/**
 * 视频播放：命令行构造（纯函数，便于测试）。
 *
 * 真机探测的结论（诊断页「视频能力探测」）：
 *   - 显示：weston 在跑（`--tty=2 -B=drm-backend.so`），有 /dev/dri/card*、/dev/mali0、
 *     libEGL/libGLES —— 有真正的显示服务与 GPU；
 *   - 解码：GStreamer 1.0 带 autovideosink / kmssink / waylandsink / videoconvert / playbin，
 *     并且机器上有 `gst-launch-1.0` 与 `gst-play-1.0`；ffmpeg 4.1.3（RK3566，带硬解）；
 *   - 小程序的渲染器**没有实现** `<video>` 组件（探不到，页面也是黑的）。
 *
 * 所以路线定为：**不走渲染器组件，用 exec 拉起系统播放器** ——
 * 与音频（ffmpeg | aplay）是同一套机制，只是这次让 GStreamer 把画面送到 Wayland/KMS。
 *
 * 这个文件只负责「把命令行拼对」，不碰平台：
 *   - 路径要正确转义（素材名里有中文、空格、甚至引号）；
 *   - 显示环境要顺手补上（Weston 的 socket 路径在不同固件上不一样，运行时探测）；
 *   - 后台跑 + 日志落盘，否则会把小程序卡死在这一句 exec 上；
 *   - 带一个兜底 `timeout`，避免播放器把屏幕占住不放。
 */

/** POSIX 单引号转义：' -> '\'' */
export function shellQuote(text) {
  return "'" + String(text == null ? '' : text).replace(/'/g, "'\\''") + "'"
}

/** 日志文件（探测失败时先看它） */
export const VIDEO_LOG = '/tmp/mlp-video.log'

/**
 * 拼「启动系统播放器」的完整命令行。
 *
 * @param {string} path  视频文件路径
 * @param {Object} [options] { log, timeoutSeconds }
 * @returns {string} 一行 shell 命令（交给 FileShell.exec 执行）
 */
export function buildVideoCommand(path, options) {
  const opts = options || {}
  const log = opts.log || VIDEO_LOG
  const seconds = Number(opts.timeoutSeconds) || 900
  const file = shellQuote(path)
  const logQ = shellQuote(log)

  /*
   * 1) 显示环境：优先沿用已有的 XDG_RUNTIME_DIR / WAYLAND_DISPLAY；
   *    没有就自己从常见位置找 Wayland socket（Weston 的 socket 名各固件不同）。
   *    实现在 shell 里做，因为要读文件系统。
   */
  const envPart = [
    'if [ -z "$XDG_RUNTIME_DIR" ]; then export XDG_RUNTIME_DIR=/run/user/0; fi',
    'if [ -z "$WAYLAND_DISPLAY" ]; then',
    '  for f in /run/user/0/wayland-* /run/wayland-* /tmp/wayland-* "$XDG_RUNTIME_DIR"/wayland-*; do',
    '    if [ -e "$f" ]; then export XDG_RUNTIME_DIR="$(dirname "$f")"; export WAYLAND_DISPLAY="$(basename "$f")"; break; fi',
    '  done',
    'fi'
  ].join('\n')

  /*
   * 2) 播放器。两者命令形状**不同**，必须分别拼：
   *      gst-play-1.0  --no-interactive  <普通路径>
   *      gst-launch-1.0 -q playbin uri=<file:// URI>
   *    第一版把参数直接接在 $PLAY 后面，于是 gst-launch 那条变成了
   *    `playbin uri=file:// '/path'` —— 属性与路径被拆成两个参数，起不来。
   *    现在两条各自拼好放进 CMD，再由内层 sh 解析（引号因此能正确还原）。
   *    timeout 存在就套上，避免播放器把屏幕占死；nohup + & 让 exec 立刻返回。
   */
  const playCmd = 'gst-play-1.0 --no-interactive ' + file
  const launchCmd = 'gst-launch-1.0 -q playbin uri=' + shellQuote(toFileUri(path))

  const runPart = [
    'if command -v gst-play-1.0 >/dev/null 2>&1; then',
    '  CMD=' + shellQuote(playCmd),
    '  PLAYER=gst-play-1.0',
    'else',
    '  CMD=' + shellQuote(launchCmd),
    '  PLAYER=gst-launch-1.0',
    'fi',
    'if command -v timeout >/dev/null 2>&1; then CMD="timeout ' + seconds + ' $CMD"; fi',
    'nohup sh -c "$CMD" >' + logQ + ' 2>&1 &',
    'echo "player=$PLAYER pid=$!"'
  ].join('\n')

  return [
    'echo "--- env ---"; echo "XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR WAYLAND_DISPLAY=$WAYLAND_DISPLAY"',
    envPart,
    'echo "--- env after ---"; echo "XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR WAYLAND_DISPLAY=$WAYLAND_DISPLAY"',
    'echo "--- playing: ' + String(path).replace(/"/g, '') + ' ---"',
    runPart,
    'sleep 2',
    'echo "--- log ---"; head -20 ' + logQ + ' 2>&1'
  ].join('\n')
}

/** 停掉所有由本功能拉起的播放器（重进页面时先清一次，避免残留占屏） */
export function buildStopCommand() {
  return [
    'pkill -f gst-play-1.0 2>/dev/null',
    'pkill -f "gst-launch-1.0.*playbin" 2>/dev/null',
    'echo stopped'
  ].join('; ')
}

/**
 * playbin 用 `uri=file://$path`，路径要按 URI 规则处理：
 * 空格与中文在 GStreamer 里可以直接给（它接受原始字节），但空格会截断参数 ——
 * 所以整体用单引号包住（shell 层），URI 前缀只去掉开头的多余斜杠。
 * 这个函数单独抽出来是为了能被测试直接断言。
 */
export function toFileUri(path) {
  const p = String(path == null ? '' : path)
  if (!p) return ''
  if (p.indexOf('file://') === 0) return p
  return 'file://' + (p.charAt(0) === '/' ? p : '/' + p)
}

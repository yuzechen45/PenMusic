/**
 * Shell 探测执行器 —— 诊断页与视频页共用**同一份实现**。
 *
 * 为什么专门抽出来：这个函数里有一行「看着无关紧要、错了却整页空白」的细节 ——
 *
 *   `FileShell.exec()` 返回的是**字符串**，不是 `{ output }` 对象。
 *
 * 诊断页一开始就写对了（`typeof result === 'string' ? result.trim() : …`），
 * 而视频页第一版照着自己的想当然写成了 `result.output || result.stdout`，
 * 结果每条命令都取到空串，界面上只剩【标题】、看不到任何内容 ——
 * 用户报的「视频能力探测不显示任何信息」就是这个。
 *
 * 结论：这类「平台返回值的形状」必须只有一处实现，所以两边都改成调这里。
 * 输出形状沿用诊断页那套 `{ label, value, warn }`（它已经在真机上用过很久）。
 */
import { getPlatform } from './platform.js'

/** 取自带模块的 shell（拿不到返回 null，调用方据此给提示） */
export async function getProbeShell() {
  const platform = await getPlatform()
  const shell = platform && platform.customShell
  if (!shell || typeof shell.exec !== 'function') return null
  return shell
}

/**
 * 跑一条命令，返回它的输出字符串（拿不到 shell 时返回一句说明）。
 * 给「探测」以外的一次性命令用（例如拉起系统播放器、pkill 清理残留进程）。
 */
export async function execShellCommand(command) {
  const shell = await getProbeShell()
  if (!shell) return 'FileShell.exec 不可用（自研模块没加载成功）'
  return runOne(shell, command)
}

/**
 * 供其它服务复用：用已有 shell 句柄跑一条命令，拿到归一化后的文本。
 *
 * 存在的意义是**不要有第二份「exec 返回形状」的实现** —— `bluetooth.js` 需要
 * 反复跑探测命令（拉 bluealsa、读 BlueZ 对象树），如果它自己再写一遍
 * `typeof result === 'string' ? … : result.output`，那个「整页空白」的老 bug
 * 就会在蓝牙链路上重演一次。
 *
 * 与 `execShellCommand` 的区别：这里不自己去找 shell（调用方已经拿到了），
 * 拿不到 shell 时返回 `''` 而不是一句中文说明 —— 探测类调用需要「空 = 没查到」。
 */
export async function execViaShell(shell, command) {
  if (!shell || typeof shell.exec !== 'function') return ''
  return runOne(shell, command)
}

/**
 * 单条命令：把返回值整成字符串。
 * **这里是唯一该懂 exec 返回形状的地方** —— 所以两种形状都认：
 *
 *   - 字符串（这台设备的实际行为，诊断页用了很久）；
 *   - 对象（`{ output }` / `{ stdout }` / `{ data }`，别的版本可能是这样）。
 *
 * 只认一种就会重演那个 bug：视频页原先只认对象，而设备给的是字符串，
 * 于是每条命令都取到空串、整页只剩标题。
 */
async function runOne(shell, command) {
  try {
    const result = await shell.exec(command)
    if (typeof result === 'string') return result.trim()
    if (result === null || result === undefined) return ''
    if (typeof result === 'object') {
      const keys = ['output', 'stdout', 'data', 'text']
      for (let i = 0; i < keys.length; i++) {
        const v = result[keys[i]]
        if (typeof v === 'string') return v.trim()
      }
    }
    return String(result).trim()
  } catch (err) {
    return '执行失败: ' + ((err && err.message) ? err.message : err)
  }
}

/**
 * 依次跑一组命令。
 *
 * @param {Array<[string,string]>} commands [[标签, 命令], …]
 * @param {Object} [options]
 *   - emptyText: 命令无输出时显示什么（默认「（无输出）」）
 *   - maxLength: 单条结果截断长度（默认 900；诊断页存储那条要长一些）
 *   - onProgress: (rows) => void，每跑完一条回调一次，用于边跑边显示
 *   - onRow: (row) => void，同上但只给新增的那条
 * @returns {Promise<Array<{label:string,value:string,warn:boolean}>>}
 */
export async function runProbeCommands(commands, options) {
  const opts = options || {}
  const emptyText = opts.emptyText || '（无输出）'
  const maxLength = Number(opts.maxLength) || 900
  const warnRe = opts.warnRe || /error|not found|cannot|no such|denied|failed|执行失败/i
  /* 命令无输出时要不要标黄（默认要；发声测试传 false） */
  const warnOnEmpty = opts.warnOnEmpty !== false
  const list = commands || []

  const shell = await getProbeShell()
  if (!shell) {
    const row = {
      label: '无法探测',
      value: 'FileShell.exec 不可用（自研模块没加载成功）',
      warn: true
    }
    if (opts.onProgress) opts.onProgress([row])
    return [row]
  }

  const collected = []
  for (let i = 0; i < list.length; i++) {
    const label = list[i][0]
    const command = list[i][1]
    let value = await runOne(shell, command)
    /*
     * 「命令没输出」在两种场景下含义相反，所以做成选项：
     *   - 环境探测（诊断页 / 视频页）：没输出 = 这条没查到东西，该标黄提醒；
     *   - 发声测试：没输出 = 命令没报错，反而是好消息，不该标黄。
     * 这一条也是测试逼出来的：我第一版把「无输出」一律算作不告警，
     * 与诊断页原来的行为（`warn: value === '（无输出）'`）不一致。
     */
    const isEmpty = !value
    if (isEmpty) value = emptyText
    if (value.length > maxLength) value = value.slice(0, maxLength) + ' …'

    const row = {
      label: label,
      value: value,
      warn: (isEmpty && warnOnEmpty) || warnRe.test(value)
    }
    collected.push(row)
    if (opts.onRow) opts.onRow(row)
    if (opts.onProgress) opts.onProgress(collected.slice())
  }
  return collected
}

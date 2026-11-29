/**
 * 应用级耳机按键桥。只订阅本应用真正实现的 native mediaKey topic，
 * 不猜固件事件名，不调用 shell 常驻命令，不让页面各订阅一次。
 */
export function createMediaKeyController(applyCommand) {
  let bridge = null
  let token = null
  let generation = 0
  let tail = Promise.resolve()
  let lifecycle = Promise.resolve()
  let requested = null
  let binding = null
  let disposed = false

  function queueLifecycle(operation) {
    const result = lifecycle.then(operation)
    lifecycle = result.catch(() => false)
    return result
  }

  function invalidate() {
    generation++
    if (bridge && token !== null) {
      try { bridge.off('mediaKey', token) } catch (err) { /* 退出时忽略 */ }
    }
    token = null
  }

  async function detach() {
    const old = bridge
    invalidate()
    bridge = null
    if (!old) return
    try { await old.stopMediaKeys() } catch (err) { /* 退出时忽略 */ }
  }

  return {
    bind(raw) {
      if (disposed || !raw || typeof raw.on !== 'function' || typeof raw.off !== 'function' ||
          typeof raw.startMediaKeys !== 'function' || typeof raw.stopMediaKeys !== 'function') {
        return Promise.resolve(false)
      }
      // 同一次启动没完成时也复用 Promise，不提前报告「已启动」。
      if (requested === raw && binding) return binding
      const result = queueLifecycle(async () => {
        if (disposed) return false
        if (bridge === raw && token !== null) return true
        await detach()
        if (disposed) return false
        bridge = raw
        const at = generation
        try {
          token = raw.on('mediaKey', (payload) => {
            if (disposed || at !== generation) return
            let event = payload
            if (typeof event === 'string') {
              try { event = JSON.parse(event) } catch (err) { return }
            }
            const command = event && event.command
            if (command !== 'play' && command !== 'pause' && command !== 'toggle') return
            // 连按严格排队；上一条失败也不能阻塞后续命令。
            tail = tail.then(() => {
              if (disposed || at !== generation) return false
              return applyCommand(command, event)
            }).catch((err) => {
              console.log('[mediaKeys] command failed:', err && err.message)
              return false
            })
          })
          if (await raw.startMediaKeys() === false) {
            await detach()
            return false
          }
          // dispose 在 pending start 期间发生：随后排队的 detach 必须最后执行。
          return !disposed && bridge === raw && at === generation
        } catch (err) {
          console.log('[mediaKeys] bind failed:', err && err.message)
          await detach()
          return false
        }
      })
      requested = raw
      binding = result
      result.then((ok) => {
        if (!ok && binding === result) { requested = null; binding = null }
      })
      return result
    },

    async status() {
      await lifecycle
      if (disposed || !bridge || typeof bridge.getMediaKeyState !== 'function') {
        return { supported: false, running: false, devices: 0, error: '当前音频模块无耳机按键监听（旧版 .so、系统引擎或已退出）' }
      }
      try { return await bridge.getMediaKeyState() } catch (err) {
        return { supported: true, running: false, devices: 0, error: (err && err.message) || String(err) }
      }
    },

    dispose() {
      if (disposed) return lifecycle
      disposed = true
      // 立即拦截旧事件；原生 stop 则等 pending start 完成，避免先 stop 后 start。
      invalidate()
      requested = null
      binding = null
      return queueLifecycle(detach)
    }
  }
}

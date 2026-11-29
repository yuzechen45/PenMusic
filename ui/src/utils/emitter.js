/**
 * 极简事件发射器，用于跨页面共享的播放器单例。
 * 不依赖 Vue，也不依赖 $falcon.eventBus（该 API 在各机型上不一定存在）。
 */
export function createEmitter() {
  const handlers = Object.create(null)

  return {
    on(name, fn) {
      if (typeof fn !== 'function') return () => {}
      const list = handlers[name] || (handlers[name] = [])
      list.push(fn)
      return () => this.off(name, fn)
    },
    off(name, fn) {
      const list = handlers[name]
      if (!list) return
      if (!fn) {
        delete handlers[name]
        return
      }
      const index = list.indexOf(fn)
      if (index >= 0) list.splice(index, 1)
      if (list.length === 0) delete handlers[name]
    },
    emit(name, payload) {
      const list = handlers[name]
      if (!list || list.length === 0) return
      // 复制一份，避免回调内部增删订阅导致遍历异常
      const snapshot = list.slice()
      for (let i = 0; i < snapshot.length; i++) {
        try {
          snapshot[i](payload)
        } catch (err) {
          console.log('[emitter] handler error on ' + name + ':', err)
        }
      }
    },
    clear() {
      for (const key in handlers) delete handlers[key]
    }
  }
}

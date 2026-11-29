/**
 * Media-key lifecycle + platform audio regression harness.
 * Run only: node .tools_tmp/test-media-keys.js
 * Uses real service source in a VM with import/export stripped, and Node built-ins only.
 * Native bridges, timers, dynamic imports and hardware are never used. Races are driven
 * by manually resolved Promises; a bounded microtask drain diagnoses deadlocks.
 * `supported` means compiled backend/API capability, not a connected headset. Zero
 * devices neither proves nor disproves that capability; `running` is independent.
 */
'use strict'

const fs = require('fs')
const path = require('path')
const vm = require('vm')
const assert = require('assert')

const ROOT = path.resolve(__dirname, '..')
const tests = []
const sourceLogs = []
const forbiddenCalls = []
let resources = null

function test(name, body) { tests.push({ name, body }) }
function forbidden(name) {
  return function () {
    forbiddenCalls.push(name)
    throw new Error('Forbidden real timer/native/import in test: ' + name)
  }
}

function loadService(relative, names) {
  const file = path.join(ROOT, relative)
  const original = fs.readFileSync(file, 'utf8')
  let source = original
    .replace(/^\s*import\s+(?!\()[\s\S]*?\sfrom\s*['"][^'"]+['"]\s*;?/gm, '')
    .replace(/^\s*import\s*['"][^'"]+['"]\s*;?/gm, '')
    .replace(/\bexport\s+(async\s+function|function|const|let|var|class)\b/g, '$1')
    .replace(/^\s*export\s*\{[^}]*\}\s*;?/gm, '')
    // doProbe is not exercised; future accidental use must not import real modules.
    .replace(/\bimport\s*\(\s*(?:\/\*[\s\S]*?\*\/\s*)?/g, '__testImport(')
  source += '\nmodule.exports = { ' + names.join(', ') + ' };\n'
  const sandbox = {
    module: { exports: {} },
    console: {
      log: (...args) => sourceLogs.push(args.map(String).join(' ')),
      warn: (...args) => sourceLogs.push(args.map(String).join(' ')),
      error: (...args) => sourceLogs.push(args.map(String).join(' '))
    },
    __testImport: forbidden('dynamic import'),
    setTimeout: forbidden('setTimeout'),
    clearTimeout: forbidden('clearTimeout'),
    setInterval: forbidden('setInterval'),
    clearInterval: forbidden('clearInterval'),
    setImmediate: forbidden('setImmediate'),
    clearImmediate: forbidden('clearImmediate'),
    require: forbidden('VM require'),
    $falcon: {}
  }
  sandbox.global = sandbox
  vm.runInNewContext(source, sandbox, { filename: file })
  return sandbox.module.exports
}

const { createMediaKeyController } = loadService('ui/src/services/mediaKeys.js', ['createMediaKeyController'])
const { createCustomAudio, createAudio } = loadService('ui/src/services/platform.js', ['createCustomAudio', 'createAudio'])

async function drain(turns = 96) {
  for (let i = 0; i < turns; i++) await Promise.resolve()
}

function observe(value) {
  const result = { done: false, value: undefined, error: undefined, rejected: false }
  Promise.resolve(value).then(
    (answer) => { result.done = true; result.value = answer },
    (error) => { result.done = true; result.rejected = true; result.error = error }
  )
  return result
}

async function settled(value, label) {
  const result = observe(value)
  await drain()
  assert.strictEqual(result.done, true, (label || 'operation') + ' did not settle in 96 microtask turns')
  if (result.rejected) throw result.error
  return result.value
}

function deferred(label) {
  let resolvePromise
  let rejectPromise
  const gate = {
    label,
    done: false,
    promise: new Promise((resolve, reject) => { resolvePromise = resolve; rejectPromise = reject }),
    resolve(value = true) {
      if (gate.done) return
      gate.done = true
      resolvePromise(value)
    },
    reject(error) {
      if (gate.done) return
      gate.done = true
      rejectPromise(error)
    }
  }
  resources.gates.push(gate)
  return gate
}

function controller(apply = () => true) {
  const value = createMediaKeyController(apply)
  resources.controllers.push(value)
  return value
}

function bridge(options = {}) {
  const label = options.label || 'bridge'
  const timeline = options.timeline || []
  const handlers = new Map()
  const allHandlers = []
  const calls = { on: [], off: [], start: 0, stop: 0, state: 0 }
  let nextToken = options.token === undefined ? 731 : options.token
  const state = options.state || { supported: true, backend: 'evdev', running: true, devices: 1, names: ['fake-input'] }
  const raw = {
    running: false,
    on(topic, callback) {
      calls.on.push({ topic, callback })
      timeline.push(label + '.on:' + topic)
      if (options.on) options.on(topic, callback)
      const token = nextToken++
      handlers.set(token, callback)
      allHandlers.push(callback)
      return token
    },
    off(topic, token) {
      calls.off.push({ topic, token })
      timeline.push(label + '.off:' + String(token))
      handlers.delete(token)
      if (options.off) return options.off(topic, token)
      return true
    },
    async startMediaKeys() {
      const number = ++calls.start
      timeline.push(label + '.start' + number + ':begin')
      const result = options.start ? await options.start(number) : true
      if (result !== false) raw.running = true
      timeline.push(label + '.start' + number + ':end:' + String(result))
      return result
    },
    async stopMediaKeys() {
      const number = ++calls.stop
      timeline.push(label + '.stop' + number + ':begin')
      const result = options.stop ? await options.stop(number) : true
      raw.running = false
      timeline.push(label + '.stop' + number + ':end:' + String(result))
      return result
    },
    async getMediaKeyState() {
      calls.state++
      return options.getState ? await options.getState() : Object.assign({}, state)
    }
  }
  return {
    raw, calls, handlers, allHandlers, timeline,
    emit(payload) { Array.from(handlers.values()).forEach((callback) => callback(payload)) }
  }
}

function unsupported(state, label) {
  assert.strictEqual(state.supported, false, label + ': supported')
  assert.strictEqual(state.running, false, label + ': running')
  assert.strictEqual(state.devices, 0, label + ': devices')
}

/* Old .so and invalid candidates must not touch hardware or replace an active bind. */
test('controller: unbound status reports no backend, no hardware', async () => {
  unsupported(await settled(controller().status()), 'unbound')
})

for (const [name, make] of [
  ['null', () => null],
  ['undefined', () => undefined],
  ['old .so play-only bridge', () => ({ play() { return true } })],
  ['missing on', (value) => { delete value.on; return value }],
  ['missing off', (value) => { delete value.off; return value }],
  ['missing startMediaKeys', (value) => { delete value.startMediaKeys; return value }],
  ['missing stopMediaKeys', (value) => { delete value.stopMediaKeys; return value }],
  ['non-function startMediaKeys', (value) => { value.startMediaKeys = true; return value }]
]) {
  test('controller: safe degradation for ' + name, async () => {
    const b = bridge()
    const c = controller()
    assert.strictEqual(await settled(c.bind(make(b.raw))), false)
    assert.strictEqual(b.calls.on.length, 0, 'unsupported bridge must not subscribe')
    assert.strictEqual(b.calls.start, 0, 'unsupported bridge must not start')
    assert.strictEqual(b.calls.stop, 0, 'unsupported bridge must not stop')
    unsupported(await settled(c.status()), name)
  })
}

test('controller: invalid bind does not detach a valid active bridge', async () => {
  const commands = []
  const b = bridge()
  const c = controller((command) => { commands.push(command) })
  assert.strictEqual(await settled(c.bind(b.raw)), true)
  assert.strictEqual(await settled(c.bind({ play() {} })), false)
  b.emit({ command: 'pause' })
  await drain()
  assert.deepStrictEqual(commands, ['pause'])
  assert.strictEqual(b.calls.stop, 0)
  assert.strictEqual(b.handlers.size, 1)
})

test('controller: idempotent bind, exactly one mediaKey listener, numeric zero off token', async () => {
  const b = bridge({ token: 0 })
  const c = controller()
  assert.strictEqual(await settled(c.bind(b.raw)), true)
  assert.strictEqual(await settled(c.bind(b.raw)), true)
  assert.strictEqual(b.calls.on.length, 1)
  assert.strictEqual(b.calls.on[0].topic, 'mediaKey')
  assert.strictEqual(b.calls.start, 1)
  assert.strictEqual(b.handlers.size, 1)
  await settled(c.dispose(), 'dispose')
  assert.deepStrictEqual(b.calls.off, [{ topic: 'mediaKey', token: 0 }])
  assert.strictEqual(typeof b.calls.off[0].token, 'number')
  assert.strictEqual(b.calls.stop, 1)
  assert.strictEqual(b.handlers.size, 0)
})

test('controller: concurrent successful binds stay pending together and start once', async () => {
  const start = deferred('concurrent start')
  const b = bridge({ start: () => start.promise })
  const c = controller()
  const first = observe(c.bind(b.raw))
  const second = observe(c.bind(b.raw))
  await drain()
  assert.strictEqual(b.calls.start, 1)
  assert.strictEqual(b.calls.on.length, 1)
  assert.strictEqual(first.done, false, 'first bind must wait for start')
  assert.strictEqual(second.done, false, 'concurrent bind must not prematurely report true')
  start.resolve(true)
  await drain()
  assert.strictEqual(first.done && !first.rejected && first.value === true, true)
  assert.strictEqual(second.done && !second.rejected && second.value === true, true)
  assert.strictEqual(b.handlers.size, 1)
})

test('controller: concurrent failed binds both return false, detach once, permit retry', async () => {
  const start = deferred('failing concurrent start')
  const b = bridge({ start: (number) => number === 1 ? start.promise : true })
  const c = controller()
  const first = observe(c.bind(b.raw))
  const second = observe(c.bind(b.raw))
  await drain()
  assert.strictEqual(second.done, false)
  start.resolve(false)
  await drain()
  assert.strictEqual(first.done && !first.rejected && first.value === false, true)
  assert.strictEqual(second.done && !second.rejected && second.value === false, true)
  assert.strictEqual(b.calls.start, 1)
  assert.strictEqual(b.calls.off.length, 1)
  assert.strictEqual(b.calls.stop, 1)
  assert.strictEqual(b.handlers.size, 0)
  assert.strictEqual(await settled(c.bind(b.raw)), true)
  assert.strictEqual(b.calls.start, 2)
})

test('controller: rejected start returns false, ignores stale events, permits next bind', async () => {
  const commands = []
  const b = bridge({ start: (number) => {
    if (number === 1) throw new Error('start exploded')
    return true
  } })
  const c = controller((command) => commands.push(command))
  assert.strictEqual(await settled(c.bind(b.raw)), false)
  b.allHandlers[0]({ command: 'play' })
  await drain()
  assert.deepStrictEqual(commands, [])
  assert.strictEqual(b.calls.stop, 1)
  assert.strictEqual(b.handlers.size, 0)
  assert.strictEqual(await settled(c.bind(b.raw)), true)
  b.emit({ command: 'pause' })
  await drain()
  assert.deepStrictEqual(commands, ['pause'])
})

test('controller: thrown on degrades safely and does not poison lifecycle', async () => {
  const broken = bridge({ on: () => { throw new Error('subscribe exploded') } })
  const healthy = bridge()
  const c = controller()
  assert.strictEqual(await settled(c.bind(broken.raw)), false)
  assert.strictEqual(broken.calls.start, 0)
  assert.strictEqual(await settled(c.bind(healthy.raw)), true)
})

test('controller: thrown off is ignored but dispose still awaits stop', async () => {
  const b = bridge({ off: () => { throw new Error('off exploded') } })
  const c = controller()
  assert.strictEqual(await settled(c.bind(b.raw)), true)
  await settled(c.dispose())
  assert.strictEqual(b.calls.stop, 1)
  assert.strictEqual(b.raw.running, false)
})

test('controller: rejected old stop does not poison subsequent bind', async () => {
  const a = bridge({ stop: () => { throw new Error('stop exploded') } })
  const b = bridge()
  const c = controller()
  assert.strictEqual(await settled(c.bind(a.raw)), true)
  assert.strictEqual(await settled(c.bind(b.raw)), true)
  assert.strictEqual(a.calls.stop, 1)
  assert.strictEqual(a.handlers.size, 0)
  assert.strictEqual(b.handlers.size, 1)
})

test('controller: allowlisted object/JSON play, pause, toggle preserve payload metadata', async () => {
  const received = []
  const b = bridge()
  const c = controller((command, event) => { received.push({ command, event }) })
  await settled(c.bind(b.raw))
  const direct = { command: 'play', device: '/dev/input/fake', code: 200, marker: 'object' }
  b.emit(direct)
  b.emit({ command: 'pause', code: 201 })
  b.emit({ command: 'toggle', code: 202 })
  b.emit('{"command":"play","device":"json-device","code":207}')
  b.emit('{"command":"pause"}')
  b.emit('{"command":"toggle"}')
  await drain()
  assert.deepStrictEqual(received.map((item) => item.command), ['play', 'pause', 'toggle', 'play', 'pause', 'toggle'])
  assert.strictEqual(received[0].event, direct, 'object payload identity preserved')
  assert.strictEqual(received[3].event.device, 'json-device')
  assert.strictEqual(received[3].event.code, 207)
})

test('controller: malformed/non-allowlisted payloads are ignored', async () => {
  const commands = []
  const b = bridge()
  const c = controller((command) => commands.push(command))
  await settled(c.bind(b.raw))
  const invalid = [
    null, undefined, false, true, 0, 1, [], {}, 'garbage', '{', '',
    'null', 'true', '12', '"play"', '[{"command":"play"}]',
    { command: '' }, { command: 'next' }, { command: 'previous' },
    { command: 'stop' }, { command: 'PLAY' }, { command: ' play' },
    { command: 'toggle ' }, { command: 207 }, { command: ['play'] },
    '{"command":"next"}', { type: 'play' }, { key: 'pause' }
  ]
  invalid.forEach((event) => b.emit(event))
  await drain()
  assert.deepStrictEqual(commands, [])
})

test('controller: play/pause/toggle commands are strictly serialized', async () => {
  const first = deferred('in-flight play')
  const order = []
  let active = 0
  let peak = 0
  const b = bridge()
  const c = controller(async (command) => {
    active++
    peak = Math.max(peak, active)
    order.push(command + ':begin')
    if (command === 'play') await first.promise
    order.push(command + ':end')
    active--
  })
  await settled(c.bind(b.raw))
  b.emit({ command: 'play' })
  b.emit({ command: 'pause' })
  b.emit({ command: 'toggle' })
  await drain()
  assert.deepStrictEqual(order, ['play:begin'])
  first.resolve()
  await drain()
  assert.deepStrictEqual(order, ['play:begin', 'play:end', 'pause:begin', 'pause:end', 'toggle:begin', 'toggle:end'])
  assert.strictEqual(peak, 1)
})

for (const mode of ['sync throw', 'async rejection']) {
  test('controller: ' + mode + ' in command does not poison following commands', async () => {
    const commands = []
    const b = bridge()
    const c = controller((command) => {
      commands.push(command)
      if (command === 'play') {
        if (mode === 'sync throw') throw new Error('command exploded')
        return Promise.reject(new Error('command rejected'))
      }
      return true
    })
    await settled(c.bind(b.raw))
    b.emit({ command: 'play' })
    b.emit({ command: 'pause' })
    b.emit({ command: 'toggle' })
    await drain()
    assert.deepStrictEqual(commands, ['play', 'pause', 'toggle'])
  })
}

test('controller: dispose immediately invalidates queued and stale callback events', async () => {
  const commands = []
  const b = bridge()
  const c = controller((command) => commands.push(command))
  await settled(c.bind(b.raw))
  const stale = b.allHandlers[0]
  b.emit({ command: 'play' })
  b.emit({ command: 'pause' })
  const disposing = c.dispose()
  stale({ command: 'toggle' })
  await settled(disposing)
  await drain()
  assert.deepStrictEqual(commands, [])
  assert.strictEqual(b.handlers.size, 0)
})

test('controller: dispose drops queued commands behind in-flight applyCommand', async () => {
  const first = deferred('dispose command')
  const commands = []
  const b = bridge()
  const c = controller(async (command) => {
    commands.push(command)
    await first.promise
  })
  await settled(c.bind(b.raw))
  b.emit({ command: 'play' })
  await drain()
  b.emit({ command: 'pause' })
  b.emit({ command: 'toggle' })
  const disposing = c.dispose()
  b.allHandlers[0]({ command: 'play' })
  first.resolve()
  await settled(disposing)
  await drain()
  assert.deepStrictEqual(commands, ['play'])
})

test('controller: rebind ignores stale callbacks and queued old-generation events', async () => {
  const first = deferred('rebind command')
  const commands = []
  const a = bridge()
  const b = bridge()
  const c = controller(async (command) => {
    commands.push(command)
    if (commands.length === 1) await first.promise
  })
  await settled(c.bind(a.raw))
  a.emit({ command: 'play' })
  await drain()
  a.emit({ command: 'pause' })
  await settled(c.bind(b.raw))
  a.allHandlers[0]({ command: 'play' })
  b.emit({ command: 'toggle' })
  first.resolve()
  await drain()
  assert.deepStrictEqual(commands, ['play', 'toggle'])
  assert.strictEqual(a.handlers.size, 0)
  assert.strictEqual(b.handlers.size, 1)
})

test('controller: dispose during pending start waits for start, then stops, then resolves', async () => {
  const start = deferred('dispose pending start')
  const stop = deferred('dispose pending stop')
  const commands = []
  const b = bridge({ start: () => start.promise, stop: () => stop.promise })
  const c = controller((command) => commands.push(command))
  const binding = observe(c.bind(b.raw))
  await drain()
  assert.strictEqual(b.calls.start, 1)
  const disposing = observe(c.dispose())
  b.allHandlers[0]({ command: 'play' })
  await drain()
  assert.strictEqual(b.calls.stop, 0, 'stop must not run before pending start settles')
  assert.strictEqual(disposing.done, false, 'dispose must remain pending while start is pending')
  assert.strictEqual(b.handlers.size, 0, 'dispose detaches callback immediately')
  start.resolve(true)
  await drain()
  assert.strictEqual(binding.done && !binding.rejected && binding.value === false, true, 'superseded bind must return false')
  assert.strictEqual(b.calls.stop, 1, 'stop follows start completion')
  assert.strictEqual(disposing.done, false, 'dispose must await stop completion too')
  stop.resolve(true)
  await drain()
  assert.strictEqual(disposing.done && !disposing.rejected, true)
  assert.strictEqual(b.raw.running, false, 'late start cannot leave native listener running')
  assert.deepStrictEqual(commands, [])
  assert.strictEqual(b.timeline.indexOf('bridge.start1:end:true') < b.timeline.indexOf('bridge.stop1:begin'), true)
})

test('controller: disposal is permanent, including while start is pending', async () => {
  const start = deferred('permanent dispose start')
  const a = bridge({ start: () => start.promise })
  const b = bridge()
  const c = controller()
  const binding = observe(c.bind(a.raw))
  await drain()
  const disposing = observe(c.dispose())
  assert.strictEqual(await settled(c.bind(a.raw)), false)
  assert.strictEqual(await settled(c.bind(b.raw)), false)
  assert.strictEqual(b.calls.on.length, 0)
  assert.strictEqual(b.calls.start, 0)
  start.resolve(true)
  await drain()
  assert.strictEqual(disposing.done && !disposing.rejected, true)
  assert.strictEqual(binding.done && binding.value === false, true)
  assert.strictEqual(await settled(c.bind(a.raw)), false, 'disposed controller cannot restart app listener')
  assert.strictEqual(a.calls.start, 1)
  unsupported(await settled(c.status()), 'disposed')
})

test('controller: repeated dispose shares pending cleanup and stops only once', async () => {
  const stop = deferred('idempotent dispose stop')
  const b = bridge({ stop: () => stop.promise })
  const c = controller()
  await settled(c.bind(b.raw))
  const first = observe(c.dispose())
  const second = observe(c.dispose())
  await drain()
  assert.strictEqual(b.calls.stop, 1)
  assert.strictEqual(b.calls.off.length, 1)
  assert.strictEqual(first.done, false)
  assert.strictEqual(second.done, false, 'repeat dispose must not finish while prior stop is pending')
  stop.resolve()
  await drain()
  assert.strictEqual(first.done && !first.rejected, true)
  assert.strictEqual(second.done && !second.rejected, true)
  await settled(c.dispose())
  assert.strictEqual(b.calls.stop, 1)
})

test('controller: A -> B -> A rebind cannot start A again ahead of stale A.stop', async () => {
  const stop = deferred('A stale stop')
  const timeline = []
  const a = bridge({ label: 'A', timeline, stop: (number) => number === 1 ? stop.promise : true })
  const b = bridge({ label: 'B', timeline })
  const c = controller()
  await settled(c.bind(a.raw))
  const toB = observe(c.bind(b.raw))
  await drain()
  assert.strictEqual(a.calls.stop, 1)
  const backToA = observe(c.bind(a.raw))
  await drain()
  assert.strictEqual(a.calls.start, 1, 'A second start must wait for old A stop')
  assert.strictEqual(b.calls.start, 0, 'replacement also waits for detach')
  assert.strictEqual(toB.done, false)
  assert.strictEqual(backToA.done, false)
  stop.resolve()
  await drain()
  assert.strictEqual(toB.done && !toB.rejected, true)
  assert.strictEqual(backToA.done && !backToA.rejected && backToA.value === true, true)
  assert.strictEqual(a.calls.start, 2)
  assert.strictEqual(a.raw.running, true, 'stale stop must not shut down fresh A bind')
  assert.strictEqual(a.handlers.size, 1)
  assert.strictEqual(b.handlers.size, 0)
  assert.strictEqual(timeline.indexOf('A.stop1:end:true') < timeline.indexOf('A.start2:begin'), true, timeline.join(' -> '))
})

test('controller: rebind during pending start serializes old start/stop/new start', async () => {
  const start = deferred('A pending start')
  const timeline = []
  const a = bridge({ label: 'A', timeline, start: () => start.promise })
  const b = bridge({ label: 'B', timeline })
  const c = controller()
  const first = observe(c.bind(a.raw))
  await drain()
  const second = observe(c.bind(b.raw))
  await drain()
  assert.strictEqual(a.calls.stop, 0, 'must await old start before stopping')
  assert.strictEqual(b.calls.start, 0)
  assert.strictEqual(second.done, false)
  start.resolve(true)
  await drain()
  assert.strictEqual(first.done && !first.rejected, true)
  assert.strictEqual(second.done && !second.rejected && second.value === true, true)
  assert.strictEqual(a.raw.running, false)
  assert.strictEqual(b.raw.running, true)
  assert.strictEqual(timeline.indexOf('A.start1:end:true') < timeline.indexOf('A.stop1:begin'), true)
  assert.strictEqual(timeline.indexOf('A.stop1:end:true') < timeline.indexOf('B.start1:begin'), true)
})

test('controller: bridge without status API does not claim available backend/hardware', async () => {
  const b = bridge()
  delete b.raw.getMediaKeyState
  const c = controller()
  assert.strictEqual(await settled(c.bind(b.raw)), true)
  unsupported(await settled(c.status()), 'missing getMediaKeyState')
})

test('controller: explicit unavailable backend with zero devices stays unsupported', async () => {
  const b = bridge({ state: { supported: false, running: false, devices: 0, error: 'backend unavailable' } })
  const c = controller()
  await settled(c.bind(b.raw))
  const state = await settled(c.status())
  unsupported(state, 'native backend unavailable')
  assert.strictEqual(state.error, 'backend unavailable')
})

test('controller: zero devices does not erase explicit compiled-backend support', async () => {
  const b = bridge({ state: {
    supported: true, backend: 'evdev', running: true, devices: 0,
    denied: 3, events: 0, names: [], error: 'no readable media devices'
  } })
  const c = controller()
  await settled(c.bind(b.raw))
  const state = await settled(c.status())
  assert.strictEqual(state.supported, true)
  assert.strictEqual(state.running, true)
  assert.strictEqual(state.devices, 0)
  assert.strictEqual(state.denied, 3)
  assert.strictEqual(state.error, 'no readable media devices')
  assert.strictEqual(state.names.length, 0)
})

test('controller: failed status read reports no running listener/devices and preserves error', async () => {
  const b = bridge({ getState: () => { throw new Error('state unavailable') } })
  const c = controller()
  await settled(c.bind(b.raw))
  const state = await settled(c.status())
  // API presence may still mean compiled backend support, never connected hardware.
  assert.strictEqual(typeof state.supported, 'boolean')
  assert.strictEqual(state.running, false)
  assert.strictEqual(state.devices, 0)
  assert.strictEqual(state.error, 'state unavailable')
})

test('controller: status waits for pending lifecycle rather than reports premature running', async () => {
  const start = deferred('status pending start')
  const b = bridge({ start: () => start.promise })
  const c = controller()
  const binding = observe(c.bind(b.raw))
  await drain()
  const status = observe(c.status())
  await drain()
  assert.strictEqual(status.done, false)
  assert.strictEqual(b.calls.state, 0, 'do not query native state before start settles')
  start.resolve(true)
  await drain()
  assert.strictEqual(binding.done && binding.value === true, true)
  assert.strictEqual(status.done && !status.rejected, true)
  assert.strictEqual(status.value.supported, true)
  assert.strictEqual(b.calls.state, 1)
})

/* AudioBridge needs authoritative, strict playing booleans from getState. */
for (const method of ['pause', 'resume']) {
  const expectedPlaying = method === 'resume'
  const cases = [
    ['verified native true', () => true, () => ({ playing: expectedPlaying }), true, 1],
    ['verified native void (legacy)', () => undefined, () => ({ playing: expectedPlaying }), true, 1],
    ['unverified opposite playing state', () => true, () => ({ playing: !expectedPlaying }), false, 1],
    ['unverified missing playing field', () => true, () => ({}), false, 1],
    ['unverified numeric playing field', () => true, () => ({ playing: expectedPlaying ? 1 : 0 }), false, 1],
    ['unverified string playing field', () => true, () => ({ playing: String(expectedPlaying) }), false, 1],
    ['null state', () => true, () => null, false, 1],
    ['missing getState', () => true, null, false, 0],
    ['getState throws', () => true, () => { throw new Error('state read exploded') }, false, 1],
    ['getState rejects', () => true, () => Promise.reject(new Error('state read rejected')), false, 1],
    ['native false even if state would match', () => false, () => ({ playing: expectedPlaying }), false, 0],
    ['native throws', () => { throw new Error(method + ' exploded') }, () => ({ playing: expectedPlaying }), false, 0],
    ['native rejects', () => Promise.reject(new Error(method + ' rejected')), () => ({ playing: expectedPlaying }), false, 0],
    ['missing native function', null, () => ({ playing: expectedPlaying }), false, 0]
  ]
  for (const [label, native, getState, expected, expectedReads] of cases) {
    test('custom audio ' + method + ': ' + label, async () => {
      let reads = 0
      let nativeCalls = 0
      const raw = { play() { return true } }
      if (native) raw[method] = function () { nativeCalls++; return native() }
      if (getState) raw.getState = function () { reads++; return getState() }
      const audio = createCustomAudio(raw)
      assert.strictEqual(audio.raw, raw)
      assert.strictEqual(await settled(audio[method](), 'custom ' + method), expected)
      assert.strictEqual(reads, expectedReads, 'getState verification call count')
      assert.strictEqual(nativeCalls, native ? 1 : 0)
    })
  }
  test('custom audio ' + method + ': waits for asynchronous getState verification', async () => {
    const state = deferred('custom ' + method + ' state')
    let reads = 0
    const raw = {
      play() { return true },
      [method]() { return true },
      getState() { reads++; return state.promise }
    }
    const result = observe(createCustomAudio(raw)[method]())
    await drain()
    assert.strictEqual(reads, 1)
    assert.strictEqual(result.done, false, 'true native result is insufficient until state is verified')
    state.resolve({ playing: expectedPlaying })
    await drain()
    assert.strictEqual(result.done && !result.rejected && result.value === true, true)
  })
}

/* Generic platform methods may legitimately return void; absent/failed ones cannot succeed. */
for (const method of ['pause', 'resume']) {
  for (const [label, native, expected] of [
    ['missing function', null, false],
    ['explicit false', () => false, false],
    ['sync exception', () => { throw new Error('generic ' + method + ' exploded') }, false],
    ['async rejection', () => Promise.reject(new Error('generic ' + method + ' rejected')), false],
    ['native true', () => true, true],
    ['legacy native void', () => undefined, true]
  ]) {
    test('generic audio ' + method + ': ' + label, async () => {
      let nativeCalls = 0
      const raw = { play() { return true } }
      if (native) raw[method] = function () { nativeCalls++; return native() }
      const audio = createAudio(raw, 'fake-system-audio')
      assert.strictEqual(await settled(audio[method](), 'generic ' + method), expected)
      assert.strictEqual(nativeCalls, native ? 1 : 0)
    })
  }
  test('generic audio ' + method + ': alias keeps native this binding', async () => {
    const raw = { play() { return true }, touched: 0 }
    raw[method + 'Audio'] = function () { assert.strictEqual(this, raw); this.touched++; return false }
    const result = await settled(createAudio(raw, 'alias-engine')[method]())
    assert.strictEqual(result, false)
    assert.strictEqual(raw.touched, 1)
  })
  test('generic audio ' + method + ': awaits native asynchronous false', async () => {
    const native = deferred('generic ' + method)
    const raw = { play() { return true }, [method]() { return native.promise } }
    const result = observe(createAudio(raw, 'async-engine')[method]())
    await drain()
    assert.strictEqual(result.done, false)
    native.resolve(false)
    await drain()
    assert.strictEqual(result.done && !result.rejected && result.value === false, true)
  })
}

test('harness: no real timers, native imports, require, server or hardware invoked', async () => {
  assert.deepStrictEqual(forbiddenCalls, [])
})

async function cleanup() {
  // Release intentionally blocked operations even after an assertion failure; do not
  // leave commands or lifecycle chains leaking into another case.
  resources.gates.forEach((gate) => gate.resolve())
  resources.controllers.forEach((c) => {
    try { observe(c.dispose()) } catch (error) { sourceLogs.push('cleanup: ' + error.message) }
  })
  await drain()
}

async function main() {
  let passed = 0
  const failures = []
  console.log('Media-key/controller and platform audio VM tests (no dependencies, no real timers)')
  console.log('Sources: ui/src/services/mediaKeys.js + ui/src/services/platform.js')
  for (const entry of tests) {
    resources = { gates: [], controllers: [] }
    try {
      await entry.body()
      passed++
      console.log('PASS ' + entry.name)
    } catch (error) {
      const stack = error && error.stack ? error.stack : String(error)
      failures.push({ name: entry.name, stack })
      console.log('FAIL ' + entry.name)
      console.log(stack)
    } finally {
      await cleanup()
    }
  }
  console.log('\nRESULT: ' + passed + ' passed, ' + failures.length + ' failed, ' + tests.length + ' total')
  console.log('Captured expected service diagnostics: ' + sourceLogs.length + '; forbidden calls: ' + forbiddenCalls.length)
  if (failures.length) {
    console.log('FAILURE SUMMARY:')
    failures.forEach((failure, index) => console.log((index + 1) + '. ' + failure.name))
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error('HARNESS ERROR:', error && error.stack ? error.stack : error)
  process.exitCode = 1
})

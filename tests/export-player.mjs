// Drives the exported player and the real input code with a fake game, renderer and page.
// Usage: node --test tests/export-player.mjs
import { strict as assert } from "node:assert"
import { registerHooks } from "node:module"
import { test } from "node:test"

const RENDER = 0, DOWN = 1, UP = 2, CANCEL = 3, NEW_GAME = 4, HELP = 5, SUSPEND = 6, RESUME = 7
const KEY = "org.x.checkpoint"

let fakes
globalThis.playerFakes = () => fakes
const stub = (source) => `data:text/javascript,${encodeURIComponent(source)}`
const STUBS = {
  "../web/game.mjs": stub("export const createGame = async (...args) => playerFakes().createGame(...args)"),
  "../web/renderer.mjs": stub("export const createRenderer = (...args) => playerFakes().createRenderer(...args)"),
}
registerHooks({
  resolve: (name, context, next) =>
    name in STUBS ? { url: STUBS[name], shortCircuit: true } : next(name, context),
})
const { play } = await import("../platform/export/player.mjs")

const settled = () => new Promise((resolve) => setTimeout(resolve, 2))
const words = (fields) => JSON.stringify(Object.assign(Array(32).fill(0), fields))

async function open({
  arcade = true, saved, storage, hidden = false, density = 1, box = [960, 540], refuses, replace = {},
} = {}) {
  const calls = [], draws = [], options = [], errors = [], warnings = []
  const store = new Map(saved === undefined ? [] : [[KEY, saved]])
  const page = { calls, draws, options, errors, warnings, store, trap: null, prepares: 0, pads: [], polls: 0, focused: true }
  let pending = null, now = 100_000

  function frame(input) {
    const [abi, ticks, op, x, y, pointer, expected, paused] = input
    assert.equal(abi, 2)
    assert.equal(expected, 0xffffffff)
    if (page.trap) throw new Error(page.trap)
    if (input[8] && refuses?.(input.subarray(8))) throw new Error("invalid checkpoint")
    calls.push({ ticks, op, x, y, pointer, paused })
    const output = new Uint32Array(12328)
    output.set(input.subarray(8))
    output[0] = arcade ? 3 : 1
    if (!output[10]) output[1] += ticks
    if (op === DOWN && !output[4] && !output[10]) {
      output[4] = 1
      output[5] = pointer
    }
    if (op === UP && output[5] === pointer) {
      if (!arcade && x >= 876 && y < 74) output[35] = 1
      output[4] = output[5] = 0
      output[2]++
    }
    if (op === CANCEL || op === SUSPEND) output[4] = output[5] = 0
    if (op === NEW_GAME) {
      const suspended = output[10]
      output.fill(0, 1, 32)
      output[10] = suspended
    }
    if (op === SUSPEND) output[10] = 1
    if (op === RESUME) output[10] = 0
    output[32] = 1
    return output
  }

  fakes = {
    createGame: async (wasm, given) => {
      options.push(given)
      return { frame }
    },
    createRenderer: (canvas, given) => {
      options.push(given)
      return {
        prepare: async () => {
          page.prepares++
          const usable = () => { if (gl.lost) throw new Error("lost") } // like the real renderer
          usable()
          return { commit: usable }
        },
        draw: (output) => draws.push([...output.slice(0, 32)]),
      }
    },
    ...replace,
  }
  const gl = {
    lost: false,
    isContextLost: () => gl.lost,
    get drawingBufferWidth() { return canvas.width },
    get drawingBufferHeight() { return canvas.height },
  }
  const canvas = Object.assign(new EventTarget(), {
    width: 300, height: 150, clientWidth: box[0], clientHeight: box[1],
    getContext: () => gl,
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: box[0], height: box[1] }),
  })
  const status = { hidden: false, textContent: "Loading" }
  const window = new EventTarget()
  const document = Object.assign(new EventTarget(), {
    hidden, hasFocus: () => page.focused, querySelector: (name) => name === "#status" ? status : null,
  })
  const globals = {
    window, document, devicePixelRatio: density, navigator: { getGamepads: () => { page.polls++; return page.pads } },
    localStorage: storage ?? { getItem: (key) => store.get(key) ?? null, setItem: (key, text) => store.set(key, text) },
    requestAnimationFrame: (callback) => { pending = callback; return 7 },
    cancelAnimationFrame: () => { pending = null },
    matchMedia: () => new EventTarget(),
    ResizeObserver: class { observe() {} },
    console: { ...console, error: (...args) => errors.push(args), warn: (...args) => warnings.push(args) },
  }
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  await play({ canvas, id: "org.x", arcade, sprites: arcade, wasm: new Uint8Array(1), assets: {} })

  const send = (target, type, fields) =>
    target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields))
  return Object.assign(page, {
    canvas, status,
    waiting: () => pending !== null,
    frame(elapsed = 1000 / 60) {
      now += elapsed
      const callback = pending
      pending = null
      callback?.(now)
    },
    state: () => draws.at(-1),
    save: () => JSON.parse(store.get(KEY) ?? "null"),
    ops: () => calls.splice(0).map(({ op }) => op).filter((op) => op !== RENDER),
    key: (key, fields) => send(window, "keydown", { key, repeat: false, ...fields }),
    keyup: (key) => send(window, "keyup", { key }),
    pointer: (type, pointerId, fields) =>
      send(canvas, type, { pointerId, button: 0, clientX: 480, clientY: 270, ...fields }),
    window: (type) => send(window, type),
    show(on) {
      document.hidden = !on
      send(document, "visibilitychange")
    },
    lose() {
      gl.lost = true
      send(canvas, "webglcontextlost")
    },
    restore() {
      gl.lost = false
      send(canvas, "webglcontextrestored")
    },
  })
}

test("the first frame hides the status and the clock keeps 60 ticks a second", async () => {
  const page = await open()
  assert.deepEqual(page.options, [{ installed: true, sprites: true }, { sprites: true }])
  assert.ok(page.status.hidden)
  assert.equal(page.draws.length, 1)
  page.frame()
  page.calls.length = 0
  for (let i = 0; i < 120; i++) page.frame(1000 / 120)
  assert.equal(page.calls.reduce((sum, { ticks }) => sum + ticks, 0), 60)
  page.frame(60_000)
  assert.equal(page.calls.at(-1).ticks, 8)
})

test("the whole screen, Space and the up arrow are one button, saved once released", async () => {
  const page = await open({ box: [400, 900] })
  page.ops()
  const before = page.store.get(KEY)
  page.pointer("pointerdown", 0, { clientY: 5 }) // on the bars
  assert.ok(page.state()[5] > 0)
  assert.equal(page.store.get(KEY), before)
  page.pointer("pointerup", 0)
  page.pointer("lostpointercapture", 0)
  assert.deepEqual(page.ops(), [DOWN, UP])
  assert.equal(page.save()[2], 1)
  for (const key of [" ", "ArrowUp"]) {
    page.key(key)
    page.key(key, { repeat: true })
    page.keyup(key)
    assert.deepEqual(page.ops(), [DOWN, UP])
  }
  page.key("a")
  page.key("Escape")
  page.key("r", { metaKey: true })
  assert.deepEqual(page.ops(), [])
  page.key("R")
  assert.deepEqual(page.ops(), [NEW_GAME])
  assert.equal(page.save()[2], 0)
})

test("losing focus or the pointer cancels a press", async () => {
  const page = await open()
  page.ops()
  page.key(" ")
  page.window("blur")
  page.keyup(" ")
  assert.deepEqual(page.ops(), [DOWN, CANCEL, UP])
  page.pointer("pointerdown", 1)
  page.pointer("pointercancel", 2)
  page.pointer("pointercancel", 1)
  assert.deepEqual(page.ops(), [DOWN, CANCEL])
  assert.equal(page.state()[5], 0)
})

const pad = (...pressed) => ({ buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i) })) })

/// Opens an arcade game with a gamepad. `poll` shows it these gamepads for one frame and returns the operations.
async function openWithPad() {
  const page = await open()
  page.window("gamepadconnected")
  page.poll = (...pads) => {
    page.pads = pads
    page.frame()
    return page.ops()
  }
  page.poll(pad())
  return page
}

test("a gamepad's bottom button is held like a key, and only polled while there is one", async () => {
  const page = await open()
  page.frame()
  assert.equal(page.polls, 0)
  page.window("gamepadconnected")
  page.pads = [pad(0)]
  page.ops()
  page.frame()
  assert.deepEqual(page.calls.filter(({ op }) => op === DOWN).map(({ x, y }) => [x, y]), [[480, 270]])
  assert.deepEqual(page.ops(), [DOWN])
  for (let i = 0; i < 3; i++) page.frame()
  assert.deepEqual(page.ops(), [])
  assert.ok(page.state()[5] > 0)
  page.pads = [pad(1, 9)]
  page.frame()
  assert.deepEqual(page.ops(), [UP])
  assert.equal(page.save()[2], 1)
  page.pads = [null]
  page.frame()
  const { polls } = page
  page.frame()
  assert.equal(page.polls, polls)
  assert.ok(page.waiting())
})

for (const [name, left] of [["an empty slot", [null]], ["a shorter list", []]]) {
  test(`a gamepad that leaves ${name} cancels its press`, async () => {
    const page = await openWithPad()
    assert.deepEqual(page.poll(pad(0)), [DOWN])
    assert.deepEqual(page.poll(...left), [CANCEL])
    assert.deepEqual([page.state()[5], page.state()[2]], [0, 0])
    page.window("gamepadconnected")
    assert.deepEqual(page.poll(pad(0)), [DOWN])
  })
}

test("no key or gamepad ends a press that another one holds", async () => {
  const page = await openWithPad()
  page.poll(pad(0), pad())
  const holder = page.state()[5]
  page.poll(pad(0), pad(0))
  page.poll(pad(0), pad())
  page.poll(pad(0), pad(0))
  page.poll(pad(0), null)
  for (const key of [" ", "ArrowUp"]) {
    page.key(key)
    page.keyup(key)
  }
  assert.equal(page.state()[5], holder)
  page.poll(pad())
  assert.equal(page.state()[5], 0)

  page.key(" ")
  page.key("ArrowUp")
  page.keyup("ArrowUp")
  page.poll(pad(0))
  page.poll(null)
  assert.ok(page.state()[5] > 0)
  page.keyup(" ")
  assert.equal(page.state()[5], 0)
})

test("a gamepad button held while the page was away must be released first", async () => {
  const page = await openWithPad()
  assert.deepEqual(page.poll(pad(0)), [DOWN])
  page.focused = false
  page.window("blur")
  assert.deepEqual(page.poll(pad(0)), [CANCEL])
  page.focused = true
  assert.deepEqual(page.poll(pad(0)), [])
  page.poll(pad())

  page.focused = false
  page.window("blur")
  page.poll(pad(0)) // meant for another window
  page.focused = true
  assert.deepEqual(page.poll(pad(0)), [])
  page.poll(pad())

  assert.deepEqual(page.poll(pad(0)), [DOWN])
  page.show(false)
  page.show(true)
  assert.deepEqual(page.poll(pad(0)), [SUSPEND, RESUME])
  assert.equal(page.state()[5], 0)
  page.poll(pad())
  assert.deepEqual(page.poll(pad(0)), [DOWN])
})

test("a hidden or abandoned page suspends, saves and resumes without the lost time", async () => {
  const page = await open()
  page.frame()
  page.key(" ")
  page.calls.length = 0
  page.show(false)
  assert.ok(!page.waiting())
  assert.deepEqual([page.save()[5], page.save()[10]], [0, 1])
  page.show(true)
  page.frame(99_999)
  assert.ok(page.calls.every(({ ticks }) => ticks === 0))
  assert.deepEqual(page.ops(), [SUSPEND, RESUME])
  page.window("pagehide")
  assert.ok(!page.waiting())
  page.window("pageshow")
  assert.ok(page.waiting())
  assert.deepEqual(page.ops(), [SUSPEND, RESUME])
})

test("a suspended or held save continues without the press", async () => {
  const page = await open({ saved: words({ 0: 3, 1: 500, 2: 9, 4: 1, 5: 77, 10: 1 }) })
  assert.deepEqual(page.state().slice(0, 11), [3, 500, 9, 0, 0, 0, 0, 0, 0, 0, 0])
})

test("a game opened in the background waits until it is shown", async () => {
  const page = await open({ hidden: true })
  assert.ok(page.status.hidden)
  assert.ok(!page.waiting())
  page.show(true)
  assert.ok(page.waiting())
  assert.equal(page.state()[10], 0)
})

for (const [name, options] of [
  ["malformed", { saved: "{oops" }],
  ["short", { saved: "[1,2]" }],
  ["negative", { saved: words({ 0: 3, 1: -1 }) }],
  ["refused", { saved: words({ 0: 3, 2: 99 }), refuses: (state) => state[2] === 99 }],
]) {
  test(`a ${name} save gives way to a new game`, async () => {
    const page = await open(options)
    assert.ok(page.status.hidden)
    assert.equal(page.warnings.length, 1)
    page.key(" ")
    page.keyup(" ")
    assert.equal(page.save()[2], 1)
  })
}

test("the game plays without storage", async () => {
  const deny = () => { throw new Error("denied") }
  const page = await open({ storage: { getItem: deny, setItem: deny } })
  page.key(" ")
  page.keyup(" ")
  page.frame()
  assert.equal(page.state()[2], 1)
  assert.ok(page.status.hidden && page.waiting())
  assert.deepEqual(page.errors, [])
})

test("progress without input is saved every five seconds", async () => {
  const page = await open()
  page.frame() // only records the time
  page.frame() // saves at once
  page.store.clear()
  for (let i = 0; i < 290; i++) page.frame()
  assert.equal(page.store.size, 0)
  for (let i = 0; i < 20; i++) page.frame()
  assert.equal(page.store.size, 1)
})

test("a lost context suspends the game, even if it is lost again while restoring", async () => {
  const page = await open()
  page.key(" ")
  page.ops()
  page.lose()
  assert.ok(!page.status.hidden && !page.waiting())
  page.key(" ")
  assert.deepEqual(page.ops(), [SUSPEND])
  page.restore()
  page.lose()
  await settled()
  assert.ok(!page.status.hidden)
  page.restore()
  await settled()
  assert.ok(page.status.hidden && page.waiting())
  assert.equal(page.state()[10], 0)
  assert.equal(page.prepares, 3)
  assert.deepEqual(page.errors, [])
})

const broken = () => { throw new Error("broken part") }
for (const [name, replace] of [
  ["WebGL", { createRenderer: broken }],
  ["game", { createGame: async () => broken() }],
  ["artwork", { createRenderer: () => ({ prepare: async () => broken() }) }],
]) {
  test(`a ${name} failure at startup is shown`, async () => {
    const page = await open({ replace })
    assert.match(page.status.textContent, /broken part/)
    assert.ok(!page.status.hidden && !page.waiting())
  })
}

test("a trap stops the game and stays on screen", async () => {
  const page = await open()
  page.frame()
  page.trap = "game trapped"
  page.frame()
  page.trap = null
  page.lose()
  page.restore()
  await settled()
  assert.match(page.status.textContent, /game trapped/)
  assert.ok(!page.status.hidden && !page.waiting())
})

test("two-key games keep their keys and pause", async () => {
  const page = await open({ arcade: false })
  page.ops()
  page.key("a")
  page.key("ArrowRight")
  assert.deepEqual(page.calls.map(({ x }) => x), [345, 345, 615, 615])
  assert.deepEqual(page.ops(), [DOWN, UP, DOWN, UP])
  page.key(" ")
  assert.equal(page.calls.at(-1).paused, 1)
  page.frame()
  assert.ok(!page.waiting())
  page.calls.length = 0
  page.key(".")
  assert.deepEqual(page.calls, [])
  page.key("h")
  page.key("Escape")
  assert.deepEqual(page.ops(), [HELP, HELP])
  page.key(" ")
  assert.ok(page.waiting())
  page.calls.length = 0
  page.pointer("pointerdown", 1, { clientX: 900, clientY: 40 })
  page.pointer("pointerup", 1, { clientX: 900, clientY: 40 })
  assert.deepEqual(page.calls.map(({ op, paused }) => [op, paused]), [[DOWN, 0], [UP, 0], [RENDER, 1]])
})

test("the framebuffer follows the display density up to a limit", async () => {
  const sharp = await open({ density: 2 })
  assert.deepEqual([sharp.canvas.width, sharp.canvas.height], [1920, 1080])
  const huge = await open({ density: 3, box: [1920, 1080] })
  assert.deepEqual([huge.canvas.width, huge.canvas.height], [2880, 1620])
})

// Drives platform/web/siege.mjs with a stub DOM. Memory, constructors and the allocator come from a real
// Blood module. The four siege entries are stand-ins written here.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { deflateSync, gzipSync } from "node:zlib"

const wasm = new Uint8Array(readFileSync(process.argv[2] ?? new URL("../../.rend/siege/siege.wasm", import.meta.url)))
const source = readFileSync(new URL("../../platform/web/siege.mjs", import.meta.url), "utf8")
// The same transformation as the page builder. A sloppy classic script, without modules.
const startSiege = new Function(`${source.replace("export ", "")}\nreturn startSiege`)()

const OFF = 0xffffffff
const ART_BYTES = 1_901_684 // Intentionally neither a full atlas nor a power of two.
const art = new Uint8Array(ART_BYTES)
for (let i = 0; i < art.length; i++) art[i] = (i + (i >>> 12)) & 255
function packet(stream, words = ART_BYTES / 4) {
  const header = Buffer.alloc(4)
  header.writeUInt32LE(words)
  return Buffer.concat([header, stream])
}
const packed = packet(deflateSync(art, { level: 1 }))

class Target {
  handlers = []
  addEventListener(type, run, { signal }) {
    const entry = { type, run }
    this.handlers.push(entry)
    signal.addEventListener("abort", () => { this.handlers = this.handlers.filter((h) => h !== entry) })
  }
  fire(type, props = {}) {
    const event = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...props }
    for (const h of [...this.handlers]) if (h.type === type) h.run(event)
    return event
  }
}

globalThis.ImageData = class {
  constructor(data, width, height) {
    assert.equal(data.length, width * height * 4)
    images++
    this.data = data
  }
}
let images = 0

const realInstantiate = WebAssembly.instantiate

// Everything a page has, plus the calls the game saw.
function page() {
  const p = {
    window: new Target(), document: Object.assign(new Target(), { hidden: false }),
    frames: new Map(), nextFrame: 1, now: 1000, puts: 0, focused: 0,
    plays: [], inputs: [], draws: [], between: [], allocs: [], frees: [], fault: {},
  }
  p.canvas = Object.assign(new Target(), {
    style: {}, focus() { p.focused++ },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 768, height: 432 }),
    getContext: () => ({ putImageData(image) { p.puts++; p.shown = image.data; assert.ok(image.data.length > 0) } }),
  })
  globalThis.window = p.window
  globalThis.document = p.document
  globalThis.requestAnimationFrame = (run) => { p.frames.set(p.nextFrame, run); return p.nextFrame++ }
  globalThis.cancelAnimationFrame = (id) => { p.frames.delete(id) }
  p.tick = (ms = 1000 / 60) => {
    p.now += ms
    const due = [...p.frames.values()]
    p.frames.clear()
    for (const run of due) run(p.now)
    return due.length
  }
  p.at = (x, y, more) => ({ clientX: 10 + x / 2, clientY: 20 + y / 2, button: 0, isPrimary: true, ...more })
  p.key = (key, more = {}) => p.window.fire("keydown", { key, code: "", ...more })

  WebAssembly.instantiate = async (module, imports) => {
    const { exports: real } = await realInstantiate(module, imports)
    const { memory } = real
    p.memory = memory
    const words = (at, count) => new Uint32Array(memory.buffer, at, count)
    const hit = (name) => {
      if (p.fault.grow === name) { p.fault.grow = null; memory.grow(16) }
      if (p.fault.trap === name) throw new WebAssembly.RuntimeError("unreachable")
      return p.fault[name]
    }
    return { exports: {
      memory, __wasm_call_ctors: real.__wasm_call_ctors,
      blood_alloc(bytes, align) { p.allocs.push(bytes); assert.equal(align, 16); return real.blood_alloc(bytes, align) },
      blood_free(at, bytes) { p.frees.push(bytes); real.blood_free(at, bytes) },
      siege_prepare(at, count, bgra) {
        assert.equal(count, ART_BYTES / 4)
        assert.equal(bgra, 0)
        assert.equal(p.unpacked, undefined)
        p.unpacked = new Uint8Array(memory.buffer, at, count * 4).slice()
        return hit("siege_prepare") ?? 1
      },
      siege_reset(seed, at, length) {
        const s = words(at, length).fill(0)
        s[1] = seed
        s[21] = 1
        return hit("siege_reset") ?? 1
      },
      siege_tick(ticks, at, length, history, capacity) {
        assert.deepEqual([length, capacity], [32768, 11 * 32768])
        assert.ok(history > 0 && history !== at)
        const s = words(at, length)
        p.plays.push(ticks)
        s[2] = Math.min(s[2] + ticks, 3600)
        if (s[2] === 3600) s[3] = 1
        return hit("siege_tick") ?? 1
      },
      siege_event(kind, x, y, at, length, history, capacity) {
        assert.deepEqual([length, capacity], [32768, 11 * 32768])
        assert.ok(history > 0 && history !== at)
        const s = words(at, length)
        p.inputs.push([kind, x, y])
        const status = hit("siege_event")
        if (status !== undefined) return status
        if (kind === 6 && s[20] !== 1) return 2
        if (kind === 7 && s[20] !== 2) return 2
        if (kind === 0 && s[20] === 0) s[20] = 1
        if (kind === 4) s[20] = s[20] === 1 ? 2 : 1
        if (kind === 5) { s[20] = 0; s[2] = 0; s[3] = 0 }
        if (kind === 6) s[20] = 2
        if (kind === 7) s[2]++
        if (kind === 9) { s[2] = Math.max(s[2], 300) - 300; s[3] = 0 }
        return 1
      },
      siege_between(at, count, artAt, artLength, aimX, aimY, pixelsAt, pixelsLength) {
        assert.deepEqual([count, artLength, pixelsLength], [32768, ART_BYTES / 4, 1536 * 864])
        p.between.push(words(at, count)[2])
        return hit("siege_between") ?? 1
      },
      siege_draw(stateAt, stateLength, artAt, artLength, mode, selected, aimX, aimY, pixelsAt, pixelsLength) {
        assert.deepEqual([stateLength, artLength, pixelsLength], [32768, ART_BYTES / 4, 1536 * 864])
        assert.equal(selected, 1)
        p.draws.push([mode, aimX, aimY])
        const pixels = words(pixelsAt, pixelsLength)
        pixels[0] = words(stateAt, stateLength)[2]
        return hit("siege_draw") ?? 1
      },
    } }
  }
  return p
}

const open = async (p) => (p.siege = await startSiege(p.canvas, wasm, packed))

test("the first canvas request includes the CPU hint unless ?canvas=auto is set", async () => {
  for (const [search, expected] of [
    ["", { alpha: false, willReadFrequently: true }],
    ["?canvas=auto", { alpha: false }],
  ]) {
    const p = page(), requests = []
    p.window.location = { search }
    const create = p.canvas.getContext
    p.canvas.getContext = (kind, options) => {
      requests.push([kind, options])
      return create(kind, options)
    }
    const game = await open(p)
    assert.deepEqual(requests, [["2d", expected]])
    assert.equal(p.puts, 1)
    game.destroy()
  }
})

test("the offline page expands only the declared module before starting the game", async () => {
  const code = deflateSync(wasm, { level: 9 })
  const p = page()
  const game = await startSiege(p.canvas, code, packed, null, wasm.length)
  assert.equal(p.draws.length, 1)
  game.destroy()
  for (const size of [0, 8.5, 524289, wasm.length - 1, wasm.length + 1]) {
    const bad = page()
    await assert.rejects(startSiege(bad.canvas, code, packed, null, size), /module/)
    assert.deepEqual(bad.allocs, [])
  }
  const cut = page()
  await assert.rejects(startSiege(cut.canvas, code.subarray(0, -1), packed, null, wasm.length))
  assert.deepEqual(cut.allocs, [])
})
const ready = async () => { const p = page(); await open(p); return p }
const tickOf = (p) => p.siege.snapshot().state[2]

test("a network field goes directly into game memory and a failed transfer never draws", async () => {
  const p = page()
  const live = await startSiege(p.canvas, wasm, { words: art.length / 4, async readInto(target) {
    assert.equal(target.buffer, p.memory.buffer)
    target.set(art)
  } })
  assert.equal(p.puts, 1)
  assert.deepEqual(p.unpacked, art)
  live.destroy()
  for (const words of [0, 1.5, art.length / 4]) {
    const stopped = page()
    const field = { words, async readInto() { throw new Error("lost connection") } }
    await assert.rejects(startSiege(stopped.canvas, wasm, field), words === art.length / 4 ? /lost connection/ : /invalid art size/)
    assert.equal(stopped.puts, 0)
    assert.equal(stopped.frees.length, stopped.allocs.length)
  }
})

test("page controls see the live frame and share the keyboard actions", async () => {
  const p = page(), frames = []
  const player = await startSiege(p.canvas, wasm, packed, null, undefined, (s, smooth) => {
    assert.equal(s.buffer, p.memory.buffer)
    frames.push([p.puts, s[2], s[20], smooth])
  })
  assert.deepEqual(frames, [[1, 0, 0, false]])
  assert.equal(player.press("made-up"), false)
  assert.equal(player.press("f"), true)
  assert.deepEqual(frames.at(-1), [1, 0, 0, true])
  assert.equal(p.tick(), 0, "changing smooth mode while idle does not need another draw")
  p.key("f")
  assert.deepEqual(frames.at(-1), [1, 0, 0, false])
  player.press("p")
  p.tick()
  p.fault.grow = "siege_draw"
  p.tick()
  assert.deepEqual(frames.at(-1), [3, 1, 1, false])
  p.key("p")
  p.tick()
  assert.deepEqual(p.inputs, [[4, 0, 0], [4, 0, 0]])
  assert.deepEqual(frames.at(-1), [4, 1, 2, false])
  assert.equal(player.press("v"), true)
  assert.deepEqual(p.inputs.at(-1), [10, 0, 0])
  player.destroy()
  assert.equal(player.press("p"), false)
  player.suspend(false)
  assert.equal(p.tick(), 0)
})

test("a modal freezes the display clock without sending a game command or accumulating elapsed time", async () => {
  const p = await ready()
  p.siege.press("p")
  p.tick()
  p.tick()
  p.siege.suspend(true)
  p.siege.suspend(true)
  assert.equal(p.siege.press("p"), false)
  p.key("1")
  p.canvas.fire("pointerdown", p.at(700, 400))
  p.window.fire("blur")
  assert.equal(p.tick(60000), 0)
  assert.deepEqual(p.inputs, [[4, 0, 0]])
  p.siege.suspend(false)
  p.siege.suspend(false)
  assert.equal(p.tick(60000), 1)
  assert.deepEqual(p.plays, [1])
  p.tick()
  assert.deepEqual(p.plays, [1, 1])
  p.siege.destroy()
  assert.equal(p.frames.size, 0)
})

test("a replay can borrow a copy of the current state without drawing or copying the screen", async () => {
  const p = await ready()
  p.siege.press("p")
  p.siege.suspend(true)
  const result = p.siege.snapshot({ pixels: false })
  assert.deepEqual(Object.keys(result), ["state"])
  assert.equal(result.state[20], 1)
  result.state.fill(0)
  assert.equal(p.siege.snapshot({ pixels: false }).state[20], 1)
  assert.equal(p.puts, 1)
  p.siege.destroy()
})

test("a failed control callback stops the player and cannot be resumed", async () => {
  const p = page()
  const player = await startSiege(p.canvas, wasm, packed, null, undefined, (_, smooth) => {
    if (smooth) throw new Error("bad control")
  })
  player.press("p")
  assert.throws(() => player.press("f"), /bad control/)
  assert.match(player.error.message, /bad control/)
  player.suspend(false)
  assert.equal(player.press("p"), false)
  assert.equal(p.frames.size, 0)
  player.destroy()
  assert.equal(p.frees.length, 4)
})

test("shows the ready army once and then stays idle", async () => {
  const p = await ready()
  assert.deepEqual([p.canvas.width, p.canvas.height, p.puts], [1536, 864, 1])
  assert.deepEqual(p.draws, [[0, OFF, OFF]])
  assert.ok(Buffer.from(p.unpacked).equals(Buffer.from(art)))
  assert.equal(p.frames.size, 0)
  assert.equal(p.siege.snapshot().state[1], 1234)
  assert.deepEqual(p.allocs, [131072, ART_BYTES, 1536 * 864 * 4, 11 * 131072])
})

test("a standalone game can start at any unsigned seed and refuses ambiguous launches", async () => {
  for (const seed of ["0", "2545", "4294967295"]) {
    const p = page()
    p.canvas.dataset = { seed }
    await open(p)
    assert.equal(p.siege.snapshot().state[1], Number(seed))
    p.siege.destroy()
  }
  for (const seed of ["4294967296", "-1", "1.5", "0xfe", "", "1e3"]) {
    const p = page()
    p.canvas.dataset = { seed }
    await assert.rejects(open(p), /seed/)
    assert.equal(p.allocs.length, 0)
  }
  const p = page()
  p.canvas.dataset = { seed: "42" }
  await assert.rejects(startSiege(p.canvas, wasm, packed, new Uint8Array(12)), /seed/)
})

test("rejects bad art and frees the buffers", async () => {
  const bad = {
    short: packet(deflateSync(art.subarray(4))), long: packet(deflateSync(Buffer.concat([art, art]))),
    cut: packed.subarray(0, packed.length - 9), gzip: packet(gzipSync(art, { level: 1 })),
  }
  for (const [name, bytes] of Object.entries(bad)) {
    const p = page()
    await assert.rejects(startSiege(p.canvas, wasm, new Uint8Array(bytes)), undefined, name)
    assert.equal(p.frees.length, 4, name)
    assert.equal(p.canvas.handlers.length + p.window.handlers.length + p.document.handlers.length, 0, name)
  }
})

test("rejects invalid field sizes before allocation and frees a refused field", async () => {
  for (const bytes of [new Uint8Array(), packed.subarray(0, 4), packet(Buffer.of(1), 0), packet(Buffer.of(1), 524289), packet(Buffer.of(1), 0xffffffff)]) {
    const p = page()
    await assert.rejects(startSiege(p.canvas, wasm, bytes), /art (size|header)/)
    assert.deepEqual(p.allocs, [])
  }
  const p = page()
  p.fault.siege_prepare = 0
  await assert.rejects(startSiege(p.canvas, wasm, packed), /siege_prepare returned 0/)
  assert.equal(p.frees.length, 4)
  assert.equal(p.draws.length, 0)
})

test("rejects bad modules and a failed reset", async () => {
  const p = page()
  await assert.rejects(startSiege(p.canvas, new Uint8Array(4), packed), WebAssembly.CompileError)
  p.fault.siege_reset = 0
  await assert.rejects(startSiege(p.canvas, wasm, packed), /siege_reset returned 0/)
  WebAssembly.instantiate = async () => ({ exports: { memory: new WebAssembly.Memory({initial: 1}) } })
  await assert.rejects(startSiege(p.canvas, wasm, packed), /game has no siege_reset/)
})

test("one click starts the battle at its stage pixel", async () => {
  const p = await ready()
  const event = p.canvas.fire("pointerdown", p.at(700, 400))
  assert.ok(event.defaultPrevented)
  assert.equal(p.focused, 1)
  assert.deepEqual(p.inputs, [[0, 700, 400]])
  for (const more of [{ button: 1 }, { isPrimary: false }, { button: 1, ctrlKey: true }]) p.canvas.fire("pointerdown", p.at(9, 9, more))
  for (const more of [{}, { button: 2 }, { ctrlKey: true }]) p.canvas.fire("pointerdown", p.at(1536, 100, more))
  assert.equal(p.inputs.length, 1)
  for (const more of [{ button: 2 }, { ctrlKey: true }]) {
    assert.ok(p.canvas.fire("pointerdown", p.at(8, 10, more)).defaultPrevented)
    assert.deepEqual(p.inputs.at(-1), [10, 8, 10], "secondary click zooms")
  }
  assert.equal(p.inputs.length, 3)
})

test("runs 60 ticks a second at any refresh rate", async () => {
  for (const hz of [12, 24, 30, 60, 75, 120, 144, 240]) {
    const p = await ready()
    p.key(" ")
    for (let i = 0; i <= hz * 10; i++) p.tick(1000 / hz)
    assert.equal(tickOf(p), 600, `${hz} Hz`)
    if (hz === 60) assert.ok(p.plays.every((ticks) => ticks === 1))
    if (hz === 240) assert.ok(p.puts < 610, "draws only when a tick passes")
  }
})

test("F adds one intermediate pose on fast displays without changing the simulation", async () => {
  for (const hz of [60, 120, 240]) {
    const p = await ready()
    p.key("f")
    p.key(" ")
    for (let i = 0; i <= hz * 2; ++i) p.tick(1000 / hz)
    assert.equal(tickOf(p), 120)
    assert.deepEqual(p.between, hz === 60 ? [] : Array.from({ length: 120 }, (_, i) => i))
    p.key("f")
    p.tick(1000 / hz)
    assert.deepEqual(p.inputs, [[4, 0, 0]])
  }
})

test("drops the rest of a long stall", async () => {
  const p = await ready()
  p.key("Enter")
  p.tick()
  p.tick(60000)
  assert.deepEqual(p.plays, [5])
})

test("pauses once when hidden and blurred, and never resumes or skips by itself", async () => {
  const p = await ready()
  p.window.fire("blur")
  assert.equal(p.inputs.length, 0, "ready needs no pause")
  p.key("p")
  for (let i = 0; i < 10; i++) p.tick()
  const before = tickOf(p)
  p.document.hidden = true
  p.document.fire("visibilitychange")
  p.window.fire("blur")
  assert.deepEqual(p.inputs, [[4, 0, 0], [6, 0, 0]])
  p.document.hidden = false
  p.document.fire("visibilitychange")
  p.window.fire("focus")
  // Resumed before the first frame after a minute away.
  p.now += 60000
  p.key(" ")
  p.tick()
  assert.equal(tickOf(p), before)
  p.key(" ")
  p.tick()
  assert.equal(p.tick(), 0, "a paused game is idle")
})

test("maps keys, once per press and without chords", async () => {
  const p = await ready()
  const sent = (key, more) => { const n = p.inputs.length; p.key(key, more); return p.inputs.slice(n).map(([kind]) => kind) }
  const map = { 1: 1, q: 1, Q: 1, 2: 2, w: 2, 3: 3, e: 3, " ": 4, Enter: 4, P: 4, r: 5, Escape: 6, ".": 7, a: 8, z: 9,
    v: 10, ArrowLeft: 11, ArrowRight: 12, ArrowUp: 13, ArrowDown: 14, d: 15, h: 16, t: 17, l: 18 }
  for (const [key, kind] of Object.entries(map)) assert.deepEqual(sent(key), [kind], key)
  for (const more of [{ repeat: true }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }, { defaultPrevented: true }]) {
    assert.deepEqual(sent("q", more), [])
  }
  assert.deepEqual(sent("v", { repeat: true }), [])
  assert.deepEqual(sent("ArrowLeft", { repeat: true }), [11], "a held arrow keeps panning")
  assert.deepEqual(sent("x"), [])
  assert.deepEqual(sent("&", { code: "Digit1" }), [1], "French digit row")
  assert.deepEqual(sent("ю", { code: "Period" }), [7], "step on a non-Latin keyboard")
  assert.deepEqual(sent("\u0439", { code: "KeyQ" }), [1], "Russian")
  assert.deepEqual(sent("a", { code: "KeyQ" }), [8], "French A")
  assert.ok(p.key(" ", { repeat: true }).defaultPrevented, "a held Space must not scroll")
})

test("leaves page controls alone", async () => {
  const p = await ready()
  const inside = (part) => ({ closest: (selector) => selector.split(", ").includes(part) ? {} : null })
  assert.equal(p.key(" ", { target: inside("button") }).defaultPrevented, false)
  p.key("Enter", { target: inside("a") })
  p.key("q", { target: inside("input") })
  assert.equal(p.inputs.length, 0)
  p.key("q", { target: inside("button") })
  assert.equal(p.inputs.length, 1)
})

test("pointer activity wakes a running battle only, once per frame", async () => {
  const p = await ready()
  p.canvas.fire("pointermove", p.at(100, 200))
  assert.equal(p.tick(), 0)
  p.key(" ")
  p.canvas.fire("pointermove", p.at(101, 202))
  p.canvas.fire("pointermove", p.at(102, 204))
  assert.equal(p.tick(), 1)
  assert.deepEqual(p.draws.slice(1), [[1, 102, 204]])
  p.canvas.fire("pointermove", p.at(102, 204))
  p.tick(0)
  assert.equal(p.puts, 2)
  for (const type of ["pointerleave", "pointercancel", "lostpointercapture"]) {
    p.canvas.fire("pointermove", p.at(50, 60))
    p.canvas.fire(type, p.at(50, 60))
    p.tick(0)
    assert.deepEqual(p.draws.at(-1), [1, OFF, OFF], type)
  }
  p.key("p")
  p.tick()
  p.canvas.fire("pointermove", p.at(222, 333))
  assert.equal(p.tick(), 0)
  assert.deepEqual(p.inputs, [[4, 0, 0], [4, 0, 0]])
})

test("survives memory growth in every call", async () => {
  const p = page()
  p.fault.grow = "siege_reset"
  await open(p)
  p.key(" ")
  for (const name of ["siege_tick", "siege_draw", "siege_event"]) {
    p.fault.grow = name
    p.key("q")
    for (let i = 0; i < 3; i++) p.tick()
    assert.equal(p.fault.grow, null, name)
    assert.equal(p.shown.buffer, p.memory.buffer, name)
  }
  const before = images
  for (let i = 0; i < 100; i++) p.tick()
  assert.equal(images, before, "no new image without growth")
  assert.equal(p.siege.error, null)
})

test("finishes, idles, and rewinds without a jump", async () => {
  const p = await ready()
  p.key(" ")
  for (let i = 0; i < 3700; i++) p.tick()
  assert.equal(tickOf(p), 3600)
  assert.equal(p.frames.size, 0)
  p.window.fire("blur")
  assert.equal(p.inputs.length, 1, "a finished game needs no pause")
  p.now += 60000
  p.key("z")
  p.tick()
  assert.equal(tickOf(p), 3300)
  p.tick()
  assert.equal(tickOf(p), 3301)
})

test("stops for good after a failure", async () => {
  for (const [fault, pattern] of [[{ siege_tick: 0 }, /siege_tick returned 0/], [{ trap: "siege_draw" }, /unreachable/]]) {
    const p = await ready()
    p.key(" ")
    p.tick()
    Object.assign(p.fault, fault)
    assert.throws(() => { p.key("q"); p.tick() }, pattern)
    assert.match(p.siege.error.message, pattern)
    assert.equal(p.frames.size + p.canvas.handlers.length + p.window.handlers.length + p.document.handlers.length, 0)
    assert.equal(p.siege.snapshot().pixels.length, 1536 * 864 * 4)
    p.siege.destroy()
    assert.equal(p.frees.length, fault.trap ? 0 : 4)
  }
})

test("snapshots match their state and are copies", async () => {
  const p = await ready()
  p.key(" ")
  p.key("p")
  p.key(".")
  const { state, pixels } = p.siege.snapshot()
  assert.ok(state instanceof Uint32Array && pixels instanceof Uint8Array)
  assert.deepEqual([state[2], pixels[0]], [1, 1])
  p.key(".")
  p.tick()
  assert.deepEqual([state[2], pixels[0]], [1, 1])
})

test("destroy cleans up once", async () => {
  const p = await ready()
  p.key(" ")
  p.siege.destroy()
  p.siege.destroy()
  assert.deepEqual(p.frees, p.allocs)
  assert.equal(p.frames.size + p.canvas.handlers.length + p.window.handlers.length + p.document.handlers.length, 0)
  assert.throws(() => p.siege.snapshot(), /destroyed/)
  assert.equal(p.siege.error, null)
})

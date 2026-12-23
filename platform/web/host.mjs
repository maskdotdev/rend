// Owns the clock, the canvas size, the checkpoint and the active revision.
// The contract is docs/preview-protocol.md.

import { frameHash, loadGame } from "./game.mjs"
import { attachInput } from "./input.mjs"
import { createRenderer } from "./renderer.mjs"

const ABI = 2
const RENDER = 0, DOWN = 1, UP = 2, CANCEL = 3, NEW_GAME = 4, HELP = 5, SUSPEND = 6, RESUME = 7

const INPUT_WORDS = 40
const HEADER_WORDS = 8
const STATE_WORDS = 32
const HELD_POINTER = 5
const SUSPENDED = 10
const DRAWS = 32
const ACTIVATED = 33
const COMMAND = 34
const PAUSE_REQUEST = 35

const ANY_TICK = 0xffffffff
const MAX_TICKS = 8
const TICKS_PER_MS = 60 / 1000
// Starting halfway between 1/3 and 1/2 keeps tick boundaries away from 60, 120, 180 and 240 Hz
// display timestamps. Starting at exactly 1/2 can turn tiny timing errors into 8 and 25 ms gaps.
const START_PHASE = 5 / 12

const TAP_POINTER = 0xffff
const LEFT_X = 345, RIGHT_X = 615, TARGET_Y = 290

const LOAD_TIMEOUT_MS = 10000
const CONTEXT_LOST = "WebGL context lost"
const REVISION = /^[0-9a-f]{16}$/
const CALL_LIMITS = Object.entries({
  id: ANY_TICK, ticks: MAX_TICKS, op: RESUME, x: ANY_TICK, y: ANY_TICK,
  pointer: ANY_TICK, expected: ANY_TICK, paused: 2, capture: 1,
})

/// Gives up on a stalled download, which would otherwise hold up every later revision.
function loadGameInTime(url) {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(LOAD_TIMEOUT_MS)
    signal.addEventListener("abort", () => reject(new Error("game download timed out")), { once: true })
    loadGame(url, signal).then((game) => signal.aborted ? game.destroy() : resolve(game), reject)
  })
}

export function start(canvas, report, startPaused = false) {
  let renderer = createRenderer(canvas)
  const gl = canvas.getContext("webgl2") // the renderer's own context

  const input = new Uint32Array(INPUT_WORDS)
  const state = new Uint32Array(STATE_WORDS) // the last presented checkpoint, zeros to boot
  let game = null
  let manifest = null
  let paused = startPaused || new URLSearchParams(location.search).get("paused") === "1" ? 1 : 0
  let activated = 0
  let command = 0

  let ready = true // the renderer holds the active revision
  let halted = false // the clock hit an error, wait for a frame that works
  let owed = false // a release could not be delivered, cancel when possible
  let away = false // the game accepted a suspend for a hidden page, resume it when shown
  let destroyed = false

  let raf = 0
  let last = -1 // timestamp of the last clock frame, or -1 to start without elapsed time
  let phase = START_PHASE // fractional ticks

  let queue = Promise.resolve() // revisions change one at a time, in order

  // Frames

  function request(ticks, op, x, y, pointer, expected, pause) {
    input[0] = ABI
    input[1] = ticks
    input[2] = op
    input[3] = x
    input[4] = y
    input[5] = pointer
    input[6] = expected
    input[7] = pause
    input.set(state, HEADER_WORDS)
    return input
  }

  function paint(output) {
    renderer.draw(output)
    if (gl.isContextLost()) {
      ready = false
      throw new Error(CONTEXT_LOST)
    }
  }

  /// Nothing is kept unless the game accepts the input and the frame is drawn.
  function advance(ticks, op, x = 0, y = 0, pointer = 0, pause = paused, expected = ANY_TICK) {
    let output = game.frame(request(ticks, op, x, y, pointer, expected, pause))
    const hit = output[ACTIVATED]
    const emitted = output[COMMAND]
    if (output[PAUSE_REQUEST]) {
      // Show the frame that belongs to the new mode.
      pause ^= 1
      request(0, RENDER, 0, 0, 0, ANY_TICK, pause)
      for (let i = 0; i < STATE_WORDS; i++) input[HEADER_WORDS + i] = output[i]
      output = game.frame(input)
    }
    paint(output)
    keep(output)
    activated = hit
    command = emitted
    if (op === NEW_GAME) restartClock()
    if (pause !== paused || halted) {
      paused = pause
      halted = false
      restartClock()
      retitle()
    }
    return output
  }

  function keep(output) {
    for (let i = 0; i < STATE_WORDS; i++) state[i] = output[i]
  }

  function receipt(id, output) {
    return {
      type: "frame", id, revision: manifest.revision, paused: paused === 1,
      state: Array.from(state), hash: frameHash(output), draws: output[DRAWS], activated, command,
    }
  }

  function tell(output) {
    const frame = receipt(0, output)
    try {
      report(frame)
    } catch (error) {
      fail(error)
    }
  }

  function retitle() {
    if (!manifest) return
    const mode = halted ? " error" : paused ? " paused" : ""
    document.title = `Wispwake ${manifest.revision}${mode}`
  }

  const fail = (error) => console.error("rend:", error)

  // Clock

  const running = () => !paused && !state[SUSPENDED]

  const active = () =>
    game && ready && !halted && !document.hidden && (owed || away || running() || devices.polling())

  /// The next clock frame only records its time.
  function restartClock() {
    last = -1
    phase = START_PHASE
  }

  function wake() {
    if (raf || !active()) return
    restartClock()
    raf = requestAnimationFrame(tick)
  }

  // `raf` stays set throughout, so nothing called from here schedules a second loop.
  function tick(now) {
    try {
      if (game && ready) {
        if (owed) {
          const output = advance(0, CANCEL)
          owed = false
          tell(output)
        }
        if (away) {
          const output = advance(0, RESUME)
          away = false
          tell(output)
        }
        if (devices.polling()) devices.poll()
        if (game && ready) advanceClock(now)
      }
    } catch (error) {
      halted = ready // a lost context recovers by itself
      restartClock()
      retitle()
      fail(error)
    }
    raf = active() ? requestAnimationFrame(tick) : 0
  }

  function advanceClock(now) {
    if (!running()) {
      restartClock()
      return
    }
    if (last < 0) last = now
    if (now <= last) return
    phase += (now - last) * TICKS_PER_MS
    last = now
    const ticks = Math.floor(phase)
    phase -= ticks
    if (ticks > 0) advance(Math.min(ticks, MAX_TICKS), RENDER)
  }

  // Local input

  /// `perform` returns the frame to report. A failed input never leaves a contact held.
  function interact(perform, releases = false) {
    if (!game) return
    if (!ready) {
      owed ||= releases
      return
    }
    try {
      tell(perform())
    } catch (error) {
      owed = true
      fail(error)
    }
    wake()
  }

  function tap(x) {
    interact(() => {
      advance(0, DOWN, x, TARGET_Y, TAP_POINTER)
      return advance(0, UP, x, TARGET_Y, TAP_POINTER)
    })
  }

  const cancel = () => interact(() => advance(0, CANCEL), true)

  const devices = attachInput(canvas, gl, {
    left: () => tap(LEFT_X),
    right: () => tap(RIGHT_X),
    pause: () => interact(() => advance(0, RENDER, 0, 0, 0, paused ^ 1)),
    step: () => { if (paused) interact(() => advance(1, RENDER)) },
    help: () => interact(() => advance(0, HELP)),
    restart: () => interact(() => advance(0, NEW_GAME)),
    down: (pointer, x, y) => interact(() => advance(0, DOWN, x, y, pointer)),
    up: (pointer, x, y) => interact(() => advance(0, UP, x, y, pointer), true),
    // Another finger's cancellation must not drop the held one.
    cancel: (pointer) => { if (state[HELD_POINTER] === pointer) cancel() },
    blur: () => { if (state[HELD_POINTER]) cancel() },
    wake,
  })

  // Page and canvas

  const listeners = new AbortController()
  const listen = (target, type, handler) =>
    target.addEventListener(type, handler, { signal: listeners.signal })

  listen(document, "visibilitychange", () => {
    if (document.hidden) {
      cancelAnimationFrame(raf)
      raf = 0
      if (!game || state[SUSPENDED]) return // leave a scripted suspend alone
      interact(() => {
        const output = advance(0, SUSPEND)
        away = true
        return output
      }, true)
    } else {
      if (!ready) enqueue(rebuild).catch(fail) // an attempt in the background may have failed
      wake() // the next frame resumes the game
    }
  })

  listen(canvas, "webglcontextlost", (event) => {
    event.preventDefault() // otherwise it is never restored
    ready = false
    restartClock()
    renderer?.destroy()
    renderer = null
  })
  listen(canvas, "webglcontextrestored", () => {
    try {
      renderer = createRenderer(canvas)
      enqueue(rebuild).catch(fail)
    } catch (error) {
      fail(error)
    }
  })

  function resize(width, height) {
    width = Math.max(1, Math.round(width))
    height = Math.max(1, Math.round(height))
    if (canvas.width === width && canvas.height === height) return
    canvas.width = width // this clears the canvas, so draw again before it is shown
    canvas.height = height
    if (!game || !ready) return
    try {
      advance(0, RENDER)
    } catch (error) {
      fail(error)
    }
    wake()
  }

  const observer = new ResizeObserver(([entry]) => {
    const exact = entry.devicePixelContentBoxSize?.[0]
    if (exact) resize(exact.inlineSize, exact.blockSize)
    else resize(entry.contentRect.width * devicePixelRatio, entry.contentRect.height * devicePixelRatio)
  })
  try {
    observer.observe(canvas, { box: "device-pixel-content-box" })
  } catch {
    // Safari reports CSS pixels only, so a move to another display needs a fresh look.
    const watchDensity = () => {
      observer.disconnect()
      observer.observe(canvas)
      matchMedia(`(resolution: ${devicePixelRatio}dppx)`)
        .addEventListener("change", watchDensity, { once: true, signal: listeners.signal })
    }
    watchDensity()
  }
  // The observer stays silent in a hidden page.
  const box = canvas.getBoundingClientRect()
  resize(box.width * devicePixelRatio, box.height * devicePixelRatio)

  // Revisions

  function enqueue(job) {
    const result = queue.then(job)
    queue = result.catch(() => {})
    return result
  }

  async function install(next, id) {
    if (destroyed) throw new Error("preview closed")
    if (!renderer) throw new Error(CONTEXT_LOST)
    if (!REVISION.test(next.revision)) throw new Error("invalid revision")

    // The old revision keeps playing while this waits.
    const target = renderer
    const reuse = game && !halted && next.game === manifest.game
    const [art, code] = await Promise.allSettled([
      target.prepare(next), reuse ? game : loadGameInTime(next.game),
    ])
    const candidate = art.value
    const fresh = reuse ? null : code.value
    let committing = false
    let output, began
    try {
      if (art.status === "rejected") throw art.reason
      if (code.status === "rejected") throw code.reason
      if (destroyed) throw new Error("preview closed")
      if (renderer !== target || gl.isContextLost()) throw new Error(CONTEXT_LOST)

      // From here to the end is synchronous, so the state checked is the state replaced.
      began = performance.now()
      output = code.value.frame(request(0, RENDER, 0, 0, 0, ANY_TICK, paused))
      if (manifest && !preserves(output)) throw new Error("restart required")
      committing = true
      candidate.commit()
      paint(output)
    } catch (error) {
      if (!committing) candidate?.abort()
      fresh?.destroy()
      if (committing && manifest && renderer === target) {
        ready = false
        if (!gl.isContextLost()) await rebuild().catch(fail)
      }
      throw error
    }

    const retired = fresh && game
    game = code.value
    manifest = next
    keep(output)
    activated = output[ACTIVATED]
    command = output[COMMAND]
    ready = true
    halted = false
    retitle()
    const frame = receipt(id, output)
    retired?.destroy()
    if (last >= 0) last += performance.now() - began // the swap itself is not game time
    wake()
    return frame
  }

  function preserves(output) {
    for (let i = 0; i < STATE_WORDS; i++) if (output[i] !== state[i]) return false
    return true
  }

  /// Puts the active revision back on a new or half-changed renderer.
  async function rebuild() {
    if (destroyed || ready || !renderer || gl.isContextLost()) return
    if (manifest) {
      const target = renderer
      const candidate = await target.prepare(manifest)
      if (destroyed || renderer !== target) {
        candidate.abort()
        return
      }
      candidate.commit()
    }
    ready = true
    if (!game) return
    advance(0, RENDER)
    wake()
  }

  return {
    get revision() { return manifest?.revision ?? "" },

    load: (next, id) => enqueue(() => install(next, id)),

    async call(message) {
      for (const [name, limit] of CALL_LIMITS) {
        const value = message[name]
        if (!Number.isInteger(value) || value < 0 || value > limit) throw new Error(`invalid ${name}`)
      }
      if (!game) throw new Error("no revision loaded")
      // The browser fires contextrestored before our textures are ready. Wait
      // for that rebuild so the next command sees the restored checkpoint.
      if (!ready && renderer) await queue
      if (!ready) throw new Error(CONTEXT_LOST)
      const { id, ticks, op, x, y, pointer, expected, capture } = message
      const pause = message.paused === 2 ? paused : message.paused
      if (ticks || capture) restartClock() // exact steps and image encoding are not elapsed game time
      const frame = receipt(id, advance(ticks, op, x, y, pointer, pause, expected))
      if (op === SUSPEND) away = false // now a scripted suspend, which showing the page leaves alone
      if (capture) frame.png = canvas.toDataURL("image/png") // the buffer lasts until this task ends
      wake()
      return frame
    },

    destroy() {
      if (destroyed) return
      destroyed = true
      cancelAnimationFrame(raf)
      listeners.abort()
      devices.destroy()
      observer.disconnect()
      renderer?.destroy()
      renderer = null
      game?.destroy()
      game = null
    },
  }
}

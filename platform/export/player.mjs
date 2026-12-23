// Plays one exported game in a page of its own. Owns the clock, the canvas size, the saved checkpoint and
// the #status text. The contract is docs/preview-protocol.md.

import { createGame } from "../web/game.mjs"
import { attachInput } from "../web/input.mjs"
import { createRenderer } from "../web/renderer.mjs"

const ABI = 2
const RENDER = 0, DOWN = 1, UP = 2, CANCEL = 3, NEW_GAME = 4, HELP = 5, SUSPEND = 6, RESUME = 7

const INPUT_WORDS = 40
const HEADER_WORDS = 8
const STATE_WORDS = 32
const HELD_POINTER = 5
const SUSPENDED = 10
const PAUSE_REQUEST = 35
const MAX_WORD = 0xffffffff
const ANY_TICK = MAX_WORD

const STAGE = { dynamic: false, width: 960, height: 540 }
const LEFT_X = 345, RIGHT_X = 615, TARGET_Y = 290
const KEY_POINTER = 0xffff
const TOUCH_POINTERS = 0x10000 // keeps browser pointer IDs positive and apart from the keys
const MAX_SIDE = 2880 // framebuffer pixels, three per stage pixel

const MAX_TICKS = 8
const TICKS_PER_MS = 60 / 1000
const START_PHASE = 5 / 12 // keeps tick boundaries away from display timestamps, see ../web/host.mjs
const SAVE_EVERY_MS = 5000

/// Starts the game, or says in #status why it cannot. Never rejects. `arcade` makes the whole screen one
/// button. Keep the blob URLs in `assets`, because a lost WebGL context reads them again.
export async function play({ canvas, id, arcade, sprites, wasm, assets }) {
  const status = document.querySelector("#status")
  const saveKey = `${id}.checkpoint`
  const input = new Uint32Array(INPUT_WORDS)
  const state = new Uint32Array(STATE_WORDS) // the current checkpoint, zeros to begin
  let renderer, gl, game, devices

  let paused = 0
  let ready = false // the renderer holds the artwork
  let gone = false // the page was left, but the browser may bring it back
  let failed = false // an error is on screen and the game has stopped
  let losses = 0 // of the WebGL context

  let raf = 0
  let last = -1 // timestamp of the last clock frame, or -1 to start without elapsed time
  let phase = START_PHASE // fractional ticks
  let savedAt = 0

  // Frames

  function request(ticks, op, x, y, pointer, pause) {
    input[0] = ABI
    input[1] = ticks
    input[2] = op
    input[3] = x
    input[4] = y
    input[5] = pointer
    input[6] = ANY_TICK
    input[7] = pause
    input.set(state, HEADER_WORDS)
    const output = game.frame(input)
    for (let i = 0; i < STATE_WORDS; i++) state[i] = output[i]
    return output
  }

  function step(ticks, op, x = 0, y = 0, pointer = 0, pause = paused) {
    let output = request(ticks, op, x, y, pointer, pause)
    if (output[PAUSE_REQUEST]) {
      pause ^= 1
      output = request(0, RENDER, 0, 0, 0, pause) // the frame that belongs to the new mode
    }
    paused = pause
    if (ready && !gl.isContextLost()) renderer.draw(output)
  }

  function fail(error) {
    failed = true
    console.error("rend:", error)
    status.textContent = `The game stopped. Reload to try again.\n${error.message}`
    status.hidden = false
  }

  function attempt(work) {
    if (failed) return
    try {
      work()
    } catch (error) {
      fail(error)
    }
  }

  // Clock

  const away = () => !ready || gone || document.hidden
  const active = () => !failed && !away() && (!paused || devices.polling())

  function wake() {
    if (raf || !active()) return
    last = -1
    phase = START_PHASE
    raf = requestAnimationFrame(tick)
  }

  // `raf` stays set throughout, so nothing called from here schedules a second loop.
  function tick(now) {
    if (devices.polling()) devices.poll()
    if (paused) last = -1
    else attempt(() => advance(now))
    raf = active() ? requestAnimationFrame(tick) : 0
  }

  function advance(now) {
    if (last < 0) last = now
    if (now <= last) return
    phase += (now - last) * TICKS_PER_MS
    last = now
    const ticks = Math.floor(phase)
    phase -= ticks
    if (ticks > 0) step(Math.min(ticks, MAX_TICKS), RENDER)
    if (now - savedAt >= SAVE_EVERY_MS) {
      savedAt = now
      save()
    }
  }

  /// Suspends the game while nobody can see it and resumes it afterwards. Always draws a fresh frame.
  function settle() {
    const suspend = away()
    const settled = suspend === (state[SUSPENDED] === 1)
    attempt(() => step(0, settled ? RENDER : suspend ? SUSPEND : RESUME))
    if (!suspend) return wake()
    cancelAnimationFrame(raf)
    raf = 0
    save()
  }

  // Saves

  /// The game plays on without storage. A held press is never saved. Its release or a suspend saves instead.
  function save() {
    if (state[HELD_POINTER]) return
    try {
      localStorage.setItem(saveKey, JSON.stringify(Array.from(state)))
    } catch (error) {
      console.warn("rend: progress was not saved:", error)
    }
  }

  /// Continues the saved game, or begins a new one if there is none or the game refuses it.
  function begin() {
    try {
      state.set(readSave(saveKey))
      step(0, CANCEL) // whatever was held when an older version saved is not held now
    } catch (error) {
      console.warn("rend: starting over, the save cannot be used:", error)
      state.fill(0)
      step(0, CANCEL)
    }
  }

  // Input

  function act(op, x, y, pointer, pause) {
    if (!ready) return // the loss already dropped any press
    attempt(() => {
      step(0, op, x, y, pointer, pause)
      save()
    })
    wake()
  }

  function tap(x) {
    act(DOWN, x, TARGET_Y, KEY_POINTER)
    act(UP, x, TARGET_Y, KEY_POINTER)
  }

  const controls = {
    down: (pointer, x, y) => act(DOWN, x, y, pointer),
    up: (pointer, x, y) => act(UP, x, y, pointer),
    // Another finger's cancellation must not drop the held one.
    cancel: (pointer) => { if (state[HELD_POINTER] === pointer) act(CANCEL) },
    blur: () => { if (state[HELD_POINTER]) act(CANCEL) },
    left: () => tap(LEFT_X),
    right: () => tap(RIGHT_X),
    pause: () => act(RENDER, 0, 0, 0, paused ^ 1),
    help: () => act(HELP),
    restart: () => act(NEW_GAME),
    step() {}, // only for development
    wake,
  }

  // Canvas

  /// Puts the artwork in the current context and shows the game.
  async function prepare() {
    const context = losses
    try {
      const artwork = await renderer.prepare(assets)
      artwork.commit()
    } catch (error) {
      // A context lost meanwhile comes back here through its own event.
      if (context === losses && !gl.isContextLost()) fail(error)
      return
    }
    if (failed) return
    ready = true
    status.hidden = true
    settle()
  }

  /// Takes device pixels.
  function resize(width, height) {
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height))
    width = Math.max(1, Math.round(width * scale))
    height = Math.max(1, Math.round(height * scale))
    if (canvas.width === width && canvas.height === height) return
    canvas.width = width // this clears the canvas, so draw again before it is shown
    canvas.height = height
    if (ready) attempt(() => step(0, RENDER))
  }

  const measure = () => resize(canvas.clientWidth * devicePixelRatio, canvas.clientHeight * devicePixelRatio)

  function watchSize() {
    const observer = new ResizeObserver(([entry]) => {
      const exact = entry.devicePixelContentBoxSize?.[0]
      if (exact) resize(exact.inlineSize, exact.blockSize)
      else measure()
    })
    try {
      observer.observe(canvas, { box: "device-pixel-content-box" })
    } catch {
      // Safari reports CSS pixels only, so a move to another display needs a fresh look.
      observer.observe(canvas)
      const watchDensity = () => matchMedia(`(resolution: ${devicePixelRatio}dppx)`)
        .addEventListener("change", () => { measure(); watchDensity() }, { once: true })
      watchDensity()
    }
  }

  try {
    renderer = createRenderer(canvas, { installed: true, sprites })
    gl = canvas.getContext("webgl2") // the renderer's own context
    game = await createGame(wasm, { sprites })
    begin()

    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault() // otherwise it is never restored
      losses++
      ready = false
      if (failed) return
      status.textContent = "Restoring graphics…"
      status.hidden = false
      settle()
    })
    canvas.addEventListener("webglcontextrestored", prepare)
    document.addEventListener("visibilitychange", settle)
    window.addEventListener("pagehide", () => { gone = true; settle() })
    window.addEventListener("pageshow", () => { gone = false; settle() })
    devices = arcade ? attachButton(canvas, controls) : attachInput(canvas, gl, STAGE, controls)

    measure() // the observer stays silent in a hidden page
    watchSize()
    await prepare()
  } catch (error) {
    fail(error)
  }
}

/// The saved words, or zeros for a new game.
function readSave(key) {
  const text = localStorage.getItem(key)
  if (text === null) return new Uint32Array(STATE_WORDS)
  const words = JSON.parse(text)
  const isWord = (value) => Number.isInteger(value) && value >= 0 && value <= MAX_WORD
  if (!Array.isArray(words) || words.length !== STATE_WORDS || !words.every(isWord)) {
    throw new Error(`the save must be ${STATE_WORDS} unsigned words`)
  }
  return words
}

/// One button: a press anywhere, black bars included, Space, the up arrow, or the bottom face button of
/// a gamepad. R restarts. The game sees every press at the middle of the stage, for as long as it is held.
/// Whatever can hold a press has its own pointer, so nothing else can end it.
function attachButton(canvas, { down, up, cancel, blur, restart }) {
  const x = STAGE.width / 2, y = STAGE.height / 2
  const pointerOf = (event) => TOUCH_POINTERS + (event.pointerId & 0xffffff)
  const keys = new Map([[" ", KEY_POINTER], ["ArrowUp", KEY_POINTER - 1]])
  const pads = [] // whether the button was down, by gamepad index
  let connected = false

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return
    event.preventDefault()
    try {
      canvas.setPointerCapture(event.pointerId)
    } catch {
      // The pointer has already gone. Its up or cancel event still arrives.
    }
    down(pointerOf(event), x, y)
  })
  canvas.addEventListener("pointerup", (event) => up(pointerOf(event), x, y))
  // Capture is also lost after an ordinary release, when nothing is held any more.
  for (const type of ["pointercancel", "lostpointercapture"]) {
    canvas.addEventListener(type, (event) => cancel(pointerOf(event)))
  }
  canvas.addEventListener("contextmenu", (event) => event.preventDefault())

  window.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
    const pointer = keys.get(event.key)
    if (!pointer && event.key.toLowerCase() !== "r") return
    event.preventDefault()
    if (event.repeat) return
    if (pointer) down(pointer, x, y)
    else restart()
  })
  window.addEventListener("keyup", (event) => {
    const pointer = keys.get(event.key)
    if (pointer) up(pointer, x, y)
  })

  const forget = () => pads.fill(true) // a button held on return must be released before it counts
  window.addEventListener("blur", () => { forget(); blur() })
  document.addEventListener("visibilitychange", () => { if (document.hidden) forget() })
  window.addEventListener("gamepadconnected", () => { connected = true })

  return {
    /// Gamepads have no button events, so they need a poll per frame while there are any.
    polling: () => connected && document.hasFocus(),

    poll() {
      const found = navigator.getGamepads()
      connected = false
      // The list may shrink when a gamepad goes.
      for (let i = 0; i < Math.max(found.length, pads.length); i++) {
        const pad = found[i], pointer = 1 + i // below the keys
        if (pad) connected = true
        const pressed = pad?.buttons[0]?.pressed ?? false
        const before = pads[i] ?? false
        pads[i] = pressed
        if (pressed === before) continue
        if (pressed) down(pointer, x, y)
        else if (pad) up(pointer, x, y)
        else cancel(pointer)
      }
    },
  }
}

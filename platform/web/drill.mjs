// An opt-in host for one decision. Blood runs the original tape, owns the
// camera, hit testing, countdowns and verdict, and draws the live picture.
// Keep a single checkpoint. No history ring or second instance is needed.
export async function startDrill(programSize, gateView, stream) {
  "use strict"
  const $ = selector => document.querySelector(selector)
  const width = 1536, height = 864, top = 112, rows = 620
  const words = 32768, area = width * height, off = 0xffffffff
  const stage = $("#field"), ctx = stage.getContext("2d", { alpha: false })
  if (!ctx) throw new Error("A 2D canvas is required")
  const buttons = [...document.querySelectorAll("[data-spell]")]
  const spells = ["", "rally", "fire", "frost"]
  const SEED = 1, TICK = 2, RESULT = 3, GATE = 4, COOLDOWN = 16, MODE = 20, SPELL = 21, CASTS = 23
  const AUTO = 22, WATCH_END = 24, LOG = words - 744
  const PRESS = 0, GO = 4, ZOOM = 10, RUNNING = 1, PAUSED = 2

  function decode(name) {
    const node = $(name), text = node.textContent
    node.remove()
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text)
    const bytes = atob(text), out = new Uint8Array(bytes.length)
    for (let i = 0; i < bytes.length; i++) out[i] = bytes.charCodeAt(i)
    return out
  }

  // Inflate directly into the destination and reject short or overlong data.
  async function unpack(source, into) {
    let from = 0
    const chunks = new ReadableStream({
      pull(controller) {
        if (from >= source.length) return controller.close()
        controller.enqueue(source.subarray(from, from + 65536))
        from += 65536
      },
    })
    const reader = chunks.pipeThrough(new DecompressionStream("deflate")).getReader()
    let pos = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (pos + value.length > into.length) throw new Error("Drill data exceeds its buffer")
      into.set(value, pos)
      pos += value.length
    }
    if (pos !== into.length) throw new Error("Incomplete drill data")
  }

  function allocate(count) {
    const at = game.blood_alloc(count * 4, 16) >>> 0
    if (!at || at % 16 || at + count * 4 > game.memory.buffer.byteLength) throw new Error("Drill allocation failed")
    return at
  }

  if (!Number.isSafeInteger(programSize) || programSize < 8 || programSize > 524288) throw new Error("Invalid game size")
  const code = stream ? stream.program : new Uint8Array(programSize)
  if (!stream) await unpack(decode("#program"), code)
  const { instance } = await WebAssembly.instantiate(code, {})
  const game = instance.exports
  game.__wasm_call_ctors()
  const packed = stream ? stream.field : decode("#art")
  const artWords = stream ? packed.words : new DataView(packed.buffer, packed.byteOffset, packed.byteLength).getUint32(0, true)
  if (!Number.isInteger(artWords) || artWords < 1 || artWords > 512 * 1024) throw new Error("Invalid field size")
  const artAt = allocate(artWords), stateAt = allocate(words), pixelsAt = allocate(area)
  const target = new Uint8Array(game.memory.buffer, artAt, artWords * 4)
  if (stream) await packed.readInto(target)
  else await unpack(packed.subarray(4), target)
  const tape = new Uint32Array(decode("#recording").buffer)
  if (tape.length < 3 || tape.length > 93 || tape[0] !== 2) throw new Error("Invalid Legions tape")

  let state, image
  function check(status) {
    if (status !== 1) throw new Error("Blood refused a drill operation")
    if (state?.buffer !== game.memory.buffer) {
      state = new Uint32Array(game.memory.buffer, stateAt, words)
      const band = pixelsAt + top * width * 4
      image = new ImageData(new Uint8ClampedArray(game.memory.buffer, band, width * rows * 4), width, rows)
    }
  }
  const input = (kind, x = 0, y = 0) => check(game.siege_input(kind, x, y, stateAt, words))
  const play = n => check(game.siege_play(n, 0, 0, 0, stateAt, words))
  check(game.siege_prepare(artAt, artWords, 0))
  // The game copies the tape, so the still-empty frame can carry it in.
  new Uint32Array(game.memory.buffer, pixelsAt, tape.length).set(tape)
  check(game.siege_watch(pixelsAt, tape.length, stateAt, words))
  input(GO)
  play(tape[2])
  if (state[SEED] !== tape[1] || state[TICK] !== tape[2] || state[RESULT] ||
      state[MODE] !== PAUSED || 3 + 2 * state[CASTS] !== tape.length) {
    throw new Error("The recording must stop while the gate is still standing")
  }
  input(GO) // Resume at tape end to take over. No time passes until an order.
  if (state[MODE] !== RUNNING || state[WATCH_END] !== 0 || state[AUTO] !== 0) throw new Error("Could not resume this recording")
  const checkpoint = state.slice()
  const speed = 3600 - state[TICK] <= 120 ? 15 : 60

  // Show only the part of the original stage that accepts spell casts.
  function draw(x = off, y = off) {
    // The ready layout puts its controls entirely outside this band, so
    // the decisive tick is still visible behind the drill's own result.
    const mode = state[RESULT] ? 0 : state[MODE]
    check(game.siege_draw(stateAt, words, artAt, artWords, mode, state[SPELL], x, y, pixelsAt, area))
    ctx.putImageData(image, 0, 0)
  }

  let frame = 0, choosing = false, start = 0, point
  function score() {
    $("#hp").textContent = state[GATE] + " HP"
    $("#time").textContent = ((3600 - state[TICK]) / 60).toFixed(2) + " s"
    $("#tick").textContent = "Tick " + state[TICK].toLocaleString("en-US")
  }
  function highlight() {
    buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i + 1 === state[SPELL])))
  }
  function select(action) {
    if (!choosing || buttons[action - 1].disabled || state[SPELL] === action) return
    input(action)
    highlight()
    aim()
  }
  function aim() {
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0
      if (choosing) draw(...(point ?? []))
    })
  }

  function focusGate() {
    input(ZOOM, 256, 432)
    gateView = !gateView
    document.body.classList.toggle("gate", gateView)
    $("#focus").textContent = gateView ? "Whole field" : "Gate view"
    point = null
    aim()
  }

  function reset() {
    cancelAnimationFrame(frame)
    frame = 0
    point = null
    $("#replay").open = false
    $("#replay").hidden = true
    state.set(checkpoint)
    document.body.classList.toggle("gate", gateView)
    if (gateView) input(ZOOM, 256, 432)
    choosing = true
    $("#result").hidden = true
    $("#pass").disabled = false
    $("#focus").disabled = false
    $("#focus").textContent = gateView ? "Whole field" : "Gate view"
    $("#status").textContent = "Choose one spell and place it on the field. The clock waits for you."
    stage.classList.add("ready")
    buttons.forEach((b, i) => {
      const n = state[COOLDOWN + i]
      b.disabled = n !== 0
      b.querySelector("small").textContent = n ? "Ready in " + (n / 60).toFixed(1) + " s" : b.dataset.spell
    })
    const available = buttons.findIndex(b => !b.disabled)
    if (available < 0) $("#status").textContent = "All spells are cooling down. Wait to see the outcome."
    else if (buttons[state[SPELL] - 1].disabled) input(available + 1)
    highlight()
    draw()
    score()
  }

  function finish() {
    frame = 0
    const held = state[RESULT] === 1
    $("#result").hidden = false
    $("#outcome").textContent = held ? "Gate held" : "Gate breached"
    const elapsed = state[TICK] - tape[2]
    $("#detail").textContent = held ? state[GATE] + " HP remaining" : "Fell after " + elapsed + (elapsed === 1 ? " tick" : " ticks")
    // Include the prefix and use the game log for exact world coordinates.
    const flags = []
    for (let i = 0; i < state[CASTS]; i++) {
      const order = state[LOG + i * 2], place = state[LOG + i * 2 + 1]
      flags.push("--cast " + [order & 65535, spells[order >>> 16], place & 65535, place >>> 16].join(":"))
    }
    $("#status").textContent = state[CASTS] > checkpoint[CASTS] ? "Order  ·  " + flags.at(-1).slice(7) : "No spell cast"
    $("#command").value = ["./rend siege --legion playtest --seed", state[SEED], ...flags].join(" ")
    $("#replay").hidden = false
    $("#retry").focus({ preventScroll: true })
  }

  function update(now) {
    const due = Math.floor((now - start) * speed / 1000) - (state[TICK] - tape[2])
    if (due > 0) {
      play(Math.min(5, due))
      score()
      draw()
      if (state[RESULT]) return finish()
    }
    frame = requestAnimationFrame(update)
  }

  function begin(target) {
    if (!choosing) return
    if (target) {
      if (state[COOLDOWN + state[SPELL] - 1]) return
      const before = state[CASTS]
      const status = game.siege_input(PRESS, ...target, stateAt, words)
      if (status === 2) return
      check(status)
      if (state[CASTS] !== before + 1) throw new Error("The order did not reach the log")
    }
    cancelAnimationFrame(frame)
    choosing = false
    stage.classList.remove("ready")
    for (const b of buttons) b.disabled = true
    $("#pass").disabled = $("#focus").disabled = true
    $("#status").textContent = speed === 15 ? "Final moments  ·  ¼ speed" : "Battle in progress"
    draw()
    start = performance.now()
    frame = requestAnimationFrame(update)
  }

  function stagePoint(event) {
    const box = stage.getBoundingClientRect()
    const x = Math.floor((event.clientX - box.left) * width / box.width)
    const y = Math.floor((event.clientY - box.top) * rows / box.height)
    return x >= 0 && x < width && y >= 0 && y < rows ? [x, y + top] : null
  }

  buttons.forEach((b, i) => b.onclick = () => select(i + 1))
  $("#pass").onclick = () => begin(null)
  $("#focus").onclick = focusGate
  $("#retry").onclick = $("#reset").onclick = reset
  stage.onpointermove = e => {
    if (!choosing || !e.isPrimary) return
    const next = stagePoint(e)
    if (next?.[0] === point?.[0] && next?.[1] === point?.[1]) return
    point = next
    aim()
  }
  stage.onpointerleave = () => { if (choosing) { point = null; aim() } }
  stage.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary) return
    const p = stagePoint(e)
    if (p) begin(p)
  }
  $("#command").onclick = event => event.target.select()
  stage.onkeydown = e => {
    if (!choosing || e.altKey || e.ctrlKey || e.metaKey) return
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    const [x, y] = point ?? [gateView ? 600 : width / 2, height / 2]
    if (Object.hasOwn(arrows, e.key)) {
      const [dx, dy] = arrows[e.key], step = e.shiftKey ? 3 : 24
      point = [Math.max(0, Math.min(width - 1, x + dx * step)),
        Math.max(top, Math.min(top + rows - 1, y + dy * step))]
      aim()
    } else if (e.key === "Enter" || e.key === " ") begin([x, y])
    else return
    e.preventDefault()
  }
  document.addEventListener("keydown", event => {
    if (event.target === $("#command")) return
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return
    if (/^[123]$/.test(event.key)) select(Number(event.key))
    else if (event.key.toLowerCase() === "r") reset()
  })
  $("#seed").textContent = "Seed " + tape[1]
  reset()
  // Reuse the three illustrated icons from the game's own HUD.
  const row = new Uint8ClampedArray(game.memory.buffer, pixelsAt + width * 757 * 4, width * 68 * 4)
  const icons = new ImageData(row, width, 68)
  buttons.forEach((b, i) => {
    const x = 396 + i * 260
    b.querySelector("canvas").getContext("2d").putImageData(icons, -x, 0, x, 0, 68, 68)
  })
  $("#loading").hidden = true
}

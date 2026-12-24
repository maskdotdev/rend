// Offline experiment. The table is native evidence. Every replay uses the
// ordinary WebAssembly game and must finish on the selected evidence row.
const get = id => document.getElementById(id)
function showError(error) {
  const message = get("loading")
  message.textContent = error.message
  message.hidden = false
  message.classList.add("error")
  get("play").disabled = get("wait").disabled = true
  get("status").dataset.ok = "false"
}

function decode(id) {
  const node = get(id), text = node.textContent
  node.remove()
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text)
  const bytes = atob(text)
  return Uint8Array.from(bytes, char => char.charCodeAt(0))
}

async function inflate(bytes, target) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader()
  let at = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    target.set(value, at)
    at += value.length
  }
  if (at !== target.length) throw new Error("Incomplete siege data")
}

const WIDTH = 1536, HEIGHT = 864, CROP = 112
const COLS = 42, ROWS = 18, FIRST_X = 196, FIRST_Y = 160, STEP = 32
const spells = { rally: [1, "Rally", 150], fire: [2, "Firestorm", 105], frost: [3, "Frost", 140] }

// Keep just two worlds. The checkpoint stays untouched while a cast plays.
async function openBattle(programSize, data) {
  const words = 301056, pixels = WIDTH * HEIGHT, hidden = 16
  const code = new Uint8Array(programSize)
  await inflate(decode("code"), code)
  const { instance: { exports: game } } = await WebAssembly.instantiate(code, {})
  game.__wasm_call_ctors()
  function allocate(count) {
    const ptr = game.blood_alloc(count * 4, 16) >>> 0
    if (!ptr || ptr + count * 4 > game.memory.buffer.byteLength) throw new Error("Could not allocate the battlefield")
    return ptr
  }
  function check(status) {
    if (status !== 1) throw new Error("The game refused a recorded command")
  }
  const art = decode("art")
  const artWords = new DataView(art.buffer).getUint32(0, true)
  const a = allocate(artWords), s = allocate(words), m = allocate(words), p = allocate(pixels)
  const memory = game.memory.buffer
  await inflate(art.subarray(4), new Uint8Array(memory, a, artWords * 4))
  check(game.siege_prepare(a, artWords, 0))
  const state = new Uint32Array(memory, s, words), mark = new Uint32Array(memory, m, words)
  const canvas = get("battle"), ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true })
  const image = new ImageData(new Uint8ClampedArray(memory, p + CROP * WIDTH * 4, WIDTH * canvas.height * 4),
    WIDTH, canvas.height)
  const draw = () => {
    check(game.siege_draw(s, words, a, artWords, state[20], state[21], 0xffffffff, 0xffffffff, p, pixels))
    ctx.putImageData(image, 0, 0)
  }
  const advance = (ticks, spell = 0, x = 0, y = 0) => check(game.siege_play(ticks, spell, x, y, s, words))
  function verify(expected) {
    if (!expected.every((word, i) => state[2 + i] === word))
      throw new Error("Replay disagrees with the native measurement")
  }
  check(game.siege_reset(data.seed, s, words))
  if (data.at) advance(data.at)
  else check(game.siege_input(4, 0, 0, s, words))
  verify(fields(data.start))
  check(game.siege_input(hidden, 0, 0, s, words))
  mark.set(state)
  const restore = () => { state.set(mark); draw() }
  restore()
  return { draw, advance, verify, restore, tick: () => state[2], finished: () => state[3] !== 0 }
}

const fields = o => [o.tick, o.phase, o.gate, o.kills, o.losses]
const fmt = n => n.toLocaleString("en-US", { maximumFractionDigits: 2 })
const sign = n => (n > 0 ? "+" : "") + fmt(n)
const clip = (n, max) => Math.max(0, Math.min(max, n))

function rankRows(rows, goal) {
  const kills = (a, b) => rows[b][5] - rows[a][5]
  const losses = (a, b) => rows[a][6] - rows[b][6]
  const [first, next] = goal === "kills" ? [kills, losses] : [losses, kills]
  return rows.map((_, i) => i).sort((a, b) =>
    rows[b][4] - rows[a][4] || first(a, b) || next(a, b) || a - b)
}

function paintMap(rows, waiting, goal) {
  const changes = rows.map(r => goal === "kills" ? r[5] - waiting.kills : waiting.losses - r[6])
  const max = Math.max(0, ...changes), min = Math.min(0, ...changes)
  const peak = Math.max(max, -min, 1)
  get("metric").textContent = (goal === "kills" ? "Extra kills" : "Defenders saved") + " vs. waiting"
  get("least").textContent = sign(min)
  get("most").textContent = sign(max)
  function color(n) {
    // One common zero, cool for worse than waiting and warm for better.
    const t = Math.abs(n) / peak
    const end = n < 0 ? [106, 199, 255] : [255, 228, 104]
    const low = n < 0 ? [40, 73, 126] : [175, 48, 9]
    return "rgb(" + low.map((a, i) => Math.round(a + (end[i] - a) * t)).join(",") + ")"
  }
  const range = get("range")
  range.replaceChildren()
  for (let i = 0; i < 12; ++i) {
    const swatch = document.createElement("i")
    swatch.style.background = color(min + (max - min) * i / 11)
    range.append(swatch)
  }
  const chart = get("chart"), ctx = chart.getContext("2d")
  ctx.clearRect(0, 0, chart.width, chart.height)
  rows.forEach(([x, y], i) => {
    const n = changes[i]
    const r = n ? 3 + Math.sqrt(Math.abs(n) / peak) * 10 : 2
    ctx.fillStyle = n ? color(n) : "rgba(235,245,241,0.38)"
    ctx.beginPath()
    ctx.arc(x, y - CROP, r, 0, Math.PI * 2)
    ctx.fill()
    if (n) {
      ctx.lineWidth = 1.2
      ctx.strokeStyle = "rgba(40,16,8,0.55)"
      ctx.stroke()
    }
  })
}

export async function startTactics(programSize) {
  const data = JSON.parse(get("results").textContent)
  get("results").remove()
  const { at, ticks, start, waiting } = data
  const tables = data.fields || [data]
  for (const { rows, best } of tables) {
    const top = rows[rankRows(rows, "kills")[0]]
    if (top[0] !== best.x || top[1] !== best.y) throw new Error("Invalid placement ranking")
  }
  const surface = get("surface"), status = get("status")
  const tabs = document.querySelectorAll(".tabs button")
  surface.parentElement.classList.toggle("combined", tables.length > 1)
  get("choices").textContent = fmt(tables.reduce((sum, t) => sum + t.rows.length, 0))
  get("time").textContent = "Seed " + data.seed + " · " + fmt(at / 60) + " s in · Next " + fmt(ticks / 60) + " s"
  const [savedSlot, savedSpell, savedGoal] = location.hash.slice(1).split("-")
  let index = /^\d+$/.test(savedSlot) ? Number(savedSlot) : -1
  let table, goal, rows, order, spell, name
  let game, raf = 0, ended = false
  const button = get("play"), wait = get("wait")
  function choose(nextSpell, nextGoal) {
    const next = tables.find(t => t.spell === nextSpell) || tables[0]
    // Follow the best spot. Otherwise compare the same position.
    const follow = order ? index === order[0] : !next.rows[index]
    table = next
    goal = nextGoal === "losses" ? "losses" : "kills"
    rows = table.rows
    order = rankRows(rows, goal)
    const details = spells[table.spell]
    spell = details[0]
    name = details[1]
    get("spell").textContent = name
    get("radius").setAttribute("r", details[2])
    for (const tab of tabs)
      tab.setAttribute("aria-pressed", tab.dataset.spell === table.spell || tab.dataset.goal === goal)
    paintMap(rows, waiting, goal)
    select(follow ? order[0] : index)
  }
  function delta(id, value) {
    const node = get(id)
    node.textContent = value ? sign(value) + " vs. waiting" : "Same as waiting"
    const better = id === "saved" ? -value : value
    node.className = better > 0 ? "positive" : better < 0 ? "negative" : ""
  }
  function select(slot) {
    if (raf || ended) {
      cancelAnimationFrame(raf)
      raf = 0
      ended = false
      surface.classList.remove("playing")
      get("bar").style.transform = "scaleX(0)"
      game.restore()
    }
    status.textContent = goal === "kills" ? "Ranked by gate HP, then kills, then fewer losses."
      : "Ranked by gate HP, then fewer losses, then kills."
    delete status.dataset.ok
    index = slot
    const [x, y, , , gate, kills, losses] = rows[index]
    get("target").setAttribute("transform", "translate(" + x + " " + (y - CROP) + ")")
    surface.setAttribute("aria-valuenow", index + 1)
    surface.setAttribute("aria-valuetext", "Column " + (index % COLS + 1) + ", row " + (Math.floor(index / COLS) + 1) +
      ". " + fmt(kills - start.kills) + " kills, " + fmt(losses - start.losses) + " losses, " + fmt(gate) + " gate health.")
    readout(true, gate, kills, losses)
    try { history.replaceState(null, "", "#" + [index, table.spell, goal].join("-")) } catch { /* local files can restrict history */ }
  }
  function readout(cast, gate, kills, losses) {
    get("choice").textContent = cast ? "Cast at" : "Control"
    get("location").textContent = cast ? rows[index][0] + ", " + rows[index][1] : "Wait"
    get("rank").textContent = cast ? "Rank " + (order.indexOf(index) + 1) + " of " + rows.length : "No spell cast"
    get("kills").textContent = fmt(kills - start.kills)
    get("losses").textContent = fmt(losses - start.losses)
    get("gate").textContent = fmt(gate)
    delta("change", kills - waiting.kills)
    delta("saved", losses - waiting.losses)
    delta("health", gate - waiting.gate)
    get("wait").textContent = cast ? "Wait instead" : "Back to map"
  }
  function play(cast) {
    try {
      select(index)
      const row = rows[index]
      const expected = cast ? row.slice(2) : fields(waiting)
      const label = cast ? name : "Waiting"
      if (!cast) readout(false, waiting.gate, waiting.kills, waiting.losses)
      wait.textContent = "Back to map"
      surface.classList.add("playing")
      if (cast) game.advance(0, spell, row[0], row[1])
      status.textContent = label + " · Playing the next " + fmt((expected[0] - at) / 60) + " s"
      const begin = performance.now()
      const frame = now => {
        try {
          const due = Math.min(expected[0], at + Math.floor((now - begin) * .06))
          const n = clip(due - game.tick(), 5)
          if (n) game.advance(n)
          game.draw()
          get("bar").style.transform = "scaleX(" + ((game.tick() - at) / (expected[0] - at)) + ")"
          if (game.tick() < expected[0] && !game.finished()) {
            raf = requestAnimationFrame(frame)
            return
          }
          game.verify(expected)
          raf = 0
          ended = true
          status.dataset.ok = "true"
          status.textContent = label + " · " + fmt(expected[3] - start.kills) + " kills, " +
            fmt(expected[4] - start.losses) + " losses · Matches native"
        } catch (error) { showError(error) }
      }
      raf = requestAnimationFrame(frame)
    } catch (error) { showError(error) }
  }
  choose(savedSpell, savedGoal)
  for (const tab of tabs)
    tab.onclick = () => choose(tab.dataset.spell || table.spell, tab.dataset.goal || goal)
  get("best").onclick = () => select(order[0])
  get("show").onchange = e => { select(index); get("chart").hidden = !e.target.checked }
  surface.addEventListener("pointerdown", e => {
    if (!e.isPrimary || e.button !== 0) return
    surface.setPointerCapture(e.pointerId)
    surface.focus({ preventScroll: true })
    aim(e)
  })
  surface.addEventListener("pointermove", e => {
    if (surface.hasPointerCapture(e.pointerId) && e.buttons === 1) aim(e)
  })
  function aim(e) {
    const box = surface.getBoundingClientRect()
    const col = clip(Math.round(((e.clientX - box.left) / box.width * WIDTH - FIRST_X) / STEP), COLS - 1)
    const row = clip(Math.round(((e.clientY - box.top) / box.height * 640 + CROP - FIRST_Y) / STEP), ROWS - 1)
    select(row * COLS + col)
  }
  surface.addEventListener("keydown", e => {
    const col = index % COLS, row = Math.floor(index / COLS)
    const keys = { ArrowRight: col < COLS - 1 ? 1 : 0, ArrowLeft: col ? -1 : 0,
      ArrowUp: row ? -COLS : 0, ArrowDown: row < ROWS - 1 ? COLS : 0 }
    if (Object.hasOwn(keys, e.key)) select(index + keys[e.key])
    else if (e.key === "Home") select(0)
    else if (e.key === "End") select(rows.length - 1)
    else if (e.key === "Escape") select(index)
    else if (game && (e.key === "Enter" || e.key === " ")) play(true)
    else return
    e.preventDefault()
  })
  game = await openBattle(programSize, data)
  get("loading").hidden = true
  button.disabled = wait.disabled = false
  button.onclick = () => play(true)
  wait.onclick = () => ended || raf ? select(index) : play(false)
}

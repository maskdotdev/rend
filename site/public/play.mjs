import { cartridge, games, timeline } from "./arcade.mjs"
import { createButtons } from "./buttons.mjs"
import { createSound } from "./sound.mjs"
const $ = (id) => document.getElementById(id)
const packed = $("packed") && JSON.parse($("packed").textContent)
const query = new URL(location.href).searchParams
const name = packed?.name || query.get("game") || "foxfire"
const build =
  location.hostname === "rend.unyth.com" && /^[123]$/.test(query.get("build"))
    ? Number(query.get("build"))
    : 0
const unpack = (value) => Uint8Array.from(atob(value), (x) => x.charCodeAt(0))
function assets() {
  if (!packed) return null
  const urls = {}
  for (const key of ["atlas", "lake", "vert", "frag"]) {
    const type = key === "atlas" || key === "lake" ? "image/png" : "text/plain"
    urls[key] = URL.createObjectURL(new Blob([unpack(packed[key])], { type }))
  }
  return { urls, wasm: unpack(packed.wasm).buffer, info: packed.info }
}
const spec = Object.hasOwn(games, name) ? games[name] : null
const other = name === "foxfire" ? "driftline" : "foxfire"
const canvas = $("game"),
  deck = $("deck")
const touch = matchMedia("(any-pointer:coarse)")
const hud = document.querySelector(".hud")
const choice = document.querySelector(".choice")
const buttons = createButtons({ keys: spec?.keys, change: hold })
const controls = () => spec.controls[touch.matches ? 0 : 1]
const route = () => (spec.routes ? spec.routes + " " + (game.world.seed + 1) : "")
let game,
  run,
  mode = "loading",
  frame = 0,
  previous = 0,
  bank = 0,
  link = "",
  endedAt = 0,
  contextLost = false
const sound = createSound({
  cues: spec?.cues ?? {},
  voice: spec?.voice,
  async load(id) {
    if (packed) return unpack(packed.sounds[id]).buffer
    const response = await fetch("/" + id + ".mp3")
    if (!response.ok) throw Error("Missing sound")
    return response.arrayBuffer()
  },
})
// The game reports what happened. Its table says how that sounds.
function playEvents() {
  for (const [id, level] of game.session.drain()) sound.play(id, level)
}
async function toggleSound() {
  const button = $("sound")
  button.disabled = true
  try {
    const on = await sound.toggle()
    button.setAttribute("aria-pressed", String(on))
    button.title = on ? "Mute sound" : "Enable sound"
    button.setAttribute("aria-label", button.title)
    if (on) sound.play(spec.chime)
  } catch {
    $("hint").textContent = "Sound is unavailable on this device."
  } finally {
    button.disabled = false
  }
}
// The best score on each route, kept in this browser. Storage can be missing or refused.
const shelf = "rend-best-" + name
function bests() {
  try {
    return JSON.parse(localStorage.getItem(shelf)) || {}
  } catch {
    return {}
  }
}
function keepBest(route, points) {
  const all = bests()
  const old = Number(all[route]) || 0
  if (points <= old) return { best: old, beaten: false }
  delete all[route]
  all[route] = points
  try {
    localStorage.setItem(shelf, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-200))))
  } catch {}
  return { best: points, beaten: true }
}
const amount = (value) => value.toLocaleString("en-US")
function label(id, text) {
  if ($(id).textContent !== text) $(id).textContent = text
}
function paint() {
  if (contextLost) return
  game.draw()
  const { world } = game
  const { bot } = game.session
  const ready = mode === "ready"
  const live = mode === "playing"
  const active = live || mode === "paused"
  hud.hidden = ready
  canvas.dataset.tick = world.tick
  canvas.dataset.hash = game.hash
  canvas.dataset.hearts = world.hearts
  canvas.dataset.score = world.points
  canvas.dataset.agent = Number(bot)
  canvas.dataset.setting = world.setting
  $("health").setAttribute("aria-label", world.hearts + " lives remaining")
  for (let i = 0; i < 3; i++) $("health").children[i].classList.toggle("empty", i >= world.hearts)
  $("track").firstElementChild.style.transform = "scaleX(" + world.distance / spec.length + ")"
  label("score", amount(world.points).padStart(2, "0"))
  if (spec.speed) $("speed").firstElementChild.textContent = String(spec.speed(world))
  if (live) sound.follow(world)
  $("watching").hidden = !(bot || run.playing)
  const takeover = spec.takeover[touch.matches ? 0 : 1]
  const wide = document.fullscreenElement || deck.classList.contains("expanded")
  label("watching", (run.playing ? "Replay" : "Bot playing") + (live && wide ? " · " + takeover : ""))
  $("toggle").disabled = !active
  label("toggle", live ? "Pause" : "Resume")
  $("restart").disabled = ready && !link
  $("rewind").disabled = ready || world.tick === 0
  $("wideRewind").hidden = (mode !== "paused" && mode !== "ended") || !world.tick
  $("pilot").disabled = !active
  $("pilot").setAttribute("aria-pressed", String(active && bot))
  label("pilot", active && (run.playing || bot) ? "Take over" : "Watch bot")
  $("setting").disabled = Boolean(link) && ready
  $("setting").value = world.setting
  label("value", spec.values[world.setting] + " " + spec.unit)
  $("step").disabled = !active
  $("copy").disabled = ready || world.tick === 0
  label(
    "readout",
    ready
      ? Math.ceil(game.bytes / 1024) + " KiB Wasm · 60 ticks/s"
      : "Tick " + world.tick + " · " + game.packets + " draws",
  )
}
function reveal() {
  const el = $("cut")
  el.classList.remove("reveal")
  void el.offsetWidth
  el.classList.add("reveal")
}
function modeTo(value) {
  mode = deck.dataset.mode = value
  cancelAnimationFrame(frame)
  $("widePause").hidden = mode !== "playing"
  $("message").hidden = mode === "playing"
  if (mode !== "playing") sound.hush()
  choice.hidden = mode === "error"
  $("reroute").hidden = !spec.routes || mode !== "ended"
  $("pad").hidden = !touch.matches || mode === "error"
  label("hint", controls())
  if (mode === "ready") {
    label("result", "")
    label("help", link ? "Verified replay · Take over at any time" : spec.help)
    label("start", link ? "Play replay" : "▶ Play")
    label("pilotStart", link ? "New run" : "Watch bot")
  } else if (mode === "paused") {
    label("result", "Paused")
    label("help", run.playing ? "Resume the replay or take over." : controls())
    label("start", "Resume")
    label("pilotStart", game.session.bot || run.playing ? "Take over" : "Watch bot")
  } else if (mode === "ended") {
    const { world } = game
    const end = spec.ended(world)
    label("result", world.outcome ? end.title : "End of replay")
    let detail = end.detail
    if (spec.routes) {
      const points = amount(world.points) + " " + spec.score
      if (run.unaided) {
        const { best, beaten } = keepBest(world.seed, world.points)
        detail = points + (beaten ? " · New best" : " · Best " + amount(best)) + "\n" + detail
      } else detail = points + "\n" + detail
      detail += "\n" + route()
    }
    label("help", detail)
    endedAt = performance.now()
    label("start", "Play again")
    label("pilotStart", "↶ Rewind")
  }
  if (mode === "playing") {
    previous = performance.now()
    bank = 0
    frame = requestAnimationFrame(loop)
    canvas.focus({ preventScroll: true })
  }
  paint()
}
function abandon() {
  if (location.hash.startsWith("#run=")) history.replaceState(null, "", location.pathname + location.search)
  link = ""
}
// A new run on the same route unless told otherwise, so a player can learn it.
function begin(pilot = false, seed = game?.world.seed) {
  if (contextLost || !game) return
  abandon()
  run.reset(game.world.setting, seed)
  if (pilot) run.watch(true)
  modeTo("playing")
  reveal()
}
function toggle() {
  if (contextLost) return
  if (mode === "playing") {
    letGo()
    modeTo("paused")
  } else if (mode === "paused") modeTo("playing")
}
function start() {
  if (mode === "paused") toggle()
  else if (mode === "ready" && link) {
    modeTo("playing")
    reveal()
  } else if (mode === "ready" || mode === "ended") begin()
}
function pilot() {
  if (mode === "ready") {
    begin(!link)
    return
  }
  if (mode === "ended") {
    rewind()
    return
  }
  if (!game || contextLost) return
  const on = !(run.playing || game.session.bot)
  run.fork()
  abandon()
  buttons.clear(true)
  run.watch(on)
  if (mode === "paused") toggle()
  else {
    paint()
    canvas.focus({ preventScroll: true })
  }
}
function rewind() {
  if (!game || contextLost || mode === "ready" || !game.world.tick) return
  abandon()
  run.rewind()
  buttons.clear(true)
  modeTo("paused")
  reveal()
}
// The last press of a lost run must not also start the next one.
const settling = () => mode === "ended" && performance.now() - endedAt < 500
// Every change of the held buttons, from keys, fingers and the pad.
function hold(mask) {
  if (!game || contextLost || mode === "error") return
  if (mask) {
    if (settling()) return
    if (mode === "ready" || mode === "ended") begin()
    if (mode === "paused") toggle()
    abandon()
  } else if (mode !== "playing" || run.playing || game.session.bot) return
  run.hold(mask)
  paint()
  canvas.focus({ preventScroll: true })
}
// Before a pause or a blur, while the player's fingers may leave without telling the page.
function letGo() {
  if (mode === "playing" && !run.playing && !game.session.bot) run.release()
  buttons.clear(true)
}
function advance(ticks) {
  run.advance(ticks)
  playEvents()
  if (game.session.over || run.finished) {
    modeTo("ended")
    return false
  }
  return true
}
function loop(now) {
  if (mode !== "playing" || contextLost) return
  try {
    bank += Math.max(0, Math.min(8, (now - previous) * 0.06))
    previous = now
    const ticks = Math.floor(bank)
    if (ticks) {
      bank -= ticks
      if (!advance(ticks)) return
      paint()
    }
    frame = requestAnimationFrame(loop)
  } catch (e) {
    fail(e)
  }
}
function fail(e) {
  console.error(e)
  cancelAnimationFrame(frame)
  mode = deck.dataset.mode = "error"
  $("message").hidden = false
  choice.hidden = true
  hud.hidden = true
  label("result", "Game unavailable")
  label("help", "Enable WebGL 2 and reload, or try another browser.")
  label("hint", e.message)
  for (const b of deck.querySelectorAll("button,input")) if (b.id !== "expand") b.disabled = true
}
async function setup() {
  if (!spec) {
    location.replace("/#games")
    return
  }
  document.title = spec.title + " — Play in Rend"
  label("gameTitle", spec.title)
  label("unit", spec.score)
  label("parameter", spec.parameter)
  label("hint", controls())
  label("next", "Play " + games[other].title + " →")
  $("next").href = "/play.html?game=" + other
  $("speed").hidden = !spec.speed
  $("pad").classList.toggle("two", Boolean(spec.pads.action))
  for (const id of ["left", "right", "alternate", "action"]) {
    const [button, text] = spec.pads[id] || []
    $(id).hidden = !button
    if (!button) continue
    label(id, text)
    buttons.touch($(id), () => button)
  }
  const base = "/art/" + name
  $("rules").href = base + ".blood"
  $("draws").href = base + "-scene.blood"
  $("shader").href = base + ".frag"
  label(
    "info",
    "Change " +
      spec.parameter.toLowerCase() +
      " mid-run. Pause to step through one tick at a time. Rewind takes you back up to two seconds and lets you choose a new move.",
  )
  canvas.setAttribute("aria-label", spec.title + ". " + spec.help + " " + controls())
  if (packed) {
    $("exit").hidden = true
    $("copy").hidden = true
    $("next").hidden = true
    $("rules").parentElement.parentElement.hidden = true
    $("editGame").hidden = true
    $("studioLink").href = "https://rend.unyth.com/"
    $("studioLink").querySelector("span").hidden = true
  } else {
    for (const id of ["studioLink", "editGame"])
      $(id).href = "/?edit=" + name + (build ? "&build=" + build : "") + "#build"
    label("editGame", "Edit " + spec.title + " ↗")
  }
  game = await cartridge(canvas, name, { installed: assets(), build })
  run = timeline(game)
  if (location.hash.startsWith("#run=")) {
    link = location.hash.slice(5)
    try {
      run.open(link)
    } catch (e) {
      abandon()
      $("engine").open = true
      label("notice", "Replay rejected. " + e.message)
    }
  }
  if (!link) game.preview()
  modeTo("ready")
  $("start").onclick = start
  $("pilotStart").onclick = pilot
  if (spec.routes) label("reroute", "New " + spec.routes.toLowerCase())
  $("reroute").onclick = () => begin(false, 1 + Math.floor(Math.random() * 9998))
  $("toggle").onclick = toggle
  $("widePause").onclick = toggle
  $("wideRewind").onclick = rewind
  $("pilot").onclick = pilot
  $("rewind").onclick = rewind
  $("restart").onclick = () => begin()
  $("sound").onclick = toggleSound
  $("setting").oninput = (e) => {
    if (run.playing) {
      run.fork()
      abandon()
    }
    const value = Number(e.target.value)
    if (mode === "ready") game.session.tune(value)
    else run.tune(value)
    paint()
  }
  $("step").onclick = () => {
    if (mode === "playing") toggle()
    if (mode !== "paused") return
    if (advance(1)) paint()
  }
  $("copy").onclick = async () => {
    if (mode === "playing") toggle()
    let url
    try {
      url =
        location.origin +
        location.pathname +
        "?game=" +
        name +
        (build ? "&build=" + build : "") +
        "#run=" +
        run.encode()
      await navigator.clipboard.writeText(url)
      label("notice", "Copied a replay through tick " + game.world.tick + ". Open the link to watch or take over.")
    } catch (e) {
      label("notice", url || e.message)
    }
  }
  buttons.touch(canvas, (e) => {
    if (mode !== "playing") {
      e.preventDefault()
      if (!settling()) start()
      return 0
    }
    const box = canvas.getBoundingClientRect()
    return spec.touch(
      rotated() ? (e.clientY - box.top) / box.height : (e.clientX - box.left) / box.width,
    )
  })
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault()
    if (mode === "playing") toggle()
    contextLost = true
    label("result", "Restoring graphics…")
    choice.hidden = true
  })
  canvas.addEventListener("webglcontextrestored", async () => {
    try {
      await game.prepare()
      contextLost = false
      modeTo(mode)
    } catch (e) {
      fail(e)
    }
  })
  addEventListener("keydown", (e) => {
    if (e.metaKey || e.altKey || e.ctrlKey || e.target.matches("input,textarea,select")) return
    if (e.code === "Space" && e.target.matches("button,summary,a")) return
    if (buttons.keydown(e) || e.repeat) return
    if (e.code === "KeyP" || e.code === "Escape") {
      e.preventDefault()
      toggle()
    } else if (e.code === "KeyR") {
      e.preventDefault()
      rewind()
    } else if (e.code === "Space" || (e.code === "Enter" && e.target === canvas)) {
      e.preventDefault()
      start()
    }
  })
  addEventListener("keyup", buttons.keyup)
  // A clicked button would keep the focus and take the next Space, which belongs to the game. A click by keyboard has
  // no count, and whoever uses one stays on the button.
  deck.addEventListener("click", (e) => {
    if (e.detail && mode === "playing" && e.target.closest("button")) canvas.focus({ preventScroll: true })
  })
  addEventListener("blur", letGo)
  const background = () => {
    if (mode === "playing") toggle()
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) background()
  })
  addEventListener("pagehide", background)
  touch.addEventListener("change", () => {
    $("pad").hidden = !touch.matches
    label("hint", controls())
  })
}
const portrait = matchMedia("(max-width:700px) and (orientation:portrait)")
const rotated = () => deck.classList.contains("expanded") && portrait.matches
$("expand").onclick = async () => {
  if (document.fullscreenElement) await document.exitFullscreen()
  else if (deck.classList.contains("expanded")) deck.classList.remove("expanded")
  else if (portrait.matches) deck.classList.add("expanded")
  else {
    try {
      await deck.requestFullscreen()
    } catch {
      deck.classList.add("expanded")
    }
  }
  fullLabel()
}
function fullLabel() {
  const full = document.fullscreenElement || deck.classList.contains("expanded")
  const title = full ? "Exit full screen" : "Full screen"
  $("expand").setAttribute("aria-label", title)
  $("expand").title = title
  $("expand").querySelector("span").textContent = full ? "Exit" : "Full screen"
}
document.addEventListener("fullscreenchange", fullLabel)
setup().catch(fail)

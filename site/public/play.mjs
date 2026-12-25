import { cartridge, games, timeline } from "./arcade.mjs"
import { createButtons } from "./buttons.mjs"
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
  return { urls, wasm: unpack(packed.wasm).buffer }
}
const fox = name === "foxfire"
const spec = Object.hasOwn(games, name) ? games[name] : null
const other = fox ? "driftline" : "foxfire"
const canvas = $("game"),
  deck = $("deck")
const touch = matchMedia("(any-pointer:coarse)")
const hud = document.querySelector(".hud")
const choice = document.querySelector(".choice")
const buttons = createButtons({ keys: spec?.keys, change: hold })
const help = fox ? "Jump over thorns and collect the wisps." : "Dodge traffic and reach the finish."
const controls = () =>
  fox
    ? touch.matches
      ? "Tap to jump. Tap again in midair to jump twice."
      : "Space or ↑ to jump. Press again for a double jump."
    : touch.matches
      ? "Tap either side to change lanes."
      : "← → or A D to change lanes."
let game,
  run,
  state,
  mode = "loading",
  frame = 0,
  previous = 0,
  bank = 0,
  link = "",
  endedAt = 0,
  contextLost = false
let audioContext,
  sound = false
const samples = {}
// The game reports what happened. Its table says how that sounds.
function playEvents() {
  for (const [id, level] of game.drain()) {
    const cue = spec.cues[id]
    if (cue) playSample(cue.sound, cue.pitch?.[Math.min(level, cue.pitch.length - 1)], cue.gain)
  }
}
function playSample(id, pitch = 1, volume = 0.39) {
  if (!sound || !samples[id] || document.hidden) return
  const effect = audioContext.createBufferSource(),
    gain = audioContext.createGain()
  effect.buffer = samples[id]
  effect.playbackRate.value = pitch
  gain.gain.value = volume
  effect.connect(gain).connect(audioContext.destination)
  effect.start()
}
async function toggleSound() {
  const button = $("sound")
  button.disabled = true
  try {
    if (!audioContext) {
      audioContext = new AudioContext()
      await audioContext.resume()
      await Promise.all(
        ["impact", ...(fox ? ["jump", "wisp"] : ["pass"])].map(async (id) => {
          if (packed) {
            samples[id] = await audioContext.decodeAudioData(unpack(packed[id]).buffer)
            return
          }
          const response = await fetch("/" + id + ".mp3")
          if (!response.ok) throw Error("Missing sound")
          samples[id] = await audioContext.decodeAudioData(await response.arrayBuffer())
        }),
      )
    }
    if (sound) await audioContext.suspend()
    else await audioContext.resume()
    sound = !sound
    button.setAttribute("aria-pressed", String(sound))
    button.title = sound ? "Mute sound" : "Enable sound"
    button.setAttribute("aria-label", button.title)
    if (sound) playSample(fox ? "wisp" : "pass")
  } catch {
    $("hint").textContent = "Sound is unavailable on this device."
    await audioContext?.close()
    audioContext = null
    sound = false
  } finally {
    button.disabled = false
  }
}
function label(id, text) {
  if ($(id).textContent !== text) $(id).textContent = text
}
function paint() {
  if (contextLost) return
  game.send()
  const ready = mode === "ready"
  const live = mode === "playing"
  const active = live || mode === "paused"
  hud.hidden = ready
  canvas.dataset.tick = state[1]
  canvas.dataset.hash = game.hash
  canvas.dataset.hearts = state[4]
  canvas.dataset.score = state[2]
  canvas.dataset.agent = state[8]
  canvas.dataset.setting = state[7]
  $("health").setAttribute("aria-label", state[4] + " lives remaining")
  for (let i = 0; i < 3; i++) $("health").children[i].classList.toggle("empty", i >= state[4])
  $("track").firstElementChild.style.transform = "scaleX(" + state[5] / state[6] + ")"
  label("score", String(state[2]).padStart(2, "0"))
  if (!fox) $("speed").firstElementChild.textContent = String(state[14])
  $("watching").hidden = !(state[8] || run.playing)
  const takeover = touch.matches
    ? fox
      ? "Tap to jump"
      : "Tap either side to steer"
    : fox
      ? "Space to jump"
      : "← → to steer"
  const wide = document.fullscreenElement || deck.classList.contains("expanded")
  label("watching", (run.playing ? "Replay" : "Bot playing") + (live && wide ? " · " + takeover : ""))
  $("toggle").disabled = !active
  label("toggle", live ? "Pause" : "Resume")
  $("restart").disabled = ready && !link
  $("rewind").disabled = ready || state[1] === 0
  $("wideRewind").hidden = (mode !== "paused" && mode !== "ended") || !state[1]
  $("pilot").disabled = !active
  $("pilot").setAttribute("aria-pressed", String(active && Boolean(state[8])))
  label("pilot", active && (run.playing || state[8]) ? "Take over" : "Watch bot")
  $("setting").disabled = Boolean(link) && ready
  $("setting").value = state[7]
  label("value", spec.values[state[7]] + " " + spec.unit)
  $("step").disabled = !active
  $("copy").disabled = ready || state[1] === 0
  label(
    "readout",
    ready
      ? Math.ceil(game.bytes / 1024) + " KiB Wasm · 60 ticks/s"
      : "Tick " + state[1] + " · " + game.packets + " draws",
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
  choice.hidden = mode === "error"
  $("pad").hidden = !touch.matches || mode === "error"
  label("hint", controls())
  if (mode === "ready") {
    label("result", "")
    label("help", link ? "Verified replay · Take over at any time" : help)
    label("start", link ? "Play replay" : "▶ Play")
    label("pilotStart", link ? "New run" : "Watch bot")
  } else if (mode === "paused") {
    label("result", "Paused")
    label("help", run.playing ? "Resume the replay or take over." : controls())
    label("start", "Resume")
    label("pilotStart", state[8] || run.playing ? "Take over" : "Watch bot")
  } else if (mode === "ended") {
    label(
      "result",
      state[3] === 2
        ? fox
          ? "Shrine reached"
          : "Finish line"
        : state[3] === 1
          ? fox
            ? "Caught in thorns"
            : "Wrecked"
          : "End of replay",
    )
    label("help", state[2] + " " + spec.score + " · " + (state[1] / 60).toFixed(2) + " seconds")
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
function begin(pilot = false) {
  if (contextLost || !game) return
  abandon()
  run.reset(state[7])
  if (pilot) run.record(13, 1)
  modeTo("playing")
  reveal()
}
function toggle() {
  if (contextLost) return
  if (mode === "playing") {
    letGo()
    game.send(0, 6, 0, false)
    modeTo("paused")
  } else if (mode === "paused") {
    game.send(0, 7, 0, false)
    modeTo("playing")
  }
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
  const on = !(run.playing || state[8])
  run.fork()
  abandon()
  buttons.clear(true)
  run.record(13, on ? 1 : 0)
  if (mode === "paused") toggle()
  else {
    paint()
    canvas.focus({ preventScroll: true })
  }
}
function rewind() {
  if (!game || contextLost || mode === "ready" || !state[1]) return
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
    run.fork()
    abandon()
  } else if (mode !== "playing" || run.playing || state[8]) return
  run.record(14, mask)
  playEvents()
  paint()
  canvas.focus({ preventScroll: true })
}
// Before a pause or a blur, while the player's fingers may leave without telling the page.
function letGo() {
  if (mode === "playing" && state[29] && !run.playing && !state[8]) run.record(14, 0)
  buttons.clear(true)
}
function advance(ticks) {
  run.advance(ticks)
  playEvents()
  if (state[3] || run.finished) {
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
  $("speed").hidden = fox
  for (const id of ["left", "right"]) {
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
  canvas.setAttribute("aria-label", spec.title + ". " + help + " " + controls())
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
  state = game.state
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
    if (mode === "ready") game.send(0, 12, value, false)
    else run.record(12, value)
    paint()
  }
  $("step").onclick = () => {
    if (mode === "playing") toggle()
    if (mode !== "paused") return
    game.send(0, 7, 0, false)
    if (advance(1)) {
      game.send(0, 6, 0, false)
      paint()
    }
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
      label("notice", "Copied a replay through tick " + state[1] + ". Open the link to watch or take over.")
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

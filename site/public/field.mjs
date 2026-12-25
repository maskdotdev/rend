import { startSiege } from "./siege-player.mjs"
import { $, binary, fmt } from "./common.mjs"
const shell = $("fieldShell")
new ResizeObserver(() => {
  if (!document.fullscreenElement && frameElement)
    frameElement.style.height = Math.ceil(shell.getBoundingClientRect().height) + 3 + "px"
}).observe(shell)
const canvas = $("army")
const lenses = [...document.querySelectorAll("[data-zoom]")]
const keys = [...document.querySelectorAll("[data-key]")].concat(lenses, $("hud"), $("largeControls"))
const spells = [...document.querySelectorAll(".spells button")].map((button) => ({
  button,
  name: button.textContent,
  slot: +button.dataset.key,
}))
let large = matchMedia("(max-width: 820px)").matches
function controls() {
  $("largeControls").setAttribute("aria-pressed", large)
  $("largeControls").textContent = large ? "In-game controls" : "Large controls"
  $("battlebar").hidden = !large
  shell.classList.toggle("large", large)
}
controls()
$("largeControls").onclick = () => {
  large = !large
  controls()
}
keys.forEach((b) => (b.disabled = true))
async function init() {
  const [code, art] = await Promise.all([binary("/siege.wasm"), binary("/field.rpk")])
  // Session header from control.blood and the Grand camera after the packed roster.
  const first = 128,
    stride = 3,
    camera = first + 100000 * stride
  let sample = ""
  function roster(state) {
    // Version 3 packs a fighter into three words. The condition's low
    // byte is HP (examples/siege/src/legion.blood). Death is temporary,
    // so cumulative kills would undercount the current army.
    if (state[0] !== 3 || state.length !== 301056) throw Error("Unknown Grand Siege roster format.")
    // Use the same tick for every troop count. Refresh immediately after an
    // order, pause, reset or end of battle even within the same 15 ticks.
    const bucket = [Math.floor(state[2] / 15), state[3], state[20], state[23]].join("/")
    if (bucket === sample) return
    sample = bucket
    let up = 0,
      returning = 0
    for (let i = first + 1; i < camera; i += stride) {
      if (state[i] & 255) up++
      else returning++
    }
    const summary = {
      armyTotal: fmt(up + returning) + " fighters",
      alive: fmt(up) + " active",
      returning: fmt(returning) + " returning",
      slain: fmt(state[5]) + " slain",
    }
    for (const [id, label] of Object.entries(summary))
      if ($(id).textContent !== label) $(id).textContent = label
  }
  let armed = false,
    hidden = false,
    over = false,
    paused = false,
    agent = false,
    zoom = 12,
    previous = ""
  function display(s) {
    roster(s)
    hidden = Boolean(s[camera + 2])
    over = Boolean(s[3])
    agent = Boolean(s[22])
    paused = s[20] !== 1
    zoom = s[camera + 3] || s[camera] >>> 31 ? 12 : s[camera] ? 3 : 1
    const seconds = Math.floor(s[2] / 60)
    // The large controls read the same scoreboard and spell timers as
    // examples/siege/src/field.blood. The battlefield remains a single canvas.
    const cooldowns = spells.map(({ slot }) => Math.ceil(s[15 + slot] / 60))
    const stamp = [seconds, zoom, s[3], s[20], s[21], s[22], s[23], hidden, armed, s[4], ...cooldowns].join("/")
    if (stamp === previous) return
    previous = stamp
    shell.classList.toggle("hasHud", armed && !hidden && !over)
    $("pan").hidden = zoom === 1 || !armed || over
    const remaining = 60 - seconds
    const clock = Math.floor(remaining / 60) + ":" + String(remaining % 60).padStart(2, "0")
    if ($("elapsed").textContent !== clock) $("elapsed").textContent = clock
    $("gate").textContent = "Gate " + fmt(s[4]) + " HP"
    $("toggle").textContent = over ? "Replay" : paused || !armed ? "Play" : "Pause"
    $("auto").textContent = agent ? "Bot on" : "Bot off"
    $("auto").setAttribute("aria-pressed", agent)
    $("hud").textContent = hidden ? "Show game UI" : "Hide game UI"
    for (const b of lenses) b.setAttribute("aria-pressed", +b.dataset.zoom === zoom)
    spells.forEach(({ button, name, slot }, i) => {
      const label = cooldowns[i] ? name + " " + cooldowns[i] + "s" : name
      if (button.textContent !== label) button.textContent = label
      button.setAttribute("aria-pressed", slot === s[21])
    })
    if (armed)
      $("help").textContent = over
        ? (s[3] === 1 ? "The gate held." : "The gate fell.") + " Rewind to try a different order."
        : paused
          ? "Battle paused. Press Play to resume."
          : hidden
            ? "Tap the battlefield to bring back the controls."
            : (agent ? "The bot is casting. Take over with a spell." : "Pick a spell, then tap the field.") +
              (s[23] ? "  ·  " + s[23] + (s[23] === 1 ? " cast" : " casts") : "")
  }
  const player = await startSiege(canvas, code, art, null, undefined, display)
  function press(key) {
    player.press(key)
  }
  function refresh() {
    display(player.snapshot({ pixels: false }).state)
  }
  function open() {
    if (!armed) {
      armed = true
      player.suspend(false)
      $("opening").hidden = true
      if (hidden) press("h")
      refresh()
    }
  }
  function toggle() {
    if (!armed) open()
    else press(" ")
  }
  function frame(zoomTo) {
    const s = player.snapshot({ pixels: false }).state
    if (s[camera + 3]) press("t")
    if (zoomTo === 12) press("t")
    else {
      refresh()
      for (let i = 0; i < 3 && zoom !== zoomTo; i++) {
        press("v")
        refresh()
      }
    }
    refresh()
  }
  function start() {
    armed = false
    player.suspend(false)
    press("r")
    press(" ")
    frame(1)
    press("h")
    player.snapshot()
    player.suspend(true)
    $("help").textContent = "Zoom in to a formation or follow a single fighter."
    $("opening").hidden = false
    $("begin").textContent = "Start the siege →"
  }
  start()
  keys.concat($("toggle"), $("begin")).forEach((b) => (b.disabled = false))
  function command() {
    if (!frameElement?.dataset.start) return
    delete frameElement.dataset.start
    if (!armed) open()
    else if (paused && !over) toggle()
  }
  window.addEventListener("command", command)
  command()
  $("begin").onclick = toggle
  $("toggle").onclick = toggle
  for (const b of lenses)
    b.onclick = () => {
      if (!armed) player.suspend(false)
      frame(+b.dataset.zoom)
      if (!armed) {
        player.snapshot()
        player.suspend(true)
      }
    }
  for (const b of document.querySelectorAll("[data-key]"))
    b.onclick = () => {
      const key = b.dataset.key
      if (key === "r") return start()
      open()
      if (over && key !== "z") press(" ")
      if ("123".includes(key)) {
        if (hidden) press("h")
        if (paused && !over) press(" ")
        if (agent) press("a")
      }
      press(key)
      refresh()
    }
  $("hud").onclick = () => {
    if (!armed) open()
    else press("h")
  }
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting && armed && !paused && !over) press("escape")
  }).observe(canvas)
}
$("full").onclick = async () => {
  if (document.fullscreenElement) return document.exitFullscreen()
  try {
    await shell.requestFullscreen()
  } catch {
    window.open("/field.html", "_blank", "noopener")
  }
}
document.addEventListener("fullscreenchange", () => {
  $("full").textContent = document.fullscreenElement ? "Exit full screen" : "Full screen ⛶"
})
init().catch((err) => {
  $("begin").textContent = "Siege unavailable"
  $("help").textContent = err.message
  console.error(err)
})

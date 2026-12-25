// Clash is a Blood game. This host supplies time, controls, a short
// checkpoint history and the same WebGL presenter used by the preview.
import { createRenderer } from "./renderer.mjs"
import { loadGame, frameHash, INPUT_WORDS } from "./game.mjs"
import { $ } from "./common.mjs"

const art = document.querySelector(".artwork"),
  hero = $("play"),
  surface = $("embers"),
  layer = $("renderLayer"),
  sword = $("strike"),
  root = document.documentElement,
  reduced = matchMedia("(prefers-reduced-motion: reduce)")
const tuning = ["glow", "sparks", "hue"]
const history = []
const input = new Uint32Array(INPUT_WORDS)
const checkpoint = input.subarray(8)
const [tick, score, mode, result] = [1, 2, 3, 7]
const paintings = new Map()
// CSS, the theme transition and WebGL all use the same image resource.
export function loadPainting(theme) {
  const url = theme === "dark" ? "/art/night.webp" : "/art/day.webp"
  if (!paintings.has(url)) {
    const image = new Image()
    image.src = url
    paintings.set(
      url,
      image.decode().then(
        () => image,
        (error) => {
          paintings.delete(url)
          throw error
        },
      ),
    )
  }
  return paintings.get(url)
}
let engine,
  game,
  loading,
  frame,
  last,
  visible = false,
  ready = false,
  paused = reduced.matches,
  revision = 0,
  partial = 0,
  pointer,
  shownTick = -1,
  lastLabel = ""
function resize() {
  const width = art.clientWidth,
    height = art.clientHeight
  const [px, py] = getComputedStyle(art.firstElementChild).backgroundPosition.split(" ").map(parseFloat)
  const scale = Math.max(width / 1672, height / 941)
  const left = ((width - 1672 * scale) * px) / 100,
    top = ((height - 941 * scale) * py) / 100
  const x = left + (1672 * scale * 493) / 960,
    y = top + (941 * scale * 233) / 540
  Object.assign(surface.style, {
    left: left + "px",
    top: top + "px",
    width: 1672 * scale + "px",
    height: 941 * scale + "px",
  })
  for (const [name, value] of Object.entries({
    x,
    y,
    entry: y - x * 0.592,
    exit: y + (width - x) * 0.592,
    target: (1672 * scale * 150) / 960,
  }))
    hero.style.setProperty("--" + name, value + "px")
}
new ResizeObserver(resize).observe(art)
resize()
function set(id, text) {
  if ($(id).textContent !== text) $(id).textContent = text
}
function describe(output) {
  const n = output[tick],
    playing = output[mode] === 1,
    done = output[mode] === 2
  const label = [output[mode], output[result], output[score], Math.floor(n / 120), paused].join("/")
  if (lastLabel !== label) {
    lastLabel = label
    $("shaderUI").dataset.state = done ? "done" : paused ? "paused" : "live"
    $("clashHint").hidden = !playing && !done
    $("leaveClash").hidden = !playing && !done
    const host = playing || done ? document.querySelector(".sceneBar") : $("knobs")
    if ($("parry").parentNode !== host)
      host.insertBefore($("parry"), playing || done ? $("leaveClash") : host.querySelector(".row"))
    $("strike").setAttribute(
      "aria-label",
      playing ? "Parry at the sword" : done ? "Restart timing test" : "Inspect the sword strike",
    )
    $("strike").title = playing ? "Parry" : done ? "Try again" : "Inspect the sword strike"
    set(
      "clashState",
      playing || done ? "Timing · " + output[score] + "/5" : paused ? "Rend · paused" : "Live in Rend",
    )
    set("parry", done ? "Play again" : playing ? "Parry" : "Try the timing test")
    set(
      "clashHint",
      done
        ? output[score] === 5
          ? "Perfect. Five parries!"
          : output[score] + " of 5 parried"
        : "Blow " +
            (1 + Math.floor(n / 120)) +
            "/5 · " +
            ["Parry when the rings meet", "Parried!", "Too early", "Missed"][output[result]],
    )
    set("freeze", paused ? "Resume" : "Pause")
    $("freeze").disabled = $("stepClash").disabled = done
  }
  // A slow frame can skip past the next multiple of five. Show the tick
  // that actually made it to the screen, including after a rewind.
  if (paused || done || n < shownTick || Math.floor(n / 5) !== Math.floor(shownTick / 5) || !$("fx").hidden) {
    set("clashTick", "Tick " + String(n).padStart(3, "0"))
    shownTick = n
  }
  $("rewindClash").disabled = !history.length
  if (!$("fx").hidden)
    set(
      "gpuStatus",
      "Blood → Wasm · WebGL 2 · " +
        output[32] +
        " draw packets · Frame " +
        frameHash(output).toString(16).padStart(8, "0"),
    )
}
function send(steps = 0, op = 0, x = 0, y = 0, id = 0) {
  input.set([2, steps, op, x, y, id, checkpoint[tick], +paused])
  const output = game.frame(input)
  if (op === 4 || (output[mode] === 1 && checkpoint[mode] !== 1)) history.length = 0
  else if (steps > 0) {
    history.push({ at: checkpoint.slice(), steps })
    if (history.length > 120) history.shift()
  }
  checkpoint.set(output.subarray(0, 32))
  engine.draw(output)
  describe(output)
}
function loop(now) {
  partial += Math.min(8, (now - last) * 0.06)
  last = now
  const steps = Math.floor(partial)
  if (steps > 0) {
    partial -= steps
    try {
      send(steps)
    } catch (error) {
      return unavailable(error)
    }
  }
  if (checkpoint[mode] !== 2) frame = requestAnimationFrame(loop)
}
function motion() {
  cancelAnimationFrame(frame)
  if (!ready || !visible || document.hidden || hero.classList.contains("playing")) return
  send()
  last = performance.now()
  partial = 0
  if (!paused && checkpoint[mode] !== 2) frame = requestAnimationFrame(loop)
}
function unavailable(error) {
  ready = false
  compare()
  motion()
  layer.hidden = sword.hidden = $("clashHint").hidden = $("parry").hidden = $("leaveClash").hidden = true
  $("knobs").disabled = true
  lastLabel = ""
  shownTick = -1
  $("shaderUI").dataset.state = "static"
  set("clashState", "Illustration")
  set("clashTick", "Offline")
  set(
    "gpuStatus",
    "Static illustration. Live effects need WebGL 2 and WebAssembly. " + (error?.message ?? ""),
  )
}
async function prepare() {
  const id = ++revision
  layer.hidden = true
  ready = false
  $("knobs").disabled = true
  motion()
  try {
    engine ??= createRenderer(surface)
    const [lakeImage, player] = await Promise.all([
      loadPainting(root.dataset.theme),
      (loading ??= loadGame("/clash.wasm")),
    ])
    if (id !== revision) return
    const scene = await engine.prepare(
      {
        vert: "/art/stage.vert",
        frag: "/art/stage.frag",
        atlas: "/art/atlas.png",
        lake: lakeImage.src,
        material: [0, 1, 1, 0],
      },
      { lakeImage },
    )
    if (id !== revision) return scene.abort()
    scene.commit()
    game = player
    ready = true
    compare()
    if (checkpoint[4]) send(0, 3)
    send()
    layer.hidden = sword.hidden = $("parry").hidden = false
    sword.disabled = $("parry").disabled = $("knobs").disabled = false
    motion()
  } catch (error) {
    if (id === revision) unavailable(error)
  }
}
surface.addEventListener("webglcontextlost", (e) => {
  e.preventDefault()
  revision++
  unavailable()
})
surface.addEventListener("webglcontextrestored", prepare)
new MutationObserver(prepare).observe(root, { attributes: true, attributeFilter: ["data-theme"] })
new MutationObserver(() => {
  if (hero.classList.contains("playing")) panel(false)
  motion()
}).observe(hero, { attributes: true, attributeFilter: ["class"] })
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting
  motion()
}).observe(art)
document.addEventListener("visibilitychange", motion)
reduced.onchange = () => {
  paused = reduced.matches
  motion()
}

function compare() {
  const value = Number($("wipe").value)
  $("wipe").nextElementSibling.value = value + "%"
  const extent = $("fx").hidden ? 100 : value
  art.style.setProperty("--wipe", (extent === 100 ? 110 : extent === 0 ? -10 : extent) + "%")
  $("curtain").hidden = extent === 100 || extent === 0 || !ready
}
$("wipe").oninput = compare
function panel(open) {
  $("fx").hidden = !open
  compare()
  $("lighting").setAttribute("aria-expanded", open)
  if (ready && open) send()
}
$("lighting").onclick = () => panel($("fx").hidden)
$("fxClose").onclick = () => {
  panel(false)
  $("lighting").focus({ preventScroll: true })
}
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#shaderUI,#strike") && !$("fx").hidden) panel(false)
})
function press() {
  if (!ready) return
  if (checkpoint[mode] !== 1) paused = false
  send(0, 10)
  motion()
}
$("parry").onclick = press
$("leaveClash").onclick = () => {
  if (!ready) return
  paused = reduced.matches
  send(0, 4)
  motion()
  $("lighting").focus({ preventScroll: true })
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!$("fx").hidden) $("fxClose").click()
    else if (checkpoint[mode] && !hero.classList.contains("playing")) $("leaveClash").click()
  }
  if (
    e.code === "Space" &&
    visible &&
    checkpoint[mode] === 1 &&
    !hero.classList.contains("playing") &&
    [document.body, sword, $("parry")].includes(e.target)
  ) {
    e.preventDefault()
    if (!e.repeat) press()
  }
})
function contact(op, e) {
  const box = surface.getBoundingClientRect()
  send(
    0,
    op,
    Math.floor(((e.clientX - box.left) * 960) / box.width),
    Math.floor(((e.clientY - box.top) * 540) / box.height),
    e.pointerId + 1,
  )
}
sword.onpointerdown = (e) => {
  if (!ready || checkpoint[mode] === 0 || e.button !== 0 || pointer !== undefined) return
  pointer = e.pointerId
  sword.setPointerCapture(pointer)
  contact(1, e)
}
sword.onpointerup = (e) => {
  if (pointer !== e.pointerId) return
  pointer = undefined
  if (!ready) return
  if (checkpoint[mode] !== 1) paused = false
  contact(2, e)
  motion()
}
sword.onlostpointercapture = sword.onpointercancel = (e) => {
  if (pointer !== e.pointerId) return
  pointer = undefined
  if (ready) send(0, 3)
}
sword.onclick = (e) => {
  if (!checkpoint[mode]) return panel($("fx").hidden)
  if (!e.detail) press()
}
$("freeze").onclick = () => {
  paused = !paused
  motion()
}
$("stepClash").onclick = () => {
  paused = true
  send(1)
  motion()
}
$("rewindClash").onclick = () => {
  paused = true
  let n = 0
  while (n < 60 && history.length) {
    const { at, steps } = history.pop()
    checkpoint.set(at)
    n += steps
  }
  if (n > 60) send(n - 60)
  if (checkpoint[4]) send(0, 3)
  for (const [i, name] of tuning.entries()) $(name).value = checkpoint[11 + i]
  tune()
  motion()
}
function tune() {
  for (const name of tuning) $(name).nextElementSibling.value = $(name).value + (name === "glow" ? "%" : "")
  send(0, 11, ...tuning.map((name) => Number($(name).value)))
}
for (const name of tuning) $(name).oninput = tune
$("fxReset").onclick = () => {
  $("wipe").value = "100"
  compare()
  for (const name of tuning) $(name).value = $(name).defaultValue
  tune()
}
prepare()

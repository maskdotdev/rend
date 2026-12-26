import { $, download } from "./common.mjs"
import { sourceEditor, archive } from "./editor.mjs"
import { cartridge, games, session } from "./arcade.mjs"
import { createButtons } from "./buttons.mjs"
import { projects, variant, match } from "./edits.mjs"
import { portable } from "./offline.mjs"

const local = $("gameStudio").dataset.studio === "local"
const kit = document.querySelector(".kitLinks")
const kitHome = kit?.parentElement
const tabs = [...document.querySelectorAll("[data-project]")]
const stored = new Map()
const query = new URL(location.href).searchParams
const selected = tabs.find((t) => t.dataset.project === query.get("edit"))?.dataset.project || "foxfire"
const initialBuild = /^[123]$/.test(query.get("build")) ? Number(query.get("build")) : 0
const reduced = matchMedia("(prefers-reduced-motion: reduce)")
const inputs = [
  "applyCart",
  "editMotion",
  "editColor",
  "editReset",
  "cartRules",
  "cartScene",
  "saveCart",
  "exportCart",
  "runCartTest",
  "cartPause",
  "cartBot",
  "cartReset",
  "goLeft",
  "goRight",
  "goDrift",
  "goBoost",
]
let current = null,
  nearby = false,
  visible = false,
  frame = 0,
  previous = 0,
  bank = 0,
  selection = 0,
  project = selected
const status = (message) => {
  $("cartNotice").textContent = message
}
const error = (message) => {
  $("cartError").textContent = message
}
function setBusy(busy) {
  for (const key of inputs) $(key).disabled = busy
  for (const tab of tabs) tab.disabled = busy
  $("moreStudio").disabled = busy
}
function cancel() {
  cancelAnimationFrame(frame)
  frame = 0
}
function display(doc) {
  if (current !== doc) return
  const { world } = doc.game
  const { bot } = doc.game.session
  const over = ["", "Lost", "Finished"][world.outcome]
  $("cartTick").textContent =
    (over || (bot ? "Bot" : "You")) +
    " · Tick " +
    world.tick +
    " · " +
    (games[doc.name].speed
      ? games[doc.name].speed(world) + " km/h"
      : world.points + " " + games[doc.name].score)
  $("cartPause").textContent = over ? "Replay" : doc.paused ? "Resume" : "Pause"
  $("cartBot").textContent = bot && !over ? "Take over" : "Watch bot"
  doc.canvas.dataset.tick = world.tick
  doc.canvas.dataset.hash = doc.game.hash
  doc.canvas.dataset.agent = Number(bot)
  doc.canvas.dataset.setting = world.setting
}
function motion() {
  cancel()
  const doc = current
  if (!doc || doc.paused || doc.lost || document.hidden || !visible || doc.game.session.over) return
  previous = performance.now()
  bank = 0
  function draw(now) {
    if (current !== doc) return
    bank += Math.max(0, Math.min(8, (now - previous) * 0.06))
    previous = now
    const ticks = Math.floor(bank)
    if (ticks) {
      bank -= ticks
      try {
        doc.game.session.advance(ticks)
        doc.game.draw()
        display(doc)
      } catch (e) {
        doc.paused = true
        error(e.message)
        return
      }
    }
    if (!doc.game.session.over) frame = requestAnimationFrame(draw)
  }
  frame = requestAnimationFrame(draw)
}
// Starts over at the same setting, for a player.
const restart = ({ game }) => game.session.reset(0, game.world.setting)
function hold(doc, mask) {
  const { session } = doc.game
  if (current !== doc || $("goRight").disabled) return
  if (mask) {
    if (session.over) restart(doc)
    doc.paused = false
    doc.canvas.focus({ preventScroll: true })
  } else if (session.bot) return
  session.hold(mask)
  display(doc)
  motion()
}
function focus(doc, key, replace) {
  doc.key = key
  const item = projects[doc.name]
  const index = key === "rules" ? 0 : 1
  const [, , before, after] = item.options[index]
  const text = doc.files[key]
  const locate = text.includes(before)
    ? before
    : text.includes(after)
      ? after
      : key === "rules"
        ? item.locate
        : "fn "
  doc.editor.open(key, replace ? text : undefined, locate)
  $("cartRules").setAttribute("aria-pressed", String(key === "rules"))
  $("cartScene").setAttribute("aria-pressed", String(key === "scene"))
}
function sync(doc) {
  if (current !== doc) return
  const dirty = doc.files.rules !== doc.built.rules || doc.files.scene !== doc.built.scene
  $("buildFlag").textContent = dirty
    ? "Unbuilt edits"
    : "Build " + String(doc.version).padStart(2, "0") + " ready"
  $("exportCart").disabled = $("runCartTest").disabled = dirty
  for (const [index, [title, key, , after]] of projects[doc.name].options.entries()) {
    const el = $(index ? "editColor" : "editMotion")
    el.textContent = title
    el.setAttribute("aria-pressed", String(doc.files[key].includes(after)))
  }
}
function note(doc) {
  if (current === doc)
    $("cartReport").textContent =
      "Run the same bot with five different " +
      (doc.name === "foxfire" ? "jump strengths." : "steering speeds.")
}
async function load(name) {
  const canvas = document.createElement("canvas")
  canvas.width = 960
  canvas.height = 540
  canvas.tabIndex = 0
  canvas.setAttribute(
    "aria-label",
    games[name].title +
      " preview. " +
      games[name].controls[1],
  )
  const slot = document.createElement("div")
  const base = "/art/" + name
  const source = async (path) => {
    const r = await fetch(path)
    if (!r.ok) throw Error("Could not load the " + name + " source.")
    return r.text()
  }
  const build = !local && name === selected ? initialBuild : 0
  const [game, rules, scene] = await Promise.all([
    cartridge(canvas, name, { build }),
    source(base + ".blood"),
    source(base + "-scene.blood"),
  ])
  const stock = { rules, scene }
  const files = variant(name, stock, build)
  const doc = {
    name,
    canvas,
    slot,
    game,
    stock,
    stockWorld: game.info.project,
    files,
    built: { ...files },
    version: 1,
    paused: true,
    key: "rules",
    lost: false,
  }
  doc.editor = sourceEditor(
    slot,
    files.rules,
    (key, value) => {
      doc.files[key] = value
      sync(doc)
    },
    () => apply(doc),
    "rules",
    projects[name].locate,
  )
  game.preview()
  const { keys, pads, touch } = games[name]
  const buttons = (doc.buttons = createButtons({ keys, change: (mask) => hold(doc, mask) }))
  buttons.touch(canvas, (e) => {
    const box = canvas.getBoundingClientRect()
    return touch((e.clientX - box.left) / box.width)
  })
  for (const [id, pad] of [
    ["goLeft", pads.left],
    ["goRight", pads.right],
    ["goDrift", pads.alternate],
    ["goBoost", pads.action],
  ])
    if (pad) buttons.touch($(id), () => (current === doc ? pad[0] : 0))
  canvas.addEventListener("keydown", buttons.keydown)
  canvas.addEventListener("keyup", buttons.keyup)
  canvas.addEventListener("blur", () => buttons.clear())
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault()
    doc.lost = true
    if (current === doc) cancel()
  })
  canvas.addEventListener("webglcontextrestored", async () => {
    try {
      await game.prepare()
      game.draw()
      doc.lost = false
      if (current === doc) motion()
    } catch (e) {
      if (current === doc) error(e.message)
    }
  })
  return doc
}
async function choose(name) {
  const request = ++selection
  project = name
  cancel()
  current?.buttons.clear()
  current = null
  for (const tab of tabs) tab.setAttribute("aria-pressed", String(name === tab.dataset.project))
  const workshop = name === "quiver"
  $("workshop").hidden = !workshop
  $("gameStudio").hidden = workshop
  if (kit) (workshop ? kitHome : $("featureLaunch")).append(kit)
  if (workshop || !nearby) return
  const fox = name === "foxfire"
  const { title, pads } = games[name]
  $("cartTitle").textContent = title + " / Play here"
  $("cartRules").textContent = projects[name].file
  $("applyCart").textContent = local ? "Apply changes ↻" : "Apply preset ↻"
  $("applyCart").title = local
    ? "Compile your Blood edits and update the game"
    : "Apply either preset or both together. Download Studio to compile other edits."
  for (const [id, pad] of [
    ["goLeft", pads.left],
    ["goRight", pads.right],
    ["goDrift", pads.alternate],
    ["goBoost", pads.action],
  ]) {
    $(id).hidden = !pad
    if (pad) $(id).textContent = pad[1]
  }
  $("tweakIntro").textContent =
    (fox
      ? "Try Lower gravity and tap the fox to jump. "
      : "Try Faster start, then steer and hold Drift through a bend. ") +
    (local
      ? "Edit the Blood code and apply it to the running game."
      : "Mix the two presets here. Download Studio to compile other edits.")
  status("")
  error("")
  setBusy(true)
  $("buildFlag").textContent = "Loading " + title
  try {
    if (!stored.has(name)) stored.set(name, load(name))
    const doc = await stored.get(name)
    if (request !== selection) return
    current = doc
    $("cartStage").replaceChildren(doc.canvas)
    $("cartEditor").replaceChildren(doc.slot)
    doc.editor.view.requestMeasure()
    focus(doc, doc.key, false)
    doc.game.draw()
    setBusy(false)
    sync(doc)
    display(doc)
    note(doc)
    motion()
  } catch (e) {
    stored.delete(name)
    if (request !== selection) return
    setBusy(false)
    for (const key of inputs) $(key).disabled = true
    $("buildFlag").textContent = "Unavailable"
    error(
      "This preview needs WebGL 2. Try the Quiver workshop or open the downloadable project. " + e.message,
    )
  }
}
async function apply(doc) {
  if (doc !== current || $("applyCart").disabled) return
  const files = { ...doc.files }
  const mask = local
    ? files.rules === doc.stock.rules && files.scene === doc.stock.scene
      ? 0
      : -1
    : match(doc.name, doc.stock, files)
  const wasPaused = doc.paused
  doc.buttons.clear()
  doc.paused = true
  cancel()
  setBusy(true)
  error("")
  status("")
  $("buildFlag").textContent = local ? "Compiling Blood…" : "Loading build…"
  try {
    if (mask === -1 && !local)
      throw Error(
        "This change needs local Studio. Save your code, then open the same game in the downloaded kit. Your working preview is still here.",
      )
    const response =
      mask >= 0
        ? await fetch("/art/" + doc.name + (mask ? "-" + mask : "") + ".wasm")
        : await fetch("/compile-game", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Rend-Site": "1" },
            body: JSON.stringify({ name: doc.name, files }),
          })
    if (!response.ok) throw Error(await response.text())
    const bytes = await response.arrayBuffer()
    // Rules can give World other fields. The local compiler says which it has now.
    const world = JSON.parse(response.headers.get("X-Rend-World") ?? "null") ?? doc.stockWorld
    const changedStart =
      doc.name === "driftline" &&
      files.rules.match(/const START_SPEED[^\n]*/)?.[0] !==
        doc.built.rules.match(/const START_SPEED[^\n]*/)?.[0]
    const fresh = await doc.game.replace(bytes, world)
    if (changedStart) {
      const { bot } = doc.game.session
      restart(doc)
      doc.game.session.bot = bot
    }
    doc.game.draw()
    doc.built = files
    doc.version++
    doc.paused = reduced.matches && wasPaused
    if (doc.game.session.over) doc.game.preview()
    if (changedStart) status("New starting speed applied. The car is back at the start.")
    else if (fresh) status("World has other fields in this build, so the run started over.")
    else if (doc.paused)
      status("Changes applied at tick " + doc.game.world.tick + ". Press Resume to see them in motion.")
    note(doc)
  } catch (e) {
    doc.paused = wasPaused
    error(e.message)
  } finally {
    setBusy(false)
    sync(doc)
    display(doc)
    motion()
  }
}
async function preset(index) {
  const doc = current
  if (!doc) return
  const [, key, before, after] = projects[doc.name].options[index]
  const code = doc.files[key]
  const undo = code.includes(after)
  const needle = undo ? after : before
  if (!code.includes(needle)) {
    error("That line has changed. Apply your edit or reset the code to use this preset.")
    return
  }
  doc.files[key] = code.replace(needle, undo ? before : after)
  focus(doc, key, true)
  await apply(doc)
}
$("editMotion").onclick = () => preset(0)
$("editColor").onclick = () => preset(1)
$("editReset").onclick = async () => {
  const doc = current
  doc.editor.reset()
  doc.files = { ...doc.stock }
  focus(doc, "rules", true)
  await apply(doc)
}
$("cartRules").onclick = () => focus(current, "rules")
$("cartScene").onclick = () => focus(current, "scene")
$("applyCart").onclick = () => apply(current)
$("cartPause").onclick = () => {
  const doc = current
  doc.buttons.clear()
  if (doc.game.session.over) {
    doc.game.preview()
    doc.paused = false
  } else doc.paused = !doc.paused
  display(doc)
  motion()
}
$("cartReset").onclick = () => {
  const doc = current
  restart(doc)
  doc.game.draw()
  doc.paused = true
  display(doc)
  motion()
}
$("cartBot").onclick = () => {
  const doc = current
  const { session } = doc.game
  if (session.over) restart(doc)
  session.bot = !session.bot
  doc.paused = false
  display(doc)
  motion()
}
$("saveCart").onclick = () => {
  const doc = current
  const files = { ["src/" + projects[doc.name].file]: doc.files.rules, "src/scene.blood": doc.files.scene }
  download(archive(files, doc.name), doc.name + "-source.zip")
  status(
    "In a copy of Rend Studio, put both saved Blood files in examples/" +
      doc.name +
      "/src. Then run ./studio.",
  )
}
$("exportCart").onclick = async () => {
  const doc = current
  setBusy(true)
  error("")
  status("Packing the running game and its artwork…")
  try {
    const html = await portable(doc.name, doc.game.module, doc.game.info)
    download(new TextEncoder().encode(html), games[doc.name].title + ".html")
    status(
      games[doc.name].title +
        ".html includes the player, sounds, shaders and this build. Double-click it to play offline.",
    )
  } catch (e) {
    error(e.message)
  } finally {
    setBusy(false)
    sync(doc)
  }
}
$("runCartTest").onclick = async () => {
  const doc = current
  setBusy(true)
  error("")
  try {
    const player = await session(doc.game.module, doc.game.info)
    const results = []
    for (let setting = 0; setting < 5; setting++) {
      player.reset(0, setting)
      player.bot = true
      player.advance(20000)
      if (!player.over) throw Error("The bot did not finish within 20,000 ticks.")
      results.push({ win: player.world.outcome === 2, points: player.world.points })
    }
    $("cartReport").textContent =
      results.filter((r) => r.win).length +
      "/5 finished · " +
      games[doc.name].score +
      " across settings · " +
      results.map((r) => r.points).join(" / ")
  } catch (e) {
    error(e.message)
  } finally {
    setBusy(false)
    sync(doc)
  }
}
for (const tab of tabs) tab.onclick = () => choose(tab.dataset.project)
$("roundsLink").onclick = () => choose("quiver")
$("moreStudio").onclick = () => {
  choose("quiver")
  $("build").scrollIntoView({ behavior: reduced.matches ? "instant" : "smooth" })
}
const observer = new IntersectionObserver(
  ([entry]) => {
    if (!entry.isIntersecting) return
    nearby = true
    observer.disconnect()
    choose(project)
  },
  { rootMargin: "500px" },
)
observer.observe($("build"))
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting
  motion()
}).observe($("cartStage"))
document.addEventListener("visibilitychange", motion)
choose(selected)

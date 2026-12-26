// The page around a stage game. The site's own player has a bot, a rewind and a slider that changes the
// rules, none of which belong in a blind test, so this one only plays. kit.mjs bundles it with the site's
// loader, drawing, buttons and sound.
import { cartridge, games } from "./arcade.mjs"
import { createButtons } from "./buttons.mjs"
import { createSound } from "./sound.mjs"

const $ = id => document.getElementById(id)
const packed = JSON.parse($("packed").textContent), spec = games[packed.name]
const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))
const blob = (data, type) => URL.createObjectURL(new Blob([data], { type }))
const canvas = $("game"), touch = matchMedia("(any-pointer:coarse)")
let game, mode = "ready", previous = 0, owed = 0, ended = 0, sounding = false

const sound = createSound({ cues: spec.cues, voice: spec.voice, load: async id => bytes(packed.sounds[id]).buffer })
const buttons = createButtons({ keys: spec.keys, change: hold })

// The loader wants a PNG background and the game ships a WebP.
async function png(webp) {
  const image = new Image()
  image.src = "data:image/webp;base64," + webp
  await image.decode()
  const copy = Object.assign(document.createElement("canvas"), { width: image.naturalWidth, height: image.naturalHeight })
  copy.getContext("2d").drawImage(image, 0, 0)
  return URL.createObjectURL(await new Promise(done => copy.toBlob(done, "image/png")))
}

function paint() {
  const { state } = game
  game.send()
  $("hearts").textContent = "♥".repeat(state[4]) + "♡".repeat(3 - state[4])
  $("score").textContent = state[2].toLocaleString("en-US")
  $("way").style.transform = `scaleX(${state[5] / state[6]})`
  $("speed").textContent = spec.speed ? spec.speed(state) + " km/h" : ""
}

function show(title, detail) {
  $("title").textContent = title
  $("detail").textContent = detail
  $("message").hidden = false
}

function begin() {
  game.send(0, 4, 1 + Math.floor(Math.random() * 9998), false)
  game.drain()
  mode = "playing"
  owed = 0
  previous = performance.now()
  $("message").hidden = true
  $("hud").hidden = false
}

function hold(mask) {
  if (!game) return
  if (mask && !sounding) {
    sounding = true
    sound.toggle().catch(() => {})
  }
  if (mode !== "playing") {
    // The last press of a lost run must not also start the next one.
    if (!mask || performance.now() - ended < 600) return
    begin()
  }
  game.send(0, 14, mask, false)
}

function loop(now) {
  requestAnimationFrame(loop)
  if (mode !== "playing") return
  owed += Math.min(8, Math.max(0, now - previous) * 0.06)
  previous = now
  const ticks = Math.min(8, Math.floor(owed)) // rounding can make it nine, which a game refuses
  if (!ticks) return
  owed -= ticks
  game.send(ticks, 0, 0, false)
  for (const [id, level] of game.drain()) sound.play(id, level)
  sound.follow(game.state)
  paint()
  if (!game.state[3]) return
  mode = "ended"
  ended = performance.now()
  sound.hush()
  const { title, detail } = spec.ended(game.state)
  show(title, detail + ". " + game.state[2].toLocaleString("en-US") + " points. Press any control to play again.")
}

async function start() {
  game = await cartridge(canvas, packed.name, { installed: { wasm: bytes(packed.wasm).buffer, urls: {
    vert: blob(bytes(packed.vert), "text/plain"), frag: blob(bytes(packed.frag), "text/plain"),
    atlas: blob(bytes(packed.atlas), "image/png"), lake: await png(packed.sky) } } })
  game.preview()
  show(spec.title, spec.controls[touch.matches || navigator.maxTouchPoints > 0 ? 0 : 1])
  for (const [id, [button, text]] of Object.entries(spec.pads)) {
    $(id).hidden = false
    $(id).textContent = text
    buttons.touch($(id), () => button)
  }
  // Some browsers report no coarse pointer inside a frame, so the first finger brings the buttons too.
  const fingers = () => { $("pads").hidden = false; $("app").classList.add("touch") }
  if (touch.matches || navigator.maxTouchPoints > 0) fingers()
  addEventListener("pointerdown", e => { if (e.pointerType === "touch") fingers() }, true)
  buttons.touch(canvas, e => {
    const box = canvas.getBoundingClientRect()
    return spec.touch((e.clientX - box.left) / box.width)
  })
  addEventListener("keydown", e => { if (!e.metaKey && !e.altKey && !e.ctrlKey) buttons.keydown(e) })
  addEventListener("keyup", buttons.keyup)
  addEventListener("blur", () => buttons.clear())
  document.addEventListener("visibilitychange", () => { previous = performance.now(); if (document.hidden) sound.hush() })
  requestAnimationFrame(loop)
}
start().catch(error => show("This game could not start", error.message))

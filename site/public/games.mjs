// Real Rend frames, drawn only while these previews are on the screen.
import { cartridge } from "./arcade.mjs"
const cards = [...document.querySelectorAll("[data-cartridge]")]
const motion = matchMedia("(prefers-reduced-motion: reduce)")
const pause = document.getElementById("previewMotion")
const active = new Set()
let playing = !motion.matches
function showStatus() {
  pause.textContent = playing ? "Pause previews Ⅱ" : "Play previews ▶"
  pause.setAttribute("aria-pressed", String(playing))
  for (const refresh of active) refresh()
}
pause.onclick = () => {
  playing = !playing
  showStatus()
}
motion.onchange = () => {
  playing = !motion.matches
  showStatus()
}
document.addEventListener("visibilitychange", showStatus)
for (const card of cards) {
  const name = card.dataset.cartridge
  const screen = card.querySelector("canvas")
  const readout = card.querySelector("small")
  let visible = false,
    player = null,
    frame,
    last,
    loaded = false,
    lost = false
  function label() {
    const text = (playing ? "Live" : "Paused") + " / Tick " + String(player.world.tick).padStart(4, "0")
    if (readout.textContent !== text) readout.textContent = text
  }
  function unavailable() {
    cancelAnimationFrame(frame)
    screen.hidden = true
    readout.textContent = "WebGL 2 required"
  }
  function draw(now) {
    if (now - last >= 1000 / 30) {
      try {
        const ticks = Math.min(8, Math.floor((now - last) * 0.06))
        last = Math.max(last + ticks / 0.06, now - 17)
        if (player.session.over) player.preview()
        else {
          player.session.advance(ticks)
          player.draw()
        }
        label()
      } catch {
        return unavailable()
      }
    }
    frame = requestAnimationFrame(draw)
  }
  function refresh() {
    cancelAnimationFrame(frame)
    if (!player || lost || screen.hidden) return
    label()
    if (playing && visible && !document.hidden) {
      last = performance.now()
      frame = requestAnimationFrame(draw)
    }
  }
  active.add(refresh)
  async function boot() {
    if (loaded) return
    loaded = true
    try {
      player = await cartridge(screen, name)
      player.preview()
      card.dataset.loaded = "true"
      refresh()
    } catch {
      unavailable()
    }
  }
  screen.addEventListener("webglcontextlost", (e) => {
    e.preventDefault()
    lost = true
    cancelAnimationFrame(frame)
    readout.textContent = "Restoring preview…"
  })
  screen.addEventListener("webglcontextrestored", async () => {
    if (!player) return
    try {
      await player.prepare()
      player.draw()
      lost = false
      refresh()
    } catch {
      unavailable()
    }
  })
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    if (visible) boot()
    refresh()
  }).observe(screen)
}
showStatus()

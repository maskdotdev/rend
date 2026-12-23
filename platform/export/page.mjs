// The page is also a portable file. It doesn't need HTTP, a service worker or a cache.
import { play } from "./player.mjs"
import { createGame } from "../web/game.mjs"

async function load(createRenderer) {
  const config = JSON.parse(document.getElementById("game").textContent)
  const payload = document.getElementById("cartridge")
  const files = JSON.parse(payload.textContent)
  payload.remove()
  function bytes(name) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(files[name])
    const source = atob(files[name])
    const data = new Uint8Array(source.length)
    for (let i = 0; i < source.length; i++) data[i] = source.charCodeAt(i)
    return data
  }
  const blob = name => URL.createObjectURL(new Blob([bytes(name)], {
    type: name.endsWith(".png") ? "image/png" : "text/plain",
  }))
  // The URLs live with this document so WebGL can restore after a context loss.
  const assets = { vert: blob("stage.vert"), frag: blob("stage.frag"), atlas: blob("atlas.png") }
  if (!config.sprites) {
    assets.lake = blob("lake.png")
    assets.material = config.material
  }
  // The input handler cancels the default press. Inside a portal the keyboard
  // would otherwise stay on the last link or button in the surrounding page.
  const canvas = document.querySelector("canvas")
  canvas.addEventListener("pointerdown", () => canvas.focus({ preventScroll: true }))
  return play({ ...config, canvas, wasm: bytes("game.wasm"), assets },
    { createGame, createRenderer })
}

// Only the renderer imported by this page's entry point goes into the download.
export function boot(createRenderer) {
  load(createRenderer).catch(error => {
    document.getElementById("status").textContent = `Couldn't start ${document.title}.\n${error.message}`
  })
}

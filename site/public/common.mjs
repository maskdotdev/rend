import { connect } from "./machine.mjs"
import { pixelTape } from "./tape.mjs"
export const $ = (id) => document.getElementById(id)
export const fmt = (n, digits = 0) => n.toLocaleString("en-US", { maximumFractionDigits: digits })
export const title = (s) => s[0].toUpperCase() + s.slice(1)
export function download(content, name) {
  const link = document.createElement("a")
  link.href = URL.createObjectURL(new Blob([content], { type: "application/octet-stream" }))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
export async function request(path, body) {
  const r = await fetch(
    path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Rend-Site": "1" },
          body: JSON.stringify(body),
        }
      : {},
  )
  if (!r.ok) throw Error(await r.text())
  return r
}
export const binary = async (path) => new Uint8Array(await (await request(path)).arrayBuffer())
const cache = new Map()
async function assets(name) {
  const config = await (await request("/" + name + ".json")).json()
  const code = await binary("/" + name + ".wasm")
  let art
  if (config.artBytes) {
    const packed = await binary("/" + name + ".rpk")
    const stream = new Blob([packed.subarray(4)]).stream().pipeThrough(new DecompressionStream("deflate"))
    art = new Uint8Array(await new Response(stream).arrayBuffer())
  }
  return { ...config, module: await WebAssembly.compile(code), art }
}
export async function game(name, visual = true, custom) {
  if (!cache.has(name)) cache.set(name, assets(name))
  const info = await cache.get(name)
  const module = custom ? await WebAssembly.compile(custom) : info.module
  if (WebAssembly.Module.imports(module).length) throw Error("The game needs a standalone Wasm module.")
  const { exports } = await WebAssembly.instantiate(module, {})
  exports.__wasm_call_ctors()
  const world = connect(info.project, pixelTape(info.format), exports, { art: visual && info.art, visual })
  return Object.assign(world, { moduleBytes: custom?.byteLength ?? info.bytes, artBytes: info.artBytes })
}
export function paint(canvas, world) {
  const { width, height } = world.project
  canvas.getContext("2d", { alpha: false }).putImageData(new ImageData(world.draw(), width, height), 0, 0)
}
export function near(id, load, other) {
  const targets = [$(id), other && $(other)].filter(Boolean)
  let started = false
  function start() {
    if (started) return
    started = true
    observer.disconnect()
    removeEventListener("hashchange", onHash)
    load().catch((err) => {
      $(id + "Error").textContent = err.message
      console.error(err)
    })
  }
  function onHash() {
    if (targets.some((target) => location.hash === "#" + target.id)) start()
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) start()
    },
    { rootMargin: "700px" },
  )
  for (const target of targets) observer.observe(target)
  addEventListener("hashchange", onHash)
  onHash()
}

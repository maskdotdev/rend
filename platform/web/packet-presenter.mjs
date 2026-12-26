// The browser player and the headless capture tool embed this with renderer.mjs. The
// enclosing session owns the clock and tape. Only the presenter reads the drawing buffer. It draws at the size of the
// canvas it is given, so a page can show more pixels than the game counts.
import { createRenderer } from "./renderer.mjs"

/** `lost()` hears that the picture is gone for now and `restored()` that it can be drawn again. */
export function packetPresenter(width, height, sprites, largeAtlas, { display, lost, restored, fail } = {}) {
  const surface = document.createElement("canvas")
  surface.width = width
  surface.height = height
  let renderer, shown, ready = false
  try { renderer = createRenderer(surface, { installed: true, session: true, sprites, largeAtlas }) } catch (cause) {
    if (!display) throw cause
    throw Object.assign(Error(`${display} needs WebGL 2, which this browser does not offer. ` +
      "Turn on hardware acceleration in its settings, or try a current version of another browser."), { plain: true })
  }
  // The browser can take the picture away at any time, for example when a laptop changes its graphics card.
  surface.addEventListener("webglcontextlost", () => { ready = false; lost?.() })
  surface.addEventListener("webglcontextrestored", () => {
    if (shown) prepare(shown).then(revision => { revision.commit(); restored?.() }).catch(error => fail?.(error))
  })
  async function prepare(bytes) {
    // A reload replaces the memory that this may point into.
    const kept = bytes === shown ? bytes : bytes.slice()
    if (bytes.length < 44 || bytes.length % 4) throw Error("Missing packet assets")
    const info = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 44, 44)
    const mode = sprites ? 1 : largeAtlas ? 2 : 0
    if (info.getUint32(0) !== 0x52504131 || info.getUint32(8, true) !== mode) throw Error("Invalid packet asset format")
    let at = info.getUint32(4, true)
    if (at % 4 !== 0) throw Error("Invalid game art length")
    const manifest = { material: [28, 32, 36, 40].map(n => info.getFloat32(n, true)) }
    const urls = []
    try {
      for (const [index, name] of ["vert", "frag", "atlas", "lake"].entries()) {
        const size = info.getUint32(12 + index * 4, true)
        if (name === "lake" && sprites && !size) continue
        if (!size || at + size > bytes.length - 44) throw Error("Truncated packet assets")
        const type = index < 2 ? "text/plain" : bytes[at] === 82 ? "image/webp" : "image/png"
        manifest[name] = URL.createObjectURL(new Blob([bytes.subarray(at, at + size)], { type }))
        urls.push(manifest[name])
        at += size
      }
      if (Math.ceil(at / 4) * 4 !== bytes.length - 44) throw Error("Wrong packet asset size")
      const { commit, abort } = await renderer.prepare(manifest)
      return { abort, commit() { commit(); shown = kept; ready = true } }
    } finally {
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }
  function draw(words, context) {
    if (!ready) return
    const { width, height } = context.canvas
    if (surface.width !== width || surface.height !== height) [surface.width, surface.height] = [width, height]
    renderer.draw(words)
    context.drawImage(surface, 0, 0)
  }
  return { prepare, draw, destroy: renderer.destroy }
}

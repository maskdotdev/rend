// The browser player and the headless capture tool embed this with renderer.mjs. The
// enclosing session owns the clock and tape. Only the presenter reads the drawing buffer.
import { createRenderer } from "./renderer.mjs"

export function packetPresenter(width, height, sprites, largeAtlas) {
  const surface = document.createElement("canvas")
  surface.width = width
  surface.height = height
  const renderer = createRenderer(surface, { installed: true, session: true, sprites, largeAtlas })
  async function prepare(bytes) {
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
      return await renderer.prepare(manifest)
    } finally {
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }
  function draw(words, context) {
    renderer.draw(words)
    context.drawImage(surface, 0, 0)
  }
  return { prepare, draw, destroy: renderer.destroy }
}

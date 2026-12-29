// node tests/pixels/still.mjs [chromium] [webkit]
// A list like the one before costs the graphics card nothing, and whatever changes the picture wakes it again. Needs Playwright.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { inflateSync } from "node:zlib"
import { readGame } from "../../tools/export/project.mjs"
import { artwork, root } from "../../tools/pixels/build.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"

process.chdir(root)
const art = inflateSync(readFileSync(await artwork(readGame("swarm"))).subarray(4)), engines = await loadPlaywright()
/** A stage of 320 x 180 with two boxes and an ellipse. */
const solid = (x, y, w, h, color, kind = 0) => [x * 256, y * 256, w * 128 | h * 128 << 16, 0, 0, color, 0, kind].map(n => n >>> 0)
const list = [5, 7, ...new Array(30).fill(0), 3, 0, 0, 0, 320, 180, 0, 0, ...solid(160, 90, 320, 180, 0x203040ff), ...solid(80, 60, 50, 40, 0xc04020ff), ...solid(200, 100, 90, 60, 0x20c080ff, 5)]
/** The same artwork with a shader of its own that moves with the clock, or that has a material and does not. */
function shaded(own) {
  const info = Buffer.from(art.subarray(-44)), size = at => info.readUInt32LE(at), from = size(4) + size(12), text = Buffer.from("#define REND_MATERIAL 1\n" + art.subarray(from, from + size(16)) + own)
  const block = Buffer.concat([art.subarray(0, from), text, art.subarray(from + size(16), size(4) + size(12) + size(16) + size(20) + size(24))])
  info.writeUInt32LE(text.length, 16)
  return Buffer.concat([block, Buffer.alloc(-block.length & 3), info])
}
const plain = "vec4 material(int which, vec2 uv, uint data, vec2 effects) { return vec4(uv, 0.0, 1.0); }\n", moving = plain.replace("uv, 0.0", "uv, fract(uTime)")

const names = process.argv.length > 2 ? process.argv.slice(2) : ["chromium", "webkit"]
// Chrome on Android draws into a canvas that was handed over. See platform/web/display.mjs.
for (const [name, handed] of names.flatMap(name => name === "chromium" ? [[name, false], [name, true]] : [[name, false]])) {
  const browser = await engines[name].launch()
  try {
    const page = await browser.newPage()
    await page.route("**/*", route => route.request().url().endsWith("/quads.mjs")
      ? route.fulfill({ contentType: "text/javascript", body: readFileSync(join(root, "platform/web/quads.mjs")) })
      : route.fulfill({ contentType: "text/html", body: "<canvas width=320 height=180></canvas>" }))
    await page.goto("http://renderer.local/")
    const seen = await page.evaluate(async ({ list, arts, handed }) => {
      const element = document.querySelector("canvas"), canvas = handed ? element.transferControlToOffscreen() : element
      const { quadPresenter, pagedPresenter, singlePagePresenter, orderedMaterials } = await import("/quads.mjs")
      const another = () => {
        const copy = Object.assign(document.createElement("canvas"), { width: canvas.width, height: canvas.height })
        return handed ? copy.transferControlToOffscreen() : copy
      }
      const presenter = quadPresenter(canvas), gl = canvas.getContext("webgl2")
      const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0)), clear = gl.clear.bind(gl), found = {}
      let draws = 0
      gl.clear = (...args) => { draws++; clear(...args) }
      const count = work => { draws = 0; work(); return draws }, load = async art => (await presenter.prepare(bytes(art))).commit()
      const words = Uint32Array.from(list), later = words.slice(), other = words.slice(), long = new Uint32Array(40 + 5000 * 8), frame = () => new Promise(requestAnimationFrame)
      later[1]++
      other[45] ^= 0x01000000 // one step of a color
      long.set(words.subarray(0, 40))
      for (let i = 0; i < 5000; i++) long.set(words.subarray(48, 56), 40 + 8 * i)
      long[32] = 5000
      await load(arts[0])
      found.first = count(() => presenter.draw(words))
      const picture = presenter.read()
      // The smaller export has no material sorter. It must draw the same shapes
      // and retain its working program when given artwork for a different player.
      for (const make of [pagedPresenter, singlePagePresenter]) {
        const small = make(another())
        ;(await small.prepare(bytes(arts[0]))).commit()
        small.draw(words)
        if (String(small.read()) !== String(picture)) throw Error("The two players drew different shapes")
        try {
          ;(await small.prepare(bytes(arts[1]))).commit()
          throw Error("The small player accepted an unsupported material")
        } catch (err) {
          if (!err.message.includes("Rebuild the player for custom materials")) throw err
        }
        small.draw(words)
        if (String(small.read()) !== String(picture)) throw Error("The refused material changed the picture")
        small.destroy()
      }
      found.same = count(() => { presenter.draw(words.slice()); presenter.draw(words.slice()) })
      found.clock = count(() => presenter.draw(later))
      await frame(); await frame()
      presenter.draw(words)
      found.read = String(presenter.read()) === String(picture) && picture.some(value => value !== 0 && value !== 255)
      found.other = count(() => { presenter.draw(other); presenter.draw(other) })
      found.back = count(() => presenter.draw(words))
      found.woken = count(() => { presenter.wake(); presenter.draw(words) })
      canvas.width = 640
      found.resized = count(() => { presenter.draw(words); presenter.draw(words) })
      found.long = count(() => { presenter.draw(long); presenter.draw(long) })
      await load(arts[1])
      found.material = count(() => { presenter.draw(words); presenter.draw(later) })
      await load(arts[2])
      found.timed = count(() => { presenter.draw(words); presenter.draw(words); presenter.draw(later) })
      // The lightweight path uses the Blood list directly. Interleave a moving
      // material with shapes, cross dusk, and exercise both clearing and letterboxing.
      // Preserve the buffer so reading it doesn't trigger a second draw from the still-frame cache.
      const direct = another(), ordered = singlePagePresenter(direct, { preserve: true }, orderedMaterials)
      ;(await ordered.prepare(bytes(arts[2]))).commit()
      const gpu = direct.getContext("webgl2"), upload = gpu.bufferSubData.bind(gpu)
      const layered = new Uint32Array(40 + 6 * 8)
      layered.set(words)
      layered[32] = 6
      for (let i = 3; i < 6; i++) layered.set(words.subarray(48, 56), 40 + i * 8)
      for (const i of [1, 3, 4]) layered[40 + i * 8 + 7] = 128
      let uploads = 0
      gpu.bufferSubData = (...args) => {
        if (args[0] === gpu.ARRAY_BUFFER) {
          if (args[2] !== layered) throw Error("Copied an ordered list")
          uploads++
        }
        upload(...args)
      }
      for (const width of [640, 320]) {
        direct.width = canvas.width = width
        for (const lit of [0, 1, 4, 6]) {
          layered[1]++
          layered[34] = lit
          layered[35] = lit ? 0x405060ff : 0
          presenter.draw(layered)
          ordered.draw(layered)
          if (String(ordered.read()) !== String(presenter.read())) throw Error("Ordered material changed a picture")
        }
      }
      if (uploads !== 8) throw Error("Expected a single list upload for each picture")
      ordered.destroy()
      const gone = gl.getExtension("WEBGL_lose_context")
      if (gone) {
        const heard = type => new Promise(done => canvas.addEventListener(type, done, { once: true }))
        let wait = heard("webglcontextlost"); gone.loseContext(); await wait
        await new Promise(done => setTimeout(done, 100)) // a browser gives nothing back while it still tells of the loss
        wait = heard("webglcontextrestored"); gone.restoreContext(); await wait
        found.restored = count(() => presenter.draw(words))
      }
      return found
    }, { list, arts: [art, shaded(plain), shaded(moving)].map(art => art.toString("base64")), handed })
    assert.deepEqual(seen, { first: 1, same: 0, clock: 0, read: true, other: 1, back: 1, woken: 1, resized: 1, long: 2, material: 1, timed: 2, ...("restored" in seen && { restored: 1 }) })
    console.log(name + (handed ? " with a canvas that was handed over" : ""), "drew each picture once and slept in between")
  } finally { await browser.close() }
}
process.exit(0)

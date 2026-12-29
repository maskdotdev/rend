// node benchmarks/opening/pixi.mjs REND_PAGE.html PIXI.min.js OUT_PREFIX
// Writes OUT_PREFIX-preview.html and OUT_PREFIX-refine.html, two isolated
// PixiJS clients for the Walk page of page.mjs. Neither belongs to a shipment.
//
// Their textures are the bytes that Rend's page gave to the GPU, so source,
// preview, crop, alpha, size and final detail are the same. The first client
// stops after the preview. The second also draws the finest level. Both start
// to unpack the preview at once, draw a real title, listen for the same key
// and fence each draw like tests/pixels/mip-meter.mjs. They keep no recording,
// have no fixed step and upload each texture in one call.
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { deflateSync } from "node:zlib"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"

const [from, library, prefix] = process.argv.slice(2)
if (!prefix) throw Error("node benchmarks/opening/pixi.mjs REND_PAGE.html PIXI.min.js OUT_PREFIX")

/** Keeps a copy of every streamed picture, by texture and level. */
function capture() {
  const gl = WebGL2RenderingContext.prototype, held = new Map(), { bindTexture, texStorage2D, texSubImage2D, compressedTexSubImage2D, texParameteri } = gl
  let bound
  window.finest = 9
  gl.bindTexture = function(target, texture) { bound = texture; return bindTexture.apply(this, arguments) }
  gl.texStorage2D = function(target, levels, format, width, height) {
    if (format === 0x83f3) held.set(bound, { width, height, levels: Array.from({ length: levels }, (_, i) =>
      new Uint8Array(Math.max(1, width >> i + 2) * Math.max(1, height >> i + 2) * 16)) })
    return texStorage2D.apply(this, arguments)
  }
  gl.compressedTexSubImage2D = function(target, level, x, y, width, height, format, data, offset, length) {
    const one = held.get(bound)
    if (x || width !== one.width >> level) throw Error("Expected whole rows")
    one.levels[level].set(data.subarray(offset, offset + length), y / 4 * (width / 4) * 16)
    return compressedTexSubImage2D.apply(this, arguments)
  }
  // The other picture has 8 x 8 pixels and stays uncompressed.
  gl.texSubImage2D = function(target, level, x, y, width, height, format, type, data, offset) {
    if (width === 8 && height === 8 && ArrayBuffer.isView(data)) held.set(bound, { width, height, levels: [new Uint8Array(data.subarray(offset, offset + 256))] })
    return texSubImage2D.apply(this, arguments)
  }
  gl.texParameteri = function(target, key, value) {
    if (key === this.TEXTURE_MIN_LOD) finest = value
    return texParameteri.apply(this, arguments)
  }
  window.captured = () => [...held.values()].map(({ width, height, levels }) => ({ width, height,
    levels: levels.map(bytes => { let text = ""; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(text) }) }))
}

/** The client itself, which stands on its own in the page. */
async function client(refine, sizes, delay) {
  const canvas = document.getElementById("game"), failure = document.getElementById("failure"), times = {}
  let finish, fail
  meter.client = new Promise((yes, no) => { finish = yes; fail = no })
  const unpack = async id => {
    const tag = document.getElementById(id), bytes = Uint8Array.from(atob(tag.textContent), c => c.charCodeAt(0))
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer())
  }
  try {
    const opening = Promise.all([unpack("preview"), unpack("small")])
    times.contextStart = performance.now()
    const renderer = new PIXI.WebGLRenderer(), stage = new PIXI.Container()
    await renderer.init({ canvas, width: 800, height: 400, backgroundColor: 0x102030, antialias: false, powerPreference: "high-performance" })
    const gl = renderer.gl
    const drawn = () => new Promise((yes, no) => {
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      gl.flush()
      setTimeout(function poll() {
        const state = gl.clientWaitSync(fence, 0, 0)
        if (state === gl.TIMEOUT_EXPIRED) return setTimeout(poll, 4)
        gl.deleteSync(fence)
        if (state === gl.WAIT_FAILED || gl.getError()) no(Error("The GPU refused a draw"))
        else yes(performance.now())
      }, 4)
    })
    renderer.render(stage)
    times.title = performance.now()
    const title = drawn().then(at => { times.titleGpu = at })
    const pressed = new Promise(done => window.addEventListener("keydown", done, { once: true }))
    times.attached = performance.now()
    const press = () => {
      times.input = performance.now()
      times.inputLate = Math.max(0, times.input - times.attached - delay)
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space" }))
    }
    if (delay) setTimeout(press, delay)
    else press()
    meter.attached = times.attached
    const chain = (bytes, size, count) => {
      const resource = []
      for (let i = 0, at = 0; i < count; i++) {
        const length = Math.max(1, size >> i + 2) ** 2 * 16
        resource.push(bytes.subarray(at, at += length))
      }
      return new PIXI.Texture({ source: new PIXI.CompressedSource({ resource, width: size, height: size, format: "bc3-rgba-unorm",
        alphaMode: "premultiplied-alpha", autoGenerateMipmaps: false, scaleMode: "linear", addressMode: "clamp-to-edge" }) })
    }
    await pressed
    const [preview, small] = await opening
    renderer.background.color = 0
    const left = new PIXI.Sprite(chain(preview, sizes.preview, 1)), right = new PIXI.Sprite(new PIXI.Texture({ source: new PIXI.BufferImageSource({
      resource: small, width: sizes.small, height: sizes.small, format: "rgba8unorm", alphaMode: "premultiplied-alpha", scaleMode: "linear", addressMode: "clamp-to-edge" }) }))
    left.setSize(400, 400)
    right.setSize(400, 400)
    right.x = 400
    stage.addChild(left, right)
    renderer.render(stage)
    times.bothDrawn = performance.now() - times.input
    const pair = drawn()
    let detail
    if (refine) {
      if (document.readyState === "loading") await new Promise(done => document.addEventListener("DOMContentLoaded", done, { once: true }))
      left.texture = chain(await unpack("detail"), sizes.detail, sizes.levels)
      // Bind once, so that the limit of an incomplete chain reaches this texture.
      renderer.texture.bind(left.texture, 0)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, sizes.levels - 1)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      left.setSize(400, 400)
      renderer.render(stage)
      times.detailDrawn = performance.now() - times.input
      detail = drawn()
    }
    await title
    times.pairGpu = times.spriteGpu = await pair - times.input
    times.requestToSprite = times.requestToPair = times.inputLate + times.pairGpu
    times.navigationToSprite = times.navigationToPair = times.input + times.pairGpu
    if (detail) {
      times.detailGpu = await detail - times.input
      times.requestToDetail = times.inputLate + times.detailGpu
      times.navigationToDetail = times.input + times.detailGpu
    }
    finish(times)
  } catch (error) {
    failure.textContent = error.message
    failure.hidden = false
    fail(error)
  }
}

const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ args: ["--enable-gpu", ...(process.platform === "darwin" ? ["--use-angle=metal"] : [])] })
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 400 } })
  await page.addInitScript(capture)
  await page.goto(pathToFileURL(resolve(from)).href + "?test")
  await page.waitForFunction(() => window.rendTest)
  await page.keyboard.press("Space")
  await page.waitForFunction(() => !failure.hidden || (finest === 0 && rendTest.snapshot()[2] === 2))
  await page.waitForTimeout(500)
  const held = (await page.evaluate(() => captured())).map(one => ({ ...one, levels: one.levels.map(text => Buffer.from(text, "base64")) }))
  const large = held.find(one => one.width >= 512), small = held.find(one => one.width === 8)
  if (!large || !small) throw Error("This GPU did not take the compressed pictures: " + JSON.stringify(held.map(one => [one.width, one.levels.length])))
  const preview = large.levels.at(-1), sizes = { preview: large.width >> large.levels.length - 1, small: small.width, detail: large.width, levels: large.levels.length }
  if (preview.every(byte => !byte)) throw Error("The preview is empty")
  const tag = (id, ...bytes) => `<script type="application/octet-stream" id="${id}">${deflateSync(Buffer.concat(bytes), { level: 9 }).toString("base64")}</script>\n`
  for (const [name, refine] of [["preview", false], ["refine", true]]) {
    const html = `<!doctype html>
<html data-client="pixi"><meta charset="utf-8"><title>Walk in PixiJS</title>
<style>html,body{margin:0;background:#000}canvas{display:block;width:800px;height:400px}</style>
<canvas id="game" width="800" height="400"></canvas><p id="failure" hidden></p>
${tag("preview", preview)}${tag("small", small.levels[0])}<script>${readFileSync(library, "utf8").replaceAll("</script", "<\\/script").replace(/\/\/# sourceMappingURL.*/, "")}</script>
<script>window.meter??={};(${client})(${refine},${JSON.stringify(sizes)},window.pressDelay??0)</script>
${refine ? tag("detail", ...large.levels) : ""}</html>`
    writeFileSync(`${prefix}-${name}.html`, html)
    console.log(`${prefix}-${name}.html`, html.length, "bytes", JSON.stringify(sizes), "texture bytes", (refine ? large.levels : [preview]).reduce((n, b) => n + b.length, 0) + small.levels[0].length)
  }
} finally { await browser.close() }

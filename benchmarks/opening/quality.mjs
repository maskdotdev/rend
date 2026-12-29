// node benchmarks/opening/quality.mjs NAME=PAGE.html... [--browser webkit] [--out DIR]
// Looks at what the pages of page.mjs and pixi.mjs show in the end, outside
// any timing. Compares the browser's own picture of the page with the source
// averaged by covered area at the size on the screen, and with the first page.
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { inflateSync } from "node:zlib"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"
import { pixels } from "./page.mjs"

const args = process.argv.slice(2), pages = args.filter(arg => /^[^-][^=]*=/.test(arg)).map(arg => [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)])
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
const engine = (await loadPlaywright())[option("--browser") ?? "chromium"], WIDTH = 800, HEIGHT = 400, SIDE = 2048

/** The left half as it should be: premultiplied source over black, averaged over each pixel. */
function reference() {
  const source = pixels(SIDE), out = new Float64Array(HEIGHT * HEIGHT * 3), scale = SIDE / HEIGHT
  // A pixel covers 5.12 source pixels each way. Weigh the ones it cuts.
  const cover = Array.from({ length: HEIGHT }, (_, i) => {
    const from = i * scale, to = from + scale, list = []
    for (let at = Math.floor(from); at < to; at++) list.push([at, (Math.min(to, at + 1) - Math.max(from, at)) / scale])
    return list
  })
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < HEIGHT; x++) for (const [sy, wy] of cover[y]) for (const [sx, wx] of cover[x]) {
    const at = 4 * (sy * SIDE + sx), weight = wx * wy * source[at + 3] / 255
    for (let c = 0; c < 3; c++) out[3 * (y * HEIGHT + x) + c] += source[at + c] * weight
  }
  return out
}

/** RGB of an 8-bit PNG without interlacing, as the browsers write their screenshots. */
function decode(png) {
  let at = 8, width, height, channels
  const parts = []
  while (at < png.length) {
    const length = png.readUInt32BE(at), type = png.toString("ascii", at + 4, at + 8), data = png.subarray(at + 8, at + 8 + length)
    if (type === "IHDR") {
      [width, height] = [data.readUInt32BE(0), data.readUInt32BE(4)]
      assert.equal(data[8], 8)
      assert.equal(data[12], 0)
      channels = { 2: 3, 6: 4 }[data[9]]
      assert(channels)
    } else if (type === "IDAT") parts.push(data)
    at += length + 12
  }
  const raw = inflateSync(Buffer.concat(parts)), stride = width * channels, rows = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < stride; x++) {
    const filter = raw[y * (stride + 1)], here = y * stride + x
    const a = x < channels ? 0 : rows[here - channels], b = y ? rows[here - stride] : 0, c = y && x >= channels ? rows[here - stride - channels] : 0
    const p = a + b - c, near = [[Math.abs(p - a), a], [Math.abs(p - b), b], [Math.abs(p - c), c]].reduce((best, one) => one[0] < best[0] ? one : best)[1]
    rows[here] = raw[y * (stride + 1) + 1 + x] + [0, a, b, a + b >> 1, near][filter]
  }
  return (x, y, c) => rows[y * stride + x * channels + c]
}

if (option("--out")) mkdirSync(option("--out"), { recursive: true })
const ideal = reference(), shots = {}
console.log("left: mean absolute error against the averaged source, PSNR. right, left: largest and mean difference from the first page")
const browser = await engine.launch(engine.name() === "chromium" ? { args: ["--enable-gpu", ...(process.platform === "darwin" ? ["--use-angle=metal"] : [])] } : {})
try {
  for (const [name, file] of pages) {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } })
    await page.addInitScript(() => {
      window.meter = {}
      window.pressDelay = 50
      const add = window.addEventListener
      window.addEventListener = function (type) { if (type === "keydown") window.attached = true; return add.apply(this, arguments) }
    })
    await page.goto(pathToFileURL(resolve(file)).href + "?seed=2")
    if (await page.evaluate(() => !!document.documentElement.dataset.client)) await page.evaluate(() => meter.client)
    else {
      // The page can finish loading before its player listens. Both edges in one tick open one room.
      await page.waitForFunction(() => window.attached)
      await page.evaluate(() => { for (const type of ["keydown", "keyup"]) dispatchEvent(new KeyboardEvent(type, { code: "Space" })) })
    }
    await page.waitForTimeout(1500)
    assert.equal(await page.evaluate(() => failure.hidden), true, name)
    // Words of the player that lie over the picture belong to neither client.
    await page.addStyleTag({ content: "body *:not(:has(#game)):not(#game){visibility:hidden!important}" })
    const png = await page.screenshot()
    if (option("--out")) writeFileSync(join(option("--out"), `${engine.name()}-${name}.png`), png)
    const rgb = shots[name] = decode(png), first = shots[pages[0][0]]
    let sum = 0, square = 0
    const apart = { left: [0, 0], right: [0, 0] }
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) for (let c = 0; c < 3; c++) {
      const value = rgb(x, y, c), off = Math.abs(value - first(x, y, c)), side = apart[x < HEIGHT ? "left" : "right"]
      side[0] = Math.max(side[0], off)
      side[1] += off / (HEIGHT * HEIGHT * 3)
      if (x < HEIGHT) { const d = value - ideal[3 * (y * HEIGHT + x) + c]; sum += Math.abs(d); square += d * d }
    }
    const n = HEIGHT * HEIGHT * 3
    console.log(engine.name(), name.padEnd(14), (sum / n).toFixed(3), (10 * Math.log10(255 ** 2 / (square / n))).toFixed(2) + " dB",
      "right", apart.right.map(v => v.toFixed(2)).join(" "), "left", apart.left.map(v => v.toFixed(2)).join(" "))
    await page.close()
  }
} finally { await browser.close() }

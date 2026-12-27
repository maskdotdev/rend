// node tests/pixels/quads.mjs [cpu|chromium|firefox|webkit|chrome|edge ...]
// Draws lists of rend.Canvas in browsers. First a few whose pixels follow from docs/drawing.md, then crowded ones that
// have to match the CPU reference of platform/quads within the limits given there. Then it plants faults and expects
// the comparison to find each. The CPU always takes part, and cpu alone needs no browser. chrome and edge use this
// computer's graphics card, the others usually none.
import assert from "node:assert/strict"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { installedBrowser, playwrightBrowser, Skip } from "../../tools/lib/browsers.mjs"
import { swarm } from "../../benchmarks/swarm/project.mjs"
import { decodePng } from "../../tools/lib/png.mjs"
import { quadShader } from "../../tools/pixels/packet-art.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { difference } from "../../tools/pixels/pictures.mjs"
import { quadPainter } from "../../tools/pixels/quads.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), read = file => readFileSync(join(root, file))
export const SOLID = 0, SPRITE = 1, BACKDROP = 2, GLOW = 3, RING = 4, ELLIPSE = 5, GLYPH = 6, ADD = 1, FINE = 2, MIRROR = 4

/** One quad in stage pixels around its middle, as the 8 words that docs/drawing.md describes. */
export function quad({ kind = SOLID, flags = 0, x, y, w, h, turn = 0, color = 0xffffffff, effect = 0, extra = 0, page = 0, from = [0, 0], part = [0, 0] }) {
  const [wide, high] = [w, h].map(side => Math.round(side * 128)), [left, top] = [x, y].map(at => Math.round(at * 256) & 0xffffff)
  return [left | wide >>> 16 << 24, top | high >>> 16 << 24, wide & 0xffff | (high & 0xffff) << 16, from[0] | from[1] << 16, part[0] | part[1] << 16,
    color, effect | extra << 10 | page << 20, kind | flags << 8 | turn << 16].map(word => word >>> 0)
}
export function list({ width, height, clock = 0, dusk = 0, lit = 0 }, quads, lights = []) {
  const head = new Uint32Array(40)
  head.set([5, clock])
  head.set([quads.length, lights.length, lit, dusk, width, height], 32)
  return Uint32Array.from([...head, ...quads.flat(), ...lights.flat()])
}

/** An atlas of 64 x 64: a plain white tile of 16 at (8, 8) with empty texels around it, colored noise of 24 at (32, 8) whose
 *  outer texels are empty, four texels of plain colors at (8, 40), and a letter O of 20 at (36, 38) as distances. */
export function paint() {
  const data = new Uint8Array(64 * 64 * 4), set = (x, y, ...rgba) => data.set(rgba, 4 * (64 * y + x))
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) set(8 + x, 8 + y, 255, 255, 255, 255)
  let seed = 7
  const next = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) >>> 24
  for (let y = 1; y < 23; y++) for (let x = 1; x < 23; x++) set(32 + x, 8 + y, next(), next(), next(), next() > 60 ? 255 : next())
  for (const [i, color] of [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 255, 128]].entries()) set(8 + i % 2, 40 + (i >> 1), ...color)
  for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) {
    const inside = 2.5 - Math.abs(Math.hypot(x - 9.5, (y - 9.5) * 0.85) - 5) // the stroke is 5 texels wide
    set(36 + x, 38 + y, 255, 255, 255, Math.round(255 * Math.min(Math.max(0.5 + inside / 8, 0), 1)) * (x % 19 && y % 19 ? 1 : 0))
  }
  const back = { width: 8, height: 4, data: new Uint8Array(8 * 4 * 4) }
  for (let i = 0; i < 32; i++) back.data.set([next(), next(), next(), 255], 4 * i)
  return { atlas: { width: 64, height: 64, data }, back }
}
const TILE = { from: [8, 8], part: [16, 16] }, NOISE = { from: [32, 8], part: [24, 24] }, LETTER = { from: [36, 38], part: [20, 20] }

/** Every kind and flag at places, sizes and turns that a generator picks. */
export function crowd(size, count, seed) {
  const { width, height } = size
  const next = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32
  const some = (...list) => list[Math.floor(next() * list.length)], color = () => (next() * 2 ** 32 >>> 0) | (next() < 0.5 ? 255 : 0)
  const quads = [quad({ kind: BACKDROP, x: width / 2, y: height / 2, w: width, h: height })]
  while (quads.length < count) {
    const kind = some(SOLID, SPRITE, SPRITE, SPRITE, GLOW, RING, ELLIPSE, GLYPH), big = next() < 0.1 ? 150 : 24
    quads.push(quad({ kind, flags: (next() < 0.2 ? ADD : 0) | (kind < 2 && next() < 0.6 ? FINE : 0) | (kind === SPRITE && next() < 0.3 ? MIRROR : 0),
      x: next() * (width + 20) - 10, y: next() * (height + 20) - 10, w: 0.2 + next() * big, h: 0.2 + next() * big, turn: next() < 0.6 ? next() * 65536 : 0,
      color: color() >>> 0, effect: kind === GLYPH ? Math.floor(200 + next() * 700) : kind === RING || next() < 0.2 ? Math.floor(next() * 1001) : 0, extra: (kind === SPRITE || kind === GLYPH) && next() < 0.15 ? Math.floor(next() * 1001) : 0,
      ...(kind === SPRITE ? some(TILE, NOISE, NOISE) : kind === GLYPH ? LETTER : {}) }))
  }
  const lights = Array.from({ length: 12 }, () => { const w = 20 + next() * 200; return quad({ kind: GLOW, flags: ADD, x: next() * width, y: next() * height, w, h: w, color: color() >>> 0 }) })
  return list({ ...size, dusk: 0x4060a0ff, lit: count - 40 }, quads, lights)
}

/** Sixteen sheets with different pitches. The tile color, noise and stroke of the letter vary from page to page. */
export function paged() {
  const { atlas, back } = paint()
  const pages = Array.from({ length: 16 }, (_, i) => {
    const width = 64 + 8 * (i % 4), height = 64 + 8 * (i >> 2), data = new Uint8Array(width * height * 4)
    for (let y = 0; y < 64; y++) data.set(atlas.data.subarray(y * 256, y * 256 + 256), y * width * 4)
    for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) data.set([17 * i, 255 - 17 * i, 0, 255], 4 * (y * width + x))
    for (let y = 9; y < 31; y++) for (let x = 33; x < 55; x++) data[4 * (y * width + x)] ^= i * 17
    for (let y = 38; y < 58; y++) for (let x = 36; x < 56; x++) {
      const alpha = 4 * (y * width + x) + 3
      data[alpha] = Math.max(0, data[alpha] - 4 * i)
    }
    return { width, height, data }
  })
  return { atlas: pages, back }
}

export function mixed(words) {
  const copy = words.slice()
  for (let i = 46; i < copy.length; i += 8) {
    const kind = copy[i + 1] & 255
    if (kind === SPRITE || kind === GLYPH) copy[i] |= (copy[i - 5] & 15) << 20
  }
  return copy
}

const page = `<!doctype html><meta charset="utf-8"><canvas></canvas><script type="module">
import { createQuads } from "./quads.mjs"
const get = async path => { const reply = await fetch(path); if (!reply.ok) throw Error(await reply.text()); return reply }
const say = (path, body) => fetch(path, { method: "POST", body })
try {
  const canvas = document.querySelector("canvas"), quads = createQuads(canvas), gl = quads?.gl
  if (!gl) throw Error("this browser has no WebGL 2 here")
  const { vertex, fragment, pictures, jobs, limited } = await (await get("job")).json()
  // The same way that a game's PNG takes, so the browser multiplies the colors by their alpha.
  const images = await Promise.all(pictures.map(({ width, height, data }) => createImageBitmap(new ImageData(Uint8ClampedArray.from(data), width, height), { premultiplyAlpha: "premultiply" })))
  const back = images.pop()
  const parameter = gl.getParameter.bind(gl), submit = gl.drawArraysInstanced.bind(gl)
  if (limited) gl.getParameter = key => key === gl.MAX_TEXTURE_IMAGE_UNITS ? 16 : parameter(key)
  let calls = 0
  gl.drawArraysInstanced = (...args) => { calls++; submit(...args) }
  quads.load({ vertex, fragment, atlas: images, back })
  if (images.length < 16) {
    const bad = new Uint32Array(48)
    bad[0] = 5; bad[32] = 1; bad[36] = bad[37] = 32; bad[46] = images.length << 20; bad[47] = 1
    let caught = false
    try { quads.draw(bad) } catch (error) { caught = /atlas page/.test(error.message) }
    if (!caught) throw Error("The host accepted a missing atlas page")
  }
  for (const [i, { w, h, draws }] of jobs.entries()) {
    const words = new Uint32Array(await (await get("list/" + i)).arrayBuffer())
    ;[canvas.width, canvas.height] = [w, h]
    calls = 0
    quads.draw(words)
    if (draws) {
      const expected = draws[Number(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) === 16)]
      if (calls !== expected) throw Error("Expected " + expected + " draw calls, got " + calls)
    }
    const found = new Uint8Array(4 * w * h), turned = new Uint8Array(4 * w * h)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, found)
    for (let y = 0; y < h; y++) turned.set(found.subarray(4 * w * y, 4 * w * (y + 1)), 4 * w * (h - 1 - y))
    if (gl.getError()) throw Error("The graphics card reports an error")
    await say("picture/" + i, turned)
  }
  const name = gl.getExtension("WEBGL_debug_renderer_info")
  await say("done", name ? gl.getParameter(name.UNMASKED_RENDERER_WEBGL) : "")
} catch (error) { await say("failed", error?.message + "\\n" + error?.stack) }
</script>`

// Mesa, on whatever it finds, in place of the SwiftShader that Chromium brings along. LIBGL_ALWAYS_SOFTWARE=1 keeps it off
// the graphics card, which makes it another renderer than an installed browser has.
const mesa = process.platform === "linux" ? ["--use-gl=angle", "--use-angle=gl-egl", "--ignore-gpu-blocklist"] : []

/** Draws every job, { words, w, h }, in one visit of a browser and returns the RGBA of each and the name of the card. */
export async function drawIn(browser, jobs, { pictures = paint(), vertex = "", fragment = "", limited = false, flags = browser === "chromium" ? mesa : [] } = {}) {
  const pages = [pictures.atlas].flat()
  const shader = (part, own) => quadShader(read(`engine/shaders/quads.${part}`).toString(), pages.length) + own
  const drawn = [], answer = {}
  answer.promise = new Promise((resolve, reject) => Object.assign(answer, { resolve, reject }))
  answer.promise.catch(() => {}) // it may fail before anyone waits for it
  const server = createServer(async (req, res) => {
    const [, what, i] = req.url.split("/"), send = (type, body) => res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }).end(body), parts = []
    for await (const chunk of req) parts.push(chunk)
    const body = Buffer.concat(parts)
    if (!what) return send("text/html", page)
    if (what === "quads.mjs") return send("text/javascript", read("platform/web/quads.mjs"))
    if (what === "job") return send("application/json", JSON.stringify({ vertex: shader("vert", vertex), fragment: (fragment ? "#define REND_MATERIAL 1\n" : "") + shader("frag", fragment),
      pictures: [...pages, pictures.back].map(({ width, height, data }) => ({ width, height, data: [...data] })), limited, jobs: jobs.map(({ w, h, draws }) => ({ w, h, draws })) }))
    if (what === "list") return send("application/octet-stream", Buffer.from(jobs[i].words.buffer))
    if (what === "picture") drawn[i] = body
    else if (what === "done") answer.resolve(body.toString())
    else if (what === "failed") answer.reject(/has no WebGL 2/.test(body) ? new Skip("this browser has no WebGL 2 here") : Error(body.toString()))
    else return res.writeHead(404).end()
    send("text/plain", "")
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const open = ["chrome", "edge"].includes(browser) ? installedBrowser(browser, []) : await playwrightBrowser(browser, { flags })
  const late = setTimeout(() => answer.reject(Error("no answer within 60 s")), 60e3)
  let close
  try {
    close = await open(`http://127.0.0.1:${server.address().port}/`)
    return { card: await answer.promise, drawn }
  } finally {
    clearTimeout(late)
    await close?.()
    server.close()
    server.closeAllConnections()
  }
}

const STAGE = { width: 64, height: 32 }, pixel = (data, w, x, y) => [...data.subarray(4 * (w * y + x), 4 * (w * y + x) + 3)]
const near = (found, wanted, by, what) => assert.ok(found.every((value, i) => Math.abs(value - wanted[i]) <= by), `${what}: ${found} instead of ${wanted}`)

/** Lists whose pixels follow from the document, each with its size on the screen and what has to be true. */
export const facts = {
  "a hard edge right on the middle of a pixel takes that pixel in on the left and top alone": {
    words: list(STAGE, [quad({ x: 6.5, y: 6.5, w: 4, h: 4 })]), // from 4.5 to 8.5
    check(data, w) {
      for (let at = 2; at < 11; at++) for (const [x, y] of [[at, 6], [6, at]]) near(pixel(data, w, x, y), Array(3).fill(at >= 4 && at < 8 ? 255 : 0), 0, `(${x}, ${y})`)
    },
  },
  "the same holds at one and a half pixels a side, where every odd place is such an edge": {
    size: [96, 48], words: list(STAGE, [quad({ x: 4, y: 4, w: 6, h: 6 })]), // 1.5 to 10.5
    check(data, w) {
      for (let at = 0; at < 14; at++) for (const [x, y] of [[at, 5], [5, at]]) near(pixel(data, w, x, y), Array(3).fill(at >= 1 && at < 10 ? 255 : 0), 0, `(${x}, ${y})`)
    },
  },
  "a quarter turn has the same edges as a quad with its sides swapped": {
    size: [96, 48], words: list(STAGE, [0, 1, 2, 3].map(i => quad({ x: 5 + 13 * i, y: 8, w: i % 2 ? 6 : 4, h: i % 2 ? 4 : 6, turn: 16384 * i }))), // 3 to 7 and 5 to 11, all times 1.5
    check(data, w) {
      for (let i = 0; i < 4; i++) for (let y = 4; y < 20; y++) for (let x = 0; x < 15; x++) {
        const left = Math.ceil((3 + 13 * i) * 1.5 - 0.502), right = Math.ceil((7 + 13 * i) * 1.5 - 0.502), at = Math.floor(19.5 * i) + x
        near(pixel(data, w, at, y), Array(3).fill(at >= left && at < right && y >= 7 && y < 16 ? 255 : 0), 0, `quarter ${i} at (${at}, ${y})`)
      }
    },
  },
  "half transparent tiles that share edges neither overlap nor leave a gap": {
    size: [147, 73], words: list(STAGE, Array.from({ length: 24 }, (_, i) => quad({ x: 2.71875 * (i % 8) + 5.359375, y: 2.71875 * (i >> 3) + 5.359375, w: 2.71875, h: 2.71875, color: 0xffffff80 }))),
    check(data, w) { for (let y = 10; y < 26; y++) for (let x = 10; x < 54; x++) near(pixel(data, w, x, y), [128, 128, 128], 1, `(${x}, ${y})`) },
  },
  "a tile keeps its brightness when it is drawn small": {
    words: list(STAGE, [[2, 8], [3, 16 / 3], [4, 4], [6, 16 / 6]].map(([, side], i) => quad({ kind: SPRITE, flags: FINE, ...TILE, x: 8 + 14 * i, y: 16, w: side, h: side }))),
    size: [64, 32],
    check(data, w) { for (const [i, half] of [4, 2, 2, 1].entries()) for (let y = 16 - half; y < 16 + half; y++) for (let x = 8 + 14 * i - half; x < 8 + 14 * i + half; x++) near(pixel(data, w, x, y), [255, 255, 255], 1, `tile ${i} at (${x}, ${y})`) },
  },
  "pixel art stays sharp at whole sizes": {
    words: list(STAGE, [quad({ kind: SPRITE, x: 10, y: 10, w: 8, h: 8, from: [8, 40], part: [2, 2] }), quad({ kind: SPRITE, flags: MIRROR, x: 30, y: 10, w: 8, h: 8, from: [8, 40], part: [2, 2] })]),
    check(data, w) {
      for (let y = 6; y < 14; y++) for (let x = 0; x < 8; x++) {
        const texel = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [128, 128, 128]]
        near(pixel(data, w, 6 + x, y), texel[(x >> 2) + 2 * (y >= 10)], 1, `(${6 + x}, ${y})`)
        near(pixel(data, w, 26 + x, y), texel[(x < 4) + 2 * (y >= 10)], 1, `mirrored (${26 + x}, ${y})`)
      }
    },
  },
  "a disc smaller than a pixel is as bright as the area it covers": {
    words: list(STAGE, [0.5, 0.25, 0.125, 0.0625].map((r, i) => quad({ kind: ELLIPSE, x: 5.5 + 10 * i, y: 5.5, w: 2 * r, h: 2 * r }))),
    check(data, w) {
      const light = [0, 1, 2, 3].map(i => { let sum = 0; for (let y = 3; y < 9; y++) for (let x = 3; x < 9; x++) sum += pixel(data, w, 10 * i + x, y)[0] / 255; return sum })
      for (const [i, r] of [0.5, 0.25, 0.125, 0.0625].entries()) assert.ok(Math.abs(light[i] - Math.PI * r * r) < 0.25 * Math.min(1, 4 * r * r) + 1 / 255, `radius ${r} gives ${light[i].toFixed(3)}, its area is ${(Math.PI * r * r).toFixed(3)}`)
    },
  },
  "a soft edge covers its part of a pixel": {
    words: list(STAGE, [quad({ flags: FINE, x: 10.25, y: 10, w: 5, h: 4 }), quad({ flags: FINE, x: 40, y: 16, w: 20, h: 0.5 })]), // 7.75 to 12.75, and a thin line
    check(data, w) {
      for (const [x, part] of [[6, 0], [7, 0.25], [8, 1], [12, 0.75], [13, 0]]) near(pixel(data, w, x, 10), Array(3).fill(255 * part), 1, `(${x}, 10)`)
      for (const y of [15, 16]) near(pixel(data, w, 40, y), [64, 64, 64], 1, `the line at ${y}`)
    },
  },
  "added light keeps what is under it and stops at white": {
    words: list(STAGE, [quad({ x: 32, y: 16, w: 64, h: 32, color: 0x406080ff }), quad({ x: 8, y: 8, w: 8, h: 8, flags: ADD, color: 0x40ff4080 })]),
    check(data, w) { near(pixel(data, w, 8, 8), [0x40 + 0x20, 0x60 + 0x80, 0x80 + 0x20], 1, "added"); near(pixel(data, w, 20, 8), [0x40, 0x60, 0x80], 0, "beside") },
  },
  "a dusk of 0x80 changes nothing, 0 is black and 0xff doubles": {
    words: list({ ...STAGE, dusk: 0x8000ffff, lit: 1 }, [quad({ x: 32, y: 16, w: 64, h: 32, color: 0xc86440ff }), quad({ x: 8, y: 8, w: 4, h: 4, color: 0x123456ff })]),
    check(data, w) { near(pixel(data, w, 30, 20), [200, 0, 128], 1, "in the dark"); near(pixel(data, w, 8, 8), [0x12, 0x34, 0x56], 0, "above it") },
  },
  "a light brightens the dark in its middle and ends at its rim": {
    size: [256, 128], words: list({ ...STAGE, dusk: 0x202020ff, lit: 1 }, [quad({ x: 32, y: 16, w: 64, h: 32, color: 0x808080ff })], [quad({ kind: GLOW, flags: ADD, x: 32, y: 16, w: 24, h: 24, color: 0x800000ff })]),
    check(data, w) { near(pixel(data, w, 128, 64), [32 + 64, 32, 32], 2, "the middle"); near(pixel(data, w, 128 + 50, 64), [32, 32, 32], 1, "outside") },
  },
  "a list without quads is black": { words: list(STAGE, []), check(data) { assert.ok(data.every((value, i) => value === (i % 4 === 3 ? 255 : 0))) } },
}

/** The flock after 200 ticks and the pictures it is drawn with. */
export async function flock() {
  const world = await machine(swarm(), true)
  world.reset(1)
  for (let tick = 0; tick < 200; tick++) world.tick(world.agent(0))
  return { words: Uint32Array.from(world.frame(256)), w: 1920, h: 1080,
    pictures: { atlas: decodePng(read("benchmarks/swarm/assets/atlas.png")), back: { width: 1, height: 1, data: Uint8Array.of(0, 0, 0, 255) } } }
}

/** What a wrong list or renderer could do to one picture. The comparison has to see each. `last` counts from the end. */
const word = (words, last, n) => 40 + 8 * (words[32] - 1 - last) + n
const hide = (words, last) => words.fill(0, word(words, last, 0), word(words, last, 8))
export const faults = {
  crowd: {
    "the background is missing": words => words.fill(0, 40, 48),
    "the lights are off": words => { words[33] = 0 },
    "everything is half a pixel aside": words => { for (let i = 40; i < 40 + 8 * words[32]; i += 8) words[i] = (words[i] & 0xff000000 | words[i] + 128 & 0xffffff) >>> 0 },
    "one quad of nine hundred is missing": words => hide(words, 3),
  },
  flock: {
    "one bird of a hundred thousand is missing": words => hide(words, 106),
    "one bird is two pixels aside": words => { const at = word(words, 106, 0); words[at] = (words[at] & 0xff000000 | words[at] + 512 & 0xffffff) >>> 0 },
    "one bird points the other way": words => { const at = word(words, 106, 7); words[at] = (words[at] ^ 0x80000000) >>> 0 },
    "there is no dark": words => { words[35] = 0 },
  },
}
export const spoil = (words, fault) => { const copy = words.slice(); fault(copy); return copy }
export const say = ({ mean, off, worst, square }) => `${mean.toFixed(3)} of 255 on average, ${(off * 100).toFixed(3)}% off by more than 8, at most ${worst}, the worst square by ${square.toFixed(1)}`

async function main(browsers) {
  const pictures = paint(), hand = await quadPainter(pictures), birds = await flock(), wild = await quadPainter(birds.pictures)
  const draw = (painter, { words, w, h }) => Buffer.from(painter.draw(words, w, h))
  const known = Object.entries(facts).map(([what, { words, size: [w, h] = [64, 32], check }]) => ({ what, words, w, h, check }))
  const crowds = [[320, 180], [777, 437], [1280, 720], [500, 500]].map(([w, h], i) => ({ what: `a crowd at ${w} x ${h}`, w, h, words: crowd({ width: 320, height: 180 }, 900, i + 1) }))
  const sheets = paged(), book = await quadPainter(sheets)
  const tiles = list(STAGE, Array.from({ length: 16 }, (_, page) =>
    quad({ ...TILE, kind: SPRITE, flags: FINE, page, x: 2 + page * 4, y: 16, w: 4, h: 4 })))
  const checkTiles = picture => {
    for (let y = 14; y < 18; y++) for (let x = 0; x < 64; x++) {
      const red = (x >> 2) * 17
      near(pixel(picture, 64, x, y), [red, 255 - red, 0], 1, `page ${x >> 2}`)
    }
  }
  const edge = x => quad({ ...TILE, kind: SPRITE, x, y: 16, w: 16, h: 16, page: 15 })
  const alternating = list(STAGE, [edge(8), quad({ kind: BACKDROP, x: 32, y: 16, w: 64, h: 32, color: 0xffffff80 }), edge(56)])
  const many = [{ what: "every page at a quarter of its size", words: tiles, w: 64, h: 32, draws: [1, 1] },
    { what: "page 15 behind and before the background", words: alternating, w: 64, h: 32, draws: [1, 3] },
    ...crowds.map(job => ({ ...job, what: job.what + " on 16 pages", words: mixed(job.words) }))]
  const right = many.map(job => draw(book, job))
  checkTiles(right[0])
  assert.throws(() => draw(hand, many[0]), /refused/)
  let failed = false
  const fail = message => { failed = true; console.log(message) }
  const facing = (who, drawn) => {
    const wrong = known.filter(({ what, w, check }, i) => { try { check(drawn[i], w) } catch (error) { fail(`${who}: WRONG, ${what}. ${error.message}`); return true } })
    console.log(`${who}: ${known.length - wrong.length} of ${known.length} facts of docs/drawing.md hold`)
  }
  facing("cpu", known.map(job => draw(hand, job)))
  const expected = crowds.map(job => draw(hand, job)), expectedBirds = draw(wild, birds)

  // A limit is only worth something if it stops what is wrong.
  const seen = (what, right, found, w) => { const result = difference(right, found, w); if (result.same) fail(`cpu: MISSED, ${what}. ${say(result)}`) }
  for (const [what, fault] of Object.entries(faults.crowd)) seen(what, expected[2], draw(hand, { ...crowds[2], words: spoil(crowds[2].words, fault) }), crowds[2].w)
  for (const [what, fault] of Object.entries(faults.flock)) seen(what, expectedBirds, draw(wild, { ...birds, words: spoil(birds.words, fault) }), birds.w)

  seen("a wrong page", right[0], draw(book, { ...many[0], words: spoil(tiles, words => { words[46] |= 15 << 20 }) }), 64)
  const swapped = paged()
  ;[swapped.atlas[0], swapped.atlas[15]] = [swapped.atlas[15], swapped.atlas[0]]
  seen("two swapped pages", right[0], draw(await quadPainter(swapped), many[0]), 64)
  const bleed = paged()
  for (let y = 8; y < 24; y++) {
    const neighbor = 4 * (y * bleed.atlas[15].width + 8)
    bleed.atlas[0].data.set(bleed.atlas[15].data.subarray(neighbor, neighbor + 16), 4 * (y * 64 + 20))
  }
  seen("the next page bleeding into the right edge", right[0], draw(await quadPainter(bleed), many[0]), 64)

  await Promise.all(browsers.map(async browser => {
    try {
      const [near, far] = [await drawIn(browser, [...known, ...crowds], { pictures }), await drawIn(browser, [birds], { pictures: birds.pictures })]
      console.log(`${browser} draws on ${near.card}`)
      facing(browser, near.drawn)
      const compare = (what, right, found, w) => { const result = difference(right, found, w); (result.same ? console.log : fail)(`${browser}: ${result.same ? "same" : "OTHER"}, ${what}. ${say(result)}`) }
      crowds.forEach(({ what, w }, i) => compare(what, expected[i], near.drawn[known.length + i], w))
      const mixed = await drawIn(browser, many, { pictures: sheets })
      checkTiles(mixed.drawn[0])
      many.forEach(({ what, w }, i) => compare(what, right[i], mixed.drawn[i], w))
      if (browser === "chromium") {
        const limited = await drawIn(browser, many.slice(0, 2), { pictures: sheets, limited: true })
        limited.drawn.forEach((picture, i) => compare(many[i].what + " with 16 texture units", right[i], picture, many[i].w))
      }
      compare("a hundred thousand birds", expectedBirds, far.drawn[0], birds.w)
    } catch (error) { (error instanceof Skip ? console.log : fail)(`${browser}: ${error instanceof Skip ? "skipped" : "FAILED"}, ${error.message}`) }
  }))
  if (failed) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.length > 2 ? process.argv.slice(2).filter(name => name !== "cpu") : ["chromium"])

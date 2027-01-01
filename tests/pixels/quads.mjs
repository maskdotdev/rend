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
export const SOLID = 0, SPRITE = 1, BACKDROP = 2, GLOW = 3, RING = 4, ELLIPSE = 5, GLYPH = 6, ROUND = 7, ADD = 1, FINE = 2, MIRROR = 4

/** One quad in stage pixels around its middle, as the 8 words that docs/drawing.md describes. */
export function quad({ kind = SOLID, flags = 0, x, y, w, h, turn = 0, color = 0xffffffff, effect = 0, extra = 0, page = 0, clip = 0, from = [0, 0], part = [0, 0] }) {
  const [wide, high] = [w, h].map(side => Math.round(side * 128)), [left, top] = [x, y].map(at => Math.round(at * 256) & 0xffffff)
  return [left | wide >>> 16 << 24, top | high >>> 16 << 24, wide & 0xffff | (high & 0xffff) << 16, from[0] | from[1] << 16, part[0] | part[1] << 16,
    color, effect | extra << 10 | page << 20 | clip << 24, kind | flags << 8 | turn << 16].map(word => word >>> 0)
}
export function list({ width, height, clock = 0, dusk = 0, lit = 0, boxes = [] }, quads, lights = []) {
  const head = new Uint32Array(40)
  head.set([5, clock])
  head.set([quads.length, lights.length, lit, dusk, width, height, boxes.length], 32)
  return Uint32Array.from([...head, ...quads.flat(), ...lights.flat(), ...boxes.flat().map(n => n * 256)])
}

/** The Metal and ES 3 players must hide exactly the same parts of an ordered list. */
export function maskCases() {
  const stage = { width: 320, height: 180 }, jobs = []
  const burst = Array.from({ length: 1024 }, (_, i) => quad({ kind: GLOW, flags: i % 3 ? ADD : 0, x: i * 71 % 320, y: i * 41 % 180,
    w: 89, h: 77, color: i % 2 ? 0x5244ba07 : 0xc392120b }))
  const panel = { x: 104.25, y: 64, w: 112, h: 124, color: 0x205c41ff }
  const left = quad(panel), right = quad({ ...panel, x: 216.75, y: 106, color: 0x803936ff }), front = quad({ ...panel, x: 141, y: 87 })
  const test = (name, tail, expected, w = 641, h = 397, scene = stage, behind = burst) => {
    const quads = [quad({ x: 160, y: 90, w: 320, h: 180, color: 0x17202dff }), ...behind, ...tail]
    // Invisible draws put all panels beyond the bounded search without moving an edge or changing glow strips.
    const control = list(scene, [...quads, ...Array(32).fill(quad({ ...panel, color: 0 }))])
    jobs.push({ name, expected, w, h, words: list(scene, quads), control })
  }
  test("overlapping colors", [left, right, front], 3, 320, 180)
  test("half pixel gap", [left, right], 2, 960, 540)
  test("late effects and a rule", [left, right, ...burst.slice(0, 3), quad({ ...panel, h: 1 })], 2)
  test("bounded search", [left, ...burst.slice(0, 32)], 0)
  test("translucent overlay", [right, quad({ ...panel, color: 0x80402070 })], 1)
  test("bars and interrupted run", [left, ...burst.slice(2, 5), right], 1)
  for (const [name, props] of Object.entries({ translucent: { color: 0x000000fe }, additive: { flags: ADD }, fine: { flags: FINE },
    turned: { turn: 100 }, clipped: { clip: 1 }, tiny: { w: 3, h: 5 } }))
    test(name, [quad({ ...panel, ...props })], 0, 641, 397, { ...stage, boxes: [[31, 16, 104, 126]] })
  test("lit", [left], 0, 640, 360, { ...stage, lit: 100, dusk: 0x221122ff })
  test("sparse", [left], 0, 320, 180, stage, burst.slice(0, 800))
  test("just below threshold", [left], 0, 320, 180, stage, burst.slice(0, 1021))
  test("at threshold", [left], 1, 320, 180, stage, burst.slice(0, 1022))
  test("last searchable panel", [left, ...burst.slice(0, 31)], 1, 320, 180)
  test("small screen", [left], 1, 128, 72)
  return jobs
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

/** Every kind and flag at places, sizes and turns that a generator picks. Another kind here would mix all of them anew, so round
 *  boxes have crowds of their own. */
const KINDS = [SOLID, SPRITE, SPRITE, SPRITE, GLOW, RING, ELLIPSE, GLYPH]
export function crowd(size, count, seed, clips, kinds = KINDS) {
  const { width, height } = size
  const next = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32
  const some = (...list) => list[Math.floor(next() * list.length)], color = () => (next() * 2 ** 32 >>> 0) | (next() < 0.5 ? 255 : 0)
  const quads = [quad({ kind: BACKDROP, x: width / 2, y: height / 2, w: width, h: height })]
  while (quads.length < count) {
    const kind = some(...kinds), big = next() < 0.1 ? 150 : 24
    quads.push(quad({ kind, flags: (next() < 0.2 ? ADD : 0) | (kind < 2 && next() < 0.6 ? FINE : 0) | (kind === SPRITE && next() < 0.3 ? MIRROR : 0),
      x: next() * (width + 20) - 10, y: next() * (height + 20) - 10, w: 0.2 + next() * big, h: 0.2 + next() * big, turn: next() < 0.6 ? next() * 65536 : 0,
      color: color() >>> 0, effect: kind === GLYPH ? Math.floor(200 + next() * 700) : kind === RING || next() < 0.2 ? Math.floor(next() * 1001) : 0, extra: (kind === SPRITE || kind === GLYPH) && next() < 0.15 ? Math.floor(next() * 1001) : 0,
      ...(kind === SPRITE ? some(TILE, NOISE, NOISE) : kind === GLYPH ? LETTER : kind === ROUND ? { from: [Math.floor(next() * 200), next() < 0.4 ? Math.floor(1 + next() * 60) : 0] } : {}) }))
  }
  const lights = Array.from({ length: 12 }, () => { const w = 20 + next() * 200; return quad({ kind: GLOW, flags: ADD, x: next() * width, y: next() * height, w, h: w, color: color() >>> 0 }) })
  if (!clips) return list({ ...size, dusk: 0x4060a0ff, lit: count - 40 }, quads, lights)
  // Half of the crowd draws through two windows. The last two quads make their edges easy to find.
  for (let i = 1; i < count - 10; i += 2) quads[i][6] |= (1 + (i >> 1 & 1)) << 24
  const boxes = [[24, 0, width / 2, height], [width / 2, 0, width, height]]
  quads[count - 2] = quad({ x: 24, y: 80, w: 32, h: 64, clip: 1, color: 0xff0020ff })
  quads[count - 1] = quad({ x: width / 2, y: 80, w: 32, h: 64, clip: 2, color: 0x00ffffff })
  return list({ ...size, dusk: 0x4060a0ff, lit: count - 40, boxes }, quads, lights)
}

/** Repeat the original crowds with clips. Use the largest wide picture for the planted faults. */
export function crowded(wide = [1280, 720]) {
  return [true, false].flatMap(clips => [[320, 180], [777, 437], wide, [500, 500]].map(([w, h], i) => ({
    what: `a crowd at ${w} x ${h}` + (clips ? "" : " without clips"), w, h, words: crowd({ width: 320, height: 180 }, 900, i + 1, clips),
  }))).concat([[320, 180], [777, 437]].map(([w, h], i) => ({
    what: `round boxes at ${w} x ${h}`, w, h, words: crowd({ width: 320, height: 180 }, 500, i + 1, true, [ROUND, ROUND, ROUND, SOLID]),
  })))
}

/** Fourteen sheets with different pitches. The tile color, noise and a small glyph vary. The O stays the same. */
export function paged() {
  const { atlas, back } = paint()
  const pages = Array.from({ length: 14 }, (_, i) => {
    const width = 64 + 8 * (i % 4), height = 64 + 8 * (i >> 2), data = new Uint8Array(width * height * 4)
    for (let y = 0; y < 64; y++) data.set(atlas.data.subarray(y * 256, y * 256 + 256), y * width * 4)
    for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) data.set([17 * i, 255 - 17 * i, 0, 255], 4 * (y * width + x))
    for (let y = 9; y < 31; y++) for (let x = 33; x < 55; x++) data[4 * (y * width + x)] ^= i * 17
    for (const y of [1, 2]) for (const x of [1, 2]) data[4 * (y * width + x) + 3] = i * 17
    return { width, height, data }
  })
  return { atlas: pages, back }
}

export function mixed(words) {
  const copy = words.slice()
  for (let i = 46; i < 40 + 8 * copy[32]; i += 8) {
    const kind = copy[i + 1] & 255
    if (kind === SPRITE || kind === GLYPH) copy[i] |= (copy[i - 5] % 14) << 20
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
  const { vertex, fragment, pictures, jobs } = await (await get("job")).json()
  // The same way that a game's PNG takes, so the browser multiplies the colors by their alpha.
  const images = await Promise.all(pictures.map(({ width, height, data }) => createImageBitmap(new ImageData(Uint8ClampedArray.from(data), width, height), { premultiplyAlpha: "premultiply" })))
  const back = images.pop()
  let calls = 0, long = false
  for (const name of ["drawArrays", "drawArraysInstanced", "drawElements", "drawElementsInstanced"]) {
    const submit = gl[name].bind(gl)
    gl[name] = (...args) => {
      calls++
      if (name === "drawArraysInstanced" && args[1] === 4 && args[2] === 8) long = true
      submit(...args)
    }
  }
  const split = fragment.includes("#define REND_SPLIT ")
  quads.load({ vertex, fragment, atlas: images, back: split ? [images[0], back] : back })
  // Either material can fail. Discard both completed and still unqueried
  // jobs, leaving the old programs and both backgrounds playable.
  if (split) {
    const created = new Set(), make = gl.createProgram.bind(gl), drop = gl.deleteProgram.bind(gl)
    gl.createProgram = () => { const p = make(); created.add(p); return p }
    gl.deleteProgram = p => { if (!created.delete(p)) throw Error("Deleted a live program"); drop(p) }
    const link = gl.linkProgram.bind(gl), query = gl.getProgramParameter.bind(gl)
    for (const pass of ["REND_BELOW","REND_ABOVE"]) {
      let links = 0, rejected = false
      gl.linkProgram = p => { links++; link(p) }
      gl.getProgramParameter = (p,key) => {
        if (key === gl.LINK_STATUS && links !== 3) throw Error("Waited before submitting all material passes")
        return query(p,key)
      }
      try {
        quads.load({ vertex, fragment: fragment + "\\n#ifdef " + pass + "\\n#error bad replacement\\n#endif\\n", atlas: images, back })
      } catch (error) {
        if (!error.message.includes("shader does not compile")) throw error
        rejected = true
      }
      if (!rejected || created.size) throw Error("Did not discard all replacement programs")
    }
    gl.linkProgram = link
    gl.getProgramParameter = query
    gl.createProgram = make
    gl.deleteProgram = drop
  }
  for (const [i, { w, h, draws, strip }] of jobs.entries()) {
    const words = new Uint32Array(await (await get("list/" + i)).arrayBuffer())
    if (split) words[17] = 1
    ;[canvas.width, canvas.height] = [w, h]
    calls = 0
    long = false
    quads.draw(words)
    if (draws !== undefined && calls !== draws) throw Error("Expected " + draws + " draw calls, got " + calls + " in job " + i)
    if (strip !== undefined && strip !== long) throw Error("Unexpected glow geometry in job " + i)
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
export async function drawIn(browser, jobs, { pictures = paint(), vertex = "", fragment = "", flags = browser === "chromium" ? mesa : [] } = {}) {
  const pages = [pictures.atlas].flat()
  const shader = (part, own) => quadShader(read(`engine/shaders/quads.${part}`).toString(), pages.length, jobs.some(job => job.words[38]), true, 0, true) + own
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
      pictures: [...pages, pictures.back].map(({ width, height, data }) => ({ width, height, data: [...data] })), jobs: jobs.map(({ w, h, draws, strip }) => ({ w, h, draws, strip })) }))
    if (what === "list") {
      const { buffer, byteOffset, byteLength } = jobs[i].words
      return send("application/octet-stream", Buffer.from(buffer, byteOffset, byteLength))
    }
    if (what === "picture") drawn[i] = body
    else if (what === "done") answer.resolve(body.toString())
    else if (what === "failed") answer.reject(/has no WebGL 2/.test(body) ? new Skip("this browser has no WebGL 2 here") : Error(body.toString()))
    else return res.writeHead(404).end()
    send("text/plain", "")
  })
  const open = ["chrome", "edge"].includes(browser) ? installedBrowser(browser, []) : await playwrightBrowser(browser, { flags })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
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
  "an opaque stage fill needs only the clear, even with high size bits": {
    words: list({ width: 1280, height: 640 }, [quad({ x: 640, y: 320, w: 1280, h: 640, color: 0x1263a7ff })]),
    draws: 0,
    check(data) { assert.ok(data.every((v, i) => v === [18, 99, 167, 255][i % 4])) },
  },
  "the fill leaves letterbox bars black": {
    size: [64, 48], words: list(STAGE, [quad({ x: 32, y: 16, w: 64, h: 32, color: 0x1263a7ff })]), draws: 1,
    check(data, w) {
      for (const y of [0, 7, 8, 39, 40, 47]) near(pixel(data, w, 0, y), y < 8 || y >= 40 ? [0, 0, 0] : [18, 99, 167], 0, "bar")
    },
  },
  "a clipped stage fill still leaves the outside black": {
    words: list({ ...STAGE, boxes: [[1, 0, 64, 32]] }, [quad({ x: 32, y: 16, w: 64, h: 32, clip: 1 })]), draws: 1,
    check(data, w) { near(pixel(data, w, 0, 0), [0, 0, 0], 0, "clipped"); near(pixel(data, w, 1, 0), [255, 255, 255], 0, "inside") },
  },
  "a translucent stage fill blends with black": {
    words: list(STAGE, [quad({ x: 32, y: 16, w: 64, h: 32, color: 0xffffff80 })]), draws: 1,
    check(data, w) { near(pixel(data, w, 32, 16), [128, 128, 128], 0, "half") },
  },
  "turning a stage fill uncovers its ends": {
    words: list(STAGE, [quad({ x: 32, y: 16, w: 64, h: 32, turn: 16384 })]), draws: 1,
    check(data, w) { near(pixel(data, w, 15, 16), [0, 0, 0], 0, "outside"); near(pixel(data, w, 16, 16), [255, 255, 255], 0, "inside") },
  },
  "a dense glow strip keeps the full radial falloff and neighboring shapes": {
    size: [256, 128], draws: 1, strip: true,
    words: list({ width: 256, height: 128, boxes: [[0, 0, 64, 65]] }, [
      ...Array.from({ length: 128 }, (_, i) => quad({ kind: GLOW, flags: i & ADD, x: 80 + i % 16, y: 40 + i % 32, w: 56, h: 40, color: 0x2640500e })),
      quad({ kind: GLOW, x: 192.5, y: 64.5, w: 80, h: 64, color: 0xff0000ff }),
      quad({ kind: GLOW, x: 24.5, y: 64.5, w: 48, h: 48, clip: 1 }),
      quad({ kind: GLOW, x: 24.5, y: 90.5, w: 4, h: 6 }),
      quad({ kind: GLOW, x: 24.5, y: 16.5, w: 42, h: 8, turn: 16384 }),
      quad({ x: 8, y: 110, w: 8, h: 8, color: 0x00ff00ff }),
    ]),
    check(data, w) {
      for (let y = 30; y <= 98; y++) for (let x = 150; x <= 234; x++) {
        const fall = Math.max(0, 1 - ((x - 192) / 40) ** 2 - ((y - 64) / 32) ** 2)
        near(pixel(data, w, x, y), [Math.round(255 * fall ** 3), 0, 0], 1, `glow at ${x}, ${y}`)
      }
      for (const y of [16, 64, 90]) near(pixel(data, w, 24, y), [255, 255, 255], 1, "retained glow center")
      near(pixel(data, w, 24, 65), [0, 0, 0], 0, "clip edge")
      near(pixel(data, w, 8, 110), [0, 255, 0], 0, "ordinary solid")
    },
  },
  "a panel cuts four glow edges without shifting their falloff": {
    size: [320, 192], draws: 1, strip: true,
    words: list({ width: 320, height: 192 }, [
      ...Array.from({ length: 128 }, () => quad({ kind: GLOW, x: 32, y: 32, w: 48, h: 48, color: 0x00000011 })),
      quad({ kind: GLOW, x: 80.5, y: 96.5, w: 64, h: 64, from: [0xc000, 0] }),
      quad({ kind: GLOW, x: 239.5, y: 96.5, w: 64, h: 64, from: [0x4000, 0], flags: ADD }),
      quad({ kind: GLOW, x: 160.5, y: 48.5, w: 64, h: 64, from: [0, 0xc000] }),
      quad({ kind: GLOW, x: 160.5, y: 143.5, w: 64, h: 64, from: [0, 0x4000], flags: ADD }),
      quad({ x: 160, y: 96, w: 160, h: 96, color: 0x112233ff }),
    ]),
    check(data, w) {
      for (const [cx, cy] of [[80, 96], [239, 96], [160, 48], [160, 143]]) {
        for (let y = cy - 32; y <= cy + 32; y++) for (let x = cx - 32; x <= cx + 32; x++) {
          const covered = x >= 80 && x < 240 && y >= 48 && y < 144
          const fall = Math.max(0, 1 - ((x - cx) / 32) ** 2 - ((y - cy) / 32) ** 2)
          near(pixel(data, w, x, y), covered ? [17, 34, 51] : Array(3).fill(Math.round(255 * fall ** 3)), 1, `panel at ${x}, ${y}`)
        }
      }
    },
  },
  "a dense cloud of small particles keeps the four vertex strip": {
    draws: 1, strip: false,
    words: list(STAGE, Array.from({ length: 192 }, () => quad({ kind: GLOW, x: 16.5, y: 16.5, w: 4, h: 4 }))),
    check(data, w) {
      near(pixel(data, w, 16, 16), [255, 255, 255], 0, "small glow")
      near(pixel(data, w, 19, 16), [0, 0, 0], 0, "empty corner")
    },
  },
  "a clipped glow keeps its center and falloff along both axes": {
    words: list({ ...STAGE, boxes: [[18, 0, 64, 32]] }, [quad({ x: 24.5, y: 16.5, w: 32, h: 16, kind: GLOW, clip: 1 })]),
    check(data, w) {
      for (const [x, y, value] of [[17, 16, 0], [24, 16, 255], [32, 16, 108], [24, 20, 108], [32, 20, 32], [39, 23, 0]]) {
        near(pixel(data, w, x, y), Array(3).fill(value), 1, `glow at ${x}, ${y}`)
      }
    },
  },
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
  "a box has straight sides, round corners and as much area as it should": {
    // 20 by 12 with a radius of 4, then its frame 2 thick, and one so round that it is a disc.
    words: list(STAGE, [quad({ kind: ROUND, x: 14, y: 12, w: 20, h: 12, from: [64, 0] }), quad({ kind: ROUND, x: 38, y: 12, w: 20, h: 12, from: [64, 32] }),
      quad({ kind: ROUND, x: 56, y: 12, w: 12, h: 12, from: [4000, 0] })]),
    check(data, w) {
      const sum = (left, right) => { let all = 0; for (let y = 0; y < 32; y++) for (let x = left; x < right; x++) all += pixel(data, w, x, y)[0] / 255; return all }
      for (const [what, from, to, area] of [["the box", 2, 26, 240 - (4 - Math.PI) * 16], ["the frame", 26, 50, 240 - 16 * 8 - (4 - Math.PI) * (16 - 4)], ["the disc", 50, 64, Math.PI * 36]])
        assert.ok(Math.abs(sum(from, to) - area) < 1, `${what} covers ${sum(from, to).toFixed(2)} of ${area.toFixed(2)}`)
      for (const [x, y, light] of [[4, 12, 255], [3, 12, 0], [23, 12, 255], [24, 12, 0], [14, 6, 255], [14, 5, 0], [4, 6, 0], [28, 12, 255], [30, 12, 0], [38, 7, 255], [38, 9, 0]])
        near(pixel(data, w, x, y), [light, light, light], 1, `(${x}, ${y})`)
    },
  },
  "a box far larger than the screen has no hole, and its corner stays round": {
    // A million pixels across on this screen, as a camera very near to something makes it.
    size: [1024, 512],
    words: list({ width: 32, height: 16 }, [quad({ kind: ROUND, x: 8, y: 8, w: 65500, h: 65500, color: 0x804020ff }), quad({ kind: ROUND, x: 24, y: 8, w: 14, h: 6000, from: [0, 65535], color: 0x204080ff }),
      quad({ kind: ROUND, x: 4000, y: 4000, w: 8000, h: 8000, from: [60000, 0] })]),
    check(data, w) { for (const [x, y, color] of [[256, 256, [128, 64, 32]], [8, 500, [128, 64, 32]], [768, 256, [32, 64, 128]], [1000, 8, [128, 64, 32]]]) near(pixel(data, w, x, y), color, 1, `(${x}, ${y})`) },
  },
  "a soft solid whose middle is far outside still ends where it should": {
    size: [1024, 512],
    words: list({ width: 32, height: 16 }, [quad({ flags: FINE, x: 4016, y: 8, w: 8000, h: 4 })]),
    check(data, w) { for (const [x, y, light] of [[511, 256, 0], [512, 256, 255], [1000, 256, 255], [1000, 100, 0]]) near(pixel(data, w, x, y), [light, light, light], 1, `(${x}, ${y})`) },
  },
  "zero width or height draws nothing, even on a diagonal through pixel centers": {
    words: list(STAGE, [0, FINE].flatMap(flags => [2153, 8192].flatMap(turn => [
      quad({ x: 15.5, y: 10.5, w: 0, h: 14, turn, flags }), quad({ x: 38.5, y: 14.5, w: 9, h: 0, turn, flags }),
    ]))),
    check(data) { assert.ok(data.every((value, i) => value === (i % 4 === 3 ? 255 : 0))) },
  },
  "a soft edge keeps the fraction between rasterizer steps": {
    words: list(STAGE, [quad({ flags: FINE, x: 30 + 1 / 32, y: 16 + 77 / 256, w: 20, h: 9 })]),
    check(data, w) {
      for (const [x, y, part] of [[20, 16, 31 / 32], [40, 16, 1 / 32], [20, 20, 31 / 32 * 205 / 256]]) {
        near(pixel(data, w, x, y), Array(3).fill(255 * part), 1, `(${x}, ${y})`)
      }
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

// Each picture has ink on both sides of every edge before the cut. Inspect all four edges and every pixel outside.
export function clipped(kind, size, turn, flags = 0) {
  const [w, h] = size, width = Math.min(w, h * 2), height = Math.min(h, w >> 1)
  const box = [28.5, 12.5, 35.5, 19.5]
  const shape = { kind, flags, turn, x: 32, y: 16, w: 30, h: 30, clip: 1, effect: kind === RING ? 1000 : 500 }
  if (kind === SPRITE) Object.assign(shape, { from: [6, 8], part: [4, 8], extra: 1000 }) // the outline fills the left half
  if (kind === GLYPH) Object.assign(shape, { from: [7, 7], part: [18, 18] })
  const [left, top, right, bottom] = box.map((edge, i) => {
    const scale = i % 2 ? height / 32 : width / 64, offset = i % 2 ? h - height : w - width
    return (offset >> 1) + Math.ceil(edge * scale - 0.5 - 1 / 512)
  })
  return { size, words: list({ ...STAGE, boxes: [box] }, [quad(shape)]), check(data) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const inside = left <= x && x < right && top <= y && y < bottom
      const seen = pixel(data, w, x, y).some(value => value > 0)
      assert.equal(seen, inside, `kind ${kind} at (${x}, ${y}), ${w} x ${h}`)
    }
  } }
}

export const sizes = [[64, 32], [96, 48], [147, 73], [127, 89], [53, 25]]
for (const size of sizes) for (const kind of [SOLID, SPRITE, BACKDROP, GLOW, RING, ELLIPSE, GLYPH]) {
  facts[`a clip over turned kind ${kind} at ${size}`] = clipped(kind, size, 5200, kind === SOLID ? FINE : 0)
}
facts["a clip edge on the last 1/512 of a screen pixel and one just past it"] = {
  size: [32, 16],
  words: list({ ...STAGE, boxes: [[9 + 1 / 256, 5 + 2 / 256, 17 + 2 / 256, 13 + 1 / 256]] },
    [quad({ x: 32, y: 16, w: 64, h: 32, clip: 1 })]),
  check(data, w) {
    for (let y = 0; y < 16; y++) for (let x = 0; x < 32; x++) {
      const value = x >= 4 && x < 9 && y >= 3 && y < 6 ? 255 : 0
      near(pixel(data, w, x, y), [value, value, value], 0, `at (${x}, ${y})`)
    }
  },
}
facts["the hard edge cuts the soft part of a bar"] = {
  words: list({ ...STAGE, boxes: [[16.5, 4, 32.5, 24]] },
    [quad({ x: 24.5, y: 16, w: 16, h: 20, flags: FINE, clip: 1 })]),
  check(data, w) {
    near(pixel(data, w, 16, 12), [128, 128, 128], 1, "the half covered pixel inside")
    near(pixel(data, w, 32, 12), [0, 0, 0], 0, "the half covered pixel outside")
  },
}
facts["255 half-transparent neighbors share their edges in one draw"] = {
  size: [511, 259], draws: 1,
  words: list({ width: 255, height: 128, boxes: Array.from({ length: 255 }, (_, i) => [i, 0, i + 1, 128]) },
    Array.from({ length: 255 }, (_, i) => quad({ x: i + 0.5, y: 64, w: 4, h: 140, color: 0xffffff80, clip: i + 1 }))),
  check(data, w) {
    for (let x = 0; x < w; x++) near(pixel(data, w, x, 125), [128, 128, 128], 1, `column ${x}`)
  },
}

export const material = "vec4 material(int which, vec2 uv, uint data, vec2 effects) { return vec4(uv, 1.0, 1.0); }"
export const materials = sizes.map(size => {
  const { words, check } = clipped(128, size, 5300)
  return { words, check, w: size[0], h: size[1], draws: 1 }
})
// A material with a source shows it like a sprite would, from its own page, and what lies between keeps its order. The two have a
// program each, and only what touches nothing on its way is drawn earlier: both first materials, three pieces, one and one.
export const reading = `#define REND_SPLIT 1
vec4 material(int which, vec2 uv, uint data, vec2 effects) {
#ifndef REND_BELOW
    if (which == 1) return vec4(uv, 1.0, 1.0);
#endif
#ifndef REND_ABOVE
    if (which == 0) return atlas(vAt.zw, vSize.z);
#endif
    return vec4(0.0);
}`
export const readers = {
  words: list(STAGE, [...[3, 9].flatMap(page => [128, SPRITE].map((kind, i) => quad({ kind, page, ...TILE, flags: FINE, x: 4 * page + 8 * i, y: 16, w: 4, h: 4 }))),
    quad({ x: 58, y: 16, w: 8, h: 8, color: 0xff0000ff }), quad({ kind: 129, x: 58, y: 16, w: 4, h: 8 }), quad({ x: 58, y: 14, w: 8, h: 4, color: 0x00ff00ff })]),
  w: 64, h: 32, draws: 4,
  check(data, w) {
    for (const page of [3, 9]) for (const x of [4 * page, 4 * page + 8]) near(pixel(data, w, x, 16), [page * 17, 255 - page * 17, 0], 1, `page ${page} at ${x}`)
    near(pixel(data, w, 55, 18), [255, 0, 0], 0, "beside the material")
    assert.equal(pixel(data, w, 57, 18)[2], 255, "the material over the red")
    near(pixel(data, w, 57, 14), [0, 255, 0], 0, "the green over the material")
  },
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
    "the lights are off": words => words.fill(0, 40 + 8 * words[32], 40 + 8 * (words[32] + words[33])),
    "a clip edge is one screen pixel aside": (words, w) => { words[words.length - 8] += Math.round(256 * words[36] / w) },
    "two clip boxes are swapped": words => {
      const first = words.slice(-8, -4)
      words.copyWithin(words.length - 8, words.length - 4)
      words.set(first, words.length - 4)
    },
    "one clip is ignored": words => { words[word(words, 0, 6)] &= 0xffffff },
    "everything is half a pixel aside": words => { for (let i = 40; i < 40 + 8 * words[32]; i += 8) words[i] = (words[i] & 0xff000000 | words[i] + 128 & 0xffffff) >>> 0 },
    "one quad of nine hundred is missing": words => hide(words, 3),
  },
  boxes: {
    "every box has square corners": words => { for (let i = 40; i < 40 + 8 * words[32]; i += 8) if ((words[i + 7] & 255) === ROUND) words[i + 3] &= 0xffff0000 },
    "every frame is filled": words => { for (let i = 40; i < 40 + 8 * words[32]; i += 8) if ((words[i + 7] & 255) === ROUND) words[i + 3] &= 0xffff },
  },
  flock: {
    "one bird of a hundred thousand is missing": words => hide(words, 106),
    "one bird is two pixels aside": words => { const at = word(words, 106, 0); words[at] = (words[at] & 0xff000000 | words[at] + 512 & 0xffffff) >>> 0 },
    "one bird points the other way": words => { const at = word(words, 106, 7); words[at] = (words[at] ^ 0x80000000) >>> 0 },
    "there is no dark": words => { words[35] = 0 },
  },
}
export const spoil = (words, fault, w) => { const copy = words.slice(); fault(copy, w); return copy }
export const say = ({ mean, off, worst, square }) => `${mean.toFixed(3)} of 255 on average, ${(off * 100).toFixed(3)}% off by more than 8, at most ${worst}, the worst square by ${square.toFixed(1)}`

async function main(browsers) {
  const pictures = paint(), hand = await quadPainter(pictures), birds = await flock(), wild = await quadPainter(birds.pictures)
  const draw = (painter, { words, w, h }) => Buffer.from(painter.draw(words, w, h))
  const known = Object.entries(facts).map(([what, { words, size: [w, h] = [64, 32], check, draws, strip }]) => ({ what, words, w, h, check, draws, strip }))
  const crowds = crowded()
  const sheets = paged(), book = await quadPainter(sheets)
  const tiles = list(STAGE, sheets.atlas.flatMap((_, page) => {
    const box = { page, x: 2 + page * 4, w: 4, h: 4 }
    return [quad({ ...box, ...TILE, kind: SPRITE, flags: FINE, y: 16 }),
      quad({ ...box, kind: GLYPH, part: [4, 4], y: 20, effect: 500, extra: 1000 })]
  }))
  const checkTiles = picture => {
    for (let y = 14; y < 18; y++) for (let x = 0; x < 56; x++) {
      const red = (x >> 2) * 17
      near(pixel(picture, 64, x, y), [red, 255 - red, 0], 1, `page ${x >> 2}`)
      const gray = x % 4 === 0 || x % 4 === 3 || y === 14 || y === 17 ? 0 : red
      near(pixel(picture, 64, x, y + 4), [gray, gray, gray], 1, `glyph on page ${x >> 2}`)
    }
  }
  const many = [{ what: "every page at a quarter of its size", words: tiles, w: 64, h: 32, draws: 1 },
    ...crowds.map(job => ({ ...job, what: job.what + " on 14 pages", words: mixed(job.words) }))]
  const right = many.map(job => draw(book, job))
  checkTiles(right[0])
  assert.throws(() => draw(hand, many[0]), /refused/)
  for (const page of [14, 15]) {
    const words = spoil(tiles, copy => { copy[46] |= page << 20 })
    assert.throws(() => draw(book, { ...many[0], words }), /refused/)
  }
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
  for (const [what, fault] of Object.entries(faults.crowd)) seen(what, expected[2], draw(hand, { ...crowds[2], words: spoil(crowds[2].words, fault, crowds[2].w) }), crowds[2].w)
  const boxes = crowds.length - 1
  for (const [what, fault] of Object.entries(faults.boxes)) seen(what, expected[boxes], draw(hand, { ...crowds[boxes], words: spoil(crowds[boxes].words, fault, crowds[boxes].w) }), crowds[boxes].w)
  for (const [what, fault] of Object.entries(faults.flock)) seen(what, expectedBirds, draw(wild, { ...birds, words: spoil(birds.words, fault) }), birds.w)

  seen("a wrong page", right[0], draw(book, { ...many[0], words: spoil(tiles, words => { words[46] |= 13 << 20 }) }), 64)
  const swapped = paged()
  ;[swapped.atlas[0], swapped.atlas[13]] = [swapped.atlas[13], swapped.atlas[0]]
  seen("two swapped pages", right[0], draw(await quadPainter(swapped), many[0]), 64)
  const bleed = paged()
  for (let y = 8; y < 24; y++) {
    const neighbor = 4 * (y * bleed.atlas[13].width + 8)
    bleed.atlas[0].data.set(bleed.atlas[13].data.subarray(neighbor, neighbor + 16), 4 * (y * 64 + 20))
  }
  seen("the next page bleeding into the right edge", right[0], draw(await quadPainter(bleed), many[0]), 64)

  await Promise.all(browsers.map(async browser => {
    try {
      const [near, far] = [await drawIn(browser, [...known, ...crowds], { pictures }), await drawIn(browser, [birds], { pictures: birds.pictures })]
      console.log(`${browser} draws on ${near.card}`)
      facing(browser, near.drawn)
      const custom = await drawIn(browser, materials, { pictures, fragment: material })
      materials.forEach(({ check }, i) => check(custom.drawn[i]))
      const compare = (what, right, found, w) => { const result = difference(right, found, w); (result.same ? console.log : fail)(`${browser}: ${result.same ? "same" : "OTHER"}, ${what}. ${say(result)}`) }
      crowds.forEach(({ what, w }, i) => compare(what, expected[i], near.drawn[known.length + i], w))
      const mixed = await drawIn(browser, many, { pictures: sheets })
      readers.check((await drawIn(browser, [readers], { pictures: sheets, fragment: reading })).drawn[0], readers.w)
      checkTiles(mixed.drawn[0])
      many.forEach(({ what, w }, i) => compare(what, right[i], mixed.drawn[i], w))
      compare("a hundred thousand birds", expectedBirds, far.drawn[0], birds.w)
    } catch (error) { (error instanceof Skip ? console.log : fail)(`${browser}: ${error instanceof Skip ? "skipped" : "FAILED"}, ${error.message}`) }
  }))
  if (failed) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.length > 2 ? process.argv.slice(2).filter(name => name !== "cpu") : ["chromium"])

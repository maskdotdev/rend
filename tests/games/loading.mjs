// node tests/games/loading.mjs [--browser] [--cost]
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { inflateSync } from "node:zlib"
import { pathToFileURL } from "node:url"
import { pageHost } from "../../tools/lib/embed.mjs"
import { decodePng } from "../../tools/lib/png.mjs"
import { root } from "../../tools/pixels/build.mjs"
import { difference, loadPlaywright } from "../../tools/pixels/pictures.mjs"
import { dev } from "./dev.mjs"
import { share } from "../pixels/sharing.mjs"

process.chdir(root)
process.env.BLOOD = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/loading-")), home = join(dir, "examples/walk")
const load = file => import(pathToFileURL(join(dir, "tools", file + ".mjs")))
const cli = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, encoding: "utf8", stdio: "pipe" }))
const words = (...data) => new Uint32Array(data)
const both = words(4, 4, 0, 1, 1, 2)

try {
  for (const file of ["rend", "package.lock", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/bundle", "tools/lib", "tools/shade",
    "platform/course", "platform/quads", "tools/preview", "tools/art/prepare.mjs", "platform/web", "platform/updates"]) {
    cpSync(file, join(dir, file), { recursive: true })
  }
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine", "platform/quads"] }\n')
  cpSync("tests/games/walk", home, { recursive: true })
  const { loadCanvas } = await import("../../tools/art/pack.mjs")
  const canvas = loadCanvas()
  symlinkSync(join(root, "tools/art/node_modules"), join(dir, "tools/art/node_modules"), "dir")
  const { readGame } = await load("export/project")
  if (process.argv.includes("--cost")) await cost(readGame, canvas)
  else {
    const game = readGame("walk")
    const { machine } = await load("pixels/machine")
    const world = await machine(game, true)
    if (process.argv.includes("--browser")) {
      const engines = await loadPlaywright()
      for (const name of ["chromium", "webkit"]) await browser(engines[name], game, world)
    } else {
      await pacing()
      await opening()
      await headless(readGame, machine, game, world)
    }
  }
} finally { rmSync(dir, { recursive: true, force: true }) }

// Six places ask at once. The worker may open only two pictures before the card has taken one.
async function pacing() {
  const { createPictures } = await import("../../platform/web/pictures.mjs")
  const places = 6, asked = [], history = new Uint32Array(100)
  const real = { Worker: globalThis.Worker, fetch: globalThis.fetch, window: globalThis.window, document: globalThis.document }
  let worker
  globalThis.Worker = class {
    constructor() { worker = this }
    addEventListener() {}
    postMessage(job) { asked.push(job) }
  }
  Object.assign(globalThis, { window: {}, document: {}, fetch: async () => new Response(new Uint8Array(8)) })
  try {
    const gl = new Proxy({}, { get: (_, name) => name === "getParameter" ? () => 4096 : /^[A-Z]/.test(name) ? 0 : () => {} })
    const pictures = createPictures({ history: 100, messages: { words: 0 },
      pictures: { places, first: 1, kind: 4, paths: Array.from({ length: places }, (_, i) => "p" + i) } }, () => {}, () => {})
    pictures.bind(history.buffer, 0)
    for (let i = 0; i < places; i++) history[100 - places + i] = (0x80000000 | i + 1) >>> 0
    pictures.attach(gl, () => ({}))
    const opened = async () => {
      const { place, ticket } = asked.at(-1)
      const levels = [8, 4, 2, 1].map(side => new Uint8Array(4 * side * side))
      await worker.onmessage({ data: { place, ticket, width: 8, height: 8, levels } })
    }
    for (let i = 0; i < 20 && !asked.length; i++) await new Promise(done => setTimeout(done))
    await opened()
    await opened()
    await new Promise(done => setTimeout(done))
    assert.equal(asked.length, 2, "Two opened pictures wait, so the next has to stay packed")
    pictures.upload()
    assert.equal(asked.length, 3)
    await opened()
    // Giving a place up makes room as well.
    await opened()
    assert.equal(asked.length, 4)
    history[100 - places + asked[3].place] = 0
    pictures.follow()
    assert.equal(asked.length, 5)
  } finally { Object.assign(globalThis, real) }
}

// Only the pictures that a game opens with may take four times as much of a frame as later ones.
async function opening() {
  const { createPictures } = await import("../../platform/web/pictures.mjs")
  const asked = [], history = new Uint32Array(100), side = 1024
  const real = { Worker: globalThis.Worker, fetch: globalThis.fetch, window: globalThis.window, document: globalThis.document }
  let worker, sent = 0
  globalThis.Worker = class { constructor() { worker = this } addEventListener() {} postMessage(job) { asked.push(job) } }
  Object.assign(globalThis, { window: {}, document: {}, fetch: async () => new Response(new Uint8Array(8)) })
  try {
    const gl = new Proxy({}, { get: (_, name) => name === "getParameter" ? () => 4096 : name === "texSubImage2D" ? (...a) => { sent += a[4] * a[5] * 4 } : /^[A-Z]/.test(name) ? 0 : () => {} })
    const pictures = createPictures({ history: 100, messages: { words: 0 }, pictures: { places: 1, first: 1, kind: 4, paths: ["a", "b"] } }, () => {}, () => {})
    pictures.bind(history.buffer, 0)
    const frames = async file => {
      history[99] = (0x80000000 | file) >>> 0
      const before = asked.length
      file === 1 ? pictures.attach(gl, () => ({})) : pictures.follow()
      for (let i = 0; i < 20 && asked.length === before; i++) await new Promise(done => setTimeout(done))
      const { place, ticket } = asked.at(-1)
      await worker.onmessage({ data: { place, ticket, width: side, height: side, levels: [side, side / 2, side / 4, side / 8].map(n => new Uint8Array(4 * n * n)) } })
      const each = []
      for (let i = 0; i < 100; i++) { sent = 0; pictures.upload(); if (!sent) break; each.push(sent) }
      return each
    }
    const all = side * side * 4 * 85 / 64
    for (const [file, most] of [[1, 1 << 20], [2, 1 << 18]]) {
      const each = await frames(file)
      assert.equal(each.reduce((sum, n) => sum + n), all)
      assert.ok(Math.max(...each) <= most && Math.max(...each) > most / 2, `picture ${file} took ${Math.max(...each)} bytes of a frame`)
    }
    // A partly uploaded texture never produces an arrival. Cancelling
    // must wake a stalled decoder and discard every late strip.
    history[99] = 0x80000001
    pictures.follow()
    await new Promise(done => setTimeout(done))
    const { place, ticket } = asked.at(-1), replies = []
    const port = { postMessage(value) { replies.push(value) }, close() {} }
    const band = { place, ticket, width: 8, height: 32, rows: 8, y: 0, port, more: true,
      levels: [8, 4, 2, 1].map(n => new Uint8Array(4 * n * n)) }
    await worker.onmessage({ data: band })
    pictures.upload()
    assert.equal(pictures.waiting(words(4, 2, 0, 1)), true)
    assert(replies[0] instanceof ArrayBuffer)
    history[99] = 0x80000002
    pictures.follow()
    assert.equal(replies[1], false)
    await worker.onmessage({ data: { ...band, port: undefined, y: 8 } })
    await worker.onmessage({ data: { place, ticket, cancelled: true } })
    await new Promise(done => setTimeout(done))
    assert.equal(asked.at(-1).file, 2)
    assert.notEqual(asked.at(-1).ticket, ticket)
    assert.equal(pictures.waiting(words(4, 2, 0, 2)), true)
  } finally { Object.assign(globalThis, real) }
}

// Compare the shipped module with a byte-at-a-time implementation. Use a
// non-square image, a short last strip, and every alpha including 0 and 255.
async function strips(html) {
  const script = pageHost(html)
  const code = inflateSync(Buffer.from(script.match(/strips:"([^"]+)"/)[1], "base64"))
  assert(code.length < 8192)
  const { instance: { exports: kernel } } = await WebAssembly.instantiate(code)
  const width = 520, height = 536, step = 504
  const pixels = new Uint8Array(width * height * 4)
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 71 + (i >>> 7) * 43) & 255
  const expected = [pixels.slice()]
  for (let i = 0; i < pixels.length; i += 4) {
    for (let k = i; k < i + 3; k++) expected[0][k] = (pixels[k] * pixels[i + 3] + 127) / 255 | 0
  }
  for (let l = 1; l <= 3; l++) {
    const from = expected[l - 1], stride = (width >> (l - 1)) * 4
    const to = new Uint8Array(from.length / 4)
    let at = 0
    for (let y = 0; y < from.length; y += 2 * stride) {
      for (let x = y; x < y + stride; x += 8) {
        for (let k = x; k < x + 4; k++) to[at++] = (from[k] + from[k + 4] + from[k + stride] + from[k + stride + 4] + 2) >> 2
      }
    }
    expected.push(to)
  }
  const at = kernel.blood_alloc(width * step / 64 * 85 * 4, 16)
  for (let y = 0; y < height; y += step) {
    const rows = Math.min(height - y, step), words = width * rows / 64 * 85
    const bytes = new Uint8Array(kernel.memory.buffer, at, words * 4)
    bytes.set(pixels.subarray(y * width * 4, (y + rows) * width * 4))
    assert.equal(kernel.convert(at, words - 1, width, rows, 0), 0)
    assert.equal(kernel.convert(at, words, width, rows, 0), 1)
    let offset = 0
    for (const [l, level] of expected.entries()) {
      const start = (y >> l) * (width >> l) * 4, length = (rows >> l) * (width >> l) * 4
      assert.deepEqual(bytes.subarray(offset, offset + length), level.subarray(start, start + length))
      offset += length
    }
    assert.equal(offset, bytes.length)
    const converted = bytes.slice()
    for (const flags of [1, 2, 3]) {
      bytes.set(flags === 1 ? pixels.subarray(y * width * 4, (y + rows) * width * 4) : converted)
      if (flags & 1) for (let i = 0; i < width * rows * 4; i += 4) {
        const red = bytes[i]
        bytes[i] = bytes[i + 2]
        bytes[i + 2] = red
      }
      assert(kernel.probe(at, width * rows))
      assert.equal(kernel.convert(at, words, width, rows, flags), 1)
      assert.deepEqual(bytes, converted)
    }
    assert.equal(kernel.alpha(0x800000ff, 1, 0x80ff0000), 1)
    assert.equal(kernel.alpha(0x80000080, 1, 0x80ff0000), 2)
    assert.equal(kernel.alpha(0x80000040, 1, 0x80ff0000), 0)
  }
}

async function headless(readGame, machine, game, world) {
  const path = join(home, "export.json"), raw = JSON.parse(readFileSync(path))
  for (const change of [{ places: 0 }, { places: 14 }, { places: 1.5 }, { files: [] }, { files: ["../art.png"] }, { files: ["art.jpg"] }]) {
    writeFileSync(path, JSON.stringify({ ...raw, pictures: { ...raw.pictures, ...change } }))
    assert.throws(() => readGame("walk"), /pictures/)
  }
  writeFileSync(path, JSON.stringify({ ...raw, presentation: { atlas: Array(13).fill("one.png") } }))
  assert.throws(() => readGame("walk"), /14 atlas/)
  writeFileSync(path, JSON.stringify({ ...raw, renderer: "pixels" }))
  assert.throws(() => readGame("walk"), /quads/)
  writeFileSync(path, JSON.stringify({ ...raw, messages: { queue: 1, words: 1 }, fingers: 1,
    typing: { fields: 1, bytes: 4 }, screen: { min: [128, 64], max: [128, 64] } }))
  const mixed = await machine(readGame("walk"))
  const { scripted, replay } = await load("pixels/agent")
  const input = words(2, 1, 0, 3, 4, 1, 0, 4, 0x44434241)
  const runWithText = scripted(mixed, 1, [
    { input: [1, 0, 0], ticks: 1 }, { input: [0, 0, 0], ticks: 1 }, { input: [0, 0, 0, input], ticks: 1 },
  ])
  const withText = mixed.codec.openTape(runWithText.bytes)
  assert.deepEqual(withText.at(2)[3], words(...input, ...both))
  assert.equal(replay(mixed, withText).hash, runWithText.hash)
  writeFileSync(path, JSON.stringify(raw))
  const build = await load("pixels/build")
  await assert.rejects(build.native(game), /--target macos/)
  assert((await build.wasm(game, false, true)).endsWith("game.wasm"))
  const { projects } = await load("export/resolver")
  for (const row of projects("targets", [""], game)) {
    assert.equal(row.player, ["web", "online"].includes(row.target) ? "session" : "portable")
  }
  const artifact = join(dir, "download.html"), { downloadBytes } = build.exportPage(game, "web", 1, artifact)
  const check = project => build.openPage(project, "web", 1, artifact)
  assert.throws(() => check({ ...game, downloadLimit: downloadBytes - 1 }), /must stay under/)
  const page = readFileSync(artifact, "utf8")
  await strips(page)
  const pictures = [...page.matchAll(/id="picture(\d+)">([^<]*)<\/script>/g)]
  assert.equal(pictures.length, raw.pictures.files.length)
  for (const [, id, text] of pictures) assert.deepEqual(Buffer.from(text, "base64"), readFileSync(join(home, raw.pictures.files[id - 1])))
  for (const bad of [pictures[0][2], pictures[1][2].slice(0, -4), "AAAA"]) {
    writeFileSync(artifact, page.replace(pictures[1][2], bad))
    assert.throws(() => check(game), /PNG or WebP/)
  }
  const wrong = Buffer.from(pictures[0][2], "base64")
  wrong.writeUInt32BE(4097, 16)
  writeFileSync(artifact, page.replace(pictures[0][2], wrong.toString("base64")))
  assert.throws(() => check(game), /multiples of 8/)
  writeFileSync(artifact, page.replace('id="picture6"', 'id="missing"'))
  assert.throws(() => check(game), /missing pictures/)
  const server = await share(["walk"], { home: join(dir, "runs"), from: dir })
  try {
    const file = (await build.picturePaths(game))[0], url = server.url + "/walk/"
    const served = await fetch(url)
    assert.match(served.headers.get("Content-Security-Policy"), /worker-src blob:/)
    assert.doesNotMatch(await served.text(), /id="picture1"/)
    assert.match((await fetch(url + file)).headers.get("Cache-Control"), /immutable/)
    assert.equal((await fetch(url + "files/unknown.bin")).status, 404)
  } finally { await server.close() }
  const { Tape, openTape } = world.codec
  const tape = new Tape(1, 0)
  assert.throws(() => tape.append(0, 0, 0, words(...both, ...both)), /engine message/)
  assert.throws(() => tape.append(0, 0, 0, words(4, 6, 0, 1, 1, 2, 0, 1)), /too long/)
  assert.throws(() => mixed.reset(1, 0, 1, both), /refused/)
  mixed.reset(1)
  mixed.tick(1)
  const before = mixed.s.slice()
  for (const bad of [words(4, 0), words(4, 1, 0), words(4, 2, 0, 0), words(4, 2, 0, 2), words(4, 2, 1, 7),
    words(4, 4, 0, 1, 2, 2), words(4, 4, 0, 1, 0, 1), words(4, 4, 0, 1, 1, 1)]) {
    assert.throws(() => mixed.tick(1, 0, 0, words(16, 1, 42, ...bad)), /refused/)
    assert.deepEqual(mixed.s, before)
  }
  // Fill every engine slot and the entire adapter queue without overwriting either place.
  mixed.tick(0, 0, 0, words(16, 1, 42, 1, 6, 128, 64, 0, 0, 0, 0, ...input, ...both))
  assert.deepEqual(mixed.s.slice(2), words(2, 1, 2))
  assert.throws(() => mixed.tick(0, 0, 0, both), /refused/)
  world.reset(1)
  world.tick(1)
  assert.equal(world.arrivals(), undefined)
  world.tick(1)
  assert.throws(() => world.tick(0, 0, 0, both), /refused/)
  world.tick(0)
  assert.deepEqual(world.arrivals(), words(4, 4, 0, 2, 1, 3))
  world.tick(0, 0, 0, world.arrivals())
  assert.deepEqual(world.frame(256).slice(19, 21), words(2, 3))
  world.tick(2)
  assert.deepEqual(world.frame(256).slice(19, 21), words(0, 0))
  const file = "examples/walk/src/walk.blood", source = readFileSync(join(dir, file), "utf8")
  const edits = new Map([[file, source.replace("w.ready[i] == 0", "false")]])
  await assert.rejects(machine({ ...game, edits }, true), /empty picture place/)
  const run = cli("playtest", "walk", "--save", "run")
  assert.equal(run.metrics.arrivals, 12)
  assert.equal(cli("playtest", "walk", "--trials", "1").hash, run.hash)
  const saved = openTape(readFileSync(join(dir, "run")))
  assert.deepEqual(saved.at(2)[3], both)
  assert.equal(cli("replay", "walk", "run", "--sheet", "sheet.png").hash, run.hash)
  assert.equal(cli("fork", "walk", "run", "--at", "1", "--keys", "none", "--policy", "walk", "--save", "child").hash, run.hash)
  // A change that asks for other pictures cannot keep the recorded arrivals. The refusal names the first that does not fit.
  const parted = spawnSync("./rend", ["fork", "walk", "run", "--at", "40", "--keys", "Space", "--recorded", "--save", "parted"], { cwd: dir, encoding: "utf8" })
  assert.equal(parted.status, 1)
  assert.match(parted.stderr, /After the change at input 40 the game refused the recorded input 82\..*answered the recorded world.*Nothing was saved.*--ticks 82/)
  assert(!existsSync(join(dir, "parted")))
  assert.equal(cli("fork", "walk", "run", "--at", "40", "--keys", "Space", "--recorded", "--ticks", "82").inputs, 82)
  assert.equal(cli("replay", "walk", "run").hash, run.hash)
  console.log("Picture requests, cancellations, malformed batches, empty pages, worker, replay, sheet and fork passed")
}

// Simulate a worker that cannot open a blob, even on browsers that can.
function noWorkerDecoder() {
  window.Blob = class extends Blob {
    constructor(parts, options) {
      const fail = 'self.createImageBitmap = () => { console.log("worker decoder unavailable"); throw Error() };'
      super(options?.type === "text/javascript" ? [fail, ...parts] : parts, options)
    }
  }
}

// Drive the actual bundled worker with a page that starts opaque and
// becomes translucent only after the first strip. Check every base pixel
// against the canvas path, including the final partial strip.
async function streamedAlpha() {
  const w = 520, h = 1040, canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  const input = ctx.createImageData(w, h)
  for (let i = 0; i < w * h; i++) {
    input.data.set([i & 255, i >> 4 & 255, 255 - (i & 255), i < w * 510 ? 255 : i >> 2 & 255], i * 4)
  }
  ctx.putImageData(input, 0, 0)
  const bitmap = await createImageBitmap(await canvas.convertToBlob(), { premultiplyAlpha: "premultiply", colorSpaceConversion: "none" })
  ctx.globalCompositeOperation = "copy"
  ctx.drawImage(bitmap, 0, 0)
  const expected = ctx.getImageData(0, 0, w, h).data
  const url = URL.createObjectURL(window.pictureWorker)
  const worker = new Worker(url)
  let port, line = 0
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("No final strip")), 8000)
      worker.onerror = event => reject(Error(event.message))
      worker.onmessage = ({ data }) => {
        if (data.error) return reject(Error(data.error))
        if (data.y !== line) return reject(Error("Missing strip at " + line))
        const base = data.levels[0]
        for (let i = 0, j = line * w * 4; i < base.length; i += 4, j += 4) {
          for (let c = 0; c < 4; c++) {
            const a = expected[j + 3], value = c === 3 ? a : (expected[j + c] * a + 127) / 255 | 0
            if (base[i + c] !== value) return reject(Error("Wrong color at byte " + (j + c)))
          }
        }
        line += data.rows
        port ||= data.port
        if (data.more) port.postMessage(base.buffer, [base.buffer])
        else { clearTimeout(timer); resolve() }
      }
      worker.postMessage({ place: 0, ticket: 1, bitmap }, [bitmap])
    })
    if (line !== h) throw Error("Incomplete transparent picture")
  } finally {
    port?.close()
    worker.terminate()
    URL.revokeObjectURL(url)
  }
}

// Instrument only the disposable player. Measure the two calls on the page apart from the wait between them.
async function cost(readGame, { createCanvas, loadImage }) {
  const { chromium, webkit } = await loadPlaywright()
  const source = join(dir, "platform/web/pictures.mjs")
  writeFileSync(source, readFileSync(source, "utf8")
    .replace("if (bitmap) onPage", "const begin = performance.now(); if (bitmap) onPage")
    .replace("let free =", "const ready = performance.now(); let processing = 0, max = 0; let free =")
    .replace("free--", "const started = performance.now(); free--")
    .replace("const port = y", `processing += performance.now() - started
        max = Math.max(max, (canvas ? canvas.width * canvas.height * 8 : 0) + kernel.memory.buffer.byteLength)
        const port = y`)
    .replace("y, rows, levels, port,", "y, rows, levels, port, timing: [ready - begin, processing, max],")
    .replace("    decoding = !!data.more", "    window.cost.jobs[place] = data.timing; decoding = !!data.more")
    .replace("slot.upload.queue.push", `const bytes = data.levels[0].buffer.byteLength
      window.cost.sent += bytes
      window.cost.queued += bytes
      window.cost.peak = Math.max(window.cost.peak, window.cost.queued)
      slot.upload.queue.push`)
    .replace("job.queue.shift()", "window.cost.queued -= band.levels[0].buffer.byteLength; job.queue.shift()")
    .replace("const bitmap = await createImageBitmap(blob, options)",
      "const begin = performance.now(), promise = createImageBitmap(blob, options), sent = performance.now(), bitmap = await promise, ready = performance.now()")
    .replace("worker.postMessage({ place, ticket, bitmap, format: data.format, base:slot.base, refine:!!policy && !!slot.upload?.early }, [bitmap])",
      "$&; window.cost.page[place] = [sent - begin, ready - sent, performance.now() - ready]")
    .replace("    upload() {", "    upload() { let work = false; const t = performance.now(); try {")
    .replace("if (!job?.queue.length) continue", "$&; work = true")
    .replace(/    \},\n  \}\n\}\s*$/, "    } finally { if (work) window.cost.upload.push(performance.now() - t) } },\n  }\n}"))
  const canvas = createCanvas(2048, 2048), image = await loadImage("examples/foxfire/assets/shrine.webp")
  canvas.getContext("2d").drawImage(image, 0, 0, 2048, 2048)
  const bytes = canvas.toBuffer("image/webp", 85)
  writeFileSync(join(home, "one.webp"), bytes)
  const path = join(home, "export.json")
  writeFileSync(path, readFileSync(path, "utf8").replace("one.png", "one.webp"))
  const game = readGame("walk")
  const { web } = await load("pixels/build")
  const session = await dev(game.name, { in: dir, seed: 1 })
  console.log("2048 × 2048 WebP bytes", bytes.length)
  try {
    const offline = pathToFileURL(await web(game)).href + "?test"
    await measure(chromium, session.url + "&test")
    await measure(chromium, offline, true)
    await measure(webkit, offline)
  } finally { await session.close() }

  async function measure(engine, url, force = false) {
    const client = await engine.launch(engine === chromium ? { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } : {})
    try {
      const page = await client.newPage({ viewport: { width: 800, height: 400 } })
      page.on("pageerror", error => console.error(error))
      page.on("console", line => { if (line.text().includes("Cannot load picture")) console.error(line.text()) })
      if (engine === chromium) {
        const session = await page.context().newCDPSession(page)
        await session.send("Emulation.setCPUThrottlingRate", { rate: 4 })
      }
      if (force) await page.addInitScript(noWorkerDecoder)
      await page.addInitScript(force => {
        window.cost = { jobs: [], page: [], upload: [], sent: 0, queued: 0, peak: 0 }
        const make = URL.createObjectURL
        URL.createObjectURL = blob => {
          if (blob.type === "text/javascript") {
            if (force) blob = new Blob(["self.VideoFrame = undefined;", blob], { type: blob.type })
            window.pictureWorker = blob
          }
          return make.call(URL, blob)
        }
      }, force)
      await page.goto(url)
      await page.waitForFunction(() => window.rendTest)
      const renderer = await page.evaluate(() => {
        const gl = game.getContext("webgl2")
        return gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL)
      })
      if (engine === chromium) assert.match(renderer, /SwiftShader/)
      await page.evaluate(() => {
        cost.start = performance.now()
        for (const type of ["keydown", "keyup"]) window.dispatchEvent(new KeyboardEvent(type, { code: "Space" }))
      })
      await page.waitForFunction(() => rendTest.snapshot()[2] === 2 || !failure.hidden, undefined, { timeout: 15000 })
      assert.deepEqual(await page.evaluate(() => Array.from(rendTest.snapshot().slice(3))), [1, 2])
      const result = await page.evaluate(() => ({ ...cost, elapsed: performance.now() - cost.start }))
      const late = result.upload.flatMap((ms, frame) => ms > 4 ? [{ frame, ms }] : [])
      const samples = result.upload.sort((a, b) => a - b)
      console.log(engine.name(), renderer, { elapsed: result.elapsed, decodeProcessScratch: result.jobs, peakQueued: result.peak,
        pageStartWaitTransfer: result.page, uploadFrames: samples.length,
        p95: samples[Math.floor(samples.length * 0.95)], worst: samples.at(-1), late })
      // The game opens with a 1 MiB per-frame allowance, then drops to 256 KiB.
      assert.equal(result.jobs.length, 2)
      assert(result.sent >= 2048 * 2048 * 4 * 85 / 64 && samples.length >= Math.ceil(result.sent / 1048576))
      assert.equal(result.queued, 0)
      assert(result.peak > 0 && result.peak <= 3 * 1048576)
      const limit = (force ? 5 : 2.5) * 1048576
      assert(result.jobs.every(([, , bytes]) => bytes > 0 && bytes <= limit))
      if (force) assert(result.jobs[0][2] > 4 * 1048576, "the canvas fallback must actually run")
      if (force) assert.equal(result.page.length, 2)
      await page.evaluate(streamedAlpha)
    } finally { await client.close() }
  }
}

async function browser(engine, game, world) {
  const { web, picturePaths } = await load("pixels/build")
  const { quadCamera } = await load("pixels/camera")
  const { replay } = await load("pixels/agent")
  const paths = await picturePaths(game), camera = await quadCamera(game)
  assert(paths.every(path => /^files\/[0-9a-f]{24}\.(png|webp)$/.test(path)))
  const session = await dev(game.name, { in: dir, seed: 1 })
  const client = await engine.launch()
  const warnings = [], errors = []
  const open = async () => {
    const page = await client.newPage({ viewport: { width: 128, height: 64 } })
    page.on("pageerror", error => errors.push(String(error)))
    page.on("console", line => { if (line.text().includes("Cannot load picture")) warnings.push(line.text()) })
    await page.addInitScript(() => {
      let next, now = 0
      window.requestAnimationFrame = fn => { next = fn; return 1 }
      window.pump = () => next(now)
      window.advance = (n = 1) => {
        for (let i = 0; i < n; i++) next(now += 1000 / 60)
        if (!failure.hidden) throw Error(failure.textContent)
        return rendTest.snapshot()
      }
      const gl = WebGL2RenderingContext.prototype, create = gl.createTexture, remove = gl.deleteTexture
      const live = new Set()
      window.memory = { count: () => live.size, high: 0, made: 0 }
      gl.createTexture = function () {
        const page = create.call(this)
        memory.made++
        live.add(page)
        memory.high = Math.max(memory.high, live.size)
        return page
      }
      gl.deleteTexture = function (page) { live.delete(page); remove.call(this, page) }
    })
    return page
  }
  async function start(page, url) {
    await page.goto(url)
    await page.waitForFunction(() => window.rendTest || !failure.hidden, undefined, { polling: 20 })
    assert.equal(await page.locator("#failure").textContent(), "")
    await page.evaluate(() => advance())
  }
  const ready = page => page.waitForFunction(() => {
    const state = advance()
    return state[3] && state[4]
  }, undefined, { polling: 10, timeout: 8000 })
  const pixels = page => page.evaluate(() => rendTest.pixels())
  async function compare(page) {
    const shown = await pixels(page)
    const expected = await camera(world.frame(256), 128, 64)
    assert(difference(expected, shown, 128).same)
    assert(!difference(expected, new Uint8Array(shown.length), 128).same)
  }
  const one = join(home, "one.png"), original = readFileSync(one)
  try {
    for (const [i, path] of paths.entries()) {
      const response = await fetch(new URL(path, session.url))
      assert.match(response.headers.get("cache-control"), /immutable/)
      assert.equal(response.headers.get("content-type"), path.endsWith(".webp") ? "image/webp" : "image/png")
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(join(dir, game.pictures.files[i])))
    }
    const page = await open()
    const attempts = []
    let damaged = 0
    await page.route("**/" + paths[0], route => {
      attempts.push(Date.now())
      return attempts.length <= 2 ? route.fulfill({ status: 503 }) : route.continue()
    })
    await page.route("**/" + paths[1], route => ++damaged === 1 ? route.fulfill({ body: "bad" }) : route.continue())
    await start(page, session.url + "&test")
    assert.equal(attempts.length, 0)
    await page.keyboard.press("Space")
    assert.deepEqual(await page.evaluate(() => advance(5)), words(5, 1, 0, 0, 0))
    await ready(page)
    assert.deepEqual([attempts.length, damaged, warnings.length], [3, 2, 2])
    assert(attempts[1] - attempts[0] >= 230 && attempts[2] - attempts[1] >= 480)
    const state = await page.evaluate(() => advance(2))
    const saving = page.waitForEvent("download")
    await page.keyboard.press("KeyV")
    const bytes = readFileSync(await (await saving).path()), tape = world.codec.openTape(bytes)
    replay(world, tape)
    assert.deepEqual(world.s, state)
    await compare(page)
    if (engine.name() === "chromium") { // what --evidence, the flash meter and tools that draw without a window ask for
      // ./rend replay opens the pictures itself, in Blood.
      writeFileSync(join(dir, "seen.walk"), bytes)
      const drawn = JSON.parse(execFileSync(join(dir, "rend"), ["replay", game.name, "seen.walk", "--frame", "seen.png"], { cwd: dir, encoding: "utf8" }))
      const still = decodePng(readFileSync(join(dir, "seen.png")), "seen.png")
      assert(drawn.verified)
      assert.deepEqual([still.width, still.height], [128, 64])
      assert(difference(await camera(world.frame(256), 128, 64), still.data, 128).same, "./rend replay --frame drew something else")
      const { pictures } = await load("pixels/pictures"), { buffer, byteOffset, byteLength } = world.frame(256).slice()
      const frame = Buffer.from(buffer, byteOffset, byteLength), at = 4 * (18 + game.pictures.first)
      const words = list => new Uint32Array(Uint8Array.from(list).buffer)
      // A camera lends its memory only until it draws again, and here three frames want it at once.
      const shared = list => camera.inTurn(async () => Uint8Array.from(await camera(words(list), 128, 64)))
      const [one, two] = [at, at + 4].map(at => frame.readUInt32LE(at))
      // The third frame needs a picture in the first place that the second is just replacing. One file is a PNG and the other a
      // WebP, so either may be there first.
      for (const orders of [[[one, two], [two, one], [one, one]], [[two, one], [one, two], [two, two]]]) {
        const expected = [], lists = orders.map(ids => {
          const list = Buffer.from(frame)
          ids.forEach((id, i) => list.writeUInt32LE(id, at + 4 * i))
          return list
        })
        for (const list of lists) expected.push(Uint8Array.from(await camera(words(list), 128, 64)))
        const draw = async present => [await present(lists[0]), ...await Promise.all(lists.slice(1).map(list => present(list)))]
        for (const shown of [await pictures(game, draw), await pictures(game, draw, { card: true }), await draw(shared)]) for (const [i, picture] of shown.entries()) {
          for (const [n, other] of expected.entries()) assert.equal(difference(other, picture, 128).same, n === i, `frame ${i} against ${n}`)
        }
      }
    }
    const first = Array.from({ length: tape.length }, (_, i) => tape.at(i)[3]).findIndex(Boolean)
    assert(first >= 5)
    // Stop the server at the first arrival. Both download order and wall time may differ from play.
    const cold = await open(), url = new URL(session.url)
    const html = readFileSync(await web(game, { preview: true, tape: bytes }))
    await cold.route(url.origin + "/cold*", route => route.fulfill({ contentType: "text/html", body: html }))
    await cold.route("**/pixel-preview.mjs", route => route.fulfill({ contentType: "text/javascript", body: "export function connect(){}" }))
    let release
    const hold = new Promise(done => { release = done })
    await cold.route("**/files/*", async route => { await hold; await route.continue() })
    await start(cold, url.origin + "/cold?test")
    assert.equal(await cold.evaluate(n => advance(n)[0], tape.length + 20), first)
    release()
    await cold.waitForFunction(() => { advance(); return !rendTest.stats().watching }, undefined, { polling: 10 })
    assert.deepEqual(await cold.evaluate(() => rendTest.snapshot()), state)
    await compare(cold)
    const offline = await open()
    await offline.route(/^(https?|wss?):/, route => { errors.push(route.request().url()); return route.abort() })
    let tries = 0
    if (engine.name() === "chromium") {
      offline.on("console", line => { if (line.text() === "worker decoder unavailable") tries++ })
      await offline.addInitScript(noWorkerDecoder)
    }
    await start(offline, pathToFileURL(await web(game, { tape: bytes })).href + "?test")
    await offline.waitForFunction(() => { advance(); return !rendTest.stats().watching }, undefined, { polling: 10 })
    assert.deepEqual(await offline.evaluate(() => rendTest.snapshot()), state)
    await compare(offline)
    if (engine.name() === "chromium") assert.equal(tries, 1, "Remember the first successful fallback")
    // No ready message on restoration: the world already heard it.
    const lost = await offline.evaluate(() => {
      window.extension = game.getContext("webgl2").getExtension("WEBGL_lose_context")
      if (!extension) return false
      game.addEventListener("webglcontextlost", () => { window.lost = true })
      extension.loseContext()
      return true
    })
    if (lost) {
      await offline.waitForFunction(() => window.lost, undefined, { polling: 10 })
      await offline.evaluate(() => extension.restoreContext())
      // Both pictures return, one after the other where the card is slow.
      const whole = await camera(world.frame(256), 128, 64)
      for (let i = 0; i < 100 && !difference(whole, await pixels(offline), 128).same; i++) {
        await offline.waitForTimeout(20)
        await offline.evaluate(() => advance())
      }
      await compare(offline)
      assert.deepEqual(await offline.evaluate(() => rendTest.snapshot()), state)
    } else console.log(engine.name(), "has no WEBGL_lose_context")
    // Request the next pair before the delayed response can arrive.
    const fast = await open()
    let resume
    const wait = new Promise(done => { resume = done })
    await fast.route("**/" + paths[0], async route => { await wait; await route.continue().catch(() => {}) })
    await start(fast, session.url + "&test")
    await fast.keyboard.press("Space")
    await fast.evaluate(() => advance(2))
    await fast.keyboard.press("Space")
    await fast.evaluate(() => advance(2))
    resume()
    await ready(fast)
    assert.deepEqual(await fast.evaluate(() => Array.from(advance().slice(3))), [2, 3])
    for (let i = 0; i < 2; i++) {
      await fast.keyboard.press("Space")
      await fast.evaluate(() => advance(2))
    }
    await ready(fast)
    assert.deepEqual(await fast.evaluate(() => Array.from(advance().slice(3))), [4, 5])
    world.reset(1)
    for (let i = 0; i < 4; i++) world.tick(1)
    world.tick(0)
    world.tick(0, 0, 0, world.arrivals())
    await compare(fast)
    await fast.close()
    await page.evaluate(() => { window.samePage = true })
    cpSync(join(home, "three.png"), one)
    await page.waitForFunction(() => { advance(); return rendTest.pixels()[0] === 255 }, undefined, { polling: 40 })
    assert(await page.evaluate(() => samePage))
    assert.equal(await page.evaluate(() => rendTest.snapshot()[2]), 2)
    assert.equal(damaged, 2, "An unrelated place should not reload")
    await page.context().setOffline(true)
    await page.keyboard.press("Space")
    assert.equal(await page.evaluate(() => advance(3)[1]), 2)
    await page.waitForTimeout(60)
    await page.context().setOffline(false)
    await ready(page)
    await page.close()
    await offline.close()
    await cold.close()
    // Keep the same context for two hundred replacements. With two places there are
    // only two more textures than the permanent atlas, backdrop and empty placeholder.
    const many = await open()
    await start(many, pathToFileURL(await web(game)).href + "?test")
    const base = await many.evaluate(() => memory.count())
    const counts = await many.evaluate(async () => {
      for (let i = 0; i < 200; i++) {
        window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space" }))
        advance()
        window.dispatchEvent(new KeyboardEvent("keyup", { code: "Space" }))
        advance()
        // Let the uploads finish with the simulation clock stopped.
        for (let tries = 0; memory.count() < 5 && tries < 100; tries++) {
          await new Promise(done => setTimeout(done, 5))
          window.pump()
        }
        if (memory.count() !== 5) throw Error("A picture did not load")
      }
      return [memory.count(), memory.high, memory.made]
    })
    assert.deepEqual(counts, [base + 2, base + 2, base + 400])
    assert.deepEqual(errors, [])
    console.log(engine.name(), "retry, recorded wait, offline, restore, hot reload and 200 changes of both textures passed")
  } finally {
    await client.close()
    await session.close()
    writeFileSync(one, original)
  }
}

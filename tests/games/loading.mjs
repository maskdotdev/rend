// node tests/games/loading.mjs [--browser] [--cost]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { root } from "../../tools/pixels/build.mjs"
import { difference, loadPlaywright } from "../../tools/pixels/pictures.mjs"
import { encodePng } from "../../tools/lib/png.mjs"

process.chdir(root)
process.env.BLOOD = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/loading-")), home = join(dir, "examples/walk")
const load = file => import(pathToFileURL(join(dir, "tools", file + ".mjs")))
const cli = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, encoding: "utf8", stdio: "pipe" }))
const words = (...data) => new Uint32Array(data)
const both = words(4, 4, 0, 1, 1, 2)

try {
  for (const file of ["rend", "package.lock", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/lib", "tools/shade",
    "platform/course", "platform/quads", "tools/preview", "tools/art/pack.mjs", "tools/art/prepare.mjs", "platform/web", "platform/updates"]) {
    cpSync(file, join(dir, file), { recursive: true })
  }
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine", "platform/quads"] }\n')
  cpSync("tests/games/walk", home, { recursive: true })
  const { readGame } = await load("export/project")
  const game = readGame("walk")
  if (process.argv.includes("--cost")) await cost(game)
  else {
    const { machine } = await load("pixels/machine")
    const world = await machine(game, true)
    if (process.argv.includes("--browser")) {
      const engines = await loadPlaywright()
      for (const name of ["chromium", "webkit"]) await browser(engines[name], game, world)
    } else await headless(readGame, machine, game, world)
  }
} finally { rmSync(dir, { recursive: true, force: true }) }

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
  writeFileSync(path, JSON.stringify({ ...raw, messages: { queue: 1, words: 1 } }))
  const mixed = await machine(readGame("walk"))
  writeFileSync(path, JSON.stringify(raw))
  const build = await load("pixels/build")
  await assert.rejects(build.native(game), /--target web/)
  await assert.rejects(build.wasm(game, false, true), /--target web/)
  const { inspect, make } = await load("pixels/export")
  const artifact = join(dir, "download.html"), target = { name: "web", arch: "wasm32" }
  const { downloadBytes } = await make(game, target, 1, artifact)
  const check = project => inspect(project, { target: "web", arch: target.arch, version: 1, artifact }, null, () => {})
  assert.throws(() => check({ ...game, downloadLimit: downloadBytes - 1 }), /must stay under/)
  const page = readFileSync(artifact, "utf8")
  writeFileSync(artifact, page.replace('id="picture6"', 'id="missing"'))
  assert.throws(() => check(game), /missing pictures/)
  const { share } = await load("pixels/share")
  const server = await share(["walk"])
  try {
    await server.ready
    const file = (await build.picturePaths(game))[0], url = server.url + "/walk/"
    const served = await fetch(url)
    assert.match(served.headers.get("Content-Security-Policy"), /worker-src blob:/)
    assert.doesNotMatch(await served.text(), /id="picture1"/)
    assert.match((await fetch(url + file)).headers.get("Cache-Control"), /immutable/)
    assert.equal((await fetch(url + "pictures/unknown.bin")).status, 404)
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
  mixed.tick(0, 0, 0, words(16, 1, 42, ...both))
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
  console.log("Picture requests, cancellations, malformed batches, empty pages, worker, replay, sheet and fork passed")
}

// Instrument the disposable player only. The clock in the worker measures each part before transfer.
// On WSL run with DISPLAY=:0 GALLIUM_DRIVER=d3d12 MESA_D3D12_DEFAULT_ADAPTER_NAME=NVIDIA.
async function cost(game) {
  const { chromium } = await loadPlaywright()
  const source = join(dir, "platform/web/pictures.mjs")
  writeFileSync(source, readFileSync(source, "utf8")
    .replace("if (!bytes)", "const begin = performance.now(); if (!bytes)")
    .replace("const levels =", "const copied = performance.now(); const levels =")
    .replace("width, height, levels },", "width, height, levels, timing: [copied - begin, performance.now() - copied] },")
    .replace("const slot = slots[data.place]", "window.cost.jobs.push(data.timing); const slot = slots[data.place]")
    .replace("    upload() {", "    upload() { let work = false; const t = performance.now(); try {")
    .replace("if (!job) continue", "if (!job) continue; work = true")
    .replace("    },\n  }\n}", "    } finally { if (work) window.cost.upload.push(performance.now() - t) } },\n  }\n}"))
  const data = Buffer.alloc(2048 * 2048 * 4)
  for (let i = 0; i < data.length; i += 4) data.writeUInt32LE(0x88445500 + (i & 255) + (i >>> 16) * 256, i)
  writeFileSync(join(home, "one.png"), encodePng({ data, width: 2048, height: 2048 }))
  const { preview } = await load("pixels/preview")
  const dev = await preview(game.name, { target: "web", seed: 1, open: false })
  const chrome = await chromium.launch({ headless: false, args: ["--use-gl=angle", "--use-angle=gl-egl", "--ignore-gpu-blocklist", "--disable-gpu-compositing"] })
  try {
    const page = await chrome.newPage({ viewport: { width: 800, height: 400 } })
    page.on("console", line => console.log(line.type(), line.text()))
    page.on("pageerror", error => console.error(error))
    const session = await page.context().newCDPSession(page)
    await session.send("Emulation.setCPUThrottlingRate", { rate: 4 })
    await page.addInitScript(() => { window.cost = { jobs: [], upload: [] } })
    await page.goto(dev.url + "&test")
    await page.waitForFunction(() => window.rendTest)
    console.log(await page.evaluate(() => {
      const gl = game.getContext("webgl2")
      return gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL)
    }))
    await page.evaluate(() => {
      for (const type of ["keydown", "keyup"]) window.dispatchEvent(new KeyboardEvent(type, { code: "Space" }))
    })
    await page.waitForFunction(() => rendTest.snapshot()[2] === 2 || !failure.hidden, undefined, { timeout: 15000 })
    assert.deepEqual(await page.evaluate(() => Array.from(rendTest.snapshot().slice(3))), [1, 2])
    const { jobs, upload } = await page.evaluate(() => cost)
    const late = upload.flatMap((ms, frame) => ms > 4 ? [{ frame, ms }] : [])
    const samples = upload.sort((a, b) => a - b)
    console.log({ workerDecodeAndCopies: jobs, uploadFrames: samples.length,
      p95: samples[Math.floor(samples.length * 0.95)], worst: samples.at(-1), late })
    assert(jobs.length === 2 && samples.length >= 86)
  } finally { await chrome.close(); await dev.close() }
}

async function browser(engine, game, world) {
  const { web, picturePaths } = await load("pixels/build")
  const { quadCamera } = await load("pixels/camera")
  const { replay } = await load("pixels/agent")
  const { preview } = await load("pixels/preview")
  const paths = await picturePaths(game), camera = await quadCamera(game)
  assert(paths.every(path => /^pictures\/[0-9a-f]{24}\.bin$/.test(path)))
  const dev = await preview(game.name, { target: "web", seed: 1, open: false })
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
    const expected = camera(world.frame(256), 128, 64)
    assert(difference(expected, shown, 128).same)
    assert(!difference(expected, new Uint8Array(shown.length), 128).same)
  }
  const one = join(home, "one.png"), original = readFileSync(one)
  try {
    const response = await fetch(new URL(paths[0], dev.url))
    assert.match(response.headers.get("cache-control"), /immutable/)
    const page = await open()
    const attempts = []
    let damaged = 0
    await page.route("**/" + paths[0], route => {
      attempts.push(Date.now())
      return attempts.length <= 2 ? route.fulfill({ status: 503 }) : route.continue()
    })
    await page.route("**/" + paths[1], route => ++damaged === 1 ? route.fulfill({ body: "bad" }) : route.continue())
    await start(page, dev.url + "&test")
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
    const first = Array.from({ length: tape.length }, (_, i) => tape.at(i)[3]).findIndex(Boolean)
    assert(first >= 5)
    // Stop the server at the first arrival. Both download order and wall time may differ from play.
    const cold = await open(), url = new URL(dev.url)
    const html = readFileSync(await web(game, { preview: true, tape: bytes }))
    await cold.route(url.origin + "/cold*", route => route.fulfill({ contentType: "text/html", body: html }))
    await cold.route("**/pixel-preview.mjs", route => route.fulfill({ contentType: "text/javascript", body: "export function connect(){}" }))
    let release
    const hold = new Promise(done => { release = done })
    await cold.route("**/pictures/*", async route => { await hold; await route.continue() })
    await start(cold, url.origin + "/cold?test")
    assert.equal(await cold.evaluate(n => advance(n)[0], tape.length + 20), first)
    release()
    await cold.waitForFunction(() => { advance(); return !rendTest.stats().watching }, undefined, { polling: 10 })
    assert.deepEqual(await cold.evaluate(() => rendTest.snapshot()), state)
    await compare(cold)
    const offline = await open()
    await offline.route(/^(https?|wss?):/, route => { errors.push(route.request().url()); return route.abort() })
    await start(offline, pathToFileURL(await web(game, { tape: bytes })).href + "?test")
    await offline.waitForFunction(() => { advance(); return !rendTest.stats().watching }, undefined, { polling: 10 })
    assert.deepEqual(await offline.evaluate(() => rendTest.snapshot()), state)
    await compare(offline)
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
      await offline.waitForFunction(() => { advance(); return rendTest.pixels()[0] === 66 }, undefined, { polling: 20 })
      await compare(offline)
      assert.deepEqual(await offline.evaluate(() => rendTest.snapshot()), state)
    } else console.log(engine.name(), "has no WEBGL_lose_context")
    // Request the next pair before the delayed response can arrive.
    const fast = await open()
    let resume
    const wait = new Promise(done => { resume = done })
    await fast.route("**/" + paths[0], async route => { await wait; await route.continue().catch(() => {}) })
    await start(fast, dev.url + "&test")
    await fast.keyboard.press("Space")
    await fast.evaluate(() => advance(2))
    await fast.keyboard.press("Space")
    await fast.evaluate(() => advance(2))
    resume()
    await ready(fast)
    assert.deepEqual(await fast.evaluate(() => Array.from(advance().slice(3))), [2, 3])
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
    await dev.close()
    writeFileSync(one, original)
  }
}

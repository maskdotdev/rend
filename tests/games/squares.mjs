// node tests/games/squares.mjs [--browser]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { inflateSync, deflateSync } from "node:zlib"
import { stampFont } from "../../tools/art/font.mjs"
import { squareLetters, squares } from "../../tools/art/squares.mjs"
import { encodePng } from "../../tools/lib/png.mjs"
import { root } from "../../tools/pixels/build.mjs"
import { difference, loadPlaywright } from "../../tools/pixels/pictures.mjs"

process.chdir(root)
process.env.BLOOD = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/squares-")), home = join(dir, "examples/library")
const load = file => import(pathToFileURL(join(dir, "tools", file + ".mjs")))
const cli = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, encoding: "utf8" }))
const samples = [
  ["jp", "新しい冒険を始める", "𠮷髙"], ["kr", "새로운여행시작하기", "힣똠"],
  ["sc", "开启新的冒险旅程吧", "龘鹤"], ["tc", "開啟新的冒險旅程吧", "龘鶴"],
]

try {
  for (const file of ["rend", "package.lock", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/lib", "tools/shade",
    "platform/course", "platform/quads", "tools/preview", "tools/art/pack.mjs", "tools/art/prepare.mjs", "platform/web", "platform/updates"])
    cpSync(file, join(dir, file), { recursive: true })
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine", "platform/quads"] }\n')
  cpSync("tests/games/library", home, { recursive: true })
  const face = stampFont({ width: 0, height: 0, data: Buffer.alloc(0) }, { x: 0, y: 0, w: 512, h: 512, namespace: "library" })
  writeFileSync(join(home, "src/face.blood"), face.source)
  writeFileSync(join(home, "atlas.png"), encodePng(face.image))
  const config = join(home, "export.json"), raw = JSON.parse(readFileSync(config))
  for (const [i, [language, menu, chat]] of samples.entries()) {
    // Exercise two full default pages alongside the small partial ones.
    // The Korean menu is in the first 361 and both rare letters follow it.
    const fill = language === "kr"
      ? String.fromCodePoint(...[...squareLetters({ language, set: "hangul" }).keys()].slice(0, 720)) : ""
    const { source, pictures } = await squares({ namespace: "library", language, letters: menu + chat + fill,
      first: i * 2 + 1, side: fill ? 1024 : 160 })
    assert.equal(pictures.length, 2)
    writeFileSync(join(home, "src", language + ".blood"), source)
    pictures.forEach((bytes, j) => writeFileSync(join(home, raw.pictures.files[2 * i + j]), bytes))
  }
  const { readGame } = await load("export/project")
  const { machine } = await load("pixels/machine")
  const { replay } = await load("pixels/agent")
  for (const edit of [{ pictures: undefined }, { presentation: { squares: 1 } }]) {
    writeFileSync(config, JSON.stringify({ ...raw, ...edit }))
    assert.throws(() => readGame("library"), /presentation.squares/)
  }
  writeFileSync(config, JSON.stringify(raw))
  const game = readGame("library"), world = await machine(game, true)
  await assert.rejects(machine({ ...game, presentation: { ...game.presentation, squares: false } }, true), /presentation.squares/)
  const inputs = []
  for (const [i, [, , chat]] of samples.entries()) {
    inputs.push({ keys: 1 << i, ticks: 15 }, { keys: "none", typed: { field: 1, text: "Hi " + chat + "🙂" }, ticks: 15 })
  }
  writeFileSync(join(dir, "input"), JSON.stringify(inputs))
  const run = cli("playtest", "library", "--inputs", "input", "--save", "run")
  assert.equal(cli("replay", "library", "run", "--sheet", "sheet.png").hash, run.hash)
  const tape = world.codec.openTape(readFileSync(join(dir, "run")))
  replay(world, tape)
  assert.equal(world.s[1], 8)
  complete(world.frame(256))
  console.log("Four menus, typed text and headless sheet passed")
  const { make, inspect } = await load("pixels/export")
  const online = join(dir, "served"), offline = join(dir, "offline.html")
  const project = { ...game, downloadLimit: 4 << 20 }
  const site = await make(project, { name: "online", arch: "wasm32" }, 1, online)
  await make(project, { name: "web", arch: "wasm32" }, 1, offline)
  const masks = site.site.filter(f => f.name.endsWith(".r8"))
  assert.equal(masks.length, 8)
  const html = readFileSync(offline, "utf8")
  const embedded = [...html.matchAll(/id="picture\d+">([^<]+)/g)].map(m => Buffer.from(m[1], "base64"))
  assert.equal(embedded.length, 8)
  const { picturePaths, out } = await load("pixels/build")
  const paths = await picturePaths(game)
  for (const [i, file] of paths.entries()) {
    assert.deepEqual(embedded[i], readFileSync(join(online, file)))
    assert.deepEqual(embedded[i], readFileSync(join(out(game), file)))
  }
  const full = embedded.slice(2, 4)
  assert.ok(full.every((p, i) => p.length < readFileSync(join(dir, game.pictures.files[i + 2])).length))
  console.log("Two full compressed masks", full.map(p => p.length), "bytes. Offline, preview and served bytes match.")
  const rawMask = inflateSync(full[0])
  const damaged = join(dir, "damaged.html")
  for (const bad of [full[0].subarray(0, -1), deflateSync(rawMask.subarray(0, -1)), deflateSync(Buffer.alloc(8))]) {
    writeFileSync(damaged, html.replace(full[0].toString("base64"), bad.toString("base64")))
    assert.throws(() => inspect(project, { target: "web", arch: "wasm32", version: 1, artifact: damaged }, null, () => {}), /font page|unexpected end/i)
  }
  if (process.argv.includes("--browser")) {
    // Meter only the disposable worker. No browser bitmap or canvas is
    // allowed on this path, including the WebKit fallback.
    const source = join(dir, "platform/web/pictures.mjs")
    writeFileSync(source, readFileSync(source, "utf8")
      .replace("let used = 0", "let chunk = 0; let used = 0")
      .replace("let from = 0", "chunk = Math.max(chunk, value.buffer.byteLength); let from = 0")
      .replace("levels: [mask]", "peak: bytes.byteLength + mask.byteLength + 8 + chunk, levels: [mask]")
      .replace("    decoding = false", "    if (data.peak) window.peaks.push(data.peak); decoding = false"))
    const engines = await loadPlaywright()
    for (const name of ["chromium", "webkit"]) await browser(engines[name], game, world, replay)
  }
} finally { rmSync(dir, { recursive: true, force: true }) }

function complete(frame) {
  assert.equal(frame[32], 40)
  const pages = Array.from({ length: frame[32] }, (_, i) => frame[40 + 8 * i + 6] >>> 20 & 15)
  assert.equal(pages.filter(Boolean).length, 3 * 9 + 2) // three menu sizes and both rare letters
  assert.equal(pages.at(-1), 0) // box in the Latin font for the emoji
}

async function browser(engine, game, world, replay) {
  const { web, picturePaths, out } = await load("pixels/build")
  const { quadCamera } = await load("pixels/camera")
  const paths = await picturePaths(game), camera = await quadCamera(game)
  const html = readFileSync(await web(game, { preview: true }))
  const client = await engine.launch()
  try {
    const page = await client.newPage({ viewport: { width: game.width, height: game.height } })
    const requests = [], pending = []
    let broken = true
    await page.route("http://library.test/**", route => {
      const path = new URL(route.request().url()).pathname.slice(1)
      if (!path) return route.fulfill({ contentType: "text/html", body: html })
      if (path === "pixel-preview.mjs") return route.fulfill({ contentType: "text/javascript", body: "export function connect(){}" })
      const i = paths.indexOf(path)
      if (i < 0) return route.abort()
      if (i === 0 && broken) {
        broken = false
        const bad = readFileSync(join(out(game), paths[i]))
        bad[bad.length - 1] ^= 1 // A bad checksum must not publish a partial page.
        return route.fulfill({ contentType: "application/octet-stream", body: bad })
      }
      requests.push(i)
      pending.push(route)
    })
    await page.addInitScript(() => {
      const proto = WebGL2RenderingContext.prototype
      const storage = proto.texStorage2D, upload = proto.texSubImage2D
      window.peaks = []
      const url = URL.createObjectURL
      URL.createObjectURL = function (blob) {
        if (blob.type === "text/javascript") blob = new Blob([
          "self.OffscreenCanvas = self.createImageBitmap = undefined;\n", blob,
        ], { type: blob.type })
        return url.call(this, blob)
      }
      window.latinStorage = []
      window.fontStorage = []
      window.fontBytes = 0
      proto.texStorage2D = function (target, levels, format, w, h) {
        if (format === this.RGBA8 && w === 512 && h === 512) latinStorage.push([levels, w, h])
        if (format === this.R8) fontStorage.push([levels, w, h])
        return storage.apply(this, arguments)
      }
      proto.texSubImage2D = function (target, level, x, y, w, h, format) {
        if (format === this.RED) fontBytes += w * h
        return upload.apply(this, arguments)
      }
      let frame, now = 0
      window.requestAnimationFrame = fn => { frame = fn; return 1 }
      window.advance = (ticks = 1) => {
        for (let i = 0; i < ticks; i++) frame(now += 1000 / 60)
        if (!failure.hidden) throw Error(failure.textContent)
        return rendTest.snapshot()
      }
    })
    await page.goto("http://library.test/?test")
    await page.waitForFunction(() => window.rendTest || !failure.hidden, undefined, { polling: 20 })
    await page.evaluate(() => advance())
    const next = async i => {
      const before = await page.evaluate(() => advance(10))
      assert.equal(before[1], i)
      for (let j = 0; j < 100 && requests.length <= i; j++) await page.waitForTimeout(20)
      assert.equal(requests.length, i + 1)
      assert.equal(requests[i], i)
      const blank = await page.evaluate(() => rendTest.pixels())
      await pending[i].fulfill({ contentType: "application/octet-stream", body: readFileSync(join(out(game), paths[i])) })
      await page.waitForFunction(n => advance()[1] === n, i + 1, { polling: 10 })
      return blank
    }
    const chat = page.getByRole("textbox", { name: "Chat" })
    for (const [i, [, , rare]] of samples.entries()) {
      await page.evaluate(() => advance(30))
      await page.keyboard.press("Digit" + (i + 1))
      const empty = await next(2 * i)
      await chat.fill("Hi " + rare + "🙂")
      await chat.press("Enter")
      const waiting = await next(2 * i + 1)
      const state = await page.evaluate(() => advance(2))
      const saving = page.waitForEvent("download")
      await page.keyboard.press("KeyV")
      const tape = world.codec.openTape(readFileSync(await (await saving).path()))
      replay(world, tape)
      assert.deepEqual(world.s, state)
      const frame = world.frame(256)
      complete(frame)
      assert.deepEqual(await page.evaluate(() => rendTest.packets()), frame)
      const expected = await camera(frame, game.width, game.height)
      const shown = await page.evaluate(() => rendTest.pixels())
      const delta = difference(expected, shown, game.width)
      assert(delta.same, JSON.stringify(delta))
      assert(!difference(expected, waiting, game.width).same)
      assert(!difference(expected, empty, game.width).same)
    }
    const { pages, bytes } = await page.evaluate(() => ({ pages: fontStorage, bytes: fontBytes }))
    assert.deepEqual(await page.evaluate(() => latinStorage), [[1, 512, 512]])
    assert.equal(broken, false)
    const peaks = await page.evaluate(() => window.peaks)
    assert.equal(peaks.length, 8)
    assert.ok(peaks.every(n => n < (2 << 20)), JSON.stringify(peaks))
    console.log(engine.name(), Math.max(...peaks), "bytes for input, mask, header and largest inflater chunk")
    assert.equal(pages.length, 8)
    assert.ok(pages.every(([levels, w, h]) => levels === 1 && w * h <= (1 << 20)))
    assert.deepEqual(pages.slice(2, 4), [[1, 992, 992], [1, 992, 992]])
    assert.equal(bytes, pages.reduce((n, [, w, h]) => n + w * h, 0))
    console.log(engine.name(), bytes, "bytes in eight single-channel uploads")
    console.log(engine.name(), "slow menus, rare typed letters, eight requests, CPU pixels and replay passed")
  } finally { await client.close() }
}

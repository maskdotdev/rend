// node tests/games/screen.mjs [--browser] [--portable] [--against 97c3529]
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { root } from "../../tools/pixels/build.mjs"
import { portable } from "./portable-replay.mjs"
import { block } from "../pixels/moth.mjs"
import { createMessages } from "../../platform/web/messages.mjs"

process.chdir(root)
process.env.BLOOD = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/screen-"))
const load = file => import(pathToFileURL(join(dir, file)))
const cli = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, encoding: "utf8", stdio: "pipe" }))
const words = (...data) => new Uint32Array(data)
const phone = words(1, 6, 390, 844, 40, 12, 20, 8), desk = words(1, 6, 1440, 900, 0, 0, 0, 0)

async function check() {
  const files = ["rend", "package.lock", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/bundle", "tools/lib", "tools/shade",
    "platform/course", "platform/quads", "tools/preview", "tools/art/pack.mjs", "tools/art/prepare.mjs", "platform/web", "platform/updates"]
  for (const file of files) {
    cpSync(file, join(dir, file), { recursive: true })
  }
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine", "platform/quads"] }\n')
  cpSync("tests/games/compass", join(dir, "examples/compass"), { recursive: true })
  const against = process.argv.indexOf("--against")
  if (against !== -1) await fixed(files, process.argv[against + 1])
  const config = join(dir, "examples/compass/export.json"), raw = JSON.parse(readFileSync(config))
  const { readGame } = await load("tools/export/project.mjs")
  const { machine } = await load("tools/pixels/machine.mjs")
  const { replay } = await load("tools/pixels/agent.mjs")
  const build = await load("tools/pixels/build.mjs")
  for (const change of [{ min: [10, 300] }, { max: [500, 900] }, { min: [300] }, { pixel: 0 }, { pixels: 2 }]) {
    writeFileSync(config, JSON.stringify({ ...raw, screen: { ...raw.screen, ...change } }))
    assert.throws(() => readGame("compass"), /screen/)
  }
  writeFileSync(config, JSON.stringify({ ...raw, messages: { words: 1, queue: 1 } }))
  const online = readGame("compass")
  writeFileSync(config, JSON.stringify(raw))
  const game = readGame("compass")
  assert.equal(game.history, 42)
  assert.equal(online.history, 46)
  const world = await machine(game, true), { Tape, openTape, worldHash } = world.codec
  world.reset(7)
  assert.deepEqual(world.s.slice(0, 2), words(640, 360))
  assert.throws(() => world.reset(7, 0, 1, words(1, 6, 390, 844, 0, 389, 0, 1)), /refused/)
  world.reset(7, 0, 1, phone)
  assert.deepEqual(world.frame(256).slice(36, 38), words(390, 844))
  assert.equal(world.agent(0), 1)
  const tape = new Tape(7, 0)
  const basic = new Tape(7, 0)
  basic.append(0, 0, 0)
  const plain = await machine(game)
  plain.reset(7)
  plain.tick(0)
  const standard = basic.encode(plain.s), defaultTape = openTape(standard)
  assert.equal(defaultTape.first, undefined)
  replay(plain, defaultTape)
  assert.deepEqual(plain.s.slice(0, 2), words(640, 360))
  assert.equal(plain.s[10], 1)
  assert.throws(() => tape.append(0, 0, 0, words(...phone, ...phone)), /engine message/)
  assert.throws(() => tape.append(0, 0, 0, words(1, 7, ...phone.slice(2), 0)), /too long/)
  assert.throws(() => tape.append(0, 0, 0, words(2, 0)), /engine message/)
  assert.throws(() => tape.append(0, 0, 0, phone.slice(0, 7)), /incomplete/)
  for (const input of [[1, 322, 432, phone], [0, 0, 0], [1, 1384, 450, desk], [0, 0, 0]]) {
    world.tick(...input)
    tape.append(...input)
  }
  assert.equal(world.s[7], 2)
  assert.equal(world.s[10], 2)
  assert.equal(world.agent(0), 4)
  assert.deepEqual(world.frame(256).slice(36, 38), desk.slice(2, 4))
  const bytes = tape.encode(world.s), hash = worldHash(world.s)
  assert.equal(replay(world, openTape(bytes)).hash, hash)
  // An otherwise valid change with a fresh checksum must still fail verification.
  const damaged = bytes.slice(), data = new Uint32Array(damaged.buffer)
  data[data.length - 2] = 10
  data[5] = 0
  data[5] = worldHash(data)
  assert.throws(() => replay(world, openTape(damaged)), /diverged/)
  const interactive = await machine(game, true, true)
  interactive.reset(7, 0, 1, phone)
  interactive.tick(0, 0, 0, desk)
  assert.deepEqual(interactive.s.slice(0, 6), phone.slice(2)) // still waiting
  interactive.tick(1, 0, 0, desk)
  assert(interactive.output[0] & 4, "The change of scene must release held keys")
  assert.deepEqual(interactive.frame(256).slice(36, 38), desk.slice(2, 4))
  const server = await machine(online)
  server.reset(7)
  assert.throws(() => server.reset(7, 0, 1, words(16, 0)), /refused/)
  server.reset(7)
  const before = server.s.slice()
  for (const bad of [words(0, 0), words(2, 0), words(15, 0), phone.slice(0, 7), words(1, 1, 0),
    words(1, 6, 299, 500, 0, 0, 0, 0), words(1, 6, 1921, 500, 0, 0, 0, 0), words(1, 6, 500, 500, 0, -1, 0, 1)]) {
    assert.throws(() => server.tick(0, 0, 0, words(16, 1, 123, ...bad)), /refused/)
    assert.deepEqual(server.s, before)
  }
  assert.throws(() => server.tick(0, 390, 0, phone), /refused/)
  assert.throws(() => server.tick(0, 0, 0, words(16, 0, 16, 0)), /refused/)
  server.tick(0, 0, 0, words(16, 1, 123, ...phone))
  assert.equal(server.s[8], 1)
  assert.deepEqual(server.s.slice(0, 6), phone.slice(2))
  assert.equal(server.s[11], 390)
  server.tick(0, 0, 0, words(...desk, 16, 1, 123))
  assert.equal(server.s[11], 1440)
  server.reset(7, 0, 1, desk)
  server.tick(0, 0, 0, words(...desk, 16, 1, 123))
  const mixed = new server.codec.Tape(7, 0)
  mixed.append(0, 0, 0, words(...desk, 16, 1, 123))
  const combined = server.codec.openTape(mixed.encode(server.s))
  assert.deepEqual(combined.first, desk)
  replay(server, combined)
  assert.equal(server.s[10], 1)
  assert.equal(server.s[11], 1440)
  // Put the size after another message. The stage reaches reset separately,
  // then the entire batch reaches the first step in its original order.
  const ordered = words(16, 1, 123, ...desk)
  server.reset(7, 0, 1, desk)
  server.tick(0, 0, 0, ordered)
  const mixedTape = new server.codec.Tape(7, 0)
  mixedTape.append(0, 0, 0, ordered)
  const exact = mixedTape.encode(server.s)
  writeFileSync(join(dir, "ordered"), exact)
  writeFileSync(config, JSON.stringify({ ...raw, messages: { words: 1, queue: 1 } }))
  const replayed = cli("replay", "compass", "ordered", "--at", "0")
  assert.deepEqual(replayed.at.input[3], { ...ordered })
  assert.deepEqual(cli("inspect", "compass", "ordered", "--at", "0", "--json").at.input.messages, [...ordered])
  cli("fork", "compass", "ordered", "--at", "0", "--recorded", "--keys", "none", "--save", "kept")
  assert.deepEqual(new Uint8Array(readFileSync(join(dir, "kept"))), exact)
  writeFileSync(config, JSON.stringify(raw))
  const adapter = createMessages(online.messages, ({ deliver }) => deliver(1, phone.slice(2)), () => {})
  assert.throws(() => adapter.start(), /kind from 16/)
  if (process.argv.includes("--browser")) {
    writeFileSync(join(dir, "examples/compass/adapter.mjs"), `export function connect({ deliver }) {
      deliver(16, new Uint32Array([42]))
      window.forbidden = () => deliver(1, new Uint32Array())
    }`)
    const bare = { ...online, reader: undefined, screen: { ...online.screen, pixel: 2 },
      messages: { ...online.messages, adapter: "examples/compass/adapter.mjs" } }
    await browser(world, build.web, game, bare, replay, standard)
    if (!process.argv.includes("--portable")) return
  }
  if (process.argv.includes("--portable")) await portable(dir, build, game, bytes)
  writeFileSync(join(dir, "run"), bytes)
  const sheet = cli("replay", "compass", "run", "--sheet", "sheet.png")
  assert.equal(sheet.hash, hash)
  assert.deepEqual(sheet.moments.map(moment => moment.metrics.width), [390, 390, 390, 1440, 1440])
  const start = cli("inspect", "compass", "run", "--at", "0", "--fields", "stage.width,stage.top", "--json")
  assert.equal(start.hash, hash)
  assert.deepEqual(start.at.world, { "stage.width": 390, "stage.top": 40 })
  cli("fork", "compass", "run", "--recorded", "--at", "2", "--point", "1384,450", "--keys", "Space", "--save", "branch")
  const child = openTape(readFileSync(join(dir, "branch")))
  assert.equal(replay(world, child).hash, hash)
  assert.deepEqual(child.first, phone)
  assert.deepEqual(child.at(2)[3], desk)
  for (const size of ["390x844", "1440x900"]) {
    const play = ["playtest", "compass", "--screen", size, "--ticks", "30"]
    const run = cli(...play, "--save", size)
    assert.equal(cli(...play, "--trials", "1").hash, run.hash)
    assert.deepEqual(openTape(readFileSync(join(dir, size))).first.slice(2, 4), words(...size.split("x").map(Number)))
    assert.equal(cli("replay", "compass", size).hash, run.hash)
    assert.equal(run.metrics.width, parseInt(size))
  }
  console.log("First screen, turn, refusals, campaign, replay, inspect, fork and sheet passed")
}

try { await check() } finally { rmSync(dir, { recursive: true, force: true }) }

async function browser(world, web, game, bare, replay, standard) {
  const require = createRequire(import.meta.url)
  const { chromium } = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  const chrome = await chromium.launch()
  const advance = (page, ticks = 2) => page.evaluate(n => {
    advance(n)
    if (!failure.hidden) throw Error(failure.textContent)
    return rendTest.snapshot()
  }, ticks)
  async function open(file, width, height) {
    const page = await chrome.newPage({ viewport: { width, height }, hasTouch: true, deviceScaleFactor: 2 })
    await page.addInitScript(() => {
      let next, now = 0
      window.requestAnimationFrame = fn => { next = fn; return 1 }
      window.advance = ticks => { for (let i = 0; i < ticks; i++) next(now += 1000 / 60) }
    })
    await page.goto(pathToFileURL(file).href + "?test&seed=7")
    await page.waitForFunction(() => window.rendTest || !failure.hidden, undefined, { polling: 25 })
    await advance(page, 1)
    return page
  }
  async function settled(page) {
    await page.waitForTimeout(240)
    await advance(page)
    // The new CSS size has to reach ResizeObserver before the next draw.
    await page.waitForTimeout(60)
    return advance(page)
  }
  async function checkLayout(page, width, height, right = 0, offset = 0) {
    const box = await page.locator("#control-1").boundingBox()
    assert(Math.abs(box.x + box.width / 2 - (width - right - 56)) < 1)
    assert(Math.abs(box.y + box.height / 2 - (height / 2 + offset)) < 1)
    assert.deepEqual(await page.evaluate(() => [game.width, game.height]), [2 * width, 2 * height])
    for (const id of ["#settings", "#pad-primary", "#pad-secondary"]) {
      if (id === "#settings" && !await page.evaluate(() => rendTest.waiting())) continue
      const { x, y, width: w, height: h } = await page.locator(id).boundingBox()
      assert(x >= 0 && y >= 0 && x + w <= width && y + h <= height, id)
    }
  }
  try {
    const page = await open(await web(game), 390, 844)
    const device = await page.context().newCDPSession(page)
    const safe = insets => device.send("Emulation.setSafeAreaInsetsOverride", { insets })
    await safe({ top: 40, right: 12, bottom: 20, left: 8 })
    assert.deepEqual((await settled(page)).slice(0, 6), phone.slice(2))
    await checkLayout(page, 390, 844, 12, 10)
    assert((await page.locator("#settings").boundingBox()).y >= 40)
    const pad = await page.locator("#pad-primary").boundingBox()
    assert(pad.y + pad.height <= 824)
    await page.touchscreen.tap(322, 432)
    assert.equal((await advance(page))[7], 1)
    await page.mouse.move(150, 300)
    await page.mouse.down()
    await advance(page)
    await safe({})
    await page.setViewportSize({ width: 844, height: 390 })
    assert.deepEqual((await settled(page)).slice(0, 6), phone.slice(2))
    await page.mouse.up()
    assert.deepEqual((await settled(page)).slice(0, 2), words(844, 390))
    await checkLayout(page, 844, 390)
    await page.evaluate(() => {
      window.toggles = 0
      app.requestFullscreen = async () => { toggles++ }
    })
    await page.mouse.click(630, 12)
    assert.equal(await page.evaluate(() => toggles), 0)
    await page.mouse.click(834, 12)
    assert.equal(await page.evaluate(() => toggles), 1)
    await advance(page)
    await page.touchscreen.tap(788, 195)
    assert.equal((await advance(page))[7], 2)
    await page.locator("#control-1").evaluate(node => node.click())
    assert.equal((await advance(page))[7], 3)
    await page.setViewportSize({ width: 768, height: 884 })
    await settled(page)
    await checkLayout(page, 768, 884)
    let pauses = 0 // a busy computer can hold the drag for as long as a player who stops
    for (let i = 1, last = performance.now(); i <= 16; i++) {
      await page.setViewportSize({ width: 768 + 42 * i, height: 884 + i })
      await advance(page, 1)
      const now = performance.now()
      if (now - last > 120) pauses++
      last = now
    }
    await settled(page)
    await checkLayout(page, 1440, 900)
    await page.touchscreen.tap(680, 450) // right of half the default stage, left of half this one
    assert.equal((await advance(page))[9], 1)
    await page.touchscreen.tap(1384, 450)
    const state = await advance(page)
    assert.equal(state[7], 4)
    const list = await page.evaluate(() => rendTest.packets())
    const download = page.waitForEvent("download")
    await page.keyboard.press("KeyV")
    const bytes = readFileSync(await (await download).path()), tape = world.codec.openTape(bytes)
    const changes = Array.from({ length: tape.length }, (_, i) => tape.at(i)[3]).filter(Boolean)
    assert.deepEqual(changes.slice(0, 3), [phone, words(1, 6, 844, 390, 0, 0, 0, 0), words(1, 6, 768, 884, 0, 0, 0, 0)])
    assert.deepEqual(changes.at(-1), desk)
    assert(changes.length <= 6 + pauses, "A drag through 16 sizes should settle in at most three messages")
    replay(world, tape)
    assert.deepEqual(world.s, state)
    assert.deepEqual(world.frame(256), list)
    const watch = await open(await web(game, { tape: bytes }), 480, 800)
    assert.deepEqual(await advance(watch, tape.length), state)
    assert.deepEqual(await watch.evaluate(() => rendTest.packets()), list)
    assert.deepEqual((await settled(watch)).slice(0, 2), words(1440, 900))
    assert.deepEqual(await watch.evaluate(() => Array.from(rendTest.pixels().slice(0, 4))), [0, 0, 0, 255])
    await watch.keyboard.press("Space")
    assert.deepEqual((await settled(watch)).slice(0, 2), words(480, 800))
    const original = await open(await web(game, { tape: standard }), 390, 844)
    assert.deepEqual((await advance(original)).slice(0, 2), words(640, 360))
    // A finger that never says it left holds the old screen for two seconds, not for good.
    const lost = await open(await web(bare), 844, 390)
    const wide = (await settled(lost)).slice(0, 2)
    await lost.evaluate(() => dispatchEvent(new PointerEvent("pointerdown", { pointerId: 77 })))
    await lost.setViewportSize({ width: 390, height: 844 })
    assert.deepEqual((await settled(lost)).slice(0, 2), wide)
    await lost.waitForTimeout(3000)
    const [w, h] = await settled(lost)
    assert(w < h && wide[0] > wide[1])
    const mixed = await open(await web(bare), 1440, 900)
    await mixed.keyboard.press("Space")
    const both = await advance(mixed)
    assert.deepEqual(both.slice(0, 2), words(720, 450))
    assert.equal(both[8], 1)
    await assert.rejects(mixed.evaluate(() => forbidden()), /kind from 16/)
    assert.match(await mixed.locator("#failure").textContent(), /kind from 16/)
    // A checkpoint before the first input has a size but no recording to carry it yet.
    const { preview } = await load("tools/pixels/preview.mjs")
    const live = await preview("compass", { target: "web", seed: 7, open: false, paused: true, control: true })
    try {
      const tab = await chrome.newPage({ viewport: { width: 390, height: 844 } })
      await tab.goto(live.url)
      const say = async (...args) => JSON.parse((await promisify(execFile)("./rend", ["live", "compass", ...args], { cwd: dir })).stdout).clients.web
      const start = await say("checkpoint"), first = await say("step", "1", "--keys", "Space", "--point", "334,422")
      await tab.setViewportSize({ width: 844, height: 390 })
      assert.equal((await say("branch")).hash, start.hash)
      assert.equal((await say("return")).hash, first.hash)
      const proof = await say("verify")
      assert.deepEqual([proof.verified, proof.width, proof.height], [true, 390, 844])
    } finally { await live.close() }
    console.log("Chromium taps, safe area, held pointer, rotation, resize, reader, replay, takeover and preview passed")
  } finally { await chrome.close() }
}

// Compare identical sources, project names and compilers. The reference needs no installed dependencies or checkout.
async function fixed(files, base) {
  const old = join(dir, "base")
  mkdirSync(old)
  const archive = execFileSync("git", ["archive", base, ...files], { maxBuffer: 16 << 20 })
  execFileSync("tar", ["-xf", "-", "-C", old], { input: archive })
  cpSync(join(dir, "workspace.blood"), join(old, "workspace.blood"))
  async function build(folder, messages) {
    const home = join(folder, "examples/moth")
    mkdirSync(join(home, "src"), { recursive: true })
    for (const file of ["src/moth.blood", "package.blood"]) writeFileSync(join(home, file), block(file))
    writeFileSync(join(home, "export.json"), JSON.stringify({ ...JSON.parse(block("export.json")), messages }))
    const use = file => import(pathToFileURL(join(folder, "tools", file)))
    const { readGame } = await use("export/project.mjs")
    const { machine } = await use("pixels/machine.mjs")
    const { wasm, web } = await use("pixels/build.mjs")
    const { playtest } = await use("pixels/agent.mjs")
    const game = readGame("moth"), world = await machine(game, true)
    const page = readFileSync(await web(game))
    assert.doesNotMatch(page.toString(), /visualViewport|deltaMode|deltaY|first screen size|id="safe"/)
    const recording = playtest(world, { seed: 17 }).bytes
    return { page: page.length, module: readFileSync(await wasm(game)).length, recording, world: world.s.slice(), list: world.draw() }
  }
  for (const settings of [undefined, { words: 1, queue: 1 }]) {
    const { page, module, ...before } = await build(old, settings)
    const { page: size, module: bytes, ...after } = await build(dir, settings)
    assert.deepEqual(after, before)
    console.log("Moth world, recording and list unchanged. Module bytes", module, "to", bytes, "page bytes", page, "to", size)
    assert(bytes <= module + 64)
    assert(size <= page + 200 && size < 32000)
  }
}

// node tests/games/messages.mjs [--portable] [--browser] [--base]
// The only project in this workspace has a server on its own page.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { sessionHeader } from "../../tools/export/portable.mjs"
import { createMessages } from "../../platform/web/messages.mjs"
import { tapeCodec, tapeHeader, tapeScript } from "../../tools/pixels/tape.mjs"
import { root } from "../../tools/pixels/build.mjs"
import { tools } from "../../tools/lib/tools.mjs"

process.chdir(root)
process.env.BLOOD = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/messages-"))
const load = file => import(pathToFileURL(join(dir, file)))
const cli = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, encoding: "utf8", stdio: "pipe" }))
const batch = (...words) => new Uint32Array(words)
const first = batch(16, 1, 2, 17, 1, 3), second = batch(18, 0)
const rows = [first, null, second, null, batch(0xffffffff, 3, 5, 6, 7)]

async function check() {
  for (const file of ["rend", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/lib", "tools/shade",
    "platform/course", "tools/preview", "tools/art/pack.mjs", "tools/art/prepare.mjs", "platform/web", "platform/updates"]) {
    cpSync(file, join(dir, file), { recursive: true })
  }
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine"] }\n')
  cpSync("tests/games/relay", join(dir, "examples/relay"), { recursive: true })
  const config = join(dir, "examples/relay/export.json"), raw = JSON.parse(readFileSync(config))
  const { readGame } = await load("tools/export/project.mjs")
  const { machine } = await load("tools/pixels/machine.mjs")
  const { library, native, sized, wasm, web } = await load("tools/pixels/build.mjs")
  const { replay } = await load("tools/pixels/agent.mjs")
  const game = readGame("relay")
  for (const change of [{ words: 0 }, { words: 1025 }, { queue: 65 }, { queue: 1.1 }, { immediate: 1 }, { adapter: "../server.mjs" }]) {
    writeFileSync(config, JSON.stringify({ ...raw, messages: { ...raw.messages, ...change } }))
    assert.throws(() => readGame("relay"), /messages/)
  }
  writeFileSync(config, JSON.stringify(raw))
  await assert.rejects(native(game), /native Mac player cannot/)
  assert.throws(() => cli("devices", "relay", "--on", "native"), error => /cannot carry messages/.test(error.stdout))
  const world = await machine(game), { Tape, openTape, worldHash } = world.codec
  // A project can add messages and still open its old recordings.
  const old = tapeCodec({ ...world.project, messages: undefined })
  world.reset(7)
  world.tick(0)
  const empty = new Tape(7, 0), earlier = new old.Tape(7, 0)
  empty.append(0, 0, 0)
  earlier.append(0, 0, 0)
  assert.deepEqual(empty.encode(world.s), earlier.encode(world.s))
  replay(world, openTape(earlier.encode(world.s)))
  const record = batches => {
    const tape = new Tape(7, 0)
    for (const data of batches) tape.append(0, 0, 0, data ?? undefined)
    return tape.encode(world.s)
  }
  world.reset(7)
  for (const data of rows) {
    world.tick(0, 0, 0, data ?? undefined)
    assert.deepEqual(world.request(), world.s)
  }
  const hash = worldHash(world.s), bytes = record(rows), tape = openTape(bytes)
  assert.equal(replay(world, tape).hash, hash)
  assert.deepEqual(tape.at(0)[3], first)
  assert.throws(() => old.openTape(bytes))
  // Good checksums and the original final world, but a swap, a loss or a delay.
  for (const start of [[batch(17, 1, 3, 16, 1, 2), null], [batch(16, 1, 2), null], [null, first]]) {
    assert.throws(() => replay(world, openTape(record([...start, ...rows.slice(2)]))), /diverged/)
  }
  const before = worldHash(world.s)
  for (const bad of [batch(15, 0), batch(16, 4, 1, 2, 3, 4), batch(16, 2, 1), batch(16, 0, 16, 0, 16, 0, 16, 0, 16, 0)]) {
    assert.throws(() => world.tick(0, 0, 0, bad), /refused/)
    assert.throws(() => record([bad]), /message/)
  }
  // A refused batch never enters the world or the next input.
  assert.equal(worldHash(world.s), before)
  world.tick(0)
  assert.equal(world.s[0], rows.length + 1)
  const invalid = [bytes.slice(0, -1), bytes.slice(0, -4)]
  for (const [at, value] of [[8, 2], [9, 0xffffffff], [10, 15], [11, 4], [16, 0], [20, 5], [-1, 0xffffffff]]) {
    const copy = bytes.slice(), data = new Uint32Array(copy.buffer)
    data[at < 0 ? data.length + at : at] = value
    data[5] = 0
    data[5] = worldHash(data)
    invalid.push(copy)
  }
  for (const bytes of invalid) assert.throws(() => openTape(bytes), /message|checksum/i)
  writeFileSync(join(dir, "run"), bytes)
  assert.equal(cli("replay", "relay", "run").hash, hash)
  assert.equal(cli("inspect", "relay", "run", "--at", "1", "--json").hash, hash)
  cli("fork", "relay", "run", "--recorded", "--at", "2", "--keys", "Space", "--save", "branch")
  const child = openTape(readFileSync(join(dir, "branch")))
  assert.notEqual(replay(world, child).hash, hash)
  for (let i = 0; i < rows.length; i++) assert.deepEqual(child.at(i)[3], tape.at(i)[3])
  console.log("Wasm, replay, inspect, fork and damaged messages passed, hash", hash)
  if (process.argv.includes("--portable")) {
    const project = await sized(game), lib = await library(project), module = await wasm(project, false, true)
    writeFileSync(join(dir, "pixel_tape_format.h"), tapeHeader(project))
    writeFileSync(join(dir, "cartridge.h"), sessionHeader(project))
    mkdirSync(join(dir, "game"))
    cpSync(module, join(dir, "game/game.wasm"))
    const sdl = execFileSync("pkg-config", ["--libs", "--cflags", "sdl3"], { encoding: "utf8" }).trim().split(/\s+/)
    const [source, runtime] = execFileSync("sh", ["-c", '. ./tools/lib/portable.sh; s=$(rend_wamr_source); echo "$s"; rend_wamr_library "$s"'],
      { encoding: "utf8" }).trim().split("\n")
    for (const mode of ["native", "interpreter"]) {
      const exe = join(dir, mode)
      const link = mode === "native" ? ["-I", lib, join(lib, "game.a")] : ["-I", join(source, "core/iwasm/include"), runtime]
      execFileSync(tools("native")[0], ["-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror", "-DREND_PLAYER", "-DREND_SESSION",
        "-Iplatform/desktop", "-I", dir, "tests/games/messages.c",
        `platform/portable/${mode}.c`, ...link, ...sdl, "-lm", "-lpthread", "-ldl", "-o", exe])
      const env = { ...process.env, SDL_VIDEO_DRIVER: "dummy" }
      assert.deepEqual(execFileSync(exe, [], { env, input: bytes }), Buffer.from(bytes))
      for (const input of invalid) assert.equal(spawnSync(exe, [], { env, input }).status, 2)
      console.log(mode, "read and wrote the same bytes, hash", hash)
    }
  }
  if (process.argv.includes("--browser")) await browser(game, bytes, world, web)
}

async function browser(game, bytes, world, web) {
  const require = createRequire(import.meta.url)
  const { chromium } = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  const chrome = await chromium.launch({ args: ["--enable-precise-memory-info"] })
  async function open(address) {
    const page = await chrome.newPage()
    await page.addInitScript(() => {
      let next, now = 0
      window.requestAnimationFrame = fn => { next = fn; return 1 }
      window.advance = ticks => { for (let i = 0; i < ticks; i++) next(now += 1000 / 60) }
      window.allocations = 0
      for (const method of ["slice", "subarray"]) {
        const original = Uint32Array.prototype[method]
        Uint32Array.prototype[method] = function (...args) {
          allocations++
          return original.apply(this, args)
        }
      }
      window.Uint32Array = new Proxy(Uint32Array, {
        construct(target, args) { allocations++; return Reflect.construct(target, args) },
      })
    })
    await page.goto(address)
    await page.waitForFunction(() => window.rendTest || !failure.hidden, undefined, { polling: 25 })
    assert.equal(await page.locator("#failure").textContent(), "")
    await page.evaluate(() => advance(1))
    return page
  }
  const saved = async page => {
    const download = page.waitForEvent("download")
    await page.keyboard.press("KeyV")
    return world.codec.openTape(readFileSync(await (await download).path()))
  }
  const link = file => pathToFileURL(file).href + "?test&seed=7"
  const sent = page => page.evaluate(() => window.server?.sent ?? 0)
  try {
    await steady(chrome, world.project)
    const file = await web(game), page = await open(link(file))
    await page.evaluate(() => { server.deliver(17, new Uint32Array([5])); advance(10) })
    assert.equal(await sent(page), 0)
    await page.keyboard.press("Space")
    await page.evaluate(() => advance(3))
    await page.keyboard.press("Escape")
    await page.evaluate(() => { server.deliver(18, new Uint32Array()); advance(15) })
    assert.equal(await sent(page), 3)
    await page.keyboard.press("Space")
    await page.evaluate(() => advance(2))
    const tape = await saved(page)
    assert.equal(tape.length, 5)
    assert.deepEqual(tape.at(0)[3], batch(16, 1, 0, 17, 1, 5))
    assert.deepEqual(tape.at(3)[3], batch(16, 1, 3, 18, 0))
    replaySaved(tape)
    const stats = await page.evaluate(() => {
      const redraw = new Event("contextrestored")
      const before = allocations, start = performance.now()
      for (let i = 0; i < 5000; i++) {
        game.dispatchEvent(redraw)
        advance(1)
      }
      return [allocations - before, server.reused, server.sent, server.last, rendTest.stats().recorded, performance.now() - start]
    })
    assert.deepEqual(stats.slice(0, 5), [0, true, 5005, 5005, 5005])
    console.log("5000 frames with a reply, ms", stats[5])
    await page.close()

    const recording = link(await web(game, { tape: bytes }))
    for (const ticks of [2, rows.length + 4]) {
      const watch = await open(recording)
      await watch.evaluate(n => advance(n), ticks)
      assert.equal(await watch.evaluate(() => window.server), undefined)
      const prefix = Math.min(ticks, rows.length)
      assert.equal(await watch.evaluate(() => rendTest.stats().recorded), prefix)
      await watch.keyboard.press("Space")
      await watch.evaluate(() => advance(2))
      assert.equal(await sent(watch), 2)
      const child = await saved(watch)
      assert.equal(child.length, prefix + 2)
      for (let i = 0; i < prefix; i++) assert.deepEqual(child.at(i)[3], rows[i] ?? undefined)
      replaySaved(child)
      await watch.close()
    }

    const overflow = await open(link(file))
    await assert.rejects(overflow.evaluate(() => {
      for (let i = 0; i < 4; i++) server.deliver(17, new Uint32Array())
    }), /queue is full/)
    assert.match(await overflow.locator("#failure").textContent(), /queue is full/)
    await overflow.close()
    const immediate = await open(link(await web({ ...game, messages: { ...game.messages, immediate: true } })))
    await immediate.evaluate(() => advance(3))
    assert.equal(await sent(immediate), 3)
    await immediate.close()

    const { preview } = await load("tools/pixels/preview.mjs")
    const receipt = Promise.withResolvers()
    const session = await preview("relay", { target: "web", seed: 7, open: false, report(target, revision, error) {
      if (error) receipt.reject(Error(error))
      else if (target === "web") receipt.resolve()
    } })
    try {
      const live = await open(session.url + "&test")
      await live.keyboard.press("Space")
      await live.evaluate(() => advance(2))
      const rules = join(dir, "examples/relay/src/relay.blood")
      writeFileSync(rules, readFileSync(rules, "utf8").replace("* 7 +", "* 8 +"))
      const timer = setTimeout(() => receipt.reject(Error("No reload receipt")), 60000)
      try { await receipt.promise } finally { clearTimeout(timer) }
      assert.equal(await sent(live), 2)
      const value = await live.evaluate(() => rendTest.snapshot()[1])
      await live.evaluate(() => advance(2)) // one redraw, then the first tick of the new rules
      assert.equal(await sent(live), 3)
      const reply = ((value % 100000000 * 31 + 16) % 100000000 * 31 + 2) % 100000000
      assert.equal(await live.evaluate(() => server.first[1]), reply * 8)
      await live.close()
    } finally { await session.close() }
    console.log("Waiting, pause, replay, takeover, overflow, immediate start and reload passed")
  } finally { await chrome.close() }

  function replaySaved(tape) {
    world.reset(tape.seed)
    for (let i = 0; i < tape.length; i++) world.tick(...tape.at(i))
    assert.equal(world.codec.worldHash(world.s), tape.finalHash)
  }
}

// Measure just the new page code. A frame also does unrelated work in the browser and the presenter.
// Alternate keys so that every tick needs a new run as well as a request, a reply and a recording.
async function steady(chrome, game) {
  const page = await chrome.newPage()
  await page.addScriptTag({ content: tapeScript(game) + String(createMessages) +
    readFileSync(join(dir, game.messages.adapter), "utf8").replace("export ", "") + `
    const queue = createMessages(${JSON.stringify(game.messages)}, connect, error => { throw error })
    const historyWords = new Uint32Array(${game.history}), tape = new Tape(7, 0)
    queue.bind(historyWords.buffer, 0)
    queue.start()
    function measure() {
      const before = performance.memory.usedJSHeapSize
      for (let i = 0; i < 20000; i++) {
        queue.before(true)
        historyWords[32] = 0
        historyWords[33] = 2
        historyWords[34]++
        queue.record(tape, i % 2, 0, 0, true)
      }
      return performance.memory.usedJSHeapSize - before
    }` })
  // Allow the JIT to warm up. Exclude samples with a collection or another compilation.
  const samples = await page.evaluate(() => Array.from({ length: 10 }, () => measure()))
  assert(samples.some(bytes => bytes !== 0), "Chromium did not measure the heap")
  assert(samples.filter(bytes => bytes >= 0 && bytes < 1024).length >= 2, `Heap growth per 20,000 ticks in bytes: ${samples}`)
  console.log("Heap change in bytes per 20,000 message ticks", samples.join(", "))
  await page.close()
}

// Build the same named Moth twice with this machine's tools. A fixed digest would test the linker and Bun too.
async function unchanged() {
  // Bun counts characters in absolute import paths when choosing short names.
  const base = join(dir, "ab"), branch = join(dir, "ba")
  mkdirSync(base)
  const files = ["rend", "workspace.blood", "engine", "tools/build-wasm", "tools/pixels", "tools/lib", "tools/art",
    "tools/export", "tools/shade", "platform/web", "platform/updates"]
  const input = execFileSync("git", ["archive", "619e056", ...files], { maxBuffer: 32 << 20 })
  execFileSync("tar", ["-xf", "-"], { cwd: base, input })
  const { block } = await import("../pixels/moth.mjs")
  async function build(folder) {
    const load = file => import(pathToFileURL(join(folder, file)))
    const home = join(folder, "examples/moth")
    mkdirSync(join(home, "src"), { recursive: true })
    for (const file of ["export.json", "package.blood", "src/moth.blood"]) writeFileSync(join(home, file), block(file))
    const { readGame } = await load("tools/export/project.mjs")
    const { web, wasm } = await load("tools/pixels/build.mjs")
    const { machine } = await load("tools/pixels/machine.mjs")
    const { playtest } = await load("tools/pixels/agent.mjs")
    const game = readGame("moth")
    return [readFileSync(await web(game)), readFileSync(await wasm(game)), playtest(await machine(game), { seed: 3 }).bytes]
  }
  for (const file of files) cpSync(join(dir, file), join(branch, file), { recursive: true })
  const before = await build(base), after = await build(branch)
  for (const [index, item] of ["page", "module", "recording"].entries()) {
    assert(Buffer.from(before[index]).equals(after[index]), `Moth's ${item} changed since 619e056`)
  }
  console.log("Moth page, module and recording match 619e056, bytes", after.map(data => data.length))
}

try {
  await check()
  if (process.argv.includes("--base")) await unchanged()
} finally { rmSync(dir, { recursive: true, force: true }) }

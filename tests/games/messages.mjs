// node tests/games/messages.mjs [--portable] [--browser]
// The only project in this workspace has a server on its own page.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { sessionHeader } from "../../tools/export/resolver.mjs"
import { createMessages } from "../../platform/web/messages.mjs"
import { tapeCodec } from "../../tools/pixels/tape.mjs"
import { root, tapeScript } from "../../tools/pixels/build.mjs"
import { tools } from "../../tools/lib/tools.mjs"
import { dev } from "./dev.mjs"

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
  for (const file of ["rend", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/bundle", "tools/lib", "tools/shade",
    "platform/course", "tools/preview", "tools/art/prepare.mjs", "platform/web", "platform/updates"]) {
    cpSync(file, join(dir, file), { recursive: true })
  }
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine"] }\n')
  cpSync("tests/games/relay", join(dir, "examples/relay"), { recursive: true })
  const config = join(dir, "examples/relay/export.json"), raw = JSON.parse(readFileSync(config))
  // Exercise both recording limits on real hosts without an hour of pictures.
  for (const [file, ticks, words] of [
    ["tools/pixels/tape.mjs", "const ticks = 60 * 60 * 60", "const messageLimit = 2 << 20"],
    ["tools/export/projects/src/html_tape.blood", "const HTML_TICKS: u64 = 216000", "const HTML_MESSAGES: u64 = 2 << 20"],
  ]) {
    const path = join(dir, file), text = readFileSync(path, "utf8")
    assert(text.includes(ticks) && text.includes(words), `${file} keeps its limits elsewhere`)
    writeFileSync(path, text.replace(ticks, ticks.replace(/= .*/, "= 8192")).replace(words, words.replace(/= .*/, "= 30000")))
  }
  const { tapeHeader } = await load("tools/pixels/tape.mjs")
  const { readGame } = await load("tools/export/project.mjs")
  const { machine } = await load("tools/pixels/machine.mjs")
  const { library, native, sized, wasm, web } = await load("tools/pixels/build.mjs")
  const { replay } = await load("tools/pixels/agent.mjs")
  const game = readGame("relay")
  for (const change of [{ words: 0 }, { words: 1025 }, { queue: 65 }, { queue: 1.1 }, { continuous: 1 }, { adapter: "../server.mjs" }]) {
    writeFileSync(config, JSON.stringify({ ...raw, messages: { ...raw.messages, ...change } }))
    assert.throws(() => readGame("relay"), /messages/)
  }
  writeFileSync(config, JSON.stringify(raw))
  await assert.rejects(native(game), /native Mac player cannot/)
  // Devices play messages from a recording. Without one nothing plays, and the command must not pass.
  assert.throws(() => cli("devices", "relay", "--on", "native"), { status: 1, stdout:
    "relay       not played, This game hears messages, and only a recording has some. Add --recording FILE.\n" +
    "0 of 0 agree with the reference after 10000 ticks. 1 not played.\n" })
  const { createMessages } = await load("platform/web/messages.mjs")
  const queue = createMessages({ words: 1, queue: 3 }, ({ deliver, room }) => {
    for (const left of [3, 2, 1]) { assert.equal(room(), left); deliver(16, new Uint32Array(1)) }
    assert.equal(room(), 0)
    queue.consumed()
    assert.equal(room(), 3, "a tick takes them all")
  }, error => { throw error })
  queue.start()
  // What an adapter hands over right before a tick belongs to that tick. A replay does not ask it.
  let turns = 0
  const prompt = createMessages({ words: 1, queue: 3 }, ({ deliver, onTick, room }) => {
    onTick(() => { assert.equal(room(), 3); turns++; deliver(16, new Uint32Array([turns])) })
    assert.throws(() => onTick(() => {}), /one function to onTick/)
  }, error => { throw error })
  prompt.bind(new ArrayBuffer(4096), 0, 64)
  prompt.start()
  for (const tick of [1, 2]) {
    prompt.before(true)
    assert.equal(prompt.length, 3)
    prompt.consumed()
    prompt.before(false, batch(17, 0))
    assert.deepEqual([turns, prompt.length], [tick, 2])
  }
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
  // A long recording is kept in blocks. Every word has to come back from the ends of them too.
  const long = tapeCodec({ ...world.project, messages: { words: 1000, queue: 64 } }), kept = new long.Tape(7, 0)
  const wide = tick => new Uint32Array(1002).fill(tick).with(0, 16).with(1, 1000)
  for (let tick = 0; tick < 200; tick++) kept.append(0, 0, 0, wide(tick))
  const back = long.openTape(kept.encode(world.s))
  for (let tick = 0; tick < 200; tick++) assert.deepEqual(back.at(tick)[3], wide(tick))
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
  const continuous = { ...game, bindings: { ...game.bindings, Escape: 1 }, messages: { ...game.messages, continuous: true } }
  if (process.argv.includes("--portable")) for (const settings of [game, continuous]) {
    const project = await sized(settings), lib = await library(project), module = await wasm(project, false, true)
    writeFileSync(join(dir, "pixel_tape_format.h"), tapeHeader(project))
    writeFileSync(join(dir, "cartridge.h"), await sessionHeader(project))
    mkdirSync(join(dir, "game"), { recursive: true })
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
      console.log(mode, settings.messages.continuous ? "continuous" : "waiting", "read and wrote the same bytes, hash", hash)
    }
  }
  if (process.argv.includes("--browser")) await browser(game, continuous, bytes, world, web)
}

async function browser(game, online, bytes, world, web) {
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
    assert.deepEqual(await page.evaluate(() => [server.rests, server.ticks]), [[true, false, true, false], 3], "asked before each tick of play, except the one that ends a rest")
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
    assert(await page.evaluate(() => allocations > 0), "The counter missed the arrays of the start")
    assert(stats[0] <= 1, `Expected at most one new block of the recording, got ${stats[0]} allocations`)
    assert.deepEqual(stats.slice(1, 5), [true, 5005, 5005, 5005])
    assert.equal(await page.evaluate(() => {
      const before = allocations
      advance(500)
      return allocations - before
    }), 0)
    // Each reply adds five words. The two extra deliveries above cost another five.
    assert.deepEqual(await page.evaluate(() => {
      advance(600)
      return [server.sent, server.last, rendTest.stats().recorded, failure.hidden]
    }), [6105, 6105, 5999, true])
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
    await overflow.keyboard.press("Space")
    await overflow.evaluate(() => advance(1))
    await assert.rejects(overflow.evaluate(() => {
      for (let i = 0; i < 4; i++) server.deliver(17, new Uint32Array())
    }), /queue is full/)
    assert.match(await overflow.locator("#failure").textContent(), /queue is full/)
    assert.deepEqual(await overflow.evaluate(() => server.rests), [true, false, true])
    await overflow.close()
    const continuous = await open(link(await web(online)))
    await continuous.keyboard.down("Escape")
    await continuous.evaluate(() => {
      advance(1)
      window.dispatchEvent(new Event("blur"))
      advance(3)
    })
    await continuous.keyboard.up("Escape")
    assert.equal(await sent(continuous), 3)
    const keys = await saved(continuous)
    assert.deepEqual([keys.at(0)[0], keys.at(1)[0], keys.at(2)[0]], [1, 0, 0])
    assert.deepEqual(await continuous.evaluate(() => {
      function hide(value) {
        Object.defineProperty(document, "hidden", { configurable: true, value })
        document.dispatchEvent(new Event("visibilitychange"))
      }
      hide(true)
      server.deliver(17, new Uint32Array())
      advance(5)
      game.dispatchEvent(new Event("contextlost"))
      hide(false)
      advance(5)
      game.dispatchEvent(new Event("contextrestored"))
      advance(2)
      return [server.rests, server.sent]
    }), [[false, true, false], 4])
    assert.deepEqual((await saved(continuous)).at(3)[3], batch(16, 1, 3, 17, 0))
    assert.deepEqual(await continuous.evaluate(() => {
      server.answer = false
      advance(8200)
      server.answer = true
      advance(10)
      return [server.sent, server.last, rendTest.stats().recorded, failure.hidden]
    }), [8214, 8214, 8192, true])
    await continuous.close()

    // A shared page keeps the last replayable tick, even if the player leaves much later.
    const shared = join(dir, "shared.html")
    writeFileSync(shared, readFileSync(await web(online, { playtest: true }), "utf8") +
      '<script type="application/json" id="playtest">{"game":"relay"}</script>')
    const play = await open(link(shared))
    await play.keyboard.press("Space")
    const [rests, total, kept] = await play.evaluate(() => {
      let tape
      window.fetch = async (_, { body }) => { tape = JSON.parse(body).tape; return { ok: true } }
      advance(2)
      document.querySelector("#mark").click()
      advance(5)
      document.querySelector("#over button.back").click()
      advance(6100)
      window.dispatchEvent(new Event("pagehide"))
      return [server.rests, server.sent, tape]
    })
    assert.deepEqual(rests, [false, true, false])
    assert.equal(total, 6101)
    const full = world.codec.openTape(Buffer.from(kept, "base64"))
    assert.equal(full.length, 6000)
    replaySaved(full)
    await play.close()

    const receipt = Promise.withResolvers()
    const session = await dev("relay", { in: dir, report(target, revision, error) {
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
      assert.deepEqual(await live.evaluate(() => {
        advance(10)
        return [server.sent, server.last, rendTest.stats().recorded, failure.hidden]
      }), [13, 13, 2, true])
      await live.close()
    } finally { await session.close() }
    console.log("Waiting, pause, replay, takeover, overflow, continuous start, recording limits and reload passed")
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
  await page.addScriptTag({ content: await tapeScript(game) + String(createMessages) +
    readFileSync(join(dir, game.messages.adapter), "utf8").replace("export ", "") + `
    const queue = createMessages(${JSON.stringify(game.messages)}, connect, error => { throw error })
    const historyWords = new Uint32Array(${game.history}), tape = new Tape(7, 0)
    queue.bind(historyWords.buffer, 0, historyWords.length - 32)
    queue.start()
    function measure() {
      const before = performance.memory.usedJSHeapSize
      for (let i = 0; i < 5000; i++) {
        queue.before(true)
        historyWords[32] = 0
        historyWords[33] = 2
        historyWords[34]++
        queue.append(tape, i % 2, 0, 0)
        queue.consumed()
        queue.dispatch()
      }
      return performance.memory.usedJSHeapSize - before
    }` })
  // Allow the JIT to warm up. Exclude samples with a collection, another compilation or a new block of the recording.
  const samples = await page.evaluate(() => Array.from({ length: 40 }, () => measure()))
  assert(samples.some(bytes => bytes !== 0), "Chromium did not measure the heap")
  assert(samples.filter(bytes => bytes >= 0 && bytes < 1024).length >= 10, `Heap growth per 5,000 ticks in bytes: ${samples}`)
  console.log("Heap change in bytes per 5,000 message ticks", samples.join(", "))
  await page.close()
}

try { await check() } finally { rmSync(dir, { recursive: true, force: true }) }

// Edits games while ./rend dev plays them in the real players. Rules and art must reach the
// running session, and a refused edit must leave its world and picture alone. Works in a copy of the source.
// Usage: node tests/pixels/preview.mjs [web|native|both] [quiver] [riftfall] [sunskip]. Keep the Mac window visible.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { createRequire } from "node:module"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { adopt } from "../../platform/web/pixel-preview.mjs"

const SEED = 41, BUILD = 600000 // ms, for a compiler on a busy machine
const games = {
  sunskip: {
    size: [32, 960 * 540],
    clocks: [1], moving: [1, 7, 12],
    stop: ["session.blood", ["    let op: u32 =", "    if s[1] >= 90 { return 1 }\n    let op: u32 ="]],
    art: ["../../engine/shaders/sprites.frag", ["oColor = vColor;", "oColor = vColor * vec4(1.0, 0.4, 0.7, 1.0);"]],
    rule: ["src/sunskip.blood", ["JUMP - g.jump) / 7", "JUMP - g.jump) / 9"]],
    refused: {
      "a bad shader": [/shader|compile|stage.frag/i, "../../engine/shaders/sprites.frag",
        ["uniform sampler2D uAtlas;", "#error invalid shader"]],
      "an empty draw that reports success": [/rend_draw refused/, "session.blood", ["rend.checkpoint.draw<Run>(s, mut packets)", "1 // forgot the packets"]],
      "a broken draw": [/rend_draw refused/, "session.blood", ["rend.checkpoint.draw<Run>(s, mut packets)", "0 // refused draw"]],
    },
  },
  quiver: {
    size: [18, 320 * 180],
    clocks: [1, 11], // all that moves while nobody plays
    // Stops those clocks, so any later change to the world is a fault.
    stop: ["src/quiver.blood", ["s[AGE] += 1\n", "if s[AGE] < 90 { s[AGE] += 1 }\n"],
      ["s[CLOCK] += 1\n", "if s[CLOCK] < 90 { s[CLOCK] += 1 }\n"]],
    art: ["src/view.blood", ["EARTH: u32 = 0x1a1433", "EARTH: u32 = 0x2f7a4a"]],
    // The copy leaves the game out of its workspace and draws at a rate two packages away.
    packages: { pace: ["tempo.rate()", "tempo"], tempo: ["1"] },
    wire: [["package.blood", [`Dep { name: "rend" }`, `Dep { name: "rend" }, Dep { name: "pace" }`]],
      ["src/quiver.blood", ["s[DRAW] += 1\n", "s[DRAW] += pace.rate()\n"]]],
    rule: ["../tempo/src/tempo.blood", ["return 1\n", "return 3\n"]],
    held: { key: "Space", clock: 11, word: 3, rates: [1, 3] }, // the string draws three times as fast
    refused: {
      "a rule that traps": [/rend_advance|unreachable|zero/, "src/quiver.blood",
        ["let down = keys == SPACE\n", "let down = keys == SPACE\n    s[DRAW] = s[DRAW] / (s[HITS] - s[HITS])\n"]],
      "a new state size": [/export.json changed words/, "export.json", [`"words": 18`, `"words": 19`]],
    },
  },
  riftfall: {
    size: [16384, 960 * 540],
    clocks: [4],
    stop: ["src/run.blood", ["AGE_CAP: u32 = 1000000", "AGE_CAP: u32 = 90"]],
    // The Mac waits on the title and the browser pauses in the first room, so replace both paintings.
    art: ["export.json", [`"assets/chambers/0.webp", "assets/chambers/1.webp"`, `"assets/chambers/6.webp", "assets/chambers/3.webp"`]],
    rule: ["src/blade.blood", ["RUN_PACE: i32 = 4", "RUN_PACE: i32 = 8"]],
    start: "Enter", pause: "Escape",
    held: { key: "KeyA", clock: 3, word: 16, rates: [4, 8] }, // the hero runs twice as fast
    refused: {
      // A preview draws the current state before trying a tick. Break each entry point separately.
      "a rule that refuses the session": [/rend_advance refused/, "src/run.blood",
        ["keys > KEYS_MAX || px >= SCREEN_W", "keys <= KEYS_MAX || px >= SCREEN_W"]],
      "a painter that refuses the current state": [/rend_draw refused/, "src/run.blood",
        ["s.len() == WORDS && s[MODE] <= MAP", "s.len() != WORDS && s[MODE] <= MAP"]],
      "a moved save": [/state layout or the save format/, "src/run.blood",
        ["s[BANK] | (s[KIT] << 20)", "1 | s[BANK] | (s[KIT] << 20)"]],
    },
  },
}

const root = fileURLToPath(new URL("../../", import.meta.url))
const args = process.argv.slice(2)
const target = ["web", "native", "both"].includes(args[0]) ? args.shift()
  : process.platform === "darwin" && process.arch === "arm64" ? "both" : "web"
const targets = target === "both" ? ["web", "native"] : [target]
for (const name of args) assert.ok(Object.hasOwn(games, name), `Choose from ${Object.keys(games).join(" and ")}`)

const env = { ...process.env, BLOOD: execFileSync(join(root, "rend"), ["blood-path"], { encoding: "utf8" }).trim() }
const linker = join(root, ".rend/llvm/bin/wasm-ld")
if (!env.BLOOD_WASM_LD && existsSync(linker)) env.BLOOD_WASM_LD = linker

const started = performance.now()
const pass = what => console.log(`ok  ${what} (${((performance.now() - started) / 1000).toFixed(1)} s)`)
const apart = (world, clocks) => world.filter((_, word) => !clocks.includes(word))

async function play(name, browser) {
  const game = games[name], { clocks, moving = clocks, held, size: [WORDS, PIXELS] } = game
  mkdirSync(join(root, ".rend/pixels"), { recursive: true })
  const copy = mkdtempSync(join(root, ".rend/pixels/test-")), home = join(copy, "examples", name)
  const events = []
  let child, page, exchange

  async function until(what, check, limit = 30000) {
    const end = Date.now() + limit
    for (;;) {
      const value = await check()
      if (value) return value
      const gone = child.exitCode ?? child.signalCode
      if (gone !== null || Date.now() > end) {
        const why = gone !== null ? `The preview ended with ${gone}` : "Timed out"
        throw Error(`${why} waiting for ${what}. ${JSON.stringify(events)}`)
      }
      await sleep(30)
    }
  }

  // The world and every 97th pixel, as each player has them now.
  const see = {
    web: () => page.evaluate(() => {
      const { width, height } = document.getElementById("game")
      const data = window.rendTest.pixels?.() ?? document.getElementById("game").getContext("2d").getImageData(0, 0, width, height).data
      return { world: Array.from(window.rendTest.snapshot()),
        picture: Array.from(new Uint32Array(data.buffer).filter((_, i) => i % 97 === 0)) }
    }),
    async native() {
      const file = join(exchange, "state")
      writeFileSync(join(exchange, "ask"), "")
      await until("the Mac player. Is its window visible?", () => existsSync(file))
      const bytes = readFileSync(file)
      rmSync(file)
      assert.equal(bytes.length, 4 * (WORDS + PIXELS))
      const words = new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
      return { world: Array.from(words.subarray(0, WORDS)),
        picture: Array.from(words.subarray(WORDS).filter((_, i) => i % 97 === 0)) }
    },
  }
  const look = async () => Object.fromEntries(await Promise.all(targets.map(async name => [name, await see[name]()])))

  // Waits until nothing moves except the given clocks.
  const steady = moving => until("a steady world", async () => {
    const before = await look()
    await sleep(200)
    const now = await look()
    return targets.every(name => clocks.every(word => now[name].world[word] > 120) &&
      apart(before[name].world, moving).every((value, i) => value === apart(now[name].world, moving)[i])) && now
  })

  // Returns its undo, which leaves other edits of the file in place.
  function change([file, ...swaps]) {
    const path = join(home, file)
    let text = readFileSync(path, "utf8")
    for (const [from, to] of swaps) {
      assert.equal(text.split(from).length, 2, `${file} no longer has one ${from}`)
      text = text.replace(from, to)
    }
    writeFileSync(path, text)
    return () => change([file, ...swaps.map(([from, to]) => [to, from])])
  }

  // Runs an edit and waits for every player to answer.
  async function answers(edit) {
    events.length = 0
    const undo = edit()
    const found = await until("a receipt from " + targets.join(" and "), () => {
      const all = targets.map(name => events.find(event => event.target === name))
      return all.every(Boolean) && all
    }, BUILD)
    return { undo, errors: found.map(event => event.error) }
  }
  async function accepted(edit) {
    const { undo, errors } = await answers(edit)
    assert.deepEqual(errors, targets.map(() => undefined))
    return undo
  }

  // How far a word moves in each tick while a key is down.
  async function rate({ key, clock, word }) {
    const measured = page.evaluate(([clock, word]) => new Promise((done, fail) => {
      const read = () => { const s = window.rendTest.snapshot(); return [s[clock], s[word]] }
      const still = read()[1], end = performance.now() + 10000
      let first
      requestAnimationFrame(function sample() {
        const now = read()
        if (!first && now[1] !== still) first = now
        if (first && now[0] >= first[0] + 10) return done(Math.abs(now[1] - first[1]) / (now[0] - first[0]))
        if (performance.now() > end) return fail(Error("The held key did nothing"))
        requestAnimationFrame(sample)
      })
    }), [clock, word])
    await page.keyboard.down(key)
    try { return await measured }
    finally { await page.keyboard.up(key) }
  }

  const status = (headers, path = "/preview") => new Promise((done, fail) => {
    const { hostname, port } = new URL(page.url())
    request({ hostname, port, path, headers }, response => { response.resume(); done(response) }).on("error", fail).end()
  })

  try {
    for (const path of ["rend", "package.lock", "engine", "platform", "tools", join("examples", name)]) {
      cpSync(join(root, path), join(copy, path), { recursive: true })
    }
    const packages = Object.entries(game.packages ?? {})
    for (const [dependency, [value, ...deps]] of packages) {
      const folder = join(copy, "examples", dependency)
      mkdirSync(join(folder, "src"), { recursive: true })
      writeFileSync(join(folder, "package.blood"), `Package { name: "${dependency}", caps: [], deps: [${
        deps.map(dep => `Dep { name: "${dep}" }`).join(", ")}] }\n`)
      writeFileSync(join(folder, "src", dependency + ".blood"),
        `namespace ${dependency}\n\npub fn rate() -> u32 {\n    return ${value}\n}\n`)
    }
    for (const edit of game.wire ?? []) change(edit)
    const members = packages.length ? packages.map(([dependency]) => dependency) : [name]
    // The preview builds the copied artwork generator directly from this workspace.
    if (existsSync(join(home, "art", "package.blood"))) members.push(`${name}/art`)
    writeFileSync(join(copy, "workspace.blood"),
      `Workspace { members: ["engine", ${members.map(member => `"examples/${member}"`).join(", ")}] }\n`)
    child = spawn(join(copy, "rend"), ["dev", name, "--target", target === "native" ? "macos" : target,
      "--seed", String(SEED), "--no-open"],
      { cwd: copy, env: { ...env, REND_PREVIEW_QA: "1" }, stdio: ["ignore", "pipe", 2] })
    let address, ready
    createInterface({ input: child.stdout }).on("line", line => {
      const receipt = /^(web|native|build) +[0-9a-f]{12} (?:running|kept the running game\. (.*))$/
      const [, target, error] = line.match(receipt) ?? []
      if (target) events.push({ target, error })
      if (line.startsWith(name + " ")) ready = true
      if (line.startsWith("http://")) address = line
    })
    await until("the first build", () => ready && (target === "native" || address), BUILD)
    if (target !== "web") {
      const folder = join(copy, ".rend/pixels")
      exchange = join(folder, readdirSync(folder).find(entry => entry.startsWith("preview-")))
    }
    if (browser) {
      page = await browser.newPage()
      page.on("pageerror", error => events.push({ target: "web", error: error.message }))
      await page.goto(address + "&test")
      await page.waitForFunction(() => window.rendTest)
      if (game.start) {
        await page.keyboard.press(game.start)
        await until("a run", async () => (await see.web()).world[0] === 1) // MODE is PLAY
      }
      if (held) assert.equal(await rate(held), held.rates[0])
      if (game.pause) await page.keyboard.press(game.pause)
    }

    const live = (...args) => JSON.parse(execFileSync(join(copy, "rend"), ["live", name, ...args],
      { cwd: copy, env, encoding: "utf8", timeout: BUILD, stdio: ["ignore", "pipe", "pipe"] }))
    const before = await steady(moving)
    const start = await accepted(() => {
      if (name !== "sunskip") return change(game.stop)
      const saved = live("checkpoint")
      const original = live("step", "3")
      live("branch")
      const undo = change(game.stop)
      // These inputs run after the file on disk has changed. Both the player
      // and verifier must stay on the checkpoint's build until we return.
      live("step", "4")
      const checked = live("verify", "--out", copy)
      const back = live("return")
      for (const [player, result] of Object.entries(back.clients)) {
        assert.equal(checked.clients[player].inputs, saved.clients[player].inputs + 4)
        assert.equal(checked.clients[player].revision, saved.revision)
        assert.equal(result.hash, original.clients[player].hash)
        assert.equal(result.inputs, original.clients[player].inputs)
      }
      live("resume")
      pass("an edit during a branch waited for both original recordings")
      return undo
    })
    let kept = await steady([])
    for (const name of targets) {
      const was = before[name].world, now = kept[name].world
      assert.deepEqual(apart(now, moving), apart(was, moving), `${name} lost its session`)
      for (const word of clocks) assert.ok(now[word] >= was[word], `${name} started over`)
    }
    pass(`${name} took a new rule into the running session`)

    // Compares every word of the world and the picture on screen.
    const same = async what => assert.deepEqual(await look(), kept, `${name} changed after ${what}`)

    await accepted(() => change(game.art))
    const shown = await until("the new art", async () => {
      const now = await look()
      return targets.every(name => {
        const { picture } = now[name]
        return picture.filter((pixel, i) => pixel !== kept[name].picture[i]).length > picture.length / 20
      }) && now
    })
    for (const name of targets) assert.deepEqual(shown[name].world, kept[name].world, `${name} lost its session`)
    kept = shown
    pass(`${name} drew its new art`)

    for (const [what, [message, ...edit]] of Object.entries(game.refused)) {
      const { undo, errors } = await answers(() => change(edit))
      for (const error of errors) assert.match(error ?? "accepted", message, what)
      await same(what)
      if (name === "sunskip") {
        const { clients, revision } = live("status")
        for (const result of Object.values(clients)) assert.notEqual(result.revision, revision)
        assert.throws(() => live("step"), /earlier revision|latest revision has not loaded/)
      }
      await accepted(undo)
      await same("undoing " + what)
      pass(`${name} refused ${what}`)
    }

    events.length = 0
    const mend = change([game.stop[0], ["namespace ", "namespace = "]])
    await until("a build failure", () => events.some(event => event.target === "build" && event.error), BUILD)
    assert.deepEqual(events.filter(event => event.target !== "build"), [])
    await same("a syntax error")
    if (page) { // a refresh gets the last page that was packed, which then takes the last good revision
      const second = await browser.newPage()
      await second.goto(address + "&test", { timeout: BUILD })
      await until("the refreshed page", () => events.some(event => event.target === "web" && !event.error))
      await second.close()
      await page.bringToFront()
    }
    mend()
    pass(`${name} never saw a syntax error`)

    await accepted(() => change(game.rule))
    await same("a rule that only matters in play")
    if (exchange) {
      // Undo an edit while the app is too busy to notice either change.
      const next = () => readFileSync(join(exchange, "next"), "utf8"), revision = next()
      const app = Number(execFileSync("pgrep", ["-P", String(child.pid)], { encoding: "utf8" }).trim())
      process.kill(app, "SIGSTOP")
      try {
        // The browser keeps up with both.
        const browsed = () => !page || events.some(event => event.target === "web" && !event.error)
        events.length = 0
        const undo = change([game.art[0], game.art[1].toReversed()])
        await until("the edit", () => next() !== revision && browsed(), BUILD)
        events.length = 0
        undo()
        await until("the undo", () => next() === revision && browsed(), BUILD)
      } finally { process.kill(app, "SIGCONT") }
      await same("an edit that was undone")
    }
    await accepted(start)
    const last = await steady(moving)
    for (const name of targets) {
      const was = kept[name].world, now = last[name].world
      assert.deepEqual(apart(now, moving), apart(was, moving))
      for (const word of clocks) assert.ok(now[word] > was[word], `${name} did not go on`)
    }
    if (page) {
      if (game.pause) await page.keyboard.press(game.pause)
      if (held) assert.equal(await rate(held), held.rates[1])
    }
    pass(`${name} went on playing by the new rules`)

    if (page) {
      const { host } = new URL(page.url())
      assert.equal((await status({ host })).statusCode, 200)
      assert.equal((await status({ host: "example.com:" + new URL(page.url()).port })).statusCode, 403)
      assert.equal((await status({ host, origin: "http://example.com" })).statusCode, 403)
      const plain = await status({ host }, "/")
      assert.deepEqual([plain.statusCode, plain.headers.location], [302, "/?seed=" + SEED])
      assert.match(plain.headers["content-security-policy"], /connect-src 'self'/)
    }
    child.kill("SIGINT")
    if (child.exitCode === null) await once(child, "exit")
    assert.equal(child.exitCode, 0)
    if (exchange) assert.ok(!existsSync(exchange), "The exchange folder outlived the preview")
  } finally {
    await page?.close()
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGINT")
      await once(child, "exit")
    }
    rmSync(copy, { recursive: true, force: true })
  }
}

assert.throws(() => adopt({}, { access: 1 }), /player's save/)
let browser
try {
  if (target !== "native") {
    const require = createRequire(import.meta.url)
    const { chromium } = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
    browser = await chromium.launch()
  }
  for (const name of args.length ? args : Object.keys(games)) await play(name, browser)
} finally {
  await browser?.close()
}

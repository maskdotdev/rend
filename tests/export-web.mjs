// Plays the exported web games from disk with every other request refused. Each game is played by touch and
// keyboard, updated in place, stripped of its WebGL context, closed, and given a torn save.
// Usage: node tests/export-web.mjs --root OUT [--browser chromium|webkit] [--evidence DIR]
// OUT holds GAME/v1/web/index.html and GAME/v2/web/index.html for both games, from ./rend export GAME --out OUT.
//
// The only view into a running game is what a player has: the screen and the save. The exported module, run
// here in Node, decides whether Blood could have made each save from the one before it.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { createGameSync } from "../platform/web/game.mjs"

const RENDER = 0, DOWN = 1, UP = 2, CANCEL = 3, SUSPEND = 6, RESUME = 7
const TICK = 1, SCORE = 2, PHASE = 6, SUSPENDED = 10 // checkpoint words, the phase only in Sunskip
const PLAYING = 1
const ANY_TICK = 0xffffffff
const TICK_MS = 1000 / 60
const WAIT = 10_000
const MAX_TAPS = 12 // for one goal, enough to lose a round of Sunskip and start again
const RETRY = 30 // ticks after which Sunskip surely takes a tap for a new round
const NOTE = 12 // ticks between the notes of Wispwake, so its clock can be measured too

const [LEFT, MIDDLE, RIGHT] = [[345, 290], [480, 270], [615, 290]]
const TUNES = "1221221121" // the first ten spirits of Wispwake

// `goals` are the scores to reach in version 1, in version 2 and after losing the context.
// `next` chooses a tap: ticks to wait since the last one, where to touch, and the keys that do the same.
const GAMES = {
  sunskip: {
    goals: [1, 2, 3],
    next: (words, model) => ({ wait: jumpIn(words, model), at: MIDDLE, keys: ["Space", "ArrowUp"] }),
  },
  wispwake: {
    goals: [500, 700, 900],
    next: (words) => TUNES[words[SCORE] / 100] === "1"
      ? { wait: NOTE, at: LEFT, keys: ["a", "ArrowLeft"] }
      : { wait: NOTE, at: RIGHT, keys: ["d", "ArrowRight"] },
  },
}

const same = (a, b) => a.every((word, i) => word === b[i])

/// Runs the exported rules without a page. Every result is a fresh copy of the checkpoint.
function createModel({ game }) {
  const input = new Uint32Array(40)
  function run(words, op, [x, y] = [0, 0]) {
    input.set([2, 0, op, x, y, op === DOWN || op === UP ? 1 : 0, ANY_TICK, 0])
    input.set(words, 8)
    return game.step(input).slice(0, 32)
  }
  function pass(words, ticks) {
    for (; ticks > 0; ticks -= 8) {
      input.set([2, Math.min(ticks, 8), RENDER, 0, 0, 0, ANY_TICK, 0])
      input.set(words, 8)
      words = game.step(input).slice(0, 32)
    }
    return words
  }
  const tap = (words, at, held = 0) => run(pass(run(words, DOWN, at), held), UP, at)
  return {
    pass, tap,
    /// What a player begins with after loading `words`.
    begin: (words) => run(run(words, CANCEL), RESUME),
    /// Whether one tap at some moment, held for any time, leads from one save to the next.
    tapped(from, to, at) {
      const ticks = to[TICK] - from[TICK]
      for (let held = 0; held <= ticks; held++) {
        if (same(tap(pass(from, ticks - held), at, held), to)) return true
      }
      return false
    },
    /// Whether only time passed between two saves. `to` may be suspended.
    kept(from, to) {
      const words = pass(from, to[TICK] - from[TICK])
      return same(to[SUSPENDED] ? run(words, SUSPEND) : words, to)
    },
  }
}

/// Ticks until the middle of the next chance to tap and clear a crab. Without one, waits until the round is
/// lost and a tap may start another.
function jumpIn(words, model) {
  if (words[PHASE] !== PLAYING) return RETRY
  const clears = (wait) => {
    const after = model.pass(model.tap(model.pass(words, wait), MIDDLE), 40)
    return after[PHASE] === PLAYING && after[SCORE] > words[SCORE]
  }
  let first = 0
  while (!clears(first)) {
    if (model.pass(words, first++)[PHASE] !== PLAYING) return first + RETRY
    assert.ok(first < 300, "No jump or collision within five seconds")
  }
  let end = first
  while (end < first + 60 && clears(end)) end++
  return (first + end) >> 1
}

/// Reads the parts of an exported page that the checks compare against.
async function readExport(root, name, version) {
  const file = join(root, name, `v${version}`, "web/index.html")
  const html = await readFile(file, "utf8").catch(({ code }) => {
    throw new Error(`Cannot read ${file} (${code}). Run ./rend export ${name} --version ${version} --out ${root}`)
  })
  const part = (id) => {
    const text = html.match(new RegExp(`<script id="${id}" type="application/json">(.*?)</script>`, "s"))?.[1]
    if (!text) throw new Error(`${file} has no ${id} data. Export it again.`)
    return JSON.parse(text)
  }
  const config = part("game")
  assert.equal(config.version, version, `${file} holds another version`)
  assert.equal(config.id, `org.rend.${name}`, `${file} would save its progress elsewhere`)
  const game = createGameSync(Buffer.from(part("cartridge")["game.wasm"], "base64"), { sprites: config.sprites })
  return { file, version, config, game, sha256: createHash("sha256").update(html).digest("hex") }
}

// A web portal may keep focus on its own controls. A mouse press in the game
// must move keyboard focus into the frame even when the game cancels the press.
async function embeddedInput(browser, folder, key) {
  const host = join(folder, "arcade.html")
  await writeFile(host, '<button>Downloads</button><iframe src="index.html" width="960" height="540"></iframe>')
  const page = await browser.newPage()
  try {
    await page.goto(pathToFileURL(host).href)
    const game = page.frames().find(frame => frame.parentFrame())
    await game.locator("canvas").waitFor()
    await game.locator("#status").waitFor({ state: "hidden", timeout: WAIT })
    await page.locator("button").focus()
    const box = await game.locator("canvas").boundingBox()
    await page.mouse.click(box.x + LEFT[0], box.y + LEFT[1])
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "IFRAME",
      "Clicking Wispwake left the keyboard on the surrounding page")
    await page.keyboard.press("ArrowRight")
    const saved = await game.evaluate(key => JSON.parse(localStorage.getItem(key)), key)
    assert.equal(saved?.[SCORE], 200, "The click and the following key must play the first two notes")
    return saved[SCORE]
  } finally {
    await page.close()
  }
}

/// Plays one game in one browser and returns what was seen, ready for JSON.
async function check({ browser, name, exports, folder, evidence }) {
  const { goals, next } = GAMES[name]
  const started = performance.now()
  const key = `${exports[0].config.id}.checkpoint`
  const path = join(folder, "index.html")
  const address = pathToFileURL(path).href
  const inside = (url) => url === address || /^(data|blob):/.test(url)

  const problems = [], outside = [], warnings = [], screenshots = []
  const inputs = { touch: 0, keyboard: 0 }
  const played = { ticks: 0, ms: 0 } // from tap to tap, without the screenshots and reloads between goals
  let context, viewer, page, model
  let words // the last save, as the player continues it
  let since // when the game was there

  function healthy(what) {
    assert.deepEqual(outside, [], `The page reached outside its own file before ${what}`)
    assert.deepEqual(problems, [], `The page reported errors before ${what}`)
  }

  /// Polls from here, because the page's policy forbids the eval behind Playwright's waitForFunction.
  async function until(what, probe) {
    const limit = performance.now() + WAIT
    for (;;) {
      const found = await probe()
      healthy(what)
      if (found) return found
      if (performance.now() > limit) {
        const { status, saved } = await look()
        assert.fail(`No ${what} within ${WAIT} ms. Status: ${status ?? "hidden"}. Save: ${saved}. Expected from: ${words}`)
      }
      await sleep(10)
    }
  }

  const look = () => page.evaluate((key) => {
    const status = document.getElementById("status")
    return { status: status.hidden ? null : status.textContent.trim(), saved: localStorage.getItem(key) }
  }, key)

  async function openPage() {
    page = await context.newPage()
    page.on("pageerror", (error) => problems.push(error.message))
    page.on("crash", () => problems.push("the page crashed"))
    page.on("websocket", (socket) => outside.push(socket.url()))
    page.on("console", (message) => {
      if (message.type() === "error") problems.push(message.text())
      if (message.type() === "warning" && message.text().startsWith("rend:")) warnings.push(message.text())
    })
  }

  /// Waits for the game to show itself and returns its save, or null.
  async function ready(version) {
    const { saved } = await until("running game", async () => {
      const seen = await look()
      if (seen.status === null) return seen
      assert.match(seen.status, /^(Opening|Restoring)/, `The page shows an error: ${seen.status}`)
    })
    since = performance.now()
    const running = await page.evaluate(() => JSON.parse(document.getElementById("game").textContent).version)
    assert.equal(running, version, "The browser is showing another version")
    return saved
  }

  /// Checks that the game stopped where it was, and continues from there.
  function carryOn(saved, what) {
    const stopped = JSON.parse(saved)
    assert.ok(stopped && model.kept(words, stopped), `${what} changed the game from ${words} to ${stopped}`)
    words = model.begin(stopped)
    return stopped
  }

  async function tap({ wait, at, keys }) {
    await sleep(Math.max(0, since + wait * TICK_MS - performance.now()))
    if (inputs.touch <= inputs.keyboard) {
      inputs.touch++
      await page.touchscreen.tap(...at)
    } else await page.keyboard.press(keys[inputs.keyboard++ % keys.length])
    const pressed = performance.now()
    words = await until("save that follows from one tap", async () => {
      const saved = JSON.parse((await look()).saved)
      return saved && !same(words, saved) && model.tapped(words, saved, at) && saved
    })
    since = pressed
  }

  async function playTo(goal) {
    for (let taps = 0; words[SCORE] < goal; taps++) {
      assert.ok(taps < MAX_TAPS, `${taps} taps did not raise the score to ${goal}. Last save: ${words}`)
      const tick = words[TICK], start = since
      await tap(next(words, model))
      if (taps === 0) continue
      played.ticks += words[TICK] - tick
      played.ms += since - start
    }
    assert.equal(words[SCORE], goal)
  }

  /// The game's speed against the wall clock, where 1 is 60 ticks a second.
  function speed() {
    const ratio = Number((played.ticks * TICK_MS / played.ms).toFixed(2))
    assert.ok(ratio > 0.8 && ratio < 1.2, `The game ran at ${ratio} times its speed`)
    return ratio
  }

  // Pictures

  const shoot = () => page.screenshot()

  /// Fails on a black, blank or error page. A second page decodes the picture, so the game's stays untouched.
  async function show(label) {
    const png = await shoot()
    const { colors, common } = await viewer.evaluate(async (data) => {
      const image = new Image()
      image.src = `data:image/png;base64,${data}`
      await image.decode()
      const canvas = document.createElement("canvas")
      canvas.width = image.width
      canvas.height = image.height
      const pen = canvas.getContext("2d")
      pen.drawImage(image, 0, 0)
      const pixels = new Uint32Array(pen.getImageData(0, 0, image.width, image.height).data.buffer)
      const counts = new Map()
      for (const pixel of pixels) counts.set(pixel, (counts.get(pixel) ?? 0) + 1)
      let common = 0
      for (const count of counts.values()) common = Math.max(common, count / pixels.length)
      return { colors: counts.size, common }
    }, png.toString("base64"))
    if (evidence) await save(label, png)
    assert.ok(colors >= 32 && common < 0.5,
      `The ${label} picture is nearly blank: ${colors} colors, one of them on ${Math.round(common * 100)}% of it`)
    return png
  }

  async function save(label, png) {
    const file = join(evidence, `${name}-${browser.browserType().name()}-${label}.png`)
    await writeFile(file, png)
    screenshots.push(file)
  }

  async function still() {
    let last
    return until("still picture of the paused game", async () => {
      const png = await shoot()
      const unchanged = last?.equals(png)
      last = png
      return unchanged && png
    })
  }

  // What a player's device does to the game

  async function update() {
    await copyFile(exports[1].file, path)
    await page.reload()
    const saved = await ready(2)
    const stopped = carryOn(saved, "The update")
    assert.equal(stopped[SUSPENDED], 1, "Version 1 was not suspended when its page went away")
    model = createModel(exports[1])
  }

  /// A game with two keys can pause, so its picture must come back pixel for pixel.
  async function loseContext() {
    const loss = await page.evaluateHandle(() =>
      document.querySelector("canvas").getContext("webgl2").getExtension("WEBGL_lose_context"))
    if (await loss.evaluate((extension) => extension === null)) return "unsupported"
    const pausable = !exports[1].config.arcade
    if (pausable) await page.keyboard.press("Space")
    const before = pausable && await still()
    await loss.evaluate((extension) => extension.loseContext())
    const { saved } = await until("notice of the lost context", async () => {
      const seen = await look()
      return seen.status && seen
    })
    const stopped = carryOn(saved, "Losing the context")
    assert.equal(stopped[SUSPENDED], 1, "The game was not suspended without its context")
    await loss.evaluate((extension) => extension.restoreContext())
    await ready(2)
    if (!pausable) return "restored"
    await until("identical picture after the context returned", async () => before.equals(await shoot()))
    await page.keyboard.press("Space")
    since = performance.now()
    return "restored, identical pixels"
  }

  async function reopen() {
    await page.close()
    await openPage()
    await page.goto(address)
    carryOn(await ready(2), "Closing the page")
  }

  /// Corrupt the save between the old page's last write and the new game's first read.
  async function tearSave() {
    await page.addInitScript((key) => {
      localStorage.setItem(key, localStorage.getItem(key).slice(0, 20))
    }, key)
    assert.deepEqual(warnings.splice(0), [], "The game warned about its save")
    await page.reload()
    const saved = await ready(2)
    assert.equal(saved?.length, 20, `The torn save did not survive the reload: ${saved}`)
    assert.equal(warnings.splice(0).length, 1, "The game did not warn about the torn save")
    words = model.begin(new Uint32Array(32))
  }

  try {
    await copyFile(exports[0].file, path)
    model = createModel(exports[0])
    viewer = await browser.newPage()
    context = await browser.newContext({
      viewport: { width: 960, height: 540 }, hasTouch: true, serviceWorkers: "block",
    })
    context.on("request", (request) => { if (!inside(request.url())) outside.push(request.url()) })
    await context.route((url) => !inside(url.href), (route) => route.abort())

    await openPage()
    await page.goto(address)
    assert.equal(await ready(1), null, "A new player already has a save")
    words = model.begin(new Uint32Array(32))
    const first = await show("start")
    await until("movement on screen", async () => !first.equals(await shoot()))
    await playTo(goals[0])
    await show("v1")

    await update()
    await playTo(goals[1])
    await show("v2")

    const webgl = await loseContext()
    await playTo(goals[2])
    await show("context")

    await reopen()
    const score = words[SCORE]
    await tearSave()
    await tap(next(words, model))
    await show("recovered")

    healthy("the end")
    assert.deepEqual(warnings, [], "The game warned about its save")
    const embeddedScore = name === "wispwake" ? await embeddedInput(browser, folder, key) : undefined
    return {
      ok: true, score, speed: speed(), inputs, embeddedScore, context: webgl, exports: exports.map(({ sha256 }) => sha256),
      ms: Math.round(performance.now() - started), screenshots,
    }
  } catch (error) {
    // What the page shows often explains the failure better than the check that noticed it.
    const status = await look().then((seen) => seen.status, () => undefined)
    if (evidence) await shoot().then((png) => save("failed", png)).catch(() => {})
    return { ok: false, error: error.message, status, problems, outside, warnings, inputs, screenshots }
  } finally {
    await Promise.allSettled([context?.close(), viewer?.close()])
  }
}

function loadPlaywright() {
  const root = fileURLToPath(new URL("..", import.meta.url))
  const require = createRequire(import.meta.url)
  try {
    return require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error
    throw new Error("Install the browser driver for this check.\n" +
      "  npm install --prefix .rend/qa playwright\n" +
      "  .rend/qa/node_modules/.bin/playwright install chromium webkit")
  }
}

function options() {
  const { values } = parseArgs({ options: {
    root: { type: "string" }, browser: { type: "string" }, evidence: { type: "string" },
  } })
  if (!values.root) throw new Error("Pass --root with the --out folder of ./rend export")
  if (values.browser !== undefined && !["chromium", "webkit"].includes(values.browser)) {
    throw new Error("--browser accepts chromium or webkit")
  }
  return { ...values, root: resolve(values.root), browsers: values.browser ? [values.browser] : ["chromium", "webkit"] }
}

async function main() {
  const { root, browsers, evidence } = options()
  const exports = {}
  for (const name of Object.keys(GAMES)) {
    exports[name] = [await readExport(root, name, 1), await readExport(root, name, 2)]
  }
  const playwright = loadPlaywright()
  let kept
  if (evidence) {
    await mkdir(evidence, { recursive: true })
    kept = await mkdtemp(join(resolve(evidence), "web-"))
  }
  const scratch = await mkdtemp(join(tmpdir(), "rend-web-"))
  const results = []
  try {
    for (const type of browsers) {
      // The Chromium headless shell defaults to software rendering even on a Mac with a GPU.
      const options = process.platform === "darwin" ? { channel: "chromium" } : { args: ["--enable-unsafe-swiftshader"] }
      const browser = await playwright[type].launch(type === "chromium" ? options : {})
      try {
        for (const name of Object.keys(GAMES)) {
          const folder = join(scratch, `${type}-${name}`)
          await mkdir(folder)
          const seen = await check({ browser, name, exports: exports[name], folder, evidence: kept })
          results.push({ browser: `${type} ${browser.version()}`, game: name, ...seen })
        }
      } finally {
        await browser.close()
      }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  const ok = results.every((result) => result.ok)
  console.log(JSON.stringify({ ok, results }))
  if (!ok) process.exitCode = 1
}

try {
  await main()
} catch (error) {
  console.error("export-web:", error.message)
  process.exitCode = 1
}

// Exercise the shipped games, including the host that records, forks and
// verifies real input histories. No local compiler required for this test.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { fileURLToPath } from "node:url"
import { chromium, webkit } from "playwright"
import { createGame, INPUT_WORDS, frameHash, readEvents } from "../platform/web/game.mjs"

process.chdir(fileURLToPath(new URL("../", import.meta.url)))
const origin = process.env.REND_SITE_URL || "http://127.0.0.1:" + (process.env.PORT || 4317)
mkdirSync(".rend/site", { recursive: true })
const out = mkdtempSync(".rend/site/arcade-proof-")
console.log(out)
// The page's own table, without its imports of the served renderer. The sounds come from the games.
const { LEFT, RIGHT, ACTION, ALTERNATE } = await import("../platform/web/buttons.mjs")
const [foxfire, driftline] = await Promise.all(
  ["foxfire", "driftline"].map((name) => import("../examples/" + name + "/sound.mjs")),
)
const { games } = await import(
  "data:text/javascript," +
    encodeURIComponent(
      `const [LEFT, RIGHT, ACTION, ALTERNATE] = ${JSON.stringify([LEFT, RIGHT, ACTION, ALTERNATE])}\n` +
        `const foxfire = ${JSON.stringify({ cues: foxfire.cues })}, driftline = ${JSON.stringify({ cues: driftline.cues })}\n` +
        readFileSync("site/public/arcade.mjs", "utf8").match(/export const games = [^]*?\n}\n/)[0],
    )
)
const names = ["foxfire", "driftline"]
for (const name of names) {
  const bytes = await (await fetch(origin + "/art/" + name + ".wasm")).arrayBuffer()
  const game = await createGame(bytes, { largeAtlas: true })
  assert(game.canStep)
  let frames = 0,
    peak = 0
  const heard = new Set()
  for (let bot = 0; bot <= 1; bot++) {
    const input = new Uint32Array(INPUT_WORDS)
    let checkpoint, mark
    for (let n = 0; n < 6000; n++) {
      input.set([2, n ? 1 : 0, n ? 0 : 13, bot, 0, 0, input[9], 0])
      const headless = game.step(input).slice()
      const drawn = game.frame(input)
      headless[32] = drawn[32]
      assert.deepEqual(drawn.subarray(0, 40), headless)
      assert(drawn[32] > 0 && drawn[32] <= 1024)
      if (n === 240) {
        checkpoint = input.slice()
        mark = frameHash(drawn)
      }
      for (const { id } of readEvents(drawn)) heard.add(id)
      peak = Math.max(peak, drawn[32])
      input.set(drawn.subarray(0, 32), 8)
      frames++
      if (drawn[3]) break
    }
    assert.equal(input[11], bot ? 2 : 1)
    assert.equal(input[12], bot ? 3 : 0)
    if (bot) assert(name === "foxfire" ? input[10] === 4518 : input[10] > 20000, "the bot scores")
    assert.equal(frameHash(game.frame(checkpoint)), mark)
    input[6] = 99999
    assert.throws(() => game.step(input), /stale input/)
    input[6] = input[9]
    input[2] = 12
    input[3] = 5
    assert.throws(() => game.frame(input), /invalid request/)
    input[2] = 0
    input[39] = 1
    assert.throws(() => game.step(input), /invalid checkpoint/)
  }
  // Pressing everything over and over reaches what a careful bot never does, like a dash without fuel.
  const mash = new Uint32Array(INPUT_WORDS)
  for (let n = 0; n < 60; n++) {
    mash.set([2, 4, 14, n % 2 ? 0 : ACTION | ALTERNATE, 0, 0, mash[9], 0])
    const next = game.step(mash)
    for (const { id } of readEvents(next)) heard.add(id)
    mash.set(next.subarray(0, 32), 8)
  }
  if (name === "foxfire") assert.equal(heard.size, 9, "all of Foxfire's events happen")
  for (const id of heard) assert(games[name].cues[id], name + " event " + id + " has a sound")
  assert(heard.size >= 3)
  // Held buttons live in the checkpoint. A press takes over from the bot and a release does not.
  const held = new Uint32Array(INPUT_WORDS)
  const say = (ticks, op, arg) => {
    held.set([2, ticks, op, arg, 0, 0, held[9], 0])
    held.set(game.step(held).subarray(0, 32), 8)
    return [held[16], held[37]]
  }
  assert.deepEqual(say(0, 13, 1), [1, 0])
  assert.deepEqual(say(4, 14, 0), [1, 0])
  assert.deepEqual(say(4, 14, ACTION | RIGHT), [0, ACTION | RIGHT])
  assert.deepEqual(say(1, 6, 0), [0, ACTION | RIGHT])
  assert.deepEqual(say(0, 14, RIGHT), [0, RIGHT], "letting go works while paused")
  assert.deepEqual(say(0, 13, 1), [1, 0], "the bot starts with nothing held")
  for (const [op, arg] of [[10, 0], [11, 0], [14, 16], [15, 0]])
    assert.throws(() => say(0, op, arg), /invalid request/)
  held[2] = held[3] = 0
  held[37] = 16
  assert.throws(() => game.step(held), /invalid checkpoint/)
  // A seed is part of the checkpoint and survives everything but a new game.
  const seeded = new Uint32Array(INPUT_WORDS)
  for (const [ticks, op, arg] of [[0, 4, 0xfffffff7], [8, 0, 0], [0, 12, 3], [0, 13, 1]]) {
    seeded.set([2, ticks, op, arg, 0, 0, seeded[9], 0])
    seeded.set(game.step(seeded).subarray(0, 32), 8)
    assert.equal(seeded[36], 0xfffffff7)
  }
  game.destroy()
  console.log(
    name,
    bytes.byteLength,
    "bytes,",
    frames,
    "matching steps and frames, peak",
    peak,
    "draws, both outcomes, seeks and refusals passed",
  )
}

// A player comes back after a release. The public site keeps its URLs and asks browsers to check every
// saved file, so the second visit must get the new shader and artwork along with the new game.
async function returning(browser) {
  let release = 1
  const sent = []
  const host = createServer(async (req, res) => {
    try {
      const from = await fetch(origin + req.url)
      let body = Buffer.from(await from.arrayBuffer())
      if (req.url.endsWith(".frag")) body = Buffer.concat([body, Buffer.from("\n// release " + release + "\n")])
      const etag = '"' + createHash("sha256").update(body).digest("hex").slice(0, 32) + '"'
      const fresh = req.headers["if-none-match"] !== etag
      if (req.url.startsWith("/art/")) sent.push([release, req.url, fresh])
      res.writeHead(fresh ? from.status : 304, {
        "content-type": from.headers.get("content-type") ?? "application/octet-stream",
        "cache-control": "public, max-age=0, must-revalidate",
        etag,
      })
      res.end(fresh ? body : undefined)
    } catch (e) {
      res.writeHead(502).end(String(e))
    }
  })
  await new Promise((ready) => host.listen(0, "127.0.0.1", ready))
  const b = await browser.launch()
  try {
    const context = await b.newContext()
    for (; release <= 2; release++) {
      const p = await context.newPage()
      await p.goto("http://127.0.0.1:" + host.address().port + "/play.html?game=driftline")
      await p.waitForSelector('[data-mode="ready"]')
      await p.close()
    }
    const second = sent.filter(([release]) => release === 2)
    for (const file of ["stage.vert", "driftline.frag", "driftline.png", "driftline.wasm"])
      assert(
        second.some(([, url]) => url === "/art/" + file),
        browser.name() + " used an old " + file + " without asking",
      )
    assert(
      second.some(([, url, fresh]) => url === "/art/driftline.frag" && fresh),
      "the new shader arrives",
    )
    console.log(browser.name(), "a returning player gets the new release")
  } finally {
    await b.close()
    host.close()
  }
}

for (const [browser, width, height] of [
  [chromium, 1440, 900],
  [webkit, 390, 844],
]) {
  // "chromium" or "webkit" runs that browser alone, so two servers can share the work.
  if (process.argv[2] && process.argv[2] !== browser.name()) continue
  await returning(browser)
  const b = await browser.launch()
  const touch = width < 600
  try {
    const p = await b.newPage({
      viewport: { width, height },
      hasTouch: touch,
      isMobile: touch,
      colorScheme: touch ? "light" : "dark",
      reducedMotion: "reduce",
    })
    p.setDefaultTimeout(18000)
    const errors = []
    p.on("pageerror", (error) => errors.push(error.message))
    const snap = async (label) => p.screenshot({ path: out + "/" + width + "-" + label + ".png" })
    const wait = async (mode) => p.waitForSelector('[data-mode="' + mode + '"]')
    const numbers = () =>
      p
        .locator("#game")
        .evaluate((e) =>
          Object.fromEntries(Object.entries(e.dataset).map(([k, v]) => [k, k === "hash" ? v : Number(v)])),
        )
    const tick = async (n) =>
      p.waitForFunction((n) => Number(document.querySelector("#game").dataset.tick) >= n, n)
    // Driftline's road alone, drawn at two moments a tick apart. The dashes move. The asphalt between
    // them must not flicker, by day, under the headlights or where the packed distance starts over.
    await p.goto(origin + "/play.html?game=driftline")
    await wait("ready")
    const roads = await p.evaluate(async () => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 960, height: 540 })
      const { createRenderer } = await import("/renderer.mjs")
      const renderer = createRenderer(canvas, { largeAtlas: true })
      const art = "/art/driftline"
      const urls = { vert: "/art/stage.vert", frag: art + ".frag", atlas: art + ".png", lake: art + ".webp" }
      const lakeImage = Object.assign(new Image(), { src: urls.lake })
      await lakeImage.decode()
      ;(await renderer.prepare({ ...urls, material: [0, 1, 1, 0] }, { lakeImage })).commit()
      const gl = canvas.getContext("webgl2")
      const view = (distance, hour) => {
        const out = new Uint32Array(40 + 12)
        out[32] = 1
        const word = ((distance % 12936) << 18) | (256 << 9) | hour
        out.set([2, 4096, 4096, 960, 540, 0, 0, 0, 0, word, 500, 500], 40)
        renderer.draw(out)
        const pixels = new Uint8Array(960 * 540 * 4)
        gl.readPixels(0, 0, 960, 540, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
        return pixels
      }
      // The mean change of a pixel, from `left` to `right` on the road and from far to near.
      const change = (a, b, left, right) => {
        let sum = 0,
          count = 0
        for (let y = 285; y < 400; y++) {
          const q = (y - 248) / 240
          for (let x = Math.ceil(480 + left * q); x < 480 + right * q; x++, count++)
            for (let c = 0; c < 3; c++) {
              const at = ((539 - y) * 960 + x) * 4 + c
              sum += Math.abs(a[at] - b[at]) / 3
            }
        }
        return sum / count
      }
      const result = [
        [3000, 1],
        [12930, 26],
        [38000, 76],
      ].map(([d, hour]) => {
        const [a, b] = [view(d, hour), view(d + 15, hour)]
        return { d, asphalt: change(a, b, -120, 120), dashes: change(a, b, 143, 155) }
      })
      renderer.destroy()
      return result
    })
    console.log("road", JSON.stringify(roads))
    for (const { d, asphalt, dashes } of roads) {
      assert(dashes > 10, "the dashes move at " + d)
      assert(asphalt < 2, "the asphalt flickers at " + d + " by " + asphalt)
    }
    await p.goto(origin + "/#games")
    await p.waitForSelector("[data-cartridge=foxfire][data-loaded=true]")
    assert.equal(await p.getAttribute("#previewMotion", "aria-pressed"), "false")
    const first = await p.innerText("[data-cartridge=foxfire] small")
    await snap("games")
    await p.click("#previewMotion")
    await p.waitForFunction(
      (first) =>
        document.querySelector("[data-cartridge=foxfire] small").textContent.split(" / ")[1] !==
        first.split(" / ")[1],
      first,
    )
    await p.click("#previewMotion")
    // Every named part is on the screen and none covers another.
    const apart = async (ids) => {
      const view = p.viewportSize()
      const boxes = await Promise.all(ids.map((id) => p.locator("#" + id).boundingBox()))
      for (const [i, a] of boxes.entries()) {
        assert(a, ids[i] + " is hidden at " + view.width + " x " + view.height)
        assert(
          a.x >= 0 && a.y >= 0 && a.x + a.width <= view.width && a.y + a.height <= view.height,
          ids[i] + " is off screen",
        )
        for (const [j, b] of boxes.slice(0, i).entries())
          assert(
            a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height,
            ids[i] + " covers " + ids[j],
          )
      }
    }
    for (const name of names) {
      const fox = name === "foxfire"
      const pads = Object.keys(games[name].pads)
      if (!fox) await p.goto(origin + "/#games")
      const card = p.locator("[data-cartridge=" + name + "]")
      await card.scrollIntoViewIfNeeded()
      await p.waitForSelector("[data-cartridge=" + name + "][data-loaded=true]")
      await card.click()
      await wait("ready")
      assert.equal(await p.textContent("h1"), fox ? "Foxfire" : "Driftline")
      assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth))
      await p.evaluate(() => document.fonts.ready)
      await snap(name + "-ready")
      // Open, pause and leave the actual player in landscape and the
      // portrait touch fallback. The three actions must remain reachable.
      await p.click("#expand")
      await p.waitForSelector('#expand[aria-label="Exit full screen"]')
      await p.click("#pilotStart")
      await tick(4)
      assert.match(await p.innerText("#watching"), fox ? /jump/i : /steer/i)
      // The page's buttons, the pad and the dials must not cover each other.
      if (!fox) await apart(["speed", "widePause", "health", "watching", ...(touch ? pads : [])])
      await p.click("#widePause")
      await wait("paused")
      const pausedAt = (await numbers()).tick
      await p.click("#wideRewind")
      assert.equal((await numbers()).tick, Math.max(0, pausedAt - 120))
      await p.click("#expand")
      await p.waitForSelector('#expand[aria-label="Full screen"]')
      if (touch) {
        // A phone held sideways keeps every button, in the page and in full screen.
        for (const [width, height] of [[844, 390], [667, 375]]) {
          await p.setViewportSize({ width, height })
          await p.click("#restart")
          await p.click("#pilot")
          await wait("playing")
          await apart(["health", "toggle", "rewind", "restart", "pilot", "watching", ...pads])
          await snap(name + "-sideways-" + width)
          await p.click("#expand")
          await apart(["health", "widePause", "watching", ...pads])
          await p.click("#expand")
        }
        await p.setViewportSize({ width: 390, height: 844 })
      }
      await p.reload()
      await wait("ready")
      if (touch) {
        await p.tap("#start")
        await p.tap(fox ? "#right" : "#left")
        if (fox) await p.tap("#right")
      } else {
        await p.click("#start")
        await p.keyboard.press(fox ? "Space" : "ArrowLeft")
      }
      await wait("playing")
      await tick(5)
      assert.equal((await numbers()).agent, 0)
      await p.click("#toggle")
      await wait("paused")
      const before = await numbers()
      await p.click("#engine summary")
      await p.click("#step")
      assert.equal((await numbers()).tick, before.tick + 1)
      await p.locator("#setting").press("End")
      assert.equal((await numbers()).setting, 4)
      await p.locator("#setting").press("ArrowLeft")
      await p.locator("#setting").press("ArrowLeft")
      assert.equal((await numbers()).setting, 2)
      await p.click("#sound")
      await p.waitForSelector("#sound[aria-pressed=true]")
      await p.click("#sound")
      await p.waitForSelector("#sound[aria-pressed=false]")
      await p.click("#engine summary")
      await p.click("#restart")
      await p.click("#pilot")
      await tick(128)
      await snap(name + "-agent")
      await p.click("#toggle")
      const history = await numbers()
      assert.equal(history.agent, 1)
      await p.click("#rewind")
      const saved = await numbers()
      assert.equal(saved.tick, history.tick - 120)
      assert.equal(saved.agent, 0)
      assert.equal(saved.hearts, 3)
      await p.click("#toggle")
      if (touch) await p.tap("#right")
      else await p.keyboard.press(fox ? "ArrowUp" : "KeyD")
      await tick(saved.tick + 9)
      await p.click("#toggle")
      await p.click("#engine summary")
      await snap(name + "-inspect")
      const end = await numbers()
      if (!touch) {
        await p.context().grantPermissions(["clipboard-write", "clipboard-read"], { origin })
        await p.click("#copy")
        await p.waitForFunction(() => document.getElementById("notice").textContent.startsWith("Copied"))
        const url = await p.evaluate(() => navigator.clipboard.readText())
        assert(url.startsWith(origin + "/play.html?game=" + name + "#run=2."))
        await p.goto("about:blank")
        await p.goto(url)
        await wait("ready")
        assert.equal(await p.textContent("#start"), "Play replay")
        await p.click("#start")
        await wait("ended")
        const replay = await numbers()
        assert.equal(replay.tick, end.tick)
        assert.equal(replay.hearts, end.hearts)
        assert.equal(replay.score, end.score)
        await p.goto("about:blank")
        await p.goto(url.replace(/(run=2\.\d+\.)[^.]+/, "$1invalid"))
        await wait("ready")
        assert.match(await p.innerText("#notice"), /Replay rejected/)
        assert.notEqual(await p.textContent("#start"), "Play replay")
        await p.goto("about:blank")
        await p.goto(url.replace(/run=.*/, "run=1.90.abc.AAAg"))
        await wait("ready")
        assert.match(await p.innerText("#notice"), /earlier version/)
      }
      console.log(
        width,
        name,
        "play, manual input, pause, step, tune, sound, restart, bot, rewind and takeover passed",
        touch ? "on touch" : "with replay links and rejection",
      )
    }
    assert.deepEqual(errors, [])
  } finally {
    await b.close()
  }
}

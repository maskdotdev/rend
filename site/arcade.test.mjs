// Exercise the shipped games, including the host that records, forks and
// verifies real input histories. No local compiler required for this test.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { chromium, webkit } from "playwright"
import { frameHash } from "../platform/web/game.mjs"

process.chdir(fileURLToPath(new URL("../", import.meta.url)))
const origin = process.env.REND_SITE_URL || "http://127.0.0.1:" + (process.env.PORT || 4317)
mkdirSync(".rend/site", { recursive: true })
const out = mkdtempSync(".rend/site/arcade-proof-")
console.log(out)
// The page's own modules, exactly as the server sends them. Node has no canvas, so the renderer stays behind.
const modules = mkdtempSync(".rend/site/arcade-modules-")
for (const name of [
  "arcade",
  "old-links",
  "machine",
  "tape",
  "game",
  "buttons",
  "foxfire-sound",
  "driftline-sound",
])
  writeFileSync(modules + "/" + name + ".mjs", await (await fetch(origin + "/" + name + ".mjs")).text())
writeFileSync(
  modules + "/renderer.mjs",
  "export const createRenderer = () => ({ prepare: async () => ({ commit() {} }), draw() {}, destroy() {} })",
)
const { cartridge, games, session, timeline } = await import(resolve(modules, "arcade.mjs"))
const { ACTION, ALTERNATE } = await import(resolve(modules, "buttons.mjs"))
const links = JSON.parse(readFileSync("site/old-links.json", "utf8"))
const names = ["foxfire", "driftline"]
for (const name of names) {
  const spec = games[name]
  const wasm = await (await fetch(origin + "/art/" + name + ".wasm")).arrayBuffer()
  const info = await (await fetch(origin + "/art/" + name + ".json")).json()
  const run = await session(wasm, info, true)
  const { world } = run
  let frames = 0,
    peak = 0
  const heard = new Set()
  for (const bot of [false, true]) {
    run.reset()
    run.bot = bot
    let moment, mark
    while (!run.over) {
      run.tick()
      const packets = run.draw()
      assert(packets[32] > 0 && packets[32] <= 1024)
      peak = Math.max(peak, packets[32])
      for (const [id] of run.drain()) heard.add(id)
      frames++
      if (world.tick === 240) [moment, mark] = [run.snapshot(), frameHash(packets)]
    }
    assert.equal(world.outcome, bot ? 2 : 1)
    assert.equal(world.hearts, bot ? 3 : 0)
    if (bot) {
      assert(name === "foxfire" ? world.points === 4518 : world.points > 20000, "the bot scores")
      assert.equal(world.distance, spec.length, "the page knows where the finish is")
    }
    assert(spec.ended(world).title && !/undefined|NaN/.test(JSON.stringify(spec.ended(world))))
    const end = run.hash()
    run.restore(moment)
    assert.equal(world.tick, 240)
    assert.equal(frameHash(run.draw()), mark, "an earlier moment looks the same")
    run.advance(20000)
    assert.equal(run.hash(), end, "and plays on the same")
  }
  // Pressing everything over and over reaches what a careful bot never does, like a dash without fuel.
  run.reset()
  for (let n = 0; n < 60; n++) {
    run.hold(n % 2 ? 0 : ACTION | ALTERNATE)
    run.advance(4)
    for (const [id] of run.drain()) heard.add(id)
  }
  if (name === "foxfire") assert.equal(heard.size, 9, "all of Foxfire's events happen")
  for (const id of heard) assert(spec.cues[id], name + " event " + id + " has a sound")
  assert(heard.size >= 3)
  // A press takes over from the bot and a release does not. A tap between two ticks still counts, once.
  run.reset()
  run.bot = true
  run.advance(4)
  run.hold(0)
  assert(run.bot)
  run.hold(ACTION | ALTERNATE | 16)
  assert(!run.bot)
  run.hold(0)
  run.tick()
  assert.equal(run.keys, ACTION | ALTERNATE, "a game never hears of a button it doesn't have")
  run.tick()
  assert.equal(run.keys, 0)
  run.hold(ACTION)
  run.tick()
  run.hold(0)
  run.hold(ACTION)
  run.tick()
  assert.equal(run.keys, 0, "pressing again takes a tick without the button")
  run.tick()
  assert.equal(run.keys, ACTION)
  for (const seed of [0, 0xfffffff7]) {
    run.reset(seed, 3)
    run.advance(8)
    assert.deepEqual([world.seed, world.setting], [seed, 3])
  }
  // Links carry the moves. The ones from the first days of the site open too.
  const game = await cartridge({}, name, { installed: { wasm, info, urls: {} } })
  const line = timeline(game)
  const watch = () => {
    assert(line.playing)
    while (!line.finished && !game.session.over) line.advance(1)
    return Object.fromEntries(
      ["tick", "points", "outcome", "hearts", "distance", "setting"].map((key) => [key, game.world[key]]),
    )
  }
  const mine = links.filter((link) => link.game === name)
  assert(mine.length >= 5)
  for (const { game: _, what, code, ...end } of mine) {
    line.open(code)
    assert.deepEqual(watch(), end, name + ", " + what)
    const again = line.encode()
    assert.match(again, /^3\./)
    line.open(again)
    assert.deepEqual(watch(), end, name + ", " + what + ", copied once more")
    assert.throws(() => line.open(code.replace(/^(2\.\d+\.)[^.]+/, "$1abc")), /earlier version/)
    assert.throws(() => line.open(again.replace(/^(3\.\d+\.)[^.]+/, "$1abc")), /doesn't match/)
    assert(!line.playing, "a refused link leaves nothing running")
  }
  // Rewinding drops what came later, and the rest still makes a link.
  line.reset(1, 41)
  line.hold(ACTION)
  line.advance(30)
  line.watch(true)
  line.advance(150)
  line.tune(4)
  line.advance(10)
  line.rewind()
  assert.deepEqual([game.world.tick, game.session.bot, game.world.setting], [70, false, 1])
  line.hold(ALTERNATE)
  line.advance(40)
  const end = game.session.hash()
  line.open(line.encode())
  watch()
  assert.equal(game.session.hash(), end)
  // A build that traps, refuses or belongs to another world never replaces the one that plays.
  await assert.rejects(game.replace(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])))
  assert.equal(game.session.hash(), end)
  assert.equal(await game.replace(wasm), false)
  assert.equal(game.session.hash(), end, "the run goes on in the next build")
  const { setting: _, ...fields } = info.project.fields
  await assert.rejects(game.replace(wasm, { fields }), /reads setting from World/)
  assert.equal(game.session.hash(), end)
  assert.equal(await game.replace(wasm, { layout: "another" }), true, "other fields start it over")
  assert.equal(game.world.tick, 0)
  console.log(
    name,
    wasm.byteLength,
    "bytes,",
    frames,
    "checked frames, peak",
    peak,
    "draws, both outcomes, moments, taps,",
    mine.length,
    "old links and refusals passed",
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
      if (!touch) {
        // A clicked button must not keep the next Space. It drifts or jumps, and leaves full screen alone.
        await p.click("#expand")
        await p.waitForSelector('#expand[aria-label="Exit full screen"]')
        await p.keyboard.press("Space")
        await p.waitForTimeout(150)
        assert.equal(await p.getAttribute("#expand", "aria-label"), "Exit full screen", "Space belongs to the game")
        assert.equal(await p.evaluate(() => document.activeElement.id), "game")
        await p.click("#expand")
        await p.waitForSelector('#expand[aria-label="Full screen"]')
        await p.click("#restart")
      }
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
        assert(url.startsWith(origin + "/play.html?game=" + name + "#run=3."))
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
        await p.goto(url.replace(/(run=3\.\d+\.)[^.]+/, "$1invalid"))
        await wait("ready")
        assert.match(await p.innerText("#notice"), /Replay rejected/)
        assert.notEqual(await p.textContent("#start"), "Play replay")
        await p.goto("about:blank")
        const { code, tick } = links.find((link) => link.game === name && link.what === "a player")
        await p.goto(url.replace(/run=.*/, "run=" + code))
        await wait("ready")
        assert.equal(await p.textContent("#start"), "Play replay")
        await p.click("#start")
        await wait("ended")
        assert.equal((await numbers()).tick, tick, "an old link plays to its end")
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

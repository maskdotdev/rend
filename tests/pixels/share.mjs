// node tests/pixels/share.mjs [CHECK...]
// Plays on the pages of ./rend share in Chromium, as a person with a phone would, and requires that every run arrives and
// replays: after a loss, after leaving, after the game stopped, with the network gone and from a tab that died. Needs
// Playwright in .rend/qa. Pictures land in .rend/qa/runs.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { archery, refusal, report, runs, share } from "./sharing.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), { resolve } = createRequire(import.meta.url)
process.chdir(root)
const { default: { chromium } } = await import(resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
mkdirSync(".rend/qa/runs", { recursive: true })
const home = mkdtempSync(join(root, ".rend/qa/runs/share-"))
const HOUR = 216000, LATER = 15000, SOON = 150 // ms between copies of an unfinished run, in the page and here

// A copy of Quiver, which one check breaks. Its rule divides by zero once the bow is well drawn.
const { game, source, original } = archery(mkdtempSync(join(home, "games-")))
const fault = original.replace("s[DRAW] += 1\n", "s[DRAW] += 1\n        if s[DRAW] > 12 { s[DRAW] = s[DRAW] / (s[HITS] - s[HITS]) }\n")
assert.notEqual(fault, original, "the fault must fit the game")

const server = await share([game, "driftline", "riftfall"], { home }), { said } = server
assert.deepEqual(server.offered, ["archery", "driftline", "riftfall"], said.join("\n"))
const browser = await chromium.launch()

/** A phone held sideways, whose frames come when the test asks for them. */
async function phone() {
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }), errors = []
  await context.addInitScript(([later, soon]) => {
    let next, now = 100
    window.requestAnimationFrame = callback => { next = callback; return 1 }
    window.cancelAnimationFrame = () => { next = null }
    window.advance = (ticks, each = 1) => { for (; ticks > 0 && next; ticks -= each) next(now += 1000 / 60 * each) }
    // Drawing in software takes most of the time, so only a picture for a person is drawn.
    const { prototype } = WebGL2RenderingContext, paint = prototype.drawArraysInstanced
    let looking = false
    prototype.drawArraysInstanced = function (...args) { if (looking) paint.apply(this, args) }
    window.look = () => { looking = true; document.getElementById("game").dispatchEvent(new Event("contextrestored")); next?.(now); looking = false }
    const every = window.setInterval
    window.setInterval = (work, ms) => every(work, ms === later ? soon : ms)
  }, [LATER, SOON])
  return { context, errors, async open(name, url = server.url) {
    const page = await context.newPage()
    page.on("pageerror", error => errors.push(error.message))
    await page.goto(url)
    await page.tap(`a[href="/${name}/"]`)
    await page.waitForSelector("#mark", { state: "attached" })
    await page.waitForFunction(() => { try { window.advance(1); return true } catch { return false } }, undefined, { polling: 30 })
    const shoot = async file => { await page.evaluate(() => window.look()); await page.screenshot({ path: join(home, file) }) }
    return { page, shoot, advance: (ticks, each) => page.evaluate(([ticks, each]) => window.advance(ticks, each), [ticks, each]), touch: () => page.touchscreen.tap(422, 150),
      note: () => page.evaluate(() => { const note = document.getElementById("note"); return !note || note.hidden ? "" : note.textContent }) }
  } }
}
async function until(what, ready) {
  for (let i = 0; i < 100; i++) {
    const value = await ready()
    if (value) return value
    await sleep(50)
  }
  assert.fail(`${what} did not happen. The server said: ${said.join(" | ")}`)
}
const asked = name => name === "archery" ? game : name
const runsOf = name => report(home, asked(name)), textOf = name => runs(home, asked(name))
const arrived = (name, what, fits) => until(what, async () => { const { runs } = await runsOf(name); return fits(runs) && runs })

const checks = {
  async "a run, what the player said and the next run"() {
    const { context, errors, open } = await phone(), { page, shoot, advance, touch, note } = await open("driftline")
    await shoot("start.png")
    assert.match(await note(), /Tap to start$/)
    assert.equal(await page.isVisible("#mark"), false, "there is no moment to mark yet")
    await touch()
    for (let i = 0; i < 60 && !/over/.test(await note()); i++) await advance(60)
    assert.match(await note(), /The run is over/)
    const [lost] = await arrived("driftline", "the end of a run", runs => runs.length === 1)
    assert.deepEqual([lost.outcome, lost.verified, lost.current, lost.device, lost.left], ["loss", true, true, "touch", false])

    await page.tap("#mark")
    await shoot("say.png")
    await page.fill("#say input", "a wall of cars")
    await page.keyboard.press("ArrowLeft") // moves in the text, not on the road
    await advance(120)
    await page.touchscreen.tap(20, 60) // beside the panel
    await page.touchscreen.tap(50, 338) // where the button for left is
    await page.tap("#say button:text-is('Unfair')")
    assert.equal(await page.locator("#say").count(), 0)
    const [marked] = await arrived("driftline", "the mark", runs => runs[0].marks.length === 1)
    assert.deepEqual(marked.marks, [{ at: lost.inputs, says: "Unfair", text: "a wall of cars", seconds: lost.seconds }])
    assert.deepEqual([marked.inputs, marked.over, marked.verified], [lost.inputs, true, true], "a mark must not touch the run")

    await advance(60)
    assert.match(await note(), /The run is over/, "a tap beside the panel must not start a run")
    await touch()
    await advance(90)
    assert.equal(await note(), "", "the next run must be on")
    await page.tap("#mark") // holds the run
    await advance(300)
    await page.tap("#say .back")
    await advance(1)
    assert.match(await note(), /Paused/)
    await page.goto("about:blank")
    const [, second] = await arrived("driftline", "the run that was left", runs => runs[1]?.left)
    assert.ok(second.inputs > 60 && second.inputs <= 91, `${second.inputs} inputs. A held game must not go on`)
    assert.deepEqual([second.outcome, second.verified, second.marks], ["running", true, []])
    const all = await runsOf("driftline")
    assert.ok(all.runs[0].again >= 0)
    assert.deepEqual([all.browsers, all.visits], [1, 1])
    console.log((await textOf("driftline")).split("\n").map(line => "    " + line).join("\n"))
    assert.deepEqual(errors, [])
    await context.close()
  },
  async "the flag at each of its places"() {
    assert.match(await refusal("quiver", "--flag", "right"), /--flag needs a place from top-left, top, bottom-left, bottom-right/)
    const { context, errors, open } = await phone(), edge = 6, right = 844 - 44 - edge, bottom = 390 - 44 - edge
    // Without a place the page comes from a server that has run since before the flag could move.
    await context.route(/\/quiver\/$/, async route => {
      const response = await route.fetch(), html = await response.text(), old = html.replace(',"flag":"top-left"', "")
      await route.fulfill({ response, body: older ? old : html })
      if (older) assert.notEqual(old, html)
    })
    let older
    for (const [flag, x, y] of [[undefined, edge, edge], ["top-left", edge, edge], ["top", 400, edge], ["bottom-left", edge, bottom], ["bottom-right", right, bottom]]) {
      older = !flag
      const other = await share(["quiver"], { home, flag })
      const { page, shoot, advance, touch } = await open("quiver", other.url)
      await touch()
      await advance(3)
      if (flag) await shoot(`flag-${flag}.png`)
      assert.deepEqual(await page.locator("#mark").boundingBox(), { x, y, width: 44, height: 44 }, flag)
      await page.tap("#mark")
      await page.tap("#say .back")
      await page.close()
      await other.close()
    }
    assert.deepEqual(errors, [])
    await context.close()
  },
  async "a tab that dies without a word"() {
    const { context, open } = await phone(), { page, advance } = await open("archery"), before = (await runsOf("archery")).runs.length
    await page.evaluate(() => { for (const type of ["pagehide", "visibilitychange"]) addEventListener(type, event => event.stopImmediatePropagation(), true) })
    await advance(50)
    await sleep(4 * SOON)
    assert.equal((await runsOf("archery")).runs.length, before, "a page that was only opened is no run")
    await page.keyboard.press("Space")
    await advance(20)
    const runs = await arrived("archery", "a copy of a run that goes on", runs => runs.length === before + 1)
    assert.deepEqual([runs.at(-1).left, runs.at(-1).over, runs.at(-1).verified], [false, false, true])
    await context.close()
  },
  async "a run without a network"() {
    const { context, open } = await phone(), { page, advance } = await open("archery"), before = (await runsOf("archery")).runs.length
    let refused = 0
    await context.route("**/run", route => { refused++; return route.abort() })
    await page.keyboard.press("Space")
    await advance(40)
    await until("a failed copy", () => refused > 1)
    assert.equal((await runsOf("archery")).runs.length, before)
    await context.unroute("**/run")
    assert.ok((await arrived("archery", "the copy after that", runs => runs.length === before + 1)).at(-1).verified)
    assert.equal(await page.isVisible("#failure"), false)
    await context.close()
  },
  async "a game that stops"() {
    writeFileSync(source, fault)
    try {
      const { context, open } = await phone(), { page, advance } = await open("archery"), before = (await runsOf("archery")).runs.length
      await advance(10)
      await page.keyboard.down("Space")
      await advance(60)
      assert.equal(await page.isVisible("#failure"), true)
      const last = (await arrived("archery", "the run that stopped", runs => runs.length > before && runs.at(-1).error)).at(-1)
      assert.equal(last.stopped?.at, last.inputs - 1, "a replay must stop at the same input")
      assert.equal(last.current, true)
      writeFileSync(source, original)
      assert.equal((await runsOf("archery")).runs.at(-1).current, false, "the rules have changed since")
      await sleep(4 * SOON)
      await page.goto("about:blank")
      await arrived("archery", "the last copy", runs => runs.at(-1).left)
      assert.ok((await runsOf("archery")).runs.at(-1).error, "a later copy must still say what happened")
      assert.match(await textOf("archery"), /the game stopped[^]*A replay stops there too, at input \d+/)
      await context.close()
    } finally { writeFileSync(source, original) }
  },
  async "a run longer than a recording"() {
    const { context, open } = await phone(), { page, advance } = await open("archery"), before = (await runsOf("archery")).runs.length
    await page.keyboard.press("Space")
    for (let i = 0; i < 25; i++) await advance(HOUR / 24, 4)
    await page.goto("about:blank")
    const last = (await arrived("archery", "the full recording", runs => runs.length > before && runs.at(-1).left)).at(-1)
    assert.deepEqual([last.inputs, last.verified], [HOUR, true])
    await context.close()
  },
  async "a mark in practice"() {
    // This loss offers practice. Its inputs go in through the same page that a person uses.
    const { context, open } = await phone(), { page, advance } = await open("riftfall")
    await page.keyboard.press("Enter")
    await advance(30)
    for (let i = 0; i < 80 && !(await runsOf("riftfall")).runs.at(-1)?.ends.length; i++) {
      await page.keyboard.press("Enter")
      await advance(900, 4)
      await sleep(2 * SOON)
    }
    const lost = (await runsOf("riftfall")).runs.at(-1)
    assert.equal(lost.outcome, "loss", "a knight who stands still must lose")
    await page.keyboard.press("Digit1")
    await advance(40)
    await page.tap("#mark")
    await page.tap("#say button:text-is('Confusing')")
    const [{ marks, verified }] = (await arrived("riftfall", "the mark", runs => runs.at(-1).marks.length)).slice(-1)
    assert.deepEqual([marks[0].practice, verified], [true, true])
    await context.close()
  },
}

const names = process.argv.slice(2)
for (const name of names) assert.ok(Object.hasOwn(checks, name), `Choose from ${Object.keys(checks).join(", ")}`)
try {
  for (const [name, check] of Object.entries(checks)) {
    if (names.length && !names.includes(name)) continue
    const started = performance.now()
    await check()
    console.log(`ok  ${name} (${((performance.now() - started) / 1000).toFixed(1)} s)`)
  }
} finally {
  await browser.close()
  await server.close()
}
console.log("Pictures are in " + home)

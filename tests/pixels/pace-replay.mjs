// node tests/pixels/pace-replay.mjs [--browser]
// Time a recording in the Mac player and on a phone page, which asks for the right side of a phone and of nothing else.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { readGame } from "../../tools/export/project.mjs"
import { root } from "../../tools/pixels/build.mjs"
import { serve, summarize } from "../../tools/pixels/pace.mjs"
import { loadPlaywright } from "../../tools/pixels/pictures.mjs"

process.chdir(root)
const dir = join(root, ".rend/qa/pace-replay"), file = join(dir, "run.fox")
mkdirSync(dir, { recursive: true })
execFileSync("./rend", ["playtest", "foxfire", "--policy", "pilot", "--seed", "3", "--save", file], { stdio: "ignore" })
const tape = readFileSync(file), refused = args => { try { execFileSync("./rend", ["pace", ...args], { stdio: "pipe" }); return "" } catch (error) { return error.stderr.toString() } }
assert.match(refused(["foxfire", "--replay", file, "--on", "mac"]), /quads/)
if (process.platform === "darwin" && process.arch === "arm64" && !process.argv.includes("--browser")) {
  const overload = join(dir, "overload.sparks")
  execFileSync("./rend", ["playtest", "particles", "--policy", "overload", "--seed", "1", "--save", overload], { stdio: "ignore" })
  const before = readFileSync(overload)
  const [report] = JSON.parse(execFileSync("./rend", ["pace", "particles", "--on", "mac", "--seconds", "1", "--replay", overload, "--json"]))
  assert.equal(report.on, "mac")
  assert.ok(report.pictures > 0 && report.replay.ticks > 0 && report.replay.ticks < 3600)
  assert.ok(report.quads.least > 1200, "the default bot has fewer than a thousand draws")
  assert.equal(report.surfaceChanges[0][0], 0)
  assert.equal(report.surfaceChanges.at(-1)[1], report.surfaceLimit)
  assert.ok(report.allowedThree >= 0 && report.allowedThree <= report.pictures)
  assert.deepEqual(readFileSync(overload), before)
  console.log("The Mac measured the recorded particle overload and checked its last world")
}
let found
const project = readGame("foxfire"), server = await serve(project, answer => { found = answer; return "Thank you" }, async () => "", { seconds: 1, tape })
const { chromium } = await loadPlaywright(), browser = await chromium.launch({ args: ["--disable-gpu"] })
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true }), page = await context.newPage()
  await page.addInitScript(() => {
    Element.prototype.requestFullscreen = async () => { throw Error("not here") } // a full screen cannot turn
    // A slow browser crosses the three-second warm-up at 3.6 seconds. Measure a full second after that.
    const frame = window.requestAnimationFrame.bind(window)
    let now = 0
    window.requestAnimationFrame = callback => frame(() => callback(now += 900))
  })
  await page.goto(server.url + "#test")
  assert.doesNotMatch(page.url(), /demo|seed/)
  await page.getByRole("button", { name: "Tap to measure" }).tap()
  await page.getByText("Please hold the phone sideways.").waitFor()
  const played = await page.evaluate(async () => {
    for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame)
    return window.rendTest.stats().played
  })
  assert.equal(played, 0, "the recording must wait for the phone to turn")
  await page.setViewportSize({ width: 780, height: 390 })
  await page.getByText("Thank you").waitFor({ timeout: 60_000 })
  assert.ok(summarize(found).pictures > 0 && found.size[0] > found.size[1], JSON.stringify(found.size))
  assert.ok(summarize(found).seconds >= 1, "a slow warm-up must leave a full measurement interval")
  const answer = found
  assert.ok(answer.replay.ticks > 0 && Number.isInteger(answer.replay.hash))
  for (const replay of [null, { ...answer.replay, ticks: 0 }, { ...answer.replay, hash: (answer.replay.hash ^ 1) >>> 0 }]) {
    const reply = await fetch(new URL("/result", server.url), { method: "POST", body: JSON.stringify({ ...answer, replay }) })
    assert.equal(reply.status, 400)
    assert.equal(found, answer, "never count an unverified replay")
  }
  // Nobody turns the screen of a computer, whatever the shape of its window.
  found = undefined
  const desk = await browser.newPage({ viewport: { width: 390, height: 780 } })
  await desk.goto(server.url)
  await desk.getByText("Thank you").waitFor({ timeout: 60_000 })
  assert.ok(summarize(found).pictures > 0)
} finally { await browser.close(); server.close(); rmSync(dir, { recursive: true, force: true }) }
console.log("The recorded run was measured on a phone's page")

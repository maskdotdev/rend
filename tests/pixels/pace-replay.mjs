// node tests/pixels/pace-replay.mjs
// Time a recording in the Mac player and on a phone page, including turning the phone.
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
if (process.platform === "darwin" && process.arch === "arm64") {
  const overload = join(dir, "overload.sparks")
  execFileSync("./rend", ["playtest", "particles", "--policy", "overload", "--seed", "1", "--save", overload], { stdio: "ignore" })
  const before = readFileSync(overload)
  const [report] = JSON.parse(execFileSync("./rend", ["pace", "particles", "--on", "mac", "--seconds", "1", "--replay", overload, "--json"]))
  assert.equal(report.on, "mac")
  assert.ok(report.pictures > 0 && report.replay.ticks > 0 && report.replay.ticks < 3600)
  assert.ok(report.quads.least > 1200, "the default bot has fewer than a thousand draws")
  assert.deepEqual(readFileSync(overload), before)
  console.log("The Mac measured the recorded particle overload and checked its last world")
}
let found
const project = readGame("foxfire"), server = await serve(project, answer => { found = answer; return "Thank you" }, async () => "", { seconds: 1, tape })
const { chromium } = await loadPlaywright(), browser = await chromium.launch({ args: ["--disable-gpu"] })
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true }), page = await context.newPage()
  await page.addInitScript(() => { Element.prototype.requestFullscreen = async () => { throw Error("not here") } }) // a full screen cannot turn
  await page.goto(server.url)
  assert.doesNotMatch(page.url(), /demo|seed/)
  await page.getByRole("button", { name: "Tap to measure" }).tap()
  await page.getByText("Please hold the phone sideways.").waitFor()
  await page.setViewportSize({ width: 780, height: 390 })
  await page.getByText("Thank you").waitFor({ timeout: 60_000 })
  assert.ok(summarize(found).pictures > 0 && found.size[0] > found.size[1], JSON.stringify(found.size))
} finally { await browser.close(); server.close(); rmSync(dir, { recursive: true, force: true }) }
console.log("The recorded run was measured on a phone's page")

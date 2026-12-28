// node tests/pixels/pace-replay.mjs
// The page of ./rend pace with a recording: it asks for the right side of a phone and of nothing else, draws the recorded run and sends its rows.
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
assert.match(refused(["foxfire", "--replay", file, "--on", "mac"]), /own bot/)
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
  // Nobody turns the screen of a computer, whatever the shape of its window.
  found = undefined
  const desk = await browser.newPage({ viewport: { width: 390, height: 780 } })
  await desk.goto(server.url)
  await desk.getByText("Thank you").waitFor({ timeout: 60_000 })
  assert.ok(summarize(found).pictures > 0)
} finally { await browser.close(); server.close(); rmSync(dir, { recursive: true, force: true }) }
console.log("The recorded run was measured on a phone's page")

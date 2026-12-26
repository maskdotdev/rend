// Operate only the public preview and live commands. These checks use real
// application windows. No test hook reads or changes a game's private state.
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { catalog } from "../../tools/pixels/catalog.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
process.chdir(root)
mkdirSync(".rend/qa", { recursive: true })
const args = process.argv.slice(2), web = args[0] === "--web"
if (web) args.shift()
const games = catalog()
for (const name of args) assert(games.some(g => name === g.name), "Unknown game " + name)
const require = createRequire(import.meta.url)
const { chromium } = require(require.resolve("playwright", { paths: [join(root, ".rend/qa"), root] }))
const run = promisify(execFile)
const cli = async (...args) => JSON.parse((await run("./rend", args, { timeout: 120000 })).stdout)

async function play(game, browser) {
  const { name, controls, bindings, width, height, renderer } = game
  const dir = mkdtempSync(".rend/qa/live-")
  const target = web ? "web" : "both", seed = "12"
  const child = spawn("./rend", ["dev", name, "--paused", "--target", target, "--no-open", "--seed", seed],
    { env: { ...process.env, REND_PREVIEW_QA: "1" }, stdio: ["ignore", "pipe", "inherit"] })
  const live = async (...args) => (await cli("live", name, ...args, "--pid", String(child.pid))).clients
  const page = await browser.newPage()
  page.on("pageerror", error => console.error(name, "page error", error))
  // Window visibility belongs to the host. A covered Mac and a visible tab
  // still have to agree on the entire simulation, including its pause state.
  function simulation({ suspended, ...state }) {
    assert.equal(typeof suspended, "boolean")
    return state
  }
  function same(receipts) {
    const expected = simulation(receipts.web)
    assert.equal(expected.seed, Number(seed))
    if (!web) {
      const { image: a, ...left } = simulation(receipts.macos), { image: b, ...right } = expected
      assert.deepEqual(left, right)
      if (a && b && renderer === "pixels") assert.deepEqual(readFileSync(a), readFileSync(b))
    }
    return expected
  }
  try {
    let address
    const reader = createInterface({ input: child.stdout })
    reader.on("line", line => {
      if (line.startsWith("http://")) address = line
      if (line.includes("kept the running game")) console.error(line)
    })
    const deadline = Date.now() + 180000
    while (!address && child.exitCode === null && Date.now() < deadline) await sleep(50)
    assert(address, "The preview failed to start")
    await page.goto(address)
    await page.waitForFunction(() => !!document.getElementById("preview"))
    const first = same(await live("status"))
    assert(first.paused && first.inputs === 0)
    if (!web) {
      // A running second client must not let the first advance alone.
      await live("resume", "--target", "web")
      await assert.rejects(live("step", "2"), /Pause before/)
      assert.deepEqual(simulation((await live("status", "--target", "macos")).macos), first)
      assert.deepEqual(same(await live("reset")), first)
    }
    await assert.rejects(live("return"), /no original/)
    await assert.rejects(live("step", "601"), /600/)
    await assert.rejects(live("step", "--keys", "unknown"), /Unknown key/)
    const pick = String(controls.primary || Object.values(bindings)[0] || 0)
    const point = Math.floor(width / 2) + "," + Math.floor(height / 2)
    const early = same(await live("step", "2", "--keys", pick, "--point", point))
    assert.equal(early.inputs, 2)
    const checkpoint = same(await live("checkpoint"))
    assert.equal(checkpoint.checkpoint.hash, early.hash)
    const end = same(await live("step", "7", "--keys", "none"))
    const checked = same(await live("verify", "--out", dir))
    assert(checked.verified && end.inputs === 9 && end.hash === checked.hash)
    assert(readFileSync(checked.image).length > 60)
    const original = join(dir, "original"), after = join(dir, "returned"), branch = join(dir, "branch")
    same(await live("record", "--save", original))
    const opened = same(await live("branch"))
    assert(opened.branch && opened.hash === early.hash && opened.original.hash === end.hash)
    await assert.rejects(live("checkpoint"), /Return from/)
    same(await live("step", "5", "--keys", pick))
    const fork = same(await live("record", "--save", branch))
    assert.equal(fork.inputs, 7)
    assert.equal((await cli("replay", name, branch)).hash, fork.hash)
    const back = same(await live("return"))
    assert(!back.branch && back.inputs === 9 && back.hash === end.hash)
    same(await live("record", "--save", after))
    assert.deepEqual(readFileSync(after), readFileSync(original))
    const resumed = await live("resume")
    for (const client of Object.values(resumed)) assert(!client.paused && client.inputs === back.inputs)
    await assert.rejects(live("step", "--target", "web"), /Pause before/)
    // A command can finish before a busy display has scheduled a single frame.
    // Require observed progress on each clock before testing the next pause.
    const until = Date.now() + 20000
    let running = await live("status")
    while (Object.values(running).some(client => client.suspended || client.inputs <= back.inputs) && Date.now() < until) {
      await sleep(100)
      running = await live("status")
    }
    for (const [player, client] of Object.entries(running)) {
      assert(!client.suspended, name + " " + player + " window was covered during the clock check")
      assert(!client.paused && client.inputs > back.inputs, name + " " + player + " clock did not advance after resume")
    }
    for (const [player, client] of Object.entries(await live("pause"))) {
      assert(client.paused && client.inputs >= running[player].inputs, name + " " + player + " failed to pause")
    }
    assert.deepEqual(same(await live("reset")), first)
    console.log(name + " • " + renderer + " • live clocks, frame, verified checkpoint, branch and byte-identical return")
  } finally {
    await page.close()
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "exit")
      child.kill()
      const timer = setTimeout(() => child.kill("SIGKILL"), 10000)
      await closed
      clearTimeout(timer)
    }
    rmSync(dir, { recursive: true, force: true })
  }
}
const browser = await chromium.launch()
try {
  for (const game of games) if (!args.length || args.includes(game.name)) await play(game, browser)
} finally { await browser.close() }

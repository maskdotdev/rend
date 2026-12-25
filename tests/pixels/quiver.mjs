// An agent loses a seed in Quiver, then a fork one tick before its first shot wins it. The public
// commands record all three runs. With --live, a signed Mac window and two browsers replay them and
// repeat the fork from real clicks and keys. Every client must write the same tape, byte for byte.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs, promisify } from "node:util"
import { readProject } from "../../tools/export/project.mjs"
import { native, root, wasm, web } from "../../tools/pixels/build.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { tapeCodec } from "../../tools/pixels/tape.mjs"

const { live } = parseArgs({ options: { live: { type: "boolean" } } }).values
const SEED = 2 // the still first ring falls to either agent, the moving ones only to lead
const exec = promisify(execFile)
process.chdir(root)
const project = readProject("quiver"), codec = tapeCodec(project), space = project.bindings.Space
mkdirSync(".rend/qa/runs", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/runs/quiver-"))
const file = name => join(dir, name + ".qvr")
const rend = async (...args) => JSON.parse((await exec("./rend", args.map(String))).stdout)

/** Waits for all the work, so that a failure never leaves a window or browser behind. */
async function together(work) {
  const results = await Promise.allSettled(work)
  const errors = results.filter(result => result.status === "rejected").map(result => result.reason)
  if (errors.length) throw errors.length > 1 ? new AggregateError(errors) : errors[0]
  return results.map(result => result.value)
}

async function headless() {
  await wasm(project, true) // once, before the commands share it
  const play = policy => rend("playtest", "quiver", "--policy", policy, "--seed", SEED, "--save", file(policy))
  const [snap, lead] = await together([play("snap"), play("lead")])
  assert.equal(snap.outcome, "loss")
  assert.ok(snap.metrics.hits < 3)
  assert.equal(lead.outcome, "win")
  assert.equal(lead.metrics.hits, 3)

  const original = readFileSync(file("snap")), tape = codec.openTape(original)
  let release = 1
  while (tape.at(release)[0] || !tape.at(release - 1)[0]) release++
  const at = release - 1
  const branch = await rend("fork", "quiver", file("snap"), "--at", at, "--keys", "none", "--policy", "lead",
    "--save", file("branch"))
  assert.equal(branch.outcome, "win")
  assert.equal(branch.parent, snap.hash)
  assert.deepEqual([branch.at.tick, branch.at.input, branch.at.replacement, branch.at.metrics.shots],
    [at, [space, 0, 0], [0, 0, 0], 0])
  assert.ok(original.equals(readFileSync(file("snap"))), "The fork changed its parent")
  const forked = codec.openTape(readFileSync(file("branch")))
  for (let i = 0; i < at; i++) assert.deepEqual(forked.at(i), tape.at(i))

  const damaged = Buffer.from(original)
  damaged[damaged.length - 1] ^= 1
  writeFileSync(file("damaged"), damaged)
  const runs = { snap, lead, branch }
  await together([
    ...Object.entries(runs).map(async ([name, run]) => {
      const again = await rend("replay", "quiver", file(name))
      assert.deepEqual([again.verified, again.outcome, again.metrics, again.inputs, again.hash],
        [true, run.outcome, run.metrics, run.inputs, run.hash])
    }),
    assert.rejects(rend("replay", "quiver", file("damaged")), /checksum/),
  ])
  return { at, runs }
}

// Compares the surfaces a window showed, each at its exact subframe, with the Wasm module.
async function checkSurfaces(folder, tape) {
  const world = await machine(project, true)
  world.reset(tape.seed, tape.profile, tape.version)
  const shots = readdirSync(folder).filter(name => name.endsWith(".bgra"))
    .map(name => name.match(/\d+/g).map(Number)).sort(([a], [b]) => a - b)
  assert.equal(shots.at(-1)[0], tape.length)
  let tick = 0
  for (const [input, alpha] of shots) {
    while (tick < input) world.tick(...tape.at(tick++))
    const name = `${input}-${alpha}.bgra`
    assert.ok(world.draw(alpha, true).equals(readFileSync(join(folder, name))), `Mac and Wasm differ in ${name}`)
  }
  return shots.length
}

async function mac(app, { at }) {
  const exe = join(app, "Contents/MacOS", project.title)
  // A replay of each agent, and the losing replay with the fork played into it.
  const sessions = [["snap", "snap"], ["lead", "lead"], ["fork", "snap", "branch"]]
  return Object.fromEntries(await together(sessions.map(async ([name, source, branch], slot) => {
    const folder = join(dir, "mac-" + name)
    mkdirSync(folder)
    const env = { ...process.env, QUIVER_PROOF: folder, QUIVER_SLOT: String(slot) }
    delete env.QUIVER_BRANCH
    if (branch) Object.assign(env, { QUIVER_BRANCH: file(branch), QUIVER_AT: String(at) })
    await exec(exe, ["--replay", file(source)], { env, timeout: 60000, killSignal: "SIGKILL" })
    const expected = readFileSync(file(branch ?? source))
    assert.ok(expected.equals(readFileSync(join(folder, "mac.qvr"))), `The Mac recorded another ${name}`)
    return [name, { surfaces: await checkSurfaces(folder, codec.openTape(expected)) }]
  })))
}

// The page runs unmodified. Only its animation clock is ours, so no step waits for a display.
async function browser(engine, name, pages, { at }) {
  const instance = await engine.launch({ headless: true })
  try {
    const context = await instance.newContext({ viewport: { width: project.width * 2, height: project.height * 2 } })
    const errors = [], page = await context.newPage()
    await context.route(/^https?:/, route => { errors.push(route.request().url()); return route.abort() })
    page.on("pageerror", error => errors.push(error.message))
    await page.addInitScript(() => {
      let next, now = 100
      window.requestAnimationFrame = callback => { next = callback; return 1 }
      window.cancelAnimationFrame = () => { next = null }
      window.advance = ticks => {
        for (; ticks > 0; ticks--) {
          if (!next) throw Error(document.getElementById("failure").textContent)
          next(now += 1000 / 60)
        }
      }
    })
    const advance = ticks => page.evaluate(ticks => window.advance(ticks), ticks)
    const stats = () => page.evaluate(() => window.quiver.stats())
    async function open(source) {
      await page.goto(pathToFileURL(pages[source]).href + "?test")
      await page.waitForFunction(() => window.quiver || !document.getElementById("failure").hidden, null, { polling: 30 })
      assert.equal(await page.locator("#failure").textContent(), "")
      await advance(1) // the first frame only starts the clock
    }
    async function finish(label, source) {
      const expected = readFileSync(file(source)), tape = codec.openTape(expected)
      const state = await page.evaluate(() => {
        const { width, height } = document.getElementById("game")
        const { data } = document.getElementById("game").getContext("2d").getImageData(0, 0, width, height)
        return { world: Array.from(window.quiver.snapshot()), pixels: Array.from(new Uint32Array(data.buffer)) }
      })
      assert.equal(codec.worldHash(Uint32Array.from(state.world)), tape.finalHash)
      const world = await machine(project, true)
      world.reset(tape.seed, tape.profile, tape.version)
      for (let i = 0; i < tape.length; i++) world.tick(...tape.at(i))
      assert.ok(world.draw(256).equals(Buffer.from(Uint32Array.from(state.pixels).buffer)), `${name} drew another ${label}`)
      const download = page.waitForEvent("download", { timeout: 10000 })
      await page.keyboard.press("KeyV")
      const saved = join(dir, `${name}-${label}.qvr`)
      await (await download).saveAs(saved)
      assert.ok(expected.equals(readFileSync(saved)), `${name} recorded another ${label}`)
      await page.screenshot({ path: join(dir, `${name}-${label}.png`) })
    }

    for (const source of ["snap", "lead"]) {
      await open(source)
      await advance(codec.openTape(readFileSync(file(source))).length)
      assert.equal((await stats()).watching, false)
      await finish(source, source)
    }

    await open("snap")
    await advance(at)
    assert.deepEqual([(await stats()).watching, (await stats()).played], [true, at])
    await page.mouse.click(0, 0) // the agent's pointer stays in this corner
    assert.equal((await stats()).watching, false)
    const branch = codec.openTape(readFileSync(file("branch")))
    for (let tick = at, held = false; tick < branch.length;) {
      const down = branch.at(tick)[0] === space
      if (down !== held) await page.keyboard[down ? "down" : "up"]("Space")
      held = down
      let end = tick + 1
      while (end < branch.length && (branch.at(end)[0] === space) === down) end++
      await advance(end - tick)
      tick = end
    }
    await finish("fork", "branch")
    assert.deepEqual(errors, [])
    return { version: instance.version() }
  } finally { await instance.close() }
}

const [report, app] = await together([headless(),
  live && native(project, { qa: true, qaHeader: "tests/pixels/quiver_qa.h" })])
if (live) {
  const { resolve } = createRequire(import.meta.url)
  const playwright = (await import(pathToFileURL(resolve("playwright", { paths: [join(root, ".rend/qa"), root] })).href)).default
  const page = source => web(project, { tape: readFileSync(file(source)) })
  const [snap, lead] = await together([page("snap"), page("lead")])
  const [macos, chromium, webkit] = await together([mac(app, report),
    ...["chromium", "webkit"].map(name => browser(playwright[name], name, { snap, lead }, report))])
  Object.assign(report, { macos, chromium, webkit })
}
writeFileSync(join(dir, "evidence.json"), JSON.stringify(report, null, 2) + "\n")
console.log(JSON.stringify(report))
console.log(`Quiver ${live ? "matched on Mac, Chromium and WebKit" : "passed headlessly"}. Evidence is in ${dir}`)

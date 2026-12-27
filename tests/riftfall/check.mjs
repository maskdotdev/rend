import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { artwork, native, project, web, wasm } from "../../tools/riftfall/build.mjs"
import { machine, openTape, play, worldHash } from "../../tools/riftfall/world.mjs"
import { browsers } from "./browser.mjs"
import { contracts } from "./contracts.mjs"
import { checkEmbedding } from "./embed.mjs"
import { checkLastLight, fixture } from "./last-light.mjs"
import { macSessions } from "./native.mjs"
import { uncapped } from "./uncapped.mjs"

const usage = `./tools/check-riftfall [--live [--target both|web|native] [--full] [--performance]]
                       [--renderer pixels|quads] [--trials N] [--uncapped] [--evidence DIR]
./tools/check-riftfall --verify RUN_DIR

Default checks use the compiled Blood rules, Wasm and CLI without opening a window.
Uncapped checks two offscreen Pixels frames per input against WebAssembly.
Live checks both renderers unless selected with --renderer. Each has its own receipt.
Live adds both offline browsers and, on Apple silicon, a series of signed Mac windows.
Full plays the duelist to victory in real time and finishes Eclipse on Mac. Performance adds the
uncapped check and a 120 Hz timing run without screenshots. Keep windows visible.`
const { values: opts } = parseArgs({ options: {
  live: { type: "boolean" }, full: { type: "boolean" }, performance: { type: "boolean" },
  evidence: { type: "string" }, verify: { type: "string" }, target: { type: "string" },
  trials: { type: "string" }, uncapped: { type: "boolean" }, help: { type: "boolean", short: "h" },
} })
if (opts.help) { console.log(usage); process.exit(0) }
const mac = process.platform === "darwin" && process.arch === "arm64"
const record = opts.verify === undefined
function directory(parent) {
  mkdirSync(parent, { recursive: true })
  return mkdtempSync(join(resolve(parent), "riftfall-"))
}
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex")
const json = path => JSON.parse(readFileSync(path, "utf8"))

function inventory(dir) {
  // Keep hashes for browser screenshots too. A receipt can be checked locally
  // for drift. It cannot attest to the integrity of the machine that wrote it.
  const files = {}
  for (const name of readdirSync(dir, { recursive: true }).sort()) {
    if (basename(name) === ".DS_Store") continue
    const path = join(dir, name)
    if (name !== "receipt.json" && statSync(path).isFile()) files[name] = digest(path)
  }
  return files
}

async function identity(live) {
  const result = { wasm: digest(await wasm()) }
  if (live) result.art = digest(await artwork())
  return result
}

async function checkBudget(dir, target) {
  const sizes = {}
  if (target !== "native") {
    for (const [name, options] of Object.entries({
      offlineHtml: {}, demoHtml: { demo: true },
      lastLightHtml: { tape: fixture("46-loss"), rematch: true },
      turnHtml: { tape: fixture("all-three"), rematch: true },
    })) {
      sizes[name] = statSync(await web(options)).size
      assert.ok(sizes[name] < 1_000_000, name + " exceeded the 1 MB standalone budget")
    }
  }
  if (target !== "web") {
    const app = await native()
    execFileSync("codesign", ["--verify", "--deep", "--strict", app])
    const files = readdirSync(app, { recursive: true }).map(n => statSync(join(app, n)))
    sizes.macInstalled = files.filter(f => f.isFile()).reduce((total, f) => total + f.size, 0)
    assert.ok(sizes.macInstalled < 1280 * 1024, "1.25 MiB installed Mac budget")
    const zip = join(dir, "Riftfall-Mac.zip")
    execFileSync("zip", ["-X9rq", zip, basename(app)], { cwd: resolve(app, "..") })
    sizes.macZip = statSync(zip).size
    assert.ok(sizes.macZip < 1_000_000, "1 MB Mac ZIP budget")
  }
  console.log("Bytes", sizes)
  return sizes
}

async function portableProof(dir, report) {
  const world = await machine()
  const test = file => play(world, { replay: openTape(readFileSync(join(dir, file))) })
  const { sample, tape, branch, search } = report.contracts
  assert.equal(test("agent/" + tape).hash, sample.hash)
  assert.equal(test("agent/" + branch.tape).hash, branch.hash)
  assert.equal(test("agent/" + search.tape).hash, search.best.hash)
  const contestants = []
  if (report.mac && report.full) contestants.push("mac/campaign/native.rfr")
  if (report.performance) contestants.push("mac/pace/native.rfr")
  if (report.browser) {
    for (const name of ["chromium", "webkit"]) {
      const evidence = json(join(dir, name, "evidence.json"))
      assert.deepEqual(evidence, report.browser[name])
      assert.equal(evidence.replay.hash, sample.hash)
      assert.equal(evidence.replay.inputs, sample.inputs)
      assert.equal(evidence.manual.hash, test(name + "/keyboard.rfr").hash)
      assert.equal(test(name + "/profile.rfr").bank, 60)
      if (evidence.garden) {
        assert.equal(evidence.garden.hash, test("agent/conservatory.rfr").hash)
        assert.ok(evidence.garden.wasmBytes <= 7 << 20, "7 MiB Wasm dungeon budget")
      }
      if (evidence.profile.rematch) {
        const garden = test(name + "/conservatory.rfr")
        assert.equal(garden.challenge, "bloom-conservatory-eclipse")
        assert.equal(garden.hash, evidence.profile.rematch)
      }
      const fall = test(name + "/fall.rfr")
      assert.equal(fall.hash, evidence.practice.original)
      assert.equal(fall.inputs, evidence.practice.recorded)
      assert.equal(fall.mode, "loss")
      assert.equal(test(name + "/fresh.rfr").hash, evidence.practice.fresh)
      assert.ok(readFileSync(join(dir, name, "fall.rfr")).equals(readFileSync(join(dir, name, "during-victory.rfr"))))
      for (const run of ["left-before", "left-after"]) {
        assert.ok(fixture(run).equals(readFileSync(join(dir, name, run + ".rfr"))))
      }
      assert.deepEqual(evidence.echo, { hp: 2, kills: 2, seed: 3 })
      assert.ok(evidence.replay.wasmBytes <= 7 << 20, "7 MiB Wasm linear memory budget")
      if (report.full) {
        const file = name + "/duelist.rfr"
        assert.equal(test(file).hash, evidence.demo.hash)
        contestants.push(file)
      }
    }
  }
  if (contestants.length) {
    // Result screens last as long as the player waits. Compare every input
    // through the first victorious tick, including all four draft delays.
    const tapes = contestants.map(file => openTape(readFileSync(join(dir, file))))
    for (const tape of tapes) assert.deepEqual([tape.seed, tape.profile], [1, 0])
    world.reset(1, 0)
    let input = 0
    for (; world.s[0] !== 5; input++) {
      const expected = tapes[0].at(input)
      for (let i = 1; i < tapes.length; i++) {
        assert.deepEqual(tapes[i].at(input), expected, contestants[i] + " differs at input " + input)
      }
      world.tick(...expected)
    }
    assert.ok(world.s[77] >= 10)
    const verdict = { inputs: input, ticks: world.s[3], perfectDodges: world.s[77],
      kills: world.s[32], hash: worldHash(world.s), recordings: contestants.length }
    if (record) report.victory = verdict
    else assert.deepEqual(verdict, report.victory)
    console.log("Duelist at victory", JSON.stringify(verdict))
  }
}

async function verify(dir) {
  const report = json(join(dir, "receipt.json"))
  assert.equal(report.version, 1)
  assert.equal(report.renderer ?? "pixels", project.renderer, "Different renderer")
  assert.deepEqual(report.files, inventory(dir), "Evidence files changed")
  assert.deepEqual(report.build, await identity(report.live || report.uncapped), "Build changed since capture")
  await portableProof(dir, report)
  if (report.uncapped) {
    const path = join(dir, "agent", report.contracts.tape)
    assert.deepEqual(await uncapped(dir, path, false), report.uncapped)
    if (report.garden) assert.deepEqual(await uncapped(join(dir, "garden"), join(dir, "agent/conservatory.rfr"), false, true), report.garden)
  }
  if (report.mac) {
    const sessions = await macSessions(join(dir, "mac"), { record: false, full: report.full, performance: report.performance })
    assert.deepEqual(sessions, report.mac)
  }
  console.log("Reproduced recorded worlds and checked the saved evidence in", dir)
}

async function main() {
  if (!record) {
    if (Object.keys(opts).length !== 1) throw Error("Use --verify on its own")
    return verify(resolve(opts.verify))
  }
  const live = !!opts.live
  const target = opts.target ?? (mac ? "both" : "web")
  const full = !!opts.full || !!opts.performance
  const performance = !!opts.performance
  const count = opts.trials ?? "0"
  if ((!live && (opts.target || full)) || (performance && target === "web") ||
      !["web", "native", "both"].includes(target) || !/^\d+$/.test(count) ||
      Number(count) > 100000 || (opts.trials && Number(count) === 0)) throw Error(usage)
  const dir = directory(opts.evidence || ".rend/qa/milestone-10")
  console.log("Evidence", dir)
  const report = { version: 1, renderer: project.renderer, live, full, performance }
  const run = (...args) => execFileSync("./rend", args.map(String), { encoding: "utf8" })
  execFileSync("./rend", ["blood", "test", "riftfall", "--format=compact"], { stdio: "inherit" })
  if (project.renderer === "quads") {
    execFileSync(process.execPath, ["tests/riftfall/renderers.mjs"], { stdio: "inherit" })
  }
  await checkEmbedding()
  await checkLastLight()
  const agent = join(dir, "agent")
  mkdirSync(agent)
  report.contracts = await contracts(agent)
  const { checks, sample, tape, search } = report.contracts
  console.log(checks, "checks,", sample.inputs, "inputs,", search.paths, "paths,", search.avoided, "shared steps")
  const render = performance || !!opts.uncapped
  report.build = await identity(live || render)
  if (Number(count)) {
    report.trials = JSON.parse(run("riftfall", "playtest", "--trials", count))
    assert.equal(report.trials.unfinished, 0)
    console.log("Agent", JSON.stringify(report.trials))
    report.duelist = JSON.parse(run("riftfall", "playtest", "--policy", "duelist", "--trials", count))
    assert.equal(report.duelist.unfinished, 0)
    console.log("Duelist", JSON.stringify(report.duelist))
  }
  if (render) {
    report.uncapped = await uncapped(dir, join(agent, tape), true)
    console.log("Offscreen Pixels", JSON.stringify(report.uncapped))
    const garden = join(dir, "garden")
    mkdirSync(garden)
    report.garden = await uncapped(garden, join(agent, "conservatory.rfr"), true, true)
    console.log("Offscreen Pixels · Bloom Conservatory", JSON.stringify(report.garden))
  }
  if (live) {
    report.bytes = await checkBudget(dir, target)
    if (target !== "web") report.mac = await macSessions(join(dir, "mac"), { record, full, performance })
    if (target !== "native") report.browser = await browsers(dir, readFileSync(join(agent, tape)), { full })
  }
  assert.deepEqual(await identity(live || render), report.build, "Game changed during checks")
  await portableProof(dir, report)
  report.files = inventory(dir)
  writeFileSync(join(dir, "receipt.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" })
  console.log("Passed · ./tools/check-riftfall --verify", dir)
}

main().catch(e => { console.error(e); process.exitCode = 1 })

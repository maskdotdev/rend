import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { artwork, native, web, wasm } from "../../tools/riftfall/build.mjs"
import { machine, openTape, play } from "../../tools/riftfall/world.mjs"
import { browsers } from "./browser.mjs"
import { contracts } from "./contracts.mjs"
import { checkEmbedding } from "./embed.mjs"
import { macSessions } from "./native.mjs"

const usage = `./tools/check-riftfall [--live [--target both|web|native] [--full] [--performance]]
                       [--trials N] [--evidence DIR]
./tools/check-riftfall --verify RUN_DIR

Default checks use the compiled Blood rules, Wasm and CLI without opening a window.
Live adds both offline browsers and, on Apple silicon, a series of signed Mac windows.
Full plays the campaign and Eclipse to completion on Mac. Performance adds a separate
120 Hz timing run with screenshots disabled. Keep the display awake and windows visible.`
const { values: opts } = parseArgs({ options: {
  live: { type: "boolean" }, full: { type: "boolean" }, performance: { type: "boolean" },
  evidence: { type: "string" }, verify: { type: "string" }, target: { type: "string" },
  trials: { type: "string" }, help: { type: "boolean", short: "h" },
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
    const file = await web()
    sizes.offlineHtml = statSync(file).size
    assert.ok(sizes.offlineHtml < 1 << 20, "1 MiB standalone HTML budget")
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
    assert.ok(sizes.macZip < 1 << 20, "1 MiB Mac ZIP budget")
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
  if (report.browser) {
    for (const name of ["chromium", "webkit"]) {
      const evidence = json(join(dir, name, "evidence.json"))
      assert.deepEqual(evidence, report.browser[name])
      assert.equal(evidence.replay.hash, sample.hash)
      assert.equal(evidence.replay.inputs, sample.inputs)
      assert.equal(evidence.manual.hash, test(name + "/keyboard.rfr").hash)
      assert.equal(test(name + "/profile.rfr").bank, 60)
      assert.ok(evidence.replay.wasmBytes <= 8 << 20)
    }
  }
}

async function verify(dir) {
  const report = json(join(dir, "receipt.json"))
  assert.equal(report.version, 1)
  assert.deepEqual(report.files, inventory(dir), "Evidence files changed")
  assert.deepEqual(report.build, await identity(report.live), "Build changed since capture")
  await portableProof(dir, report)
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
  const report = { version: 1, live, full, performance }
  const run = (...args) => execFileSync("./rend", args.map(String), { encoding: "utf8" })
  execFileSync("./rend", ["blood", "test", "riftfall", "--format=compact"], { stdio: "inherit" })
  checkEmbedding()
  const agent = join(dir, "agent")
  mkdirSync(agent)
  report.contracts = await contracts(agent)
  const { checks, sample, tape, search } = report.contracts
  console.log(checks, "checks,", sample.inputs, "inputs,", search.paths, "paths,", search.avoided, "shared steps")
  report.build = await identity(live)
  if (Number(count)) {
    report.trials = JSON.parse(run("riftfall", "playtest", "--trials", count))
    assert.equal(report.trials.unfinished, 0)
    console.log("Agent", JSON.stringify(report.trials))
  }
  if (live) {
    report.bytes = await checkBudget(dir, target)
    if (target !== "web") report.mac = await macSessions(join(dir, "mac"), { record, full, performance })
    if (target !== "native") report.browser = await browsers(dir, readFileSync(join(agent, tape)))
  }
  assert.deepEqual(await identity(live), report.build, "Game changed during checks")
  await portableProof(dir, report)
  report.files = inventory(dir)
  writeFileSync(join(dir, "receipt.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" })
  console.log("Passed · ./tools/check-riftfall --verify", dir)
}

main().catch(e => { console.error(e); process.exitCode = 1 })

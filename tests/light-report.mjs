// Stores light proofs for a stand-in download, then tampers with them. Usage: node --test tests/light-report.mjs
// The rules for the measurements belong to light-proof.mjs. A stand-in sums them here, so they stay opaque.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, beforeEach, test } from "node:test"
import { fileURLToPath } from "node:url"
import { describe, makeProof, PIXELS, verifyProof } from "../benchmarks/light/report.mjs"
import { sha256 } from "../tools/export/project.mjs"
import { projects } from "../tools/export/resolver.mjs"

process.chdir(fileURLToPath(new URL("..", import.meta.url)))
const scratch = mkdtempSync(join(tmpdir(), "rend light report "))
after(() => rmSync(scratch, { recursive: true, force: true }))

const files = [
  { name: "game.wasm", bytes: 9952, sha256: "a".repeat(64) },
  { name: "atlas.r8", bytes: 132096, sha256: "b".repeat(64) },
]
const zip = Buffer.from("a stand-in for the download")
const receipt = {
  format: "rend.export.1", player: "light", file: "Sunskip.zip", sha256: sha256(zip), files,
  memory: projects("light-budget", ["tests/fixtures/sprites"], files),
}
const headless = { bytes: 1 << 20 }
const trials = [5, 7, 6].map(MiB => ({ bytes: MiB << 20 }))
const measure = (memory, headless, trials) => {
  assert.deepEqual(memory, receipt.memory)
  const active = trials.length ? { activeBytes: Math.max(...trials.map(t => t.bytes)) } : {}
  return { headlessBytes: headless.bytes, rounds: 120, ticks: 36000, elapsedNs: 60_000_000, ...active }
}

let folder, release
const write = (path, value) => writeFileSync(path, JSON.stringify(value))
const make = (raw = {}) => makeProof(folder, { pixels: PIXELS, headless, trials, ...raw }, measure)
const store = proof => write(join(folder, "proof.json"), proof)
const verify = options => verifyProof(folder, options, measure)

beforeEach(() => {
  folder = mkdtempSync(join(scratch, "evidence-"))
  release = join(folder, "sunskip/v1/macos-arm64-light")
  mkdirSync(release, { recursive: true })
  writeFileSync(join(release, "Sunskip.zip"), zip)
  write(join(release, "receipt.json"), receipt)
})

test("headless and live proofs replay, and only a live one satisfies --live", () => {
  const live = make()
  store(live)
  assert.deepEqual(verify({ live: true }), live)
  assert.equal(live.mode, "live")
  assert.deepEqual(live.trials, trials)
  assert.ok(!JSON.stringify(live).includes(folder))

  store(make({ trials: [] }))
  assert.equal(verify().mode, "headless")
  assert.throws(() => verify({ live: true }), /headless proof. --live needs 3/)
})

test("a proof cannot be made from other pixels, an incomplete set of trials or a path", () => {
  assert.throws(() => make({ pixels: "0".repeat(64) }), /303 frames hash to 0/)
  for (const some of [trials.slice(1), [...trials, trials[0]], undefined]) assert.throws(() => make({ trials: some }), /expected 3/)
  assert.throws(() => make({ headless: { ...headless, home: "/Users/someone" } }), /must not contain a path/)
})

test("every edit to a stored proof is refused", () => {
  const good = make()
  for (const [edit, message] of [
    [p => { p.format = "rend.light.2" }, /not a rend.light.1 proof/],
    [p => { p.mode = "headless" }, /different mode/],
    [p => { p.trials = [] }, /different mode/],
    [p => { p.trials.pop() }, /Found 2 live trials/],
    [p => { delete p.trials }, /no list of live trials/],
    [p => { p.archive = "0".repeat(64) }, /different archive/],
    [p => { p.pixels.sha256 = "0".repeat(64) }, /303 frames hash to 0/],
    [p => { p.pixels.frames = 302 }, /different pixels/],
    [p => { delete p.pixels }, /303 frames hash to undefined/],
    [p => { p.gates.memory.activeLimitBytes++ }, /different gates/],
    [p => { p.gates.trials = 1 }, /different gates/],
    [p => { p.trials[1].bytes-- }, /different summary/],
    [p => { p.summary.activeBytes-- }, /different summary/],
    [p => { delete p.summary }, /different summary/],
    [p => { p.note = "extra" }, /different note/],
  ]) {
    const proof = structuredClone(good)
    edit(proof)
    store(proof)
    assert.throws(() => verify(), message, String(edit))
  }
  store(null)
  assert.throws(() => verify(), /not a rend.light.1 proof/)
})

test("the proof belongs to one download and this project's budget", () => {
  store(make())
  const other = Buffer.from("another download")
  writeFileSync(join(release, "Sunskip.zip"), other)
  assert.throws(() => verify(), /Sunskip.zip differs from its receipt/)
  write(join(release, "receipt.json"), { ...receipt, sha256: sha256(other) })
  assert.throws(() => verify(), /different archive/)

  writeFileSync(join(release, "Sunskip.zip"), zip)
  const memory = { ...receipt.memory, peakLimitBytes: receipt.memory.peakLimitBytes * 2 }
  write(join(release, "receipt.json"), { ...receipt, memory })
  assert.throws(() => verify(), /budget differs from this project/)
  write(join(release, "receipt.json"), { ...receipt, player: "blood" })
  assert.throws(() => verify(), /does not describe the light player/)
})

test("the summary gives bytes, MiB and rounds per second", () => {
  const text = describe(make())
  assert.match(text, /Headless peak +1\.00 MiB \(1,048,576 bytes\), limit 1\.30 MiB \(1,363,148 bytes\)/)
  assert.match(text, /Active in play +7\.00 MiB/)
  assert.match(text, /2,000 rounds\/s \(120 rounds, 36,000 ticks\)/)
  assert.doesNotMatch(describe(make({ trials: [] })), /Active|trials/)
})

test("the command fails with one line and writes no proof for a bad run", () => {
  const raw = join(folder, "headless.json")
  write(raw, {})
  const link = join(folder, "checkout") // A command that ignored a linked path would exit 0.
  symlinkSync(process.cwd(), link)
  for (const root of [".", link]) {
    for (const args of [["record", folder, PIXELS, raw], ["verify", folder], ["verify", folder, "--lives"], []]) {
      const script = join(root, "benchmarks/light/report.mjs")
      const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" })
      assert.equal(status, 1)
      assert.equal(stdout, "")
      assert.match(stderr, /^light report: .+\n$/)
    }
  }
  assert.throws(() => verify(), /ENOENT/)
})

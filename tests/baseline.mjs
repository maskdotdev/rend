// node --test tests/baseline.mjs
// The baseline must notice planted faults: a run that is not deterministic, a changed tick, a page over its budget
// and a report that claims another origin. It plays the Moth of docs/worlds.md, so it needs the compiler and Bun.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test, { after } from "node:test"
import { fileURLToPath } from "node:url"
import { firstDifference, openReport, overrun, pageParts, peakBytes, repeat, seal, summarize } from "../tools/baseline.mjs"
import { block, forget, moth, tidy } from "./pixels/moth.mjs"

const root = fileURLToPath(new URL("../", import.meta.url)), dir = mkdtempSync(join(tmpdir(), "rend-baseline-"))
process.chdir(root)
forget(dir)
after(tidy)
const baseline = (...args) => new Promise(done => execFile(process.execPath, ["tools/baseline.mjs", ...args.map(String)], { maxBuffer: 1 << 26 },
  (error, stdout, stderr) => done({ status: error ? error.code : 0, stdout, stderr })))
async function fails(args, message) {
  const { status, stderr } = await baseline(...args)
  assert.equal(status, 1, stderr)
  assert.match(stderr, message)
}
const read = folder => openReport(readFileSync(join(folder, "report.json"), "utf8"))

test("a worker that answers differently the second time is refused with its seed", () => {
  const exe = join(dir, "worker"), count = join(dir, "count")
  const settings = { seed: 5, trials: 2, jobs: 1, policyNumber: 0, ticks: 10, repeats: 2 }
  const plant = (hash, totals = {}) => {
    rmSync(count, { force: true })
    const last = { format: 1, seed: 5, ticks: 10, runs: 2, jobs: 1, wins: 1, losses: 1, unfinished: 0, inputs: 7, wallNs: 1000, cpuNs: 1000, ...totals }
    writeFileSync(exe, `#!/bin/sh
hash=9
[ ! -f '${count}' ] || hash=${hash}
: > '${count}'
echo '{"seed":5,"outcome":"win","inputs":3,"metrics":{},"hash":7}'
echo '{"seed":6,"outcome":"loss","inputs":4,"metrics":{},"hash":'$hash'}'
echo '${JSON.stringify(last)}'
`)
    chmodSync(exe, 0o755)
  }
  plant(9)
  const { rows, ticks, warmup, repeats, summary } = repeat(exe, settings)
  assert.deepEqual([rows, ticks, repeats.length], [["5 win 3 7", "6 loss 4 9"], 7, 2])
  assert.deepEqual([warmup.wallMs, summary.cpuMs], [0.001, { median: 0.001, min: 0.001, max: 0.001, spread: 0 }])
  for (const [totals, message] of [[{ wins: 2 }, /wins disagree/], [{ inputs: 8 }, /tick count disagrees/], [{ jobs: 2 }, /other settings/],
    [{ wallNs: 0 }, /impossible time/], [{ wallNs: 1e15 }, /impossible time/], [{ cpuNs: 1e12 }, /impossible CPU time/], [{ cpuNs: undefined }, /impossible CPU time/]]) {
    plant(9, totals)
    assert.throws(() => repeat(exe, settings), message)
  }
  plant(8)
  assert.throws(() => repeat(exe, settings), /Repeat 1 is not deterministic: seed 6 ended as '6 loss 4 8', expected '6 loss 4 9'/)
  assert.equal(firstDifference(rows, rows.slice(0, 1)).seed, 6)
})

test("memory is read in bytes or not at all, and the parts of a page add up", () => {
  assert.equal(peakBytes("  0.01 real\n   2048  maximum resident set size\n   99  peak memory footprint\n"), 2048)
  assert.equal(peakBytes("\tMaximum resident set size (kbytes): 2\n"), 2048)
  assert.equal(peakBytes("no such line"), null)
  const page = `<!doctype html><style>a{}</style><p>é</p><script id="bundle" type="x">abcdef</script><script type="x" id="host">pq</script><script>play()</script>`, parts = pageParts(page)
  assert.equal(parts.reduce((sum, { bytes }) => sum + bytes, 0), Buffer.byteLength(page))
  assert.deepEqual(Object.fromEntries(parts.filter(({ name }) => name !== "markup").map(({ name, bytes }) => [name, bytes])),
    { "rules, engine and art": 6, "web player": 8, styles: 3 })
  // The text also occurs in its tag, a quoted > ends nothing, and only the attribute id names a part.
  const odd = `<!-- <script>no</script> --><script data-id="bundle" title="a > b id=music1">a</script><SCRIPT type='x' id='picture2'>x</SCRIPT >` +
    `<script id=music1 type=audio/mpeg>mp</script><script type="application/json" id="config">{}</script><script type="module">"<style>"</script>`
  assert.deepEqual(Object.fromEntries(pageParts(odd).filter(({ name }) => name !== "markup").map(({ name, bytes }) => [name, bytes])),
    { "web player": 10, pictures: 1, music: 2, "data config": 2 })
  assert.equal(pageParts(odd).reduce((sum, { bytes }) => sum + bytes, 0), Buffer.byteLength(odd))
  assert.equal(overrun({ downloadBytes: 9, limitBytes: 10, parts }), undefined)
  assert.match(overrun({ downloadBytes: 10, limitBytes: 10, parts }), /10 bytes and must stay under 10/)
})

test("an even number of repeats has its median between the two in the middle", () => {
  assert.deepEqual(summarize([4, 1, 2, 10]), { median: 3, min: 1, max: 10, spread: 3 })
  assert.deepEqual(summarize([10, 9, 11]), { median: 10, min: 9, max: 11, spread: 0.2 })
  assert.equal(summarize([1, null]), null)
})

test("a worker that could not be built supplies no platform evidence", async () => {
  const folder = join(dir, "unbuilt")
  await fails(["--play", "quiver:missing", "--export", "nonexistent", "--out", folder], /has no policy 'missing'/)
  const report = read(folder)
  assert.equal(report.passed, false)
  assert.equal(report.platforms[`${process.platform}-${process.arch} simulation`].status, "not measured")
  assert.equal(report.platforms.web.status, "not measured")
})

test("another compiler with the same version gets another worker", async () => {
  // It passes everything on, so only its bytes differ.
  const { trials } = await import("../tools/pixels/worker.mjs"), game = moth(), before = process.env.BLOOD
  const real = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim(), other = join(dir, "blood")
  writeFileSync(other, `#!/bin/sh\nexec '${real}' "$@"\n`)
  chmodSync(other, 0o755)
  const first = await trials(game)
  assert.equal(await trials(game), first)
  try {
    process.env.BLOOD = other
    const again = await import("../tools/pixels/worker.mjs?other")
    assert.notEqual(await again.trials(game), first)
  } finally { if (before === undefined) delete process.env.BLOOD; else process.env.BLOOD = before }
})

test("a real game gives a report, and planted faults fail the command", async t => {
  const game = moth(), home = join(root, game.home), first = join(dir, "first"), original = join(first, "report.json"), rules = join(home, "src/moth.blood")
  writeFileSync(join(home, "export.json"), block("export.json"))
  const made = await baseline("--play", `${home}:dodger`, "--export", home, "--trials", 20, "--repeats", 2, "--jobs", 2, "--out", first)
  assert.equal(made.status, 0, made.stderr)
  const report = read(first), [play] = report.simulations
  assert.ok(report.passed && play.rows.length === 20 && play.repeats.length === 2 && play.ticks > 0 && play.recordings.length > 0)
  assert.equal(report.export.parts.reduce((sum, { bytes }) => sum + bytes, 0), report.export.downloadBytes)
  assert.equal(report.platforms.android.status, "not measured")
  const forge = (name, edit, close = seal) => {
    const forged = structuredClone(report), file = join(first, name)
    edit(forged)
    writeFileSync(file, JSON.stringify(close(forged)))
    return file
  }
  const otherCommit = forged => { forged.identity.source.revision = "0".repeat(40) }

  // These only read the first report, so they run together. The last check edits the rules and waits for them.
  await Promise.all([
    t.test("the same source verifies", async () => {
      const again = await baseline("--verify", original)
      assert.equal(again.status, 0, again.stderr)
    }),
    t.test("an edited report is refused", () => fails(["--verify", forge("edited.json", otherCommit, forged => forged)], /changed after it was written/)),
    t.test("another identity is refused, also with a new seal", () => fails(["--verify", forge("identity.json", otherCommit)], /Different: source\.revision/)),
    t.test("another result is refused, also with a new seal", () => fails(["--verify", forge("result.json", ({ simulations: [{ rows }] }) => {
      rows[3] = rows[3].replace(/\d+$/, "1")
    })], /seed 4 ended as/)),
    t.test("a failed report is no reference", () => fails(["--against", forge("failed.json", forged => { forged.passed = false }), "--out", join(dir, "unused")],
      /records a failed run/)),
    t.test("a failure beside a pass is no reference", () => fails(["--against", forge("mixed.json", forged => { forged.failures = ["export"] }), "--out", join(dir, "unused")],
      /records a failed run/)),
    t.test("a missing play is no reference", () => fails(["--against", forge("missing.json", forged => { forged.simulations = [] }), "--out", join(dir, "unused")],
      /is incomplete/)),
    t.test("a budget overrun fails and leaves its report", async () => {
      const folder = join(dir, "large")
      await fails(["--against", original, "--max-download", 1000, "--out", folder], /must stay under 1000\. Largest: /)
      const { passed, failures, against } = read(folder)
      assert.deepEqual([passed, failures.length, against.download.change], [false, 1, 0])
    }),
  ])
  await t.test("one changed tick fails and names the first seed", async () => {
    const text = readFileSync(rules, "utf8"), wrong = text.replace("w.tick += 1\n", "w.tick += 1\n        if w.tick == 50 { w.passed += 1 }\n")
    assert.notEqual(wrong, text)
    writeFileSync(rules, wrong)
    const folder = join(dir, "wrong")
    await fails(["--against", original, "--out", folder], /FAILED .*:dodger: seed 1 ended as/)
    const { passed, against: { simulations: [{ firstDifference, rules: [before, now] }] } } = read(folder)
    assert.ok(!passed && firstDifference.seed === 1 && before !== now)
    await fails(["--verify", original], /has other rules than the report/)
  })
})

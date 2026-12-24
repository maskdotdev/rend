// Run from the repository root. Only the static comparison needs OpenMP.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { compile, run } from "../../tools/siege/build.mjs"
import { roster } from "../../tools/siege/rosters.mjs"

const { values } = parseArgs({ options: {
  grand: { type: "boolean" }, "sweep-only": { type: "boolean" }, worlds: { type: "string" }, jobs: { type: "string" },
  ticks: { type: "string", default: "3600" }, repeats: { type: "string", default: "2" },
} })
const { count, flags } = roster(values.grand ? "grand" : true)
const jobs = Number(values.jobs ?? Math.min(availableParallelism(), 15))
const worlds = Number(values.worlds ?? jobs * (values.grand ? 2 : 8))
const ticks = Number(values.ticks), repeats = Number(values.repeats)
assert.ok(Number.isInteger(jobs) && jobs >= 1 && jobs <= availableParallelism())
assert.ok(Number.isInteger(worlds) && worlds >= jobs && worlds <= (values["sweep-only"] ? 100000 : 1024))
assert.ok(ticks >= 60 && ticks <= 3600 && ticks % 60 === 0)
assert.ok(Number.isInteger(repeats) && repeats >= 1 && repeats <= 20)

const dir = mkdtempSync(join(tmpdir(), "rend-schedule-"))
const sweep = join(dir, "sweep"), vector = join(dir, "vector")
const mac = process.platform === "darwin"
const waitPolicy = process.env.OMP_WAIT_POLICY ?? "PASSIVE"

// Measure only the worker executable. Including the compiler, Node or the
// results parser would swamp small headless sessions. The simulation's own
// clocks inside the executable still define elapsed and CPU time.
function measure(exe, args) {
  const log = join(dir, "usage")
  const prefix = mac ? ["/usr/bin/time", "-l", "-o", log] : []
  const [cmd, ...argv] = [...prefix, exe, ...args.map(String)]
  const rows = execFileSync(cmd, argv, {
    encoding: "utf8", maxBuffer: 256 * worlds + 1024,
    env: { ...process.env, LC_ALL: "C", OMP_WAIT_POLICY: waitPolicy },
  }).trim().split("\n")
  const usage = {}
  if (mac) {
    const logText = readFileSync(log, "utf8")
    const peak = Number(logText.match(/(\d+)\s+peak memory footprint/)?.[1])
    if (peak > 0) usage.peak_physical_footprint_bytes = peak
    const instructions = Number(logText.match(/(\d+)\s+instructions retired/)?.[1])
    if (instructions > 0) usage.instructions_retired = instructions
  }
  return { rows, usage }
}

try {
  const common = ["-std=c11", "-O3", "-Wall", "-Wextra", "-Werror", "-I", dir]
  const libs = [join(dir, "siege.a"), ...(mac ? ["-Wl,-dead_strip"] : ["-Wl,--gc-sections", "-ldl", "-lm"])]
  compile(dir)
  const cc = process.env.CC || "cc"
  run(cc, [...common, "-pthread", ...flags, "tools/siege/play.c", ...libs, "-o", sweep])
  if (!values["sweep-only"]) {
    const omp = process.env.OMP_PREFIX ?? (mac ? execFileSync("brew", ["--prefix", "libomp"], { encoding: "utf8" }).trim() : "")
    const openmp = omp ? ["-Xpreprocessor", "-fopenmp", "-I" + join(omp, "include"), "-L" + join(omp, "lib"),
      "-Wl,-rpath," + join(omp, "lib"), "-lomp"] : ["-fopenmp"]
    run(cc, [...common, "benchmarks/siege/schedule.c", ...openmp, ...libs, "-o", vector])
  }

  let expected, sweepChecksum
  const samples = []
  // A policy controlling the spells could collect observations at each
  // command opportunity, every 15 ticks (AGENT_EVERY in control.blood).
  const cases = [{ batch: 0 }]
  if (!values["sweep-only"]) {
    cases.push({ batch: 1, independent: true })
    for (const batch of new Set([1, 15, 60, ticks])) cases.push({ batch })
  }
  for (let round = 0; round < repeats; round++) {
    for (const { batch, independent } of cases) {
      const args = batch ? [count, worlds, jobs, ticks, batch] : ["sweep", 1, worlds, ticks, jobs, 1]
      if (independent) args.push("--independent")
      const { rows, usage } = measure(batch ? vector : sweep, args)
      const [threads, steps, ns, cpu] = rows.pop().split(" ").map(Number)
      assert.equal(threads, jobs)
      assert.equal(rows.length, worlds)
      if (!batch) {
        const hash = createHash("sha256").update(rows.join("\n")).digest("hex")
        sweepChecksum ??= hash
        assert.equal(hash, sweepChecksum, "sweep output changed between runs")
      }
      const outcomes = rows.map(row => {
        const parts = row.split(" ")
        return batch ? parts : [...parts.slice(1, 6), parts[10]]
      })
      assert.equal(steps, outcomes.reduce((sum, o) => sum + Number(o[0]), 0))
      expected ??= outcomes
      assert.deepEqual(outcomes, expected, "battle changed with synchronization interval")
      const sample = { round: round + 1, schedule: batch ? "static" : "sweep",
        batch_ticks: batch || ticks, barrier_ticks: independent ? null : batch || null,
        ticks: steps, wall_ms: ns / 1e6, cpu_ms: cpu / 1e6, world_ticks_per_second: steps * 1e9 / ns, ...usage }
      samples.push(sample)
      console.error(sample.schedule, sample.barrier_ticks ?? "no barrier", sample.wall_ms.toFixed(2) + " ms")
    }
    cases.reverse()
  }
  const checksum = createHash("sha256").update(JSON.stringify(expected)).digest("hex")
  console.log(JSON.stringify({ fighters: count, seed: 1, worlds, jobs, requested_ticks: ticks,
    omp_wait_policy: waitPolicy, checksum, sweep_checksum: sweepChecksum, samples }, null, 2))
} finally { rmSync(dir, { recursive: true, force: true }) }

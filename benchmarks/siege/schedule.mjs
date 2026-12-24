// Optional CPU experiment. Run from the repository root with OpenMP installed.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { compile, run } from "../../tools/siege/build.mjs"
import { roster } from "../../tools/siege/rosters.mjs"

const { values } = parseArgs({ options: {
  grand: { type: "boolean" }, worlds: { type: "string" }, jobs: { type: "string" },
  ticks: { type: "string", default: "3600" }, repeats: { type: "string", default: "2" },
} })
const { count, flags } = roster(values.grand ? "grand" : true)
const jobs = Number(values.jobs ?? Math.min(availableParallelism(), 15))
const worlds = Number(values.worlds ?? jobs * (values.grand ? 2 : 8))
const ticks = Number(values.ticks), repeats = Number(values.repeats)
assert.ok(Number.isInteger(jobs) && jobs >= 1 && jobs <= availableParallelism())
assert.ok(Number.isInteger(worlds) && worlds >= jobs && worlds <= 1024)
assert.ok(ticks >= 60 && ticks <= 3600 && ticks % 60 === 0)
assert.ok(Number.isInteger(repeats) && repeats >= 1 && repeats <= 20)

const dir = mkdtempSync(join(tmpdir(), "rend-schedule-"))
const sweep = join(dir, "sweep"), vector = join(dir, "vector")
try {
  const mac = process.platform === "darwin"
  const omp = process.env.OMP_PREFIX ?? (mac ? execFileSync("brew", ["--prefix", "libomp"], { encoding: "utf8" }).trim() : "")
  const common = ["-std=c11", "-O3", "-Wall", "-Wextra", "-Werror", "-I", dir]
  const libs = [join(dir, "siege.a"), ...(mac ? ["-Wl,-dead_strip"] : ["-Wl,--gc-sections", "-ldl", "-lm"])]
  const openmp = omp ? ["-Xpreprocessor", "-fopenmp", "-I" + join(omp, "include"), "-L" + join(omp, "lib"),
    "-Wl,-rpath," + join(omp, "lib"), "-lomp"] : ["-fopenmp"]
  compile(dir)
  const cc = process.env.CC || "cc"
  run(cc, [...common, "-pthread", ...flags, "tools/siege/play.c", ...libs, "-o", sweep])
  run(cc, [...common, "benchmarks/siege/schedule.c", ...openmp, ...libs, "-o", vector])

  let expected
  const samples = []
  const batches = [...new Set([0, 1, 60, ticks])]
  for (let round = 0; round < repeats; round++) {
    for (const batch of batches) {
      const args = batch ? [count, worlds, jobs, ticks, batch] : ["sweep", 1, worlds, ticks, jobs, 1]
      const rows = execFileSync(batch ? vector : sweep, args.map(String), {
        encoding: "utf8", env: { ...process.env, OMP_WAIT_POLICY: "PASSIVE" },
      }).trim().split("\n")
      const [threads, steps, ns, cpu] = rows.pop().split(" ").map(Number)
      assert.equal(threads, jobs)
      assert.equal(rows.length, worlds)
      const outcomes = rows.map(row => {
        const parts = row.split(" ")
        return batch ? parts : [...parts.slice(1, 6), parts[10]]
      })
      assert.equal(steps, outcomes.reduce((sum, o) => sum + Number(o[0]), 0))
      expected ??= outcomes
      assert.deepEqual(outcomes, expected, "battle changed with synchronization interval")
      const sample = { round: round + 1, schedule: batch ? "static" : "sweep", barrier_ticks: batch || null,
        ticks: steps, wall_ms: ns / 1e6, cpu_ms: cpu / 1e6, world_ticks_per_second: steps * 1e9 / ns }
      samples.push(sample)
      console.error(sample.schedule, batch || "no barrier", sample.wall_ms.toFixed(2) + " ms")
    }
    batches.reverse()
  }
  const checksum = createHash("sha256").update(JSON.stringify(expected)).digest("hex")
  console.log(JSON.stringify({ fighters: count, seed: 1, worlds, jobs, requested_ticks: ticks, checksum, samples }, null, 2))
} finally { rmSync(dir, { recursive: true, force: true }) }

// Exercises the shared campaign worker through a game that shares nothing with
// the shipped titles. Run node tests/worker/check.mjs from any folder.
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { compile, playTrials, readWorker, trials, workerFiles, writeFiles } from "../../tools/pixels/worker.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const exec = promisify(execFile)
const maxSeed = 0xffffffff
const orchard = {
  name: "orchard", home: "tests/worker/orchard", words: 40, observations: 3, maxTicks: 0xfffffffe,
  policies: ["patient", "greedy", "broken", "crashing", "waiting"],
  metrics: { basket: "sum", best: "max", spoiled: "sum", seen: "last" },
}
// Everything except the clocks and the requested number of workers.
const facts = ({ wallNs, cpuNs, jobs, ...rest }) => rest

async function libraryTests() {
  const parent = join(root, ".rend/workers")
  mkdirSync(parent, { recursive: true })
  const dir = mkdtempSync(join(parent, ".test-"))
  try {
    writeFiles(dir, workerFiles(orchard, { tests: true }))
    const { stdout, stderr } = await compile(dir, ["test", "trials", "--format=compact"])
    const count = name => Number((stdout + stderr).match(new RegExp(`\\b${name}=(\\d+)`))?.[1])
    assert.deepEqual([count("executed"), count("passed"), count("failed"), count("refused")], [11, 11, 0, 0])
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// Totals must follow from the rows, whichever worker played them.
async function results() {
  for (const [seed, count] of [[0, 1], [0, 200], [maxSeed, 1], [maxSeed - 199, 200], [0x7fffff9c, 200]]) {
    for (const policy of ["patient", "greedy"]) {
      const one = await playTrials(orchard, { seed, count, policy, jobs: 1, rows: true })
      const { rows, ...totals } = one
      const sum = key => rows.reduce((n, row) => n + row.metrics[key], 0)
      const won = rows.filter(row => row.outcome === "win"), lost = rows.filter(row => row.outcome === "loss")
      assert.deepEqual(rows.map(row => row.seed), rows.map((_, i) => seed + i))
      assert.deepEqual(rows.map(row => row.metrics.seen), rows.map(row => row.seed))
      assert.deepEqual(totals.metrics, { basket: sum("basket"), best: Math.max(...rows.map(row => row.metrics.best)),
        spoiled: sum("spoiled"), seen: seed + count - 1 })
      assert.deepEqual([totals.wins, totals.losses, totals.unfinished], [won.length, lost.length, count - won.length - lost.length])
      assert.deepEqual([totals.firstWin, totals.firstLoss], [won[0]?.seed, lost[0]?.seed])
      assert.deepEqual([totals.inputs, totals.longest], [rows.reduce((n, row) => n + row.inputs, 0), Math.max(...rows.map(row => row.inputs))])
      assert.equal(totals.hash, count === 1 ? rows[0].hash : undefined)
      for (const jobs of new Set([Math.min(count, 2), Math.min(count, 8), Math.min(count, 64)])) {
        assert.deepEqual(facts(await playTrials(orchard, { seed, count, policy, jobs, rows: true })), facts(one))
        assert.deepEqual(facts(await playTrials(orchard, { seed, count, policy, jobs })), facts(totals))
      }
    }
  }
  const short = await playTrials(orchard, { seed: 1, count: 100000, jobs: 8, ticks: 1 })
  assert.deepEqual([short.runs, short.unfinished, short.inputs, short.longest], [100000, 100000, 100000, 1])
}

async function failures() {
  for (const jobs of [1, 3, 8]) {
    // Seed 10 fails sooner than seed 5. The lowest one is always named.
    await assert.rejects(playTrials(orchard, { seed: 1, count: 1000, policy: "broken", jobs }),
      { message: "trials: orchard broken refused its own input at tick 12 (seed 5)" })
    await assert.rejects(playTrials(orchard, { seed: 0, count: 1, policy: "broken", jobs: 1 }), /tick 10 \(seed 0\)/)
    await assert.rejects(playTrials(orchard, { seed: 50, count: 500, policy: "crashing", jobs }),
      /^Error: orchard crashing trapped at seed 56: integer_overflow in .*orchard\.blood:\d+$/)
  }
  await assert.rejects(playTrials({ ...orchard, observations: 2 }, { seed: 4, count: 9 }),
    { message: "trials: orchard patient wrote 0 of 4 fields for observation version 2 (seed 4)" })
  await assert.rejects(playTrials(orchard, { policy: "absent" }), /Unknown policy 'absent'/)
  await assert.rejects(playTrials(orchard, { seed: maxSeed, count: 2 }), /usage: trials/)
}

// A waiting campaign never ends, so only cancellation can stop these.
async function cancellation() {
  const exe = await trials(orchard)
  const forever = { seed: 1, count: 8, policy: "waiting", jobs: 4, ticks: orchard.maxTicks }
  await assert.rejects(playTrials(orchard, { ...forever, signal: AbortSignal.timeout(200) }), error => /Abort|Timeout/.test(error.name + error.cause?.name))
  const child = spawn(exe, ["1", "8", "4", "4", String(orchard.maxTicks)])
  let out = ""
  child.stdout.on("data", data => { out += data })
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.equal(child.exitCode, null)
  const start = performance.now()
  child.kill("SIGINT")
  const [, signal] = await new Promise(resolve => child.on("close", (...args) => resolve(args)))
  assert.equal(signal, "SIGINT")
  assert.equal(out, "", "an interrupted batch prints no partial results")
  assert.ok(performance.now() - start < 1000, "interrupted promptly")
}

async function plainText() {
  const exe = await trials({ ...orchard, text: { row: ["seed", "best", "outcome", "inputs", "hash"], summary: ["runs", "basket", "firstWin", "hash"] } })
  const { rows, ...totals } = await playTrials(orchard, { seed: 0, count: 5, rows: true })
  const lines = (await exec(exe, ["0", "5", "2", "0", "14400"])).stdout.trimEnd().split("\n")
  const codes = { unfinished: 0, win: 1, loss: 2 }
  assert.deepEqual(lines.slice(0, -1), rows.map(row => [row.seed, row.metrics.best, codes[row.outcome], row.inputs, row.hash].join(" ")))
  assert.match(lines.at(-1), new RegExp(`^time 2 ${totals.inputs} \\d+ \\d+$`))
  const [summary] = (await exec(exe, ["0", "5", "2", "0", "14400", "--summary"])).stdout.split("\n")
  assert.equal(summary, `summary 5 ${totals.metrics.basket} ${totals.firstWin} 0`)
}

function projects() {
  const refused = (change, text) => assert.throws(() => readWorker({ ...orchard, ...change }), error => error.message.includes(text))
  refused({ home: "../elsewhere" }, "no package.blood in ../elsewhere")
  refused({ home: 7 }, "home must be a folder")
  refused({ home: "tests/worker" }, "no package.blood")
  refused({ words: 0 }, "words must be")
  refused({ policies: [] }, "policies must be")
  refused({ policies: ["same", "same"] }, "policies must be")
  refused({ policies: ['x", injected("'] }, "policies must be")
  refused({ metrics: { basket: "mean" } }, "must use sum, max or last")
  refused({ metrics: { 'a"b': "sum" } }, "invalid metric name")
  refused({ text: { row: ["missing"], summary: ["runs"] } }, "no column 'missing'")
  // The shared worker must not know any game by name. examples/server has no Blood and is not a game.
  const names = readdirSync(join(root, "examples")).filter(name => existsSync(join(root, "examples", name, "package.blood")))
  for (const file of ["worker.mjs", ...readdirSync(join(root, "tools/pixels/worker"), { recursive: true }).map(name => join("worker", name))]) {
    if (!/\.(mjs|blood|in)$/.test(file)) continue
    const text = readFileSync(join(root, "tools/pixels", file), "utf8")
    for (const name of names) assert.ok(!text.includes(name), `${file} mentions ${name}`)
  }
}

projects()
const checks = { libraryTests, results, failures, cancellation, plainText }
const done = await Promise.allSettled(Object.values(checks).map(run => run()))
Object.keys(checks).forEach((name, i) => {
  if (done[i].status === "rejected") { console.error(`FAIL ${name}`, done[i].reason); process.exitCode = 1 }
  else console.log(`ok ${name}`)
})

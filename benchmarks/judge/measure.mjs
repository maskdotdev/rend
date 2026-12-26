#!/usr/bin/env node
// Measures every variant with the bots in bots.mjs. It never reads a rating or the key.
//   node benchmarks/judge/measure.mjs [--only VARIANT] [--seeds N] [--jobs N]
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"
import { BOTS, LIMIT, METRICS, SEEDS, definitions, open, play, summarize } from "./bots.mjs"
import { copy, pixelMachine, pool, stageModule, work } from "./build.mjs"
import { games, variants } from "./variants.mjs"

const self = fileURLToPath(import.meta.url)
export const output = join(work, "measurements.json")

if (!isMainThread && workerData?.judge) {
  const { id, seeds, tasks } = workerData, variant = variants.find(v => v.id === id)
  const game = await open(variant), { inputs } = games[variant.game], keys = Object.values(inputs)
  const run = {
    ladder: (name, seed) => play(game, BOTS[name], keys, seed),
    without: (name, seed) => play(game, BOTS.human, keys.filter(k => k !== inputs[name]), seed),
    // Holding one key all run needs no decisions, so it is a bot whose only plan is that key.
    held: (name, seed) => {
      game.reset(seed)
      const ticks = game.hold(inputs[name], LIMIT), outcome = game.outcome()
      return { seed, score: (game.progress() + { win: 500, loss: -500, running: 0 }[outcome]) / 1000, outcome, ticks, variety: 0, choices: 0, closeCalls: 0 }
    },
  }
  parentPort.postMessage(tasks.map(([kind, name]) => [kind, name, Array.from({ length: seeds }, (_, i) => run[kind](name, i + 1))]))
}

function start(data) {
  return new Promise((done, failed) => {
    const worker = new Worker(self, { workerData: { judge: true, ...data } })
    worker.once("message", done)
    worker.once("error", error => failed(Error(`${data.id}: ${error.message}`, { cause: error })))
  })
}

if (isMainThread && process.argv[1] === self) {
  const option = (name, fallback) => { const at = process.argv.indexOf("--" + name); return at < 0 ? fallback : process.argv[at + 1] }
  const only = option("only"), seeds = Number(option("seeds", SEEDS)), jobs = Number(option("jobs", Math.min(12, availableParallelism())))
  const chosen = variants.filter(v => !only || v.id === only || v.game === only)
  if (!chosen.length) throw Error(`No variant or game is called ${only}`)
  await pool(chosen, async v => { if (games[v.game].host === "stage") await stageModule(v); else await pixelMachine(v) }, Math.min(6, jobs))
  const tasks = chosen.flatMap(({ id, game }) => {
    const names = Object.keys(games[game].inputs)
    return [...Object.keys(BOTS).map(name => [id, "ladder", name]), ...names.flatMap(name => [[id, "without", name], [id, "held", name]])]
  })
  // A run depends only on the variant's source and the definitions, so a stopped sweep continues where it was.
  const kept = join(work, "runs", definitions), sources = new Map(chosen.map(v => [v.id, basename(copy(v))]))
  mkdirSync(kept, { recursive: true })
  const results = await pool(tasks, async ([id, kind, name]) => {
    const file = join(kept, `${sources.get(id)}-${kind}-${name}-${seeds}.json`)
    if (!existsSync(file)) {
      const [[, , runs]] = await start({ id, seeds, tasks: [[kind, name]] })
      writeFileSync(file + process.pid, JSON.stringify(runs))
      renameSync(file + process.pid, file)
    }
    return { id, kind, name, runs: JSON.parse(readFileSync(file, "utf8")) }
  }, jobs)
  const table = Object.fromEntries(chosen.map(v => {
    const raw = { ladder: {}, without: {}, held: {} }
    for (const r of results) if (r.id === v.id) raw[r.kind][r.name] = summarize(r.runs)
    const metrics = Object.fromEntries(Object.entries(METRICS).map(([name, [, from]]) => [name, from(raw)]))
    return [v.id, { game: v.game, source: sources.get(v.id), metrics, ...raw }]
  }))
  const report = { format: "rend.judge.measurements.1", definitions, measuredAt: new Date().toISOString(),
    seeds: Array.from({ length: seeds }, (_, i) => i + 1), limitTicks: LIMIT, bots: BOTS,
    metrics: Object.fromEntries(Object.entries(METRICS).map(([name, [text]]) => [name, text])), variants: table }
  const names = Object.keys(METRICS)
  console.log(["variant".padEnd(17), ...names.map(n => n.slice(0, 9).padStart(9))].join(" "))
  for (const [id, { metrics }] of Object.entries(table)) console.log([id.padEnd(17), ...names.map(n => metrics[n].toFixed(2).padStart(9))].join(" "))
  if (only || seeds !== SEEDS) console.log("\nA partial run is not saved.")
  else {
    mkdirSync(work, { recursive: true })
    writeFileSync(output, JSON.stringify(report, null, 1) + "\n")
    const plays = createHash("sha256").update(JSON.stringify(table)).digest("hex").slice(0, 12)
    console.log(`\n${results.length * seeds} runs, results ${plays}, definitions ${definitions}. Saved to ${output}. Keep it away from whoever rates.`)
  }
}

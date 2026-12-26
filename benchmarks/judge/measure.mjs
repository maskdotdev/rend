#!/usr/bin/env node
// Measures every variant with the bots in bots.mjs. It never reads a rating or the key.
//   node benchmarks/judge/measure.mjs [--only VARIANT] [--seeds N] [--jobs N] [--fresh] [--quiet]
// --fresh plays every run again instead of continuing, and --quiet prints no measurement.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"
import { BOTS, LIMIT, SEEDS, definitions, open, play, summarize, worth } from "./bots.mjs"
import { copy, pixelMachine, pool, stageModule, work } from "./build.mjs"
import { METRICS, PREDICTIONS, TENSE_RUNS, futures, lessons, newLessons } from "./predictions.mjs"
import { games, variants } from "./variants.mjs"

const self = fileURLToPath(import.meta.url)
export const output = join(work, "measurements.json")

// One task is one kind of question about a few seeds of a variant, so a stopped sweep loses little.
if (!isMainThread && workerData?.judge) {
  const { id, kind, name, seeds } = workerData, variant = variants.find(v => v.id === id)
  const game = await open(variant), screen = kind === "lessons" && await open(variant, { visual: true }), { inputs } = games[variant.game], keys = Object.values(inputs)
  const answer = {
    ladder: seed => { const { masks, ...run } = play(game, BOTS[name], keys, seed, { record: true }); return run },
    without: seed => play(game, BOTS.regular, keys.filter(k => k !== inputs[name]), seed),
    // Holding one key all run needs no decisions, so it is a bot whose only plan is that key.
    held: seed => {
      game.reset(seed)
      const ticks = game.hold(inputs[name], LIMIT)
      return { seed, score: worth(game) / 1000, outcome: game.outcome(), ticks, events: 0, variety: 0, choices: 0, closeCalls: 0 }
    },
    futures: seed => futures(game, keys, seed),
    lessons: seed => lessons(game, screen, keys, seed),
  }
  parentPort.postMessage(seeds.map(answer[kind]))
}

function start(data) {
  return new Promise((done, failed) => {
    const worker = new Worker(self, { workerData: { judge: true, ...data } })
    worker.once("message", done)
    worker.once("error", error => failed(Error(`${data.id} ${data.kind} ${data.name} ${data.seeds}: ${error.stack}`, { cause: error })))
  })
}

if (isMainThread && process.argv[1] === self) {
  const option = (name, fallback) => { const at = process.argv.indexOf("--" + name); return at < 0 ? fallback : process.argv[at + 1] }
  const only = option("only"), seeds = Number(option("seeds", SEEDS)), jobs = Number(option("jobs", Math.min(12, availableParallelism())))
  const chosen = variants.filter(v => !only || v.id === only || v.game === only)
  if (!chosen.length) throw Error(`No variant or game is called ${only}`)
  await pool(chosen, async v => { if (games[v.game].host === "stage") await stageModule(v); else await pixelMachine(v) }, Math.min(6, jobs))
  const list = (kind, name, count, size = 12) => Array.from({ length: Math.ceil(count / size) }, (_, part) =>
    [kind, name, Array.from({ length: Math.min(size, count - part * size) }, (_, i) => part * size + i + 1)])
  const tasks = chosen.flatMap(({ id, game }) => {
    const names = Object.keys(games[game].inputs)
    return [...Object.keys(BOTS).flatMap(name => list("ladder", name, seeds)),
      ...names.flatMap(name => [...list("without", name, seeds), ...list("held", name, seeds)]),
      ...list("futures", "all", Math.min(seeds, TENSE_RUNS), 1), ...list("lessons", "all", Math.min(seeds, TENSE_RUNS))].map(task => [id, ...task])
  })
  // The long tasks first, so that no processor waits for the last one.
  const weight = ([id, kind]) => (kind === "futures" ? 2 : 0) + Number(id.startsWith("riftfall"))
  tasks.sort((a, b) => weight(b) - weight(a))
  // A run depends only on the variant's source and the definitions, so a stopped sweep continues where it was.
  const kept = join(work, "runs", definitions), sources = new Map(chosen.map(v => [v.id, basename(copy(v))]))
  if (process.argv.includes("--fresh")) rmSync(kept, { recursive: true, force: true })
  mkdirSync(kept, { recursive: true })
  let done = 0
  const began = Date.now()
  const results = await pool(tasks, async ([id, kind, name, seeds]) => {
    const file = join(kept, `${sources.get(id)}-${kind}-${name}-${seeds[0]}-${seeds.at(-1)}.json`)
    if (!existsSync(file)) {
      writeFileSync(file + process.pid, JSON.stringify(await start({ id, kind, name, seeds })))
      renameSync(file + process.pid, file)
    }
    if (++done % 100 === 0) console.log(`${done} of ${tasks.length} tasks after ${Math.round((Date.now() - began) / 1000)} s`)
    return { id, kind, name, results: JSON.parse(readFileSync(file, "utf8")) }
  }, jobs)
  const learned = []
  const table = Object.fromEntries(chosen.map(v => {
    const raw = { ladder: {}, without: {}, held: {} }, own = results.filter(r => r.id === v.id)
    const of = (kind, name) => own.filter(r => r.kind === kind && (!name || r.name === name)).flatMap(r => r.results)
    for (const kind of Object.keys(raw)) for (const { name } of own.filter(r => r.kind === kind)) raw[kind][name] ??= summarize(of(kind, name))
    const all = { ...raw, runs: Object.fromEntries(Object.keys(BOTS).map(name => [name, of("ladder", name)])), futures: of("futures").flat(), lessons: of("lessons") }
    const metrics = Object.fromEntries(Object.entries(METRICS).map(([name, [, from]]) => [name, from(all)]))
    learned.push(newLessons(all.lessons).learned)
    return [v.id, { game: v.game, source: sources.get(v.id), metrics, learned: learned.at(-1), ...raw }]
  }))
  const report = { format: "rend.judge.measurements.2", definitions, measuredAt: new Date().toISOString(),
    seeds: Array.from({ length: seeds }, (_, i) => i + 1), limitTicks: LIMIT, bots: BOTS, predictions: Object.keys(PREDICTIONS),
    metrics: Object.fromEntries(Object.entries(METRICS).map(([name, [text]]) => [name, text])), variants: table }
  const names = Object.keys(METRICS)
  if (!process.argv.includes("--quiet")) {
    console.log("The first three are the predictions. The next three are what they must beat. The rest is exploratory.")
    console.log("The bots read the world, not the picture. A change to the picture alone can move only new lessons, which sees a coarse one.\n")
    console.log(["variant".padEnd(17), ...names.map(n => n.slice(0, 9).padStart(9))].join(" "))
    for (const [id, { metrics }] of Object.entries(table)) console.log([id.padEnd(17), ...names.map(n => metrics[n].toFixed(2).padStart(9))].join(" "))
  }
  if (only || seeds !== SEEDS) console.log("\nA partial run is not saved.")
  else {
    mkdirSync(work, { recursive: true })
    writeFileSync(output, JSON.stringify(report, null, 1) + "\n")
    const plays = createHash("sha256").update(JSON.stringify(table)).digest("hex").slice(0, 12)
    console.log(`\n${tasks.length} tasks in ${Math.round((Date.now() - began) / 1000)} s, results ${plays}, definitions ${definitions}. Saved to ${output}. Keep it away from whoever rates.`)
  }
}

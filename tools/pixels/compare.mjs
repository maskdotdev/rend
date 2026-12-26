// Plays the same seeds before and after an edit and reports what changed. Any difference between two
// runs of one seed comes from the rules, so small changes show up in far fewer runs than two separate samples.
import { setTimeout as sleep } from "node:timers/promises"
import { watchSources } from "./sources.mjs"
import { playTrials } from "./worker.mjs"

const round = (value, places) => Number(value.toFixed(places))

/** Both batches need rows for the same seeds. Rates and the margin are percentages of all runs. The margin
 *  is the 95% range for the change on seeds nobody played, and is missing when no seed changed sides. */
export function compare(before, after, metrics = {}) {
  const n = after.rows.length
  if (before.rows.length !== n || before.seed !== after.seed || before.ticks !== after.ticks) throw Error("Compare the same seeds and tick limit.")
  const gained = [], dropped = []
  let identical = 0
  after.rows.forEach((now, i) => {
    const then = before.rows[i]
    if (now.outcome === then.outcome && now.inputs === then.inputs && now.hash === then.hash) identical++
    if (now.outcome === "win" && then.outcome !== "win") gained.push(now.seed)
    if (now.outcome !== "win" && then.outcome === "win") dropped.push(now.seed)
  })
  const flips = gained.length + dropped.length, net = gained.length - dropped.length
  // Only a sum adds up to an average per run.
  const shared = Object.keys(metrics).filter(name => metrics[name] === "sum" && Object.hasOwn(before.metrics, name))
  return {
    against: before.rules, rules: after.rules, seed: after.seed, ticks: after.ticks, runs: n,
    wins: [before.wins, after.wins], losses: [before.losses, after.losses], unfinished: [before.unfinished, after.unfinished],
    winRate: [before, after].map(({ wins }) => round(100 * wins / n, 2)), change: round(100 * net / n, 2),
    ...(flips && { margin: round(196 * Math.sqrt(flips - net * net / n) / n, 2) }),
    gained: gained.length, dropped: dropped.length, firstGained: gained[0], firstDropped: dropped[0], identical,
    averages: Object.fromEntries(shared.map(name => [name, [before, after].map(({ metrics }) => round(metrics[name] / n, 2))])),
  }
}

/**
 * Yields a batch for the current rules, then a comparison after each save that changes them. Each result
 * has the milliseconds since that save. A build or run that fails yields its error and keeps the last good rules.
 * `read` returns the project and is called for every save, since an edit may change it.
 */
export async function* follow(read, settings, signal) {
  let edited = 0, playing, wake = () => {}
  const interrupt = () => { playing?.abort(); wake() }
  const edit = () => { edited ||= performance.now(); interrupt() }
  const watcher = watchSources(edit)
  let first, last, failure
  signal.addEventListener("abort", interrupt)
  try {
    for (let since = performance.now(); !signal.aborted; since = edited) {
      if (edited) await sleep(20) // an editor may write several files
      edited = 0
      playing = new AbortController()
      let result
      try {
        const project = read()
        watcher.follow(project)
        const batch = await playTrials(project, { ...settings, rows: true, signal: playing.signal })
        if (!last) result = { batch }
        else if (batch.rules !== last.rules || failure) result = { batch, ...compare(last, batch, project.metrics), start: first.wins }
        first ??= batch
        last = batch
        failure = false
      } catch (error) {
        await sleep(50) // a save during the build is reported a moment later
        result = { error: error.message }
        failure = true
      }
      if (signal.aborted) break
      if (!edited && result) yield { ...result, ms: Math.round(performance.now() - since) }
      while (!edited && !signal.aborted) await new Promise(resolve => { wake = resolve })
    }
  } finally {
    signal.removeEventListener("abort", interrupt)
    watcher.close()
  }
}

const count = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`

/** The same result for a person. `again` is the command that plays one seed. */
export function describe({ batch, error, ms, start, ...diff }, again) {
  const time = `${(ms / 1000).toFixed(2)} s`
  if (error) return `${error.trimEnd()}\nStill comparing with the last rules that worked.\n`
  const { wins, runs } = batch, rate = `${count(wins, "win")} in ${count(runs, "run")} (${round(100 * wins / runs, 1)}%)`
  if (!diff.rules) return `${rate}, ${time}\nSave a change to the rules to compare. Ctrl-C stops.\n`
  const { change, margin, gained, dropped, identical, averages } = diff
  if (identical === runs) return `${rate}, ${time}\n  Every run played out exactly as before.\n`
  const lines = [`${rate}, ${change > 0 ? "+" : ""}${change} points${margin ? ` ± ${margin}` : ""}, ${time}`]
  lines.push(`  ${count(gained, "seed")} now won, ${dropped} no longer won, ${identical} unchanged. Started at ${count(start, "win")}.`)
  const moved = Object.entries(averages).filter(([, [then, now]]) => then !== now)
  if (moved.length) lines.push("  Average per run: " + moved.map(([name, [then, now]]) => `${name} ${then} to ${now}`).join(", "))
  const seed = diff.firstDropped ?? diff.firstGained
  if (seed !== undefined) lines.push(`  See one that changed: ${again} --seed ${seed} --save FILE`)
  return lines.join("\n") + "\n"
}

// ./rend tune GAME. Looks for values of a few constants that make the game as hard as its author asked, for the
// players the author named. It aims at nothing else, reports what else moved and never edits the game.
//
// Every setting plays the same seeds. Promising ones play more of them, and the answers play seeds the search never saw.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { availableParallelism } from "node:os"
import { join } from "node:path"
import { called } from "../export/project.mjs"
import { playtest } from "./agent.mjs"
import { root, headless } from "./build.mjs"
import { check, range } from "./check.mjs"
import { findKnobs, tables, withTables, withValues, writePatch } from "./knobs.mjs"
import { machine } from "./machine.mjs"
import { policyNumber } from "./press.mjs"
import { playTrials, trials } from "./worker.mjs"

const TICKS = 14400
const FEW = 32, ENOUGH = 256, MOST = 512 // search seeds of a new setting, of one worth proposing, and of any
const FRESH = 1000, OTHERS = 200 // new seeds for the players in a goal, and for everyone else
const APART = 1_000_000 // from the search seeds to the fresh ones
const ROUNDS = 12, CLEAR = 0.2 // settings this far apart, as a share of a range, are clearly different
const ANSWERS = 3

const round = (value, places = 1) => Number(value.toFixed(places))
const plural = (n, one, many = one + "s") => `${n.toLocaleString("en")} ${n === 1 ? one : many}`

/** Reads "POLICY MEASURE LOW..HIGH". */
export function readGoal(project, text) {
  const fail = why => { throw Error(`The goal '${text}' ${why}`) }
  const [, policy, measure, low, percentLow, high, percentHigh] = text.trim().match(/^(\S+) (.+) (\d+(?:\.\d+)?)?(%)?\.\.(\d+(?:\.\d+)?)?(%)?$/) ?? []
  if (!policy || (low === undefined && high === undefined)) fail("needs a policy, what to measure and a range, as in 'hands wins 40..60%'. Leave out one end for at least or at most")
  if (policyNumber(project.policies, policy) < 0) fail(`names no policy of ${project.name}. Choose ${project.policies.join(", ")}`)
  const metrics = Object.keys(project.metrics), [, seconds] = measure.match(/^lasts (\d+)s$/) ?? [], [, reached, least] = measure.match(/^reaches (\w+) (\d+)$/) ?? []
  let of
  if (measure === "wins") of = row => Number(row.outcome === "win")
  else if (measure === "loses") of = row => Number(row.outcome === "loss")
  else if (seconds) {
    if (seconds * 60 > TICKS) fail(`goes past ${TICKS / 60} seconds, where every run stops`)
    of = row => Number(row.outcome === "win" || row.inputs >= seconds * 60)
  } else if (metrics.includes(reached)) of = row => Number(row.metrics[reached] >= Number(least))
  const share = !!of
  if (!of && metrics.includes(measure)) of = row => row.metrics[measure]
  if (!of) fail(`has nothing called '${measure}'. Use wins, loses, 'lasts 30s'${metrics.length ? `, 'reaches ${metrics[0]} 100' or the average of ${metrics.join(", ")}` : ""}`)
  if (share !== !!(percentLow || percentHigh)) fail(share ? "is a share of runs, so give its range in percent" : "is an average, so give its range without percent")
  const scale = share ? 100 : 1, from = low === undefined ? -Infinity : low / scale, to = high === undefined ? Infinity : high / scale
  if (from > to || (share && to !== Infinity && to > 1)) fail("has a range that cannot be met")
  return { text: text.trim(), policy, measure, share, of, from, to, unit: share ? 1 : Math.max(1, ...[from, to].filter(Number.isFinite)) }
}

/** Reads a file with goals and knobs. A goal can hold several points of a curve. */
export function readPlan(text, name) {
  let plan
  try { plan = JSON.parse(text) } catch (error) { throw Error(`${name} is not JSON. ${error.message}`) }
  const record = value => value !== null && typeof value === "object" && !Array.isArray(value)
  if (!record(plan) || Object.keys(plan).some(key => !["goals", "knobs"].includes(key)) || !record(plan.goals ?? {}) || !record(plan.knobs ?? {})) {
    throw Error(`${name} needs {"goals": {"hands wins": "40..60%"}, "knobs": {"SPEED": "100..200"}}`)
  }
  const goals = Object.entries(plan.goals ?? {}).flatMap(([what, to]) => record(to)
    ? Object.entries(to).map(([point, to]) => `${what} ${point} ${to}`) : [`${what} ${to}`])
  return { goals, knobs: Object.entries(plan.knobs ?? {}).map(([name, range]) => `${name}:${range}`) }
}

/** The average of a measure and its 95% range on other seeds. */
export function estimate(values, share = false) {
  const n = values.length, mean = values.reduce((sum, value) => sum + value, 0) / n
  if (share) return { value: mean, range: range(Math.round(mean * n), n) }
  const margin = n < 2 ? Infinity : 1.96 * Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1) / n)
  return { value: mean, range: [mean - margin, mean + margin] }
}

/** How far a result is outside each goal, as a share of runs or of the goal's own size. */
function judge(goals, rows) {
  const results = goals.map(goal => {
    const { value, range } = estimate(rows.get(goal.policy).map(goal.of), goal.share)
    return { goal: goal.text, value, range, miss: Math.max(0, goal.from - value, value - goal.to) / goal.unit, over: value > goal.to, sure: range[0] >= goal.from && range[1] <= goal.to }
  })
  return { results, miss: results.reduce((sum, { miss }) => sum + miss, 0), sure: results.every(({ sure }) => sure) }
}

const apart = (a, b) => Math.max(...a.x.map((x, i) => Math.abs(x - b.x[i])))
/** The first of these points, then each later one that is clearly different from those before it. */
function spread(points, most, gap = CLEAR) {
  const chosen = []
  for (const point of points) if (chosen.length < most && chosen.every(other => apart(point, other) >= gap)) chosen.push(point)
  return chosen
}

/** The same numbers for the same command. */
function dice(state) {
  return () => {
    state = state + 0x6d2b79f5 | 0
    let n = Math.imul(state ^ state >>> 15, 1 | state)
    n = n + Math.imul(n ^ n >>> 7, 61 | n) ^ n
    return ((n ^ n >>> 14) >>> 0) / 2 ** 32
  }
}

/** Runs tasks side by side, at most `width` at once. */
function lanes(width) {
  let busy = 0
  const waiting = [], next = () => { while (busy < width && waiting.length) { busy++; waiting.shift()() } }
  return task => new Promise((done, failed) => {
    waiting.push(() => task().then(done, failed).finally(() => { busy--; next() }))
    next()
  })
}

/** What moved between two batches of the same seeds, per run. */
function moved(project, before, after) {
  const measures = { wins: row => Number(row.outcome === "win"), seconds: row => row.inputs / 60,
    ...Object.fromEntries(Object.keys(project.metrics).map(name => [name, row => row.metrics[name]])) }
  return Object.fromEntries(Object.entries(measures).map(([name, of]) => {
    const { value, range } = estimate(after.map((row, i) => of(row) - of(before[i]))), scale = name === "wins" ? 100 : 1
    const then = scale * estimate(before.map(of)).value
    return [name, { before: round(then, 2), after: round(then + scale * value, 2), margin: round(scale * (range[1] - value), 2),
      // Dozens of numbers are compared at once, so each needs more than its usual margin.
      sure: Math.abs(value) > 1.5 * (range[1] - value) }]
  }))
}

export async function tune(project, { goals: goalTexts, knobs: knobTexts, seed = 1, seconds = 30, note = () => {} }) {
  const started = performance.now(), timing = {}
  let since = started
  const lap = name => { const now = performance.now(); timing[name] = Math.round(now - since); since = now }
  if (!project.policies.length) throw Error(`${project.name} has no agent policies, so nobody can play it`)
  if (!goalTexts.length) throw Error("Say how hard the game should be, such as --goal 'hands wins 40..60%'")
  const goals = goalTexts.map(text => readGoal(project, text)), knobs = findKnobs(project, knobTexts)
  const players = [...new Set(goals.map(({ policy }) => policy))], everyone = [...new Set([...players, ...project.policies])]
  const width = Math.min(8, availableParallelism()), fresh = seed + APART
  const batch = (game, policy, settings) => playTrials(game, { policy, ticks: TICKS, rows: true, jobs: Math.min(width, settings.count), ...settings })

  note("Playing the current rules")
  const now = new Map(), values = knobs.map(({ now }) => now)
  let rules
  for (const policy of players) {
    const played = await batch(project, policy, { seed: fresh, count: FRESH })
    now.set(policy, played.rows)
    rules = played.rules
  }
  const current = judge(goals, now)
  lap("current")
  const report = { format: 1, game: project.name, rules, seed, goals: goals.map(({ text }) => text),
    knobs: knobs.map(({ name, file, line, now, low, high, step }) => ({ name, file, line, now, low, high, step })),
    status: "met", fresh: { seed: fresh, runs: FRESH }, current: { results: current.results }, answers: [], notes: [], timing }
  const finish = () => { timing.total = Math.round(performance.now() - started); return report }
  if (!current.miss) return finish()

  note("Building one worker for every setting")
  let exe
  try { exe = await trials({ ...withTables(project, knobs), text: undefined }) }
  catch (error) {
    // Say whose fault it is. The game built a moment ago.
    if (!/^Blood build failed/.test(error.message)) throw error
    throw Error(`${knobs.map(({ name }) => name).join(" or ")} cannot be tuned. Blood needs a fixed number in some places, such as a pattern in match.\n${error.message.split("\n").filter(Boolean).slice(1, 4).join("\n")}`)
  }
  const bytes = readFileSync(exe), table = tables(bytes, knobs)
  if (table.unused.length) throw Error(`No rule reads ${table.unused.join(" or ")}, so changing it moves nobody's results`)
  lap("build")

  const id = createHash("sha256").update(JSON.stringify([rules, report.goals, report.knobs, seed])).digest("hex").slice(0, 8)
  const parent = join(".rend/tune", project.name), folder = join(parent, id)
  mkdirSync(join(root, folder), { recursive: true })
  const stage = mkdtempSync(join(root, parent, ".work-")), queue = lanes(width), points = new Map()
  let files = 0, runs = 0

  /** An executable with these values. */
  function build(values) {
    const file = join(stage, String(++files))
    table.write(values)
    writeFileSync(file, bytes)
    chmodSync(file, 0o755)
    // A Mac refuses a program that changed after it was signed.
    if (process.platform === "darwin") execFileSync("codesign", ["--force", "--sign", "-", file], { stdio: "ignore" })
    return file
  }

  /** Plays seeds under some values, in small parts so that no processor waits. */
  async function play(built, policy, from, count) {
    const size = Math.max(16, Math.ceil(count / width)), parts = []
    for (let at = 0; at < count; at += size) parts.push(queue(() => batch(project, policy, { built, seed: from + at, count: Math.min(size, count - at), jobs: 1 })))
    runs += count
    return (await Promise.all(parts)).flatMap(({ rows }) => rows)
  }

  function point(values) {
    const key = values.join()
    if (!points.has(key)) {
      const x = values.map((value, i) => (value - knobs[i].low) / (knobs[i].high - knobs[i].low))
      points.set(key, { values, x, runs: 0, rows: new Map(players.map(policy => [policy, []])), miss: Infinity,
        change: knobs.reduce((sum, { now, low, high }, i) => sum + Math.abs(values[i] - now) / (high - low), 0) })
    }
    return points.get(key)
  }

  /** Lets each point play up to its number of seeds. A point named twice still plays each seed once. */
  const extend = wanted => Promise.all([...new Map(wanted)].map(async ([point, count]) => {
    if (point.broken || point.runs >= count) return
    const built = build(point.values)
    try {
      await Promise.all(players.map(async policy => point.rows.get(policy).push(...await play(built, policy, seed + point.runs, count - point.runs))))
      point.runs = count
      Object.assign(point, judge(goals, point.rows))
    } catch (error) {
      if (error.seed === undefined) throw error
      Object.assign(point, { broken: error.message, miss: Infinity })
    } finally { rmSync(built, { force: true }) }
  }))

  try {
    // The table must play exactly like the source before anything is learned from it.
    const same = build(values)
    for (const policy of players) sameRuns(now.get(policy).slice(0, 2 * FEW), await play(same, policy, fresh, 2 * FEW))
    rmSync(same)
    await search()
    lap("search")
    await answer()
  } finally { rmSync(stage, { recursive: true, force: true }) }
  report.settings = points.size
  report.tried = [...points.values()].map(({ values, runs, miss, broken, rows }) => ({ values, runs, ...broken ? { broken } : { miss: round(miss, 4) }, played: Math.max(...[...rows.values()].map(rows => rows.length)) }))
  report.runs = runs
  writeFileSync(join(root, folder, "report.json"), JSON.stringify(finish(), null, 2) + "\n")
  return report

  function sameRuns(a, b) {
    const facts = rows => JSON.stringify(rows.map(({ outcome, inputs, hash }) => [outcome, inputs, hash]))
    if (facts(a) !== facts(b)) throw Error(`${project.name} plays differently with its knobs in a table. This is a fault in rend tune, so it gives no answer`)
  }

  async function search() {
    const random = dice(seed), end = performance.now() + 1000 * seconds
    const snap = (x, i) => {
      const { low, high, step, now } = knobs[i], value = Math.min(high, low + Math.round(Math.min(1, Math.max(0, x)) * (high - low) / step) * step)
      return Math.abs(value - now) < step && now >= low && now <= high ? now : value // less than a step is no change
    }
    const start = point(values), first = [start]
    knobs.forEach((_, i) => { for (let n = 0; n <= 8; n++) first.push(point(values.map((value, k) => k === i ? snap(n / 8, i) : value))) })
    if (knobs.length > 1) {
      if (knobs.length <= 4) for (let corner = 0; corner < 2 ** knobs.length; corner++) first.push(point(knobs.map((_, i) => snap(corner >> i & 1, i))))
      for (let n = 0; n < 8 * knobs.length; n++) first.push(point(knobs.map((_, i) => snap(random(), i))))
    }
    await extend(first.map(point => [point, FEW]))
    knobs.forEach(({ name }, i) => {
      const alone = [...new Set(first)].filter(({ values: own, broken }) => !broken && own.every((value, k) => k === i || value === values[k]))
      const played = new Set(alone.map(({ rows }) => JSON.stringify([...rows.values()].map(rows => rows.map(({ outcome, inputs, metrics }) => [outcome, inputs, metrics])))))
      if (alone.length > 1 && played.size === 1) report.notes.push(`${name} alone changed no run of ${players.join(" or ")} anywhere in its range.`)
    })
    for (let turn = 0; turn < ROUNDS; turn++) {
      const ranked = rank(), parents = spread(ranked, 6), wanted = new Map(parents.map(point => [point, settled(point) ? point.runs : Math.min(MOST, 2 * point.runs)]))
      for (const parent of parents) {
        for (const x of [toward(parent), nudge(parent)]) {
          const child = point(x.map(snap))
          if (!child.runs && !child.broken) wanted.set(child, 2 * FEW)
        }
      }
      if (performance.now() > end) { report.notes.push(`The search stopped after ${seconds} seconds. Give it more with --seconds.`); break }
      note(`Searching, ${plural(points.size, "setting")} and ${plural(runs, "run")} so far`)
      await extend(wanted)
      // Three clear choices are enough at once. After half of the rounds two are, and one near the end.
      const choices = spread(ready().filter(settled), ANSWERS).length
      if (turn >= 2 && choices >= ANSWERS - Math.floor(2 * turn / ROUNDS)) break
    }
    const broken = [...points.values()].filter(({ broken }) => broken)
    if (broken.length) report.notes.push(`${plural(broken.length, "setting")} stopped the game, such as ${describe(broken[0].values)}. ${broken[0].broken}`)

    /** A setting that meets the goals moves back to the current values. Any other heads for the nearest on the far side of the goal it misses most. */
    function toward({ x, values: own, miss, results }) {
      const amount = random()
      if (!miss) {
        const i = Math.floor(random() * x.length)
        return knobs.length > 1 && amount < 0.3 ? x.map((x, k) => k === i ? start.x[k] : x) : x.map((x, k) => x + (start.x[k] - x) * amount / 2)
      }
      const worst = results.reduce((worst, { miss }, i) => miss > results[worst].miss ? i : worst, 0), { value, over } = results[worst], { from, to } = goals[worst]
      const goal = from === -Infinity ? to : to === Infinity ? from : (from + to) / 2
      const others = [...points.values()].filter(other => other.results && other.values !== own && (over ? other.results[worst].value < goal : other.results[worst].value > goal))
      if (!others.length) return x.map(x => x + (random() - 0.5) / 2)
      const other = others.reduce((a, b) => apart({ x }, b) < apart({ x }, a) ? b : a), part = (goal - value) / (other.results[worst].value - value)
      return x.map((x, k) => x + (other.x[k] - x) * part)
    }
    function nudge({ x }) {
      const i = Math.floor(random() * x.length), size = random() < 0.5 ? 0.5 : 0.12
      return x.map((x, k) => k === i || random() < 0.3 ? x + (random() - 0.5) * size : x)
    }
  }

  /** Surely meets the goals, so more seeds would not tell anything new. */
  function settled({ sure, runs }) { return sure && runs >= ENOUGH }
  /** The closest first. Among those that meet the goals, the smallest change. */
  function rank() { return [...points.values()].filter(({ broken, results }) => !broken && results).sort((a, b) => a.miss - b.miss || a.change - b.change) }
  /** Settings to propose. Those that surely meet the goals come before those near an edge. */
  function ready() { return rank().filter(({ miss, runs }) => !miss && runs >= ENOUGH).sort((a, b) => b.sure - a.sure || a.change - b.change) }
  function describe(values) { return values.map((value, i) => `${knobs[i].name} ${value}`).join(", ") }

  /** Plays the fresh seeds. A trap there rules a setting out like a missed goal. */
  async function verify(point) {
    if (point.verdict) return
    const built = build(point.values)
    try {
      point.fresh = new Map(await Promise.all(players.map(async policy => [policy, await play(built, policy, fresh, FRESH)])))
      point.verdict = judge(goals, point.fresh)
    } catch (error) {
      if (error.seed === undefined) throw error
      point.verdict = { miss: Infinity }
    } finally { rmSync(built, { force: true }) }
  }

  async function answer() {
    note("Playing fresh seeds")
    const met = [], games = new Map()
    /** The author's own source with other numbers in it. Its slowest build starts before anyone knows that it is needed. */
    const game = point => {
      if (!games.has(point)) {
        const changed = { ...withValues(project, knobs, point.values), text: undefined }, module = headless(changed)
        module.catch(() => {}) // reported when somebody needs it
        games.set(point, { changed, module })
      }
      return games.get(point)
    }
    for (let turn = 0; turn < 4 && met.length < ANSWERS; turn++) {
      // Whatever looks good but has played too little gets its chance, also beside a setting that failed here.
      const good = rank().filter(({ miss, verdict }) => !miss && !verdict)
      await extend(spread([...met, ...good], ANSWERS + 1).map(point => [point, ENOUGH]))
      const next = spread([...met, ...ready().filter(({ verdict }) => !verdict)], ANSWERS + 1).filter(({ verdict }) => !verdict)
      if (!next.length) break
      next.slice(0, ANSWERS - met.length).forEach(game)
      await Promise.all(next.map(verify))
      for (const point of next) if (!point.verdict.miss) met.push(point)
    }
    const failed = [...points.values()].filter(({ verdict }) => verdict?.miss)
    if (failed.length) report.notes.push(`${plural(failed.length, "setting")} met the goal on the ${MOST} search seeds or fewer and missed it on fresh ones, so ${failed.length === 1 ? "it is" : "they are"} left out.`)
    met.sort((a, b) => a.change - b.change)
    met.splice(ANSWERS)
    if (!met.length) await closest()
    else report.status = "found"
    lap("fresh")
    if (!met.length) return
    if (met.length === 1) report.notes.push("No second setting that is clearly different met the goal. Wider ranges or another knob may give a choice.")

    note("Building the answers and checking what else moved")
    const others = everyone.filter(policy => !players.includes(policy))
    const before = Promise.all(others.map(async policy => now.set(policy, (await batch(project, policy, { seed: fresh, count: OTHERS })).rows)))
    const rest = []
    // The compiler reuses the folder of the last native build, so one follows the other. All else runs beside them.
    for (const [i, point] of met.entries()) {
      const { changed } = game(point)
      await trials(changed)
      rest.push(finishAnswer(point, i))
      rest.at(-1).catch(() => {})
    }
    report.answers = await Promise.all(rest)

    // Only a problem that the current rules do not have was introduced.
    if (report.answers.some(({ problems }) => problems.length)) {
      const old = new Set((await check(project, { folder: join(folder, "check-0") })).checks.filter(({ findings }) => findings.length).map(({ id }) => id))
      for (const answer of report.answers) {
        answer.already = answer.problems.filter(({ id }) => old.has(id))
        answer.problems = answer.problems.filter(({ id }) => !old.has(id))
      }
    }
    lap("check")

    async function finishAnswer(point, i) {
      const { values, fresh: rows, verdict } = point, { changed, module } = game(point), all = new Map(rows)
      let rules
      const plays = Promise.all(everyone.map(async policy => {
        const played = await batch(changed, policy, { seed: fresh, count: OTHERS })
        if (players.includes(policy)) sameRuns(rows.get(policy).slice(0, OTHERS), played.rows)
        else all.set(policy, played.rows)
        rules = played.rules
      }))
      plays.catch(() => {})
      const patch = join(folder, `${i + 1}.patch`), policy = players[0], lost = rows.get(policy).filter(({ outcome }) => outcome === "loss")
      writeFileSync(join(root, patch), writePatch(changed))
      await module
      const pool = lost.length ? lost : rows.get(policy), seen = [...pool].sort((a, b) => a.inputs - b.inputs)[pool.length >> 1]
      const number = project.policies.indexOf(policy), file = join(folder, `${i + 1}-${seen.outcome}.${project.tape.extension}`)
      let recording
      if (number >= 0) {
        const { bytes, hash } = playtest(await machine(changed), { seed: seen.seed, policy: number, limit: TICKS })
        if (hash !== seen.hash) throw Error(`Seed ${seen.seed} ends in another world in Wasm. Run ./rend check ${called(project)}`)
        writeFileSync(join(root, file), bytes)
        recording = { file, policy, seed: seen.seed, outcome: seen.outcome, seconds: round(seen.inputs / 60) }
      }
      const checked = await check(changed, { folder: join(folder, `check-${i + 1}`) })
      await Promise.all([plays, before])
      return { values: Object.fromEntries(knobs.map(({ name }, k) => [name, values[k]])), rules, results: verdict.results, sure: verdict.sure,
        moved: Object.fromEntries(everyone.map(policy => [policy, { runs: all.get(policy).length, ...moved(project, now.get(policy), all.get(policy)) }])),
        problems: checked.checks.flatMap(({ id, title, findings }) => findings.map(({ problem }) => ({ id, title, problem }))),
        patch, recording, commands: {
          play: `./rend run ${called(project)} --patch ${patch}`,
          ...recording && { watch: `./rend replay ${called(project)} ${file} --patch ${patch} --target web` },
          compare: `./rend playtest ${called(project)} --policy ${project.policies.includes(policy) ? policy : project.policies[0]} --trials 1000 --against ${report.rules} --patch ${patch}`,
          apply: project.home.startsWith("..") ? `git -C ${called(project)} apply -p1 ${join(root, patch)}` : `git apply ${patch}`,
        } }
    }
  }

  /** The best that the ranges allow, and which limits are in the way. A limit counts when stepping back from it is worse. */
  async function closest() {
    report.status = "unmet"
    // The fresh seeds decide between settings that already failed there and the best of the others.
    const [best] = rank()
    if (!best) return report.notes.push("Every setting stopped the game.")
    await extend(spread(rank(), 4).map(point => [point, MOST]))
    await Promise.all(spread(rank(), 3).map(verify))
    const near = [...points.values()].filter(({ verdict }) => verdict?.results).sort((a, b) => a.verdict.miss - b.verdict.miss)[0]
    if (!near) return report.notes.push("Every setting stopped the game on fresh seeds.")
    const limits = []
    for (const [i, { name, low, high, step }] of knobs.entries()) {
      const value = near.values[i], end = value - low < step ? low : high - value < step ? high : undefined
      if (end === undefined) continue
      const back = point(near.values.map((value, k) => k !== i ? value : end === low ? low + Math.max(step, Math.round((high - low) * 0.15 / step) * step) : high - Math.max(step, Math.round((high - low) * 0.15 / step) * step)))
      await extend([[back, near.runs]])
      if (back.miss > near.miss) limits.push({ name, limit: end, side: end === low ? "lowest" : "highest" })
    }
    report.closest = { values: Object.fromEntries(knobs.map(({ name }, k) => [name, near.values[k]])), results: near.verdict.results, limits }
  }
}

const brief = value => round(value, Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2).toLocaleString("en")
const show = ({ goal, value, range: [low, high], miss }, percent) => {
  const text = value => percent ? `${round(100 * value)}%` : brief(value)
  return `${miss ? "misses" : "meets"} '${goal}' with ${text(value)}, 95% range ${text(low)} to ${text(high)}`
}
const results = list => list.map(result => `  ${show(result, result.goal.includes("%"))}`)

/** The report for a person. */
export function explain(report) {
  const { game, status, knobs, fresh, current, answers, closest, notes, runs, settings, timing } = report
  const lines = [], took = `${(timing.total / 1000).toFixed(1)} s`
  const values = own => knobs.map(({ name, now }) => own[name] === now ? `${name} stays ${now}` : `${name} ${now} -> ${own[name]}`).join(", ")
  if (status === "met") return [`${game} already meets the goal on ${plural(fresh.runs, "fresh seed")}. Nothing was changed.`, ...results(current.results), "", took].join("\n")
  lines.push(status === "found" ? `${game}: ${plural(answers.length, "setting")} ${answers.length === 1 ? "meets" : "meet"} the goal on ${plural(fresh.runs, "seed")} the search never saw. Play them before you choose.`
    : `${game}: nothing in these ranges meets the goal.`)
  lines.push("", `Now, ${knobs.map(({ name, now }) => `${name} ${now}`).join(", ")}`, ...results(current.results))
  answers.forEach(({ values: own, results: list, moved, problems, already, recording, commands, sure }, i) => {
    lines.push("", `${i + 1}. ${values(own)}`, ...results(list))
    if (!sure) lines.push("  The range reaches past the goal, so other seeds could miss it.")
    lines.push("  What else moved, per run")
    for (const [policy, { runs, ...measures }] of Object.entries(moved)) {
      const clear = Object.entries(measures).filter(([, { sure }]) => sure)
      lines.push(`    ${policy}, ${runs} runs. ` + (clear.length ? clear.map(([name, { before, after, margin }]) => {
        const unit = name === "wins" ? "%" : ""
        return `${name} ${brief(before)}${unit} to ${brief(after)}${unit} ± ${brief(margin)}`
      }).join(", ") : "Nothing for sure."))
    }
    lines.push(...problems.map(({ title, problem }) => `  ! ./rend check would now fail "${title}". ${problem}`))
    if (already?.length) lines.push(`  ./rend check still fails "${[...new Set(already.map(({ title }) => title))].join('", "')}", as it does now.`)
    if (!problems.length && !already?.length) lines.push("  ./rend check finds nothing broken.")
    lines.push(`  Play     ${commands.play}`)
    if (recording) lines.push(`  Watch    ${commands.watch}`, `           a typical ${recording.outcome === "loss" ? "loss" : recording.outcome === "win" ? "win, since it lost none" : "run"} of ${recording.policy}, seed ${recording.seed}, ${recording.seconds} s`)
    lines.push(`  Compare  ${commands.compare}`, `  Apply    ${commands.apply}`)
  })
  if (closest) {
    lines.push("", `Closest, ${values(closest.values)}`, ...results(closest.results))
    lines.push(closest.limits.length ? `  It pushes against ${closest.limits.map(({ name, limit, side }) => `${name} ${limit}, the ${side} you allowed`).join(", and ")}.`
      : "  No limit is in the way. These knobs cannot do it, or the goals pull against each other.")
  }
  if (notes.length) lines.push("", ...notes)
  lines.push("", `${plural(settings, "setting")}, ${plural(runs, "run")}, ${took}. These are bots. Only playing tells you whether it is better.`)
  return lines.join("\n")
}

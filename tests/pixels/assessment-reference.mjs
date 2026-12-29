// Independent parsing and report expectations from the original players.
// No simulation, search or game checks run here.
import { policyNumber } from "../../tools/pixels/press.mjs"

/** The 95% range of a rate, after Wilson. */
export function range(wins, runs) {
  const z = 1.96, rate = wins / runs, scale = 1 + z * z / runs
  const middle = (rate + z * z / (2 * runs)) / scale, half = z * Math.sqrt(rate * (1 - rate) / runs + z * z / (4 * runs * runs)) / scale
  return [Math.max(0, middle - half), Math.min(1, middle + half)]
}
const TICKS = 14400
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

export function checkText({ game, passed, checks, ms }) {
  const broken = checks.filter(({ status }) => status === "broken").length
  const lines = [passed ? `${game}: not found broken. That does not mean it is good.` : `${game}: BROKEN. ${plural(broken, "check")} found a problem.`, ""]
  for (const { title, status, findings, tried, notes, unchecked } of checks) {
    lines.push(`${status === "broken" ? "BROKEN" : status === "clear" ? "ok" : "not checked"} · ${title}`)
    for (const { problem, sure, commands, more } of findings) lines.push(`  ! ${problem}${more ? ` ${plural(more, "other run")} did the same.` : ""}`, `    How sure: ${sure}.`, ...commands.map(command => `    ${command}`))
    for (const text of [...tried, ...notes]) lines.push(`  ${text}`)
    for (const text of unchecked) lines.push(`  Not checked: ${text}`)
  }
  return [...lines, "", `${(ms / 1000).toFixed(1)} s`].join("\n")
}
const brief = value => round(value, Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2).toLocaleString("en")
const show = ({ goal, value, range: [low, high], miss }, percent) => {
  const text = value => percent ? `${round(100 * value)}%` : brief(value)
  return `${miss ? "misses" : "meets"} '${goal}' with ${text(value)}, 95% range ${text(low)} to ${text(high)}`
}
const results = list => list.map(result => `  ${show(result, result.goal.includes("%"))}`)

/** The report for a person. */
export function tuneText(report) {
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

// ./rend inspect: looks at any moment of a recording by field name and finds where two runs part.
//
// Moment N is the world just before input N, as in --at N of replay and fork, so input N - 1 made it. Moment 0
// is the world after reset, and the last moment is the end. Every question steps the run once and keeps only what
// was asked for. No report leaves this file before the run has ended in the world that its recording names.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { called } from "../export/project.mjs"
import { defaultTicks, fork, maxTicks } from "./agent.mjs"
import { out, wasm } from "./build.mjs"
import { condition, keyNames, plain, readFields, select, viewOf } from "./fields.mjs"
import { fromModule } from "./machine.mjs"
import { layouts } from "./world.mjs"

const SHOWN = 16 // entries of an array
const CHANGES = 24 // changed fields in one list
const TURNS = 12 // points on the way of one field
const TRACKED = 64 // fields to track at once
const AHEAD = 600 // moments to follow a difference, ten seconds
const KEEP = 64 << 20 // bytes of worlds to keep while searching
const NAME = 12 // letters of a build's name

// ---- Builds of the rules ----

const folder = project => join(out(project), "web")

/** Developer builds of this game that are still here, newest first. Only they can say how a run ended. */
function builds(project) {
  if (!existsSync(folder(project))) return []
  return readdirSync(folder(project)).filter(name => /^[0-9a-f]{24}$/.test(name)).map(name => join(folder(project), name))
    .filter(dir => (!project.typed || existsSync(join(dir, "game.h"))) && existsSync(join(dir, "game.wasm")))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    .filter(dir => readFileSync(join(dir, "game.wasm")).includes("rend_outcome"))
}

/** The folder of the build with these rules. */
export function earlier(project, rules) {
  const all = builds(project), found = all.filter(dir => basename(dir).startsWith(rules))
  if (found.length === 1) return found[0]
  const workers = join(out(project), "../../workers", project.name)
  const native = existsSync(workers) && readdirSync(workers).some(name => name.startsWith(rules))
  throw Error(found.length ? `Several builds of ${project.name} match rules '${rules}'. Write more of the name`
    : `No build of ${project.name} here matches rules '${rules}'. ` + (native ? "That is a worker of ./rend playtest, which has its own names. " : "") +
      (all.length ? `These are left, newest first: ${all.slice(0, 8).map(dir => basename(dir).slice(0, NAME)).join(", ")}`
        : "None is left. Check out the older rules and inspect the recording there"))
}

/** The rules and the names of their fields. Without `rules` it builds the current ones. */
export async function openGame(project, rules) {
  if (!project.typed) {
    throw Error(`${project.name} keeps its world in numbered words without names. Use ./rend replay ${called(project)} FILE --at N for its metrics`)
  }
  const dir = rules === undefined ? dirname(await wasm(project, true)) : earlier(project, rules)
  const type = layouts(readFileSync(join(dir, "game.h"), "utf8")).get(project.name + "_World")
  if (!type) throw Error(`World of ${project.name} has a field whose type the C header does not describe, so its fields cannot be read`)
  const world = await fromModule(project, readFileSync(join(dir, "game.wasm")))
  const { facts } = JSON.parse(readFileSync(join(dir, "world.json"), "utf8"))
  return { project, world, type, facts, fields: readFields(type, Infinity, facts).fields, rules: basename(dir).slice(0, NAME), old: rules !== undefined }
}

// ---- Playing ----

class Diverged extends Error {}

const ending = ({ world, old }) => ({
  outcome: world.outcome(), ...(!old && { metrics: world.observe() }), // an older build may measure other things
  hash: world.codec.worldHash(world.s),
})

/** Steps through a recording one moment at a time. A trap ends the run early. */
function play(game, tape) {
  const { world } = game, run = { tick: 0, trapped: false, step, finish }
  world.reset(tape.seed, tape.profile, tape.version, tape.first)
  function step() {
    if (run.trapped || run.tick === tape.length) return false
    try { world.tick(...tape.at(run.tick)) }
    catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error
      run.trapped = true
      return false
    }
    run.tick++
    return true
  }
  function finish() {
    while (step());
    const end = run.trapped ? { outcome: "trapped" } : ending(game)
    return { ...end, inputs: run.tick, recorded: end.hash === tape.finalHash }
  }
  return run
}

/** Shows `see` every moment from 0 to the end, then requires the recorded world. */
function walk(game, tape, see = () => {}) {
  const run = play(game, tape)
  do see(run.tick); while (run.step())
  const { recorded, ...end } = run.finish()
  if (!recorded) {
    throw new Diverged(`The recording does not play out as recorded under rules ${game.rules}` +
      (run.trapped ? `, which trapped at input ${run.tick}` : ""))
  }
  return end
}

const about = ({ project, rules }, tape, end) => ({ game: project.name, rules, seed: tape.seed, profile: tape.profile, ...end, verified: true })
const held = ({ project }, [keys, x, y, messages]) => ({ keys, names: keyNames(project, keys),
  ...((x || y) && { x, y }), ...(messages && { messages: [...messages] }) })
const value = ({ read, kind }, view) => plain(read(view), kind)
const values = (fields, view) => Object.fromEntries(fields.map(field => [field.path, value(field, view)]).filter(([, value]) => value !== null))

/** The fields that differ between two worlds, as path to [before, after], and how many a limit left out. */
function changes(fields, before, after, limit) {
  const found = fields.filter(({ read }) => !Object.is(read(before), read(after)))
  return { changed: Object.fromEntries(found.slice(0, limit).map(field => [field.path, [value(field, before), value(field, after)]])),
    ...(found.length > limit && { changedLeftOut: found.length - limit }) }
}

// ---- Questions ----

/** The world at one moment. Without a pattern a long array shows its first entries. */
export function moment(game, tape, at = tape.length, pattern) {
  const { world } = game, view = viewOf(world.s)
  const { fields, left } = pattern === undefined ? readFields(game.type, SHOWN, game.facts) : { fields: select(game.fields, pattern), left: {} }
  let before, found
  const end = walk(game, tape, tick => {
    if (tick === at - 1) before = viewOf(world.s.slice())
    if (tick !== at) return
    found = { tick, ...(at && { by: held(game, tape.at(at - 1)) }), ...(at < tape.length && { input: held(game, tape.at(at)) }),
      events: world.events(), ...ending(game),
      ...(at && changes(pattern === undefined ? game.fields : fields, before, view, pattern === undefined ? CHANGES : Infinity)),
      world: values(fields, view), ...(Object.keys(left).length && { leftOut: left }) }
  })
  return { ...about(game, tape, end), at: found }
}

/** Every stretch of moments where a condition holds, as [from, to) in `spans`. */
export function when(game, tape, text) {
  const { holds, fields } = condition(game.fields, text), view = viewOf(game.world.s)
  const copy = game.world.s.slice(), copied = viewOf(copy), spans = [], ranges = fields.slice(0, 8).map(field => ({ field }))
  let before = null, open
  const end = walk(game, tape, tick => {
    for (const range of ranges) {
      const now = range.field.read(view)
      if (now === undefined) continue // a row that is not there
      if (range.low === undefined || now < range.low) range.low = now
      if (range.high === undefined || now > range.high) range.high = now
    }
    const now = holds(view, before)
    if (now && !open) spans.push(open = { from: tick, ...(tick && { by: held(game, tape.at(tick - 1)) }), values: values(fields.slice(0, 8), view) })
    if (!now && open) {
      open.to = tick
      open = undefined
    }
    copy.set(game.world.s)
    before = copied
  })
  if (open) open.to = tape.length + 1
  return { ...about(game, tape, end), when: text, starts: spans.length, moments: spans.reduce((sum, { from, to }) => sum + to - from, 0), spans,
    ranges: Object.fromEntries(ranges.map(({ field, low, high }) => [field.path, [plain(low, field.kind), plain(high, field.kind)]])) }
}

/** The places where a series turns by more than `least`, with its start and end. */
function turns(series, least) {
  const found = [0]
  let low = 0, high = 0, way = 0
  for (let i = 1; i < series.length; i++) {
    if (series[i] > series[high]) high = i
    if (series[i] < series[low]) low = i
    if (way >= 0 && series[high] - series[i] > least) {
      found.push(high)
      way = -1
      low = i
    } else if (way <= 0 && series[i] - series[low] > least) {
      found.push(low)
      way = 1
      high = i
    }
  }
  found.push(way > 0 ? high : way < 0 ? low : 0, series.length - 1)
  // The end says nothing new when the value has been there since the turn before it.
  const points = [...new Set(found)].sort((a, b) => a - b), [before, end] = points.slice(-2)
  return points.length > 2 && series[before] === series[end] ? points.slice(0, -1) : points
}

/** The way of one field: each step if there are few, or its larger turns, or the range in equal parts of the run if
 *  it keeps going up and down. */
function way(list, kind) {
  // While a row is not there, its last value stands in, and before that its first.
  const first = Math.max(0, list.findIndex(value => value !== undefined)), series = [], steps = [0]
  for (const value of list) series.push(Number(value ?? series.at(-1) ?? list[first]))
  let low = first, high = first
  for (let i = 1; i < list.length; i++) {
    if (!Object.is(list[i], list[i - 1])) steps.push(i)
    if (series[i] < series[low]) low = i
    if (series[i] > series[high]) high = i
  }
  const at = ticks => ticks.map(tick => [tick, plain(list[tick], kind)]), range = { min: at([low])[0], max: at([high])[0], changes: steps.length - 1 }
  if (steps.length <= TURNS) return { ...range, steps: at(steps) }
  const reach = series[high] - series[low]
  let least = 0, found = turns(series, 0)
  for (let part = 256; found.length > TURNS && part >= 4; part /= 2) found = turns(series, least = reach / part)
  if (found.length > TURNS) {
    const parts = Array.from({ length: TURNS + 1 }, (_, i) => Math.round(i * list.length / TURNS))
    return { ...range, ranges: parts.slice(1).map((to, i) => {
      let low = parts[i], high = low
      for (let tick = low; tick < to; tick++) {
        if (series[tick] < series[low]) low = tick
        if (series[tick] > series[high]) high = tick
      }
      return [parts[i], plain(list[low] ?? series[low], kind), plain(list[high] ?? series[high], kind)]
    }) }
  }
  return { ...range, turns: at(found), ...(least && { least: Number(least.toPrecision(3)) }) }
}

/** How fields develop. `values` has one entry for each moment. */
export function track(game, tape, pattern) {
  const fields = select(game.fields, pattern), view = viewOf(game.world.s), lists = fields.map(() => [])
  if (fields.length > TRACKED) throw Error(`'${pattern}' names ${fields.length} numbers. Track at most ${TRACKED}, such as ${fields[0].path}`)
  const end = walk(game, tape, () => fields.forEach(({ read }, i) => lists[i].push(read(view))))
  return { ...about(game, tape, end), track: Object.fromEntries(fields.map(({ path, kind }, i) => [path, { ...way(lists[i], kind), values: lists[i].map(value => plain(value, kind)) }])) }
}

/**
 * Plays two runs side by side. They are two recordings, or one recording under two builds of the rules. `a` and `b` are
 * { game, tape } with a machine of their own. Fields meet by name, so the rules may have moved or added some.
 */
export function against(a, b, pattern) {
  const [one, two] = [a, b].map(({ game, tape }) => ({ game, tape, view: viewOf(game.world.s), bytes: Buffer.from(game.world.s.buffer, game.world.s.byteOffset, game.world.s.byteLength), run: play(game, tape) }))
  const others = new Map(two.game.fields.map(field => [field.path, field])), names = new Set(one.game.fields.map(({ path }) => path))
  const chosen = pattern === undefined ? one.game.fields : select(one.game.fields, pattern)
  const pairs = chosen.filter(({ path }) => others.has(path)).map(field => [field, others.get(field.path)])
  const only = [one.game.fields.filter(({ path }) => !others.has(path)), two.game.fields.filter(({ path }) => !names.has(path))].map(list => list.map(({ path }) => path))
  const layout = ({ fields }) => JSON.stringify(fields.map(({ path, kind }) => [path, kind])), alike = layout(one.game) === layout(two.game)
  const apart = pairs => pairs.filter(([x, y]) => {
    const [p, q] = [x.read(one.view), y.read(two.view)]
    return p != q && !(Number.isNaN(p) && Number.isNaN(q))
  })
  // Worlds can differ where a rend.Server keeps something that no name shows, such as a row that left the list. Then its memory says where.
  let memory
  function differ() {
    if (alike && one.bytes.equals(two.bytes)) return []
    const named = apart(pairs)
    return named.length || !alike || pattern !== undefined || !one.game.facts ? named : apart(memory ??= readFields(one.game.type).fields.map(field => [field, field]))
  }

  const recordings = a.tape !== b.tape, shared = Math.min(a.tape.length, b.tape.length)
  let inputs
  if (recordings) {
    const same = tick => String(a.tape.at(tick)) === String(b.tape.at(tick))
    let tick = 0
    while (tick < shared && same(tick)) tick++
    if (tick < shared || a.tape.length !== b.tape.length) {
      inputs = { tick, a: tick < a.tape.length ? held(one.game, a.tape.at(tick)) : null, b: tick < b.tape.length ? held(two.game, b.tape.at(tick)) : null }
    }
  }

  let worlds, open, followed = 0, moments = 0
  const seen = new Set(), spread = [], stretches = [] // of moments that differ, as [from, to)
  for (;;) {
    const tick = one.run.tick
    if (followed <= AHEAD) {
      const different = differ(), added = different.filter(([{ path }]) => !seen.has(path)).map(([{ path }]) => path)
      for (const path of added) seen.add(path)
      if (different.length && !worlds) {
        worlds = { tick, ...(tick && { by: [one, two].map(({ game, tape }) => held(game, tape.at(tick - 1))) }), count: different.length,
          fields: Object.fromEntries(different.slice(0, CHANGES).map(([x, y]) => [x.path, [value(x, one.view), value(y, two.view)]])) }
      } else if (added.length) spread.push({ tick, differ: different.length, added: added.slice(0, CHANGES), ...(added.length > CHANGES && { more: added.length - CHANGES }) })
      if (different.length) {
        followed++
        if (!open) stretches.push(open = [tick, tick])
        open[1] = tick + 1
      } else open = undefined
    }
    moments = tick + 1
    const [first, second] = [one, two].map(({ run }) => run.step())
    if (!first || !second) break
  }
  const ends = [one, two].map(({ run }) => run.finish())
  const checked = recordings ? ends.every(({ recorded }) => recorded) : ends.some(({ recorded }) => recorded)
  if (!checked) {
    throw new Diverged(recordings ? `The ${ends[0].recorded ? "second" : "first"} recording does not play out as recorded under rules ${one.game.rules}`
      : `The recording plays out as recorded under neither rules ${one.game.rules} nor ${two.game.rules}`)
  }
  return {
    game: a.game.project.name, compared: recordings ? "recordings" : "rules", ...(pattern !== undefined && { only: pattern }),
    sides: [one, two].map(({ game, tape }, i) => ({ rules: game.rules, seed: tape.seed, profile: tape.profile, ...ends[i] })),
    verified: true, moments, ...(recordings && { inputs: inputs ?? null }), worlds: worlds ?? null, ...(worlds && { spread, stretches, ...(followed > AHEAD && { stopped: open[1] }) }),
    ...(only[0].length + only[1].length && { missing: { a: only[1], b: only[0] } }),
  }
}

/**
 * Looks for what decided a lost run. Going back from the end, it hands moments to a policy until the policy wins, and
 * changes single inputs before handing over until that wins. A bot's failure to win proves nothing about a better
 * player. A change that wins is certain, since a fork repeats it.
 */
export function why(game, tape, policy, seconds = 5) {
  const { world, project } = game, size = world.s.length, begun = performance.now(), stop = begun + seconds * 1000
  const session = project.screen || project.fingers
  const snapshot = () => [world.s.slice(), session && world.output.slice(), world.places?.slice()]
  const every = Math.ceil((tape.length + 1) * (size + (world.places?.length ?? 0) + (session ? world.output.length : 0)) * 4 / KEEP), kept = [], view = viewOf(world.s)
  const last = world.s.slice()
  let over, final
  const end = walk(game, tape, tick => {
    if (tick % every === 0) kept.push(snapshot())
    if (over === undefined && world.outcome() !== "running") {
      over = tick
      final = { ...changes(game.fields, viewOf(last), view, CHANGES), events: world.events() }
    }
    if (over === undefined) last.set(world.s)
  })
  if (over === undefined) throw Error("The recorded run has not ended, so nothing has decided it yet")
  if (!over) throw Error("This run was over before its first input, so no input decided it")
  if (end.outcome !== "loss") throw Error("--why looks for what lost a run, and this one was won")

  let tries = 0, ticks = 0, late = false
  function go(at) {
    world.restore(...kept[Math.floor(at / every)])
    for (let tick = at - at % every; tick < at; tick++) world.tick(...tape.at(tick))
  }
  // Exactly what a fork does after its new input: the notes are empty and the limit is the same.
  function wins(from, at) {
    const limit = Math.min(at + defaultTicks, maxTicks)
    let tick = from
    tries++
    while (tick < limit && world.outcome() === "running") {
      world.tick(world.agent(policy), 0, 0, world.arrivals())
      if ((++tick & 63) === 0 && performance.now() > stop) late = true
      if (late) break
    }
    ticks += tick - from
    return world.outcome() === "win" && { inputs: tick }
  }
  // Tries moments back from the end, each of the last 128 and then ever fewer. Once one wins, it tries those it
  // skipped just after it, latest first.
  function latest(test) {
    let skipped = 0, failed = over
    while (failed > 0 && !late) {
      const at = Math.max(0, failed - Math.max(1, over - failed >> 6)), hit = test(at)
      if (!hit) {
        if (late) break
        skipped = Math.max(skipped, failed - at - 1)
        failed = at
        continue
      }
      for (let tick = failed - 1; tick > at && !late; tick--) {
        const later = test(tick)
        if (later) return { at: tick, ...later, skipped }
      }
      return { at, ...hit, skipped }
    }
    return { skipped, failed }
  }

  const bits = [...Array(31).keys()].map(bit => 1 << bit).filter(bit => project.keys & bit)
  const all = bits.length <= 4 ? [...Array(1 << bits.length).keys()].map(mask => bits.reduce((sum, bit, i) => mask >> i & 1 ? sum | bit : sum, 0)) : null
  const weight = mask => bits.filter(bit => mask & bit).length
  const change = latest(at => {
    const [keys, x, y, messages] = tape.at(at)
    // With many keys, only let one go, add one or hold one alone.
    const masks = [...new Set(all ?? [0, ...bits, ...bits.map(bit => keys ^ bit)])].filter(mask => mask !== keys)
      .sort((a, b) => weight(a ^ keys) - weight(b ^ keys) || a - b)
    go(at)
    const from = snapshot(), seen = []
    // An input that leads to a world already tried cannot end differently.
    const fresh = () => {
      const now = Buffer.from(world.s.slice().buffer)
      return !seen.some(known => known.equals(now)) && seen.push(now) > 0
    }
    world.tick(keys, x, y, messages)
    fresh()
    for (const mask of masks) {
      if (late) return false
      world.restore(...from)
      world.tick(mask, x, y, messages)
      const won = fresh() && wins(at + 1, at)
      if (won) return { mask, inputs: won.inputs }
    }
    return false
  })
  const changeLate = late
  const hand = late ? null : latest(at => { go(at); return wins(at, at) })

  const report = { over, final, policy: project.policies[policy], tries, ticks, ms: Math.round(performance.now() - begun), finished: !late }
  const found = result => result.at !== undefined
  if (hand) report.open = found(hand) ? { at: hand.at, inputs: hand.inputs, skipped: hand.skipped } : { at: null, back: hand.failed, skipped: hand.skipped }
  if (found(change)) {
    const [keys, x, y] = tape.at(change.at)
    const { bytes, parent, at, ...branch } = fork(world, tape, { at: change.at, input: [change.mask, x, y], policy })
    if (branch.outcome !== "win") throw Error("The fork did not repeat the win that the search found")
    report.change = { at: change.at, from: held(game, [keys, x, y]), to: held(game, [change.mask, x, y]), skipped: change.skipped, ...(changeLate && { late: true }), fork: branch }
  } else report.change = { at: null, back: change.failed, skipped: change.skipped }
  return { ...about(game, tape, end), why: report }
}

// ---- The command ----

const modes = ["at", "when", "track", "against", "why"]

/**
 * Answers one question about a recording. `bytes` is the file, `other` the bytes of a second one if --against named a
 * file. `policy` is the index of the one that --why plays. The result goes to describe or out as JSON.
 */
export async function inspect(project, bytes, { at, fields, when: text, track: pattern, against: rival, why: ask, rules, other, policy, seconds }) {
  const chosen = modes.filter((_, i) => [at, text, pattern, rival, ask][i] !== undefined)
  if (chosen.length > 1) throw Error(`Ask one question at a time, not ${chosen.map(name => "--" + name).join(" and ")}`)
  const [mode = "at"] = chosen
  if (fields !== undefined && !["at", "against"].includes(mode)) throw Error("--fields goes with --at or --against")
  if (!ask && (policy !== undefined || seconds !== undefined)) throw Error("--policy and --seconds go with --why")
  if (ask && rules !== undefined) throw Error("--why ends in a fork, which plays the current rules. Leave out --rules")
  const game = await openGame(project, rules), tape = game.world.codec.openTape(bytes)
  try {
    if (mode === "when") return when(game, tape, text)
    if (mode === "track") return track(game, tape, pattern)
    if (mode === "why") return why(game, tape, policy, seconds)
    if (mode === "against") {
      if (!other) return against({ game: await openGame(project, rival), tape }, { game, tape }, fields)
      const second = await openGame(project, rules)
      return against({ game, tape }, { game: second, tape: second.world.codec.openTape(other) }, fields)
    }
    if (at !== undefined && (!/^\d+$/.test(at) || Number(at) > tape.length)) throw Error(`--at must be a whole number from 0 to ${tape.length}, the end of the run`)
    return moment(game, tape, at === undefined ? undefined : Number(at), fields)
  } catch (error) {
    if (!(error instanceof Diverged)) throw error
    throw Error(`${error.message}. ${await advice(project, other ?? bytes, game.rules, rival)}`)
  }
}

// The recorded world tells which rules made a recording, so nobody has to remember their name.
async function advice(project, bytes, current, rival) {
  const { name } = project
  for (const dir of builds(project)) {
    const rules = basename(dir).slice(0, NAME)
    if (rules === current) continue
    try {
      const game = await openGame(project, basename(dir)), tape = game.world.codec.openTape(bytes)
      if (!play(game, tape).finish().recorded) continue
      return `Rules ${rules} still reproduce it. ` + (rival === undefined
        ? `Add --rules ${rules} to inspect it, or ask what an edit changed first with ./rend inspect ${called(project)} FILE --against ${rules}` : `Add --rules ${rules}`)
    } catch {} // such as a build from before a key was added
  }
  return `No build of ${name} left in .rend/pixels/${name}/web reproduces it either. Check out the rules that made it and inspect it there`
}

// ---- Text ----

const time = tick => `${(tick / 60).toFixed(1)} s`
const press = ({ names, x, y }) => names + (x === undefined ? "" : ` at ${x},${y}`)
const more = (count, what) => count ? [`  and ${count} more ${what}`] : []
const table = rows => {
  const widths = rows[0].map((_, i) => Math.max(...rows.map(row => String(row[i]).length)))
  return rows.map(row => "  " + row.map((cell, i) => String(cell).padEnd(widths[i])).join("  ").trimEnd())
}
const wrap = (parts, first, rest = "  ") => {
  const lines = []
  let line = first
  for (const part of parts) {
    if (line.length > first.length && line.length + part.length > 100) { lines.push(line.trimEnd()); line = rest }
    line += part + "  "
  }
  return [...lines, line.trimEnd()]
}
const finish = ({ outcome, inputs, metrics }) => `${({ loss: "lost", win: "won", trapped: "trapped" })[outcome] ?? "still running"} after ${inputs} inputs` +
  (metrics ? `, ${Object.entries(metrics).map(([name, value]) => `${name} ${value}`).join(", ")}` : "")
const happened = events => events.length ? `, events ${events.map(({ id, level }) => level ? `${id} (level ${level})` : id).join(", ")}` : ""
const moved = ({ changed, changedLeftOut }) => [...wrap(Object.entries(changed).map(([path, [from, to]]) => `${path} ${from} -> ${to}`), "  "), ...more(changedLeftOut, "fields")]

/** Numbers of one struct or one array share a line. */
function grid(world) {
  const lines = new Map()
  for (const [path, value] of Object.entries(world)) {
    const [, own, name] = path.match(/^(.*?)(?:(?:^|\.)(\w+)|\[\d+\])$/)
    if (!lines.has(own)) lines.set(own, [])
    lines.get(own).push(name ? `${name} ${value}` : String(value))
  }
  return [...lines].flatMap(([own, parts]) => wrap(parts, own ? `  ${own}: ` : "  ", own ? "    " : "  "))
}

function describeMoment({ at, inputs }) {
  const { tick, by, input, events, changed, world, leftOut = {} } = at, lines = []
  lines.push(tick === inputs ? `The end, after input ${tick - 1}: ${press(by)}${happened(events)}.`
    : `Moment ${tick} of ${inputs}, ${time(tick)}. ` + (by ? `Input ${tick - 1} was ${press(by)}${happened(events)}. ` : "") + `Input ${tick} is ${press(input)}.`)
  if (changed) lines.push(...(Object.keys(changed).length ? [`Input ${tick - 1} changed`, ...moved(at)] : [`Input ${tick - 1} changed none of these fields.`]))
  lines.push("World", ...grid(world))
  for (const [path, count] of Object.entries(leftOut)) lines.push(`  ${path} has ${count} more entries. See all with --fields '${path}' or one with --fields '${path}[${SHOWN}]'`)
  return lines
}

function describeWhen({ when, starts, moments, spans, inputs, ranges }) {
  if (!starts) return [`'${when}' never holds at any of ${inputs + 1} moments.`, ...Object.entries(ranges).map(([path, [low, high]]) => `  ${path} ${low === high ? `is always ${low}` : `runs from ${low} to ${high}`}`)]
  const rows = spans.slice(0, SHOWN).map(({ from, to, by, values }) => [to - from === 1 ? from : `${from} to ${to - 1}`, time(from),
    Object.entries(values).map(([path, value]) => `${path} ${value}`).join(", "), by ? `by ${press(by)}` : ""])
  return [`'${when}' starts to hold ${starts === 1 ? "once" : `${starts} times`} and holds at ${moments} of ${inputs + 1} moments.`,
    ...table([["moment", "time", "fields as it starts", "input before"], ...rows]), ...more(starts - rows.length, "in --json")]
}

function describeTrack({ track }) {
  return ["Each value with the moment it starts at."].concat(Object.entries(track).flatMap(([path, { min, max, changes, steps, turns, ranges, least }]) => {
    const points = (steps ?? turns)?.map(([tick, value]) => `${value} @${tick}`) ?? ranges.map(([tick, low, high]) => `${low === high ? low : `${low}..${high}`} @${tick}`)
    if (steps?.length === 1) return [`  ${path}: always ${steps[0][1]}`]
    return wrap(points, `  ${path}: `, "    ").concat(steps ? [] : [`    from ${min[1]} to ${max[1]}, ${changes} changes` + (least ? `. Turns of ${least} or less are left out` : ranges ? ". It turns too often to list, so this is its range from each of these moments on" : "")])
  }))
}

function describeAgainst({ compared, only, sides, inputs, worlds, spread, stretches, stopped, moments, missing }, { file, other }) {
  const rules = compared === "rules", [a, b] = sides, lines = []
  const label = (name, side, what) => `  ${name}  ${what}, ${rules ? "" : `seed ${side.seed}${side.profile ? ` profile ${side.profile}` : ""}, `}${finish(side)}` + (rules && side.recorded ? ", as recorded" : "")
  lines.push(label("A", a, rules ? `rules ${a.rules}` : file), label("B", b, rules ? `rules ${b.rules}` : other))
  for (const [name, list] of Object.entries(missing ?? {})) if (list.length) lines.push(`Only ${name === "a" ? "B" : "A"} has ${list.slice(0, 8).join(", ")}${list.length > 8 ? ` and ${list.length - 8} more` : ""}.`)
  const name = input => input ? press(input) : "nothing, the recording ends"
  if (inputs) lines.push(`The inputs first differ at input ${inputs.tick}, ${time(inputs.tick)}. A has ${name(inputs.a)}. B has ${name(inputs.b)}.`)
  else if (!rules) lines.push("The inputs are the same.")
  const what = only === undefined ? "worlds" : "chosen fields"
  if (!worlds) return [...lines, `The ${what} never differ in ${moments} shared moments.`]
  const made = worlds.by && (press(worlds.by[0]) === press(worlds.by[1]) ? press(worlds.by[0]) : worlds.by.map(press).join(" in A and ") + " in B")
  lines.push(`The ${what} first differ at moment ${worlds.tick}, ${time(worlds.tick)}, ${made ? `made by input ${worlds.tick - 1}: ${made}` : "before any input"}.`)
  lines.push(...table([["field", "A", "B"], ...Object.entries(worlds.fields).map(([path, pair]) => [path, ...pair])]), ...more(worlds.count - Object.keys(worlds.fields).length, "fields"))
  if (spread.length) {
    lines.push("Then it spreads.", ...table([["moment", "differ", "for the first time"], ...spread.slice(0, TURNS).map(({ tick, differ, added, more = 0 }) =>
      [tick, differ, added.slice(0, 8).join(", ") + (added.length + more > 8 ? ` and ${added.length + more - 8} more` : "")])]), ...more(spread.length - TURNS > 0 ? spread.length - TURNS : 0, "moments in --json"))
  }
  const ranges = stretches.slice(-8).map(([from, to]) => to - from === 1 ? from : `${from} to ${to - 1}`)
  const single = stretches.length === 1 && !String(ranges[0]).includes(" ")
  lines.push(`They differ at ${single ? "moment" : "moments"} ${stretches.length > 8 ? `${stretches[0][0]} to ${stretches[0][1] - 1}, then after others ` : ""}${ranges.join(", ")}. ` +
    (stopped ? `This stopped looking there, after ${AHEAD} of them.` : `Both have ${moments} moments.`))
  return lines
}

function describeWhy({ game: name, why }, { game = name, file }) {
  const { over, final, policy, tries, ms, finished, open, change } = why
  const lines = [`Input ${over - 1} lost it, ${time(over)}${happened(final.events)}. It changed`, ...moved(final)]
  const gaps = skipped => skipped ? `, skipping up to ${skipped} between two tries` : ""
  if (change.at === null) lines.push(`No other input at any moment tried back to ${change.back}${gaps(change.skipped)} let ${policy} win.`)
  else {
    const { at, from, to, fork, skipped } = change
    lines.push(`The last input whose change wins is ${at}, ${time(at)}, ${over - at} before the end${gaps(skipped)}.`,
      `Hold ${press(to)} there and not ${press(from)}, and ${policy}, playing on from there, ${finish(fork)}. Prove it:`,
      `  ./rend fork ${game} ${/^[\w./-]+$/.test(file) ? file : `'${file.replaceAll("'", "'\\''")}'`} --at ${at} --keys ${to.names} --policy ${policy}`)
  }
  if (open) lines.push(open.at === null ? `Without a change, ${policy} wins from no moment tried back to ${open.back}${gaps(open.skipped)}.`
    : `Without a change, ${policy} still wins from moment ${open.at}, ${time(open.at)}, and from none tried after it${gaps(open.skipped)}.`)
  if (!finished) lines.push("Time ran out before the search was complete. Give it more with --seconds N.")
  return [...lines, `This is evidence from ${tries} tries with ${policy} in ${(ms / 1000).toFixed(1)} s, not proof. A better player might win from later.`]
}

/** The report for a person. `names` holds the files as they were typed, and the game as a command takes it. */
export function describe(report, names = {}) {
  const { game, seed, profile, rules, compared } = report
  const body = report.at ? describeMoment(report) : report.when ? describeWhen(report) : report.track ? describeTrack(report)
    : report.why ? describeWhy(report, names) : describeAgainst(report, names)
  const head = compared ? `${game}, ${compared === "rules" ? `one recording under two builds, seed ${seed ?? report.sides[0].seed}` : "two recordings"}`
    : `${game} seed ${seed}${profile ? ` profile ${profile}` : ""}, ${finish(report)}. Rules ${rules}`
  return [head, ...body].join("\n")
}

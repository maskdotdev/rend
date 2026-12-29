// What people played on the pages of ./rend share. Each run is an ordinary recording with a note beside it that says when
// and in which browser it was played, under which rules, and what the player said. ./rend runs plays them again and
// prints what happened. It has no score, because only the person knows whether it was fun.
import { mkdirSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { SAYS } from "../../platform/web/playtest.mjs"
import { called } from "../export/project.mjs"
import { headless } from "./build.mjs"
import { earlier } from "./earlier.mjs"
import { fromModule, measures } from "./machine.mjs"
import { tapeCodec, tapeText } from "./tape.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
export const folder = ({ name }) => join(root, ".rend/share", name)
const VISIT = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(\d{3})-[0-9a-f]{8}$/, FORMAT = 1
const NAME = 12 // letters of a build's name
const LOOK = 5 // moments to suggest
const DAY = 86400000, SOON = 600 // seconds. After a longer break a player came back

/** Names one opening of a page by its time, to the millisecond and in UTC, so names sort. */
export const visitName = (date, random) => date.toISOString().replace(/[-:.Z]/g, "").replace("T", "-") + "-" + random

// ---- Keeping ----

/**
 * Checks what a page sent and writes it to `to`. A page sends each run several times while it grows, so a copy that was
 * overtaken by a later one changes nothing. Returns the note, or null for such a copy.
 */
export function keep(project, sent, to = folder(project)) {
  const fail = what => { throw Error(`The page sent ${what}`) }
  const whole = (value, max, what) => Number.isInteger(value) && value >= 0 && value <= max ? value : fail(`no ${what}`)
  const text = (value, max, what) => typeof value === "string" && value.length <= max ? value : fail(`no ${what}`)
  if (!sent || typeof sent !== "object") fail("no run")
  if (!VISIT.test(text(sent.visit, 32, "visit"))) fail("an unknown visit")
  if (!/^[0-9a-f]{24}$/.test(sent.rules)) fail("unknown rules")
  if (!/^[0-9a-f]{8}$/.test(sent.player)) fail("an unknown player")
  if (!Array.isArray(sent.marks) || sent.marks.length > 200) fail("no list of marks")
  const bytes = Buffer.from(text(sent.tape, tapeText(project), "recording"), "base64"), tape = tapeCodec(project).openTape(new Uint8Array(bytes))
  const note = {
    format: FORMAT, game: project.name, visit: sent.visit, run: whole(sent.run, 9999, "run"), copy: whole(sent.copy, 1e9, "copy"),
    rules: sent.rules, metrics: Object.keys(project.metrics ?? {}), player: sent.player, inputs: tape.length, over: sent.over === true, left: sent.left === true,
    // Milliseconds since the page opened, of the first and the last input.
    began: whole(sent.began, 30 * DAY, "beginning"), last: whole(sent.last, 30 * DAY, "end"),
    marks: sent.marks.map(mark => ({ at: Math.min(whole(mark?.at, 1e9, "moment"), tape.length), says: SAYS.includes(mark.says) ? mark.says : fail("an unknown word"),
      ...(mark.practice === true && { practice: true }), ...(mark.text !== undefined && { text: text(mark.text, 200, "text") }) })),
    screen: { width: whole(sent.screen?.width, 1e5, "width"), height: whole(sent.screen.height, 1e5, "height"), touch: sent.screen.touch === true },
    ...(sent.error !== undefined && { error: text(sent.error, 500, "error") }),
  }
  const file = join(to, `${note.visit}-${note.run}`), known = file + ".json"
  if (existsSync(known) && JSON.parse(readFileSync(known, "utf8")).copy >= note.copy) return null
  mkdirSync(to, { recursive: true })
  // The note comes last, so it never describes a recording that is not there.
  for (const [name, data] of [[`${file}.${project.tape.extension}`, bytes], [known, JSON.stringify(note, null, 2) + "\n"]]) {
    try {
      writeFileSync(name + ".tmp", data)
      renameSync(name + ".tmp", name)
    } finally { rmSync(name + ".tmp", { force: true }) }
  }
  return note
}

// ---- Reading ----

function notes(project, from) {
  if (!existsSync(from)) return []
  return readdirSync(from).filter(name => /-\d+\.json$/.test(name) && VISIT.test(name.replace(/-\d+\.json$/, "")))
    .map(name => ({ ...JSON.parse(readFileSync(join(from, name), "utf8")), file: join(from, name.replace(/json$/, project.tape.extension)) }))
    .filter(({ format }) => format === FORMAT)
    .sort((a, b) => a.visit < b.visit ? -1 : a.visit > b.visit ? 1 : a.run - b.run)
}

/**
 * Plays a recording and lists the rounds that ended in it, since a game with a title screen holds several in one. A round
 * begins with the first key after the last end. `idle` counts the inputs before anyone pressed a key.
 */
export function rounds(world, tape) {
  const ends = []
  const point = world.project?.controls?.point ?? 0 // a pointer that only moves starts nothing
  let before = "running", stopped, idle, start
  world.reset(tape.seed, tape.profile, tape.version, tape.first)
  for (let tick = 0; tick < tape.length; tick++) {
    const input = tape.at(tick), pressed = input[0] & ~point
    if (pressed) {
      idle ??= tick
      start ??= tick
    }
    try { world.tick(...input) } catch (error) {
      stopped = { at: tick, why: error.message }
      break
    }
    const now = world.outcome()
    if (now !== before && now !== "running") {
      const end = { at: tick + 1, from: start ?? tick, outcome: now, metrics: world.observe() }
      // A round that was won can go on and be lost. That is one end.
      if (before === "running") ends.push(end)
      else ends[ends.length - 1] = { ...end, from: ends.at(-1).from }
    }
    if (now === "running" && before !== "running") start = pressed ? tick : undefined
    before = now
  }
  const played = { idle: idle ?? tape.length, ends }
  if (stopped) return { ...played, stopped, verified: false }
  return { ...played, outcome: before, metrics: world.observe(), verified: world.codec.worldHash(world.s) === tape.finalHash }
}

const opened = visit => {
  const [, year, month, day, hour, minute, second, thousandth] = visit.match(VISIT).map(Number)
  return Date.UTC(year, month - 1, day, hour, minute, second, thousandth)
}
const seconds = ticks => Math.round(ticks / 6) / 10

/** How much was played of each game, newest first, without replaying anything. */
export function overview(projects, from = folder) {
  return projects.map(project => {
    const all = notes(project, from(project)), count = key => new Set(all.map(note => note[key])).size
    return { game: project.name, runs: all.length, browsers: count("player"), visits: count("visit"), seconds: Math.round(all.reduce((sum, { inputs }) => sum + inputs / 60, 0)),
      marks: all.reduce((sum, { marks }) => sum + marks.length, 0), stopped: all.filter(({ error }) => error).length, last: all.at(-1)?.visit }
  }).filter(({ runs }) => runs).sort((a, b) => a.last < b.last ? 1 : -1)
}

/** Replays the last runs under the rules that made them. */
export async function readRuns(project, { last = 20, from = folder(project) } = {}) {
  const all = notes(project, from), current = basename(dirname(await headless(project))), worlds = new Map()
  // Earlier rules may have measured other things. Their note has the names, and without a fit there are no numbers.
  async function world({ rules, metrics }) {
    const key = [rules, ...metrics].join()
    if (!worlds.has(key)) {
      const bytes = readFileSync(join(earlier(project, rules), "game.wasm"))
      const load = names => fromModule({ ...project, metrics: Object.fromEntries(names.map(name => [name, "last"])) }, bytes)
      const world = await load(metrics)
      worlds.set(key, measures(world) ? world : await load([]))
    }
    return worlds.get(key)
  }
  const time = ({ visit, began }) => opened(visit) + began, runs = []
  for (const note of all.slice(-last)) {
    const { visit, run, rules, player, inputs, over, left, screen, file, error } = note
    // Whether the person wanted another run is worth more than anything they could be asked. They may have opened the page again.
    const next = all.slice(all.indexOf(note) + 1).find(other => other.player === player)
    const gap = next && (next.visit === visit ? Math.round((next.began - note.last) / 100) / 10 : Math.round((time(next) - opened(visit) - note.last) / 1000))
    let played
    try {
      const machine = await world(note)
      played = rounds(machine, machine.codec.openTape(new Uint8Array(readFileSync(file))))
    } catch (cause) { played = { idle: 0, ends: [], verified: false, unread: cause.message } }
    runs.push({
      run: runs.length + 1, file: relative(root, file), started: new Date(time(note)).toISOString(), visit, player,
      device: screen.touch ? "touch" : "keys", rules: rules.slice(0, NAME), current: rules === current, inputs, seconds: seconds(inputs - played.idle), ...played,
      over, left, ...(next && { [gap <= SOON ? "again" : "back"]: Math.max(0, gap) }),
      marks: note.marks.map(mark => ({ ...mark, seconds: seconds(mark.at) })), ...(error !== undefined && { error }),
    })
  }
  const count = key => new Set(runs.map(run => run[key])).size
  return { game: project.name, typed: project.typed, kept: all.length, browsers: count("player"), visits: count("visit"), seconds: Math.round(runs.reduce((sum, run) => sum + run.seconds, 0)),
    runs, look: suggest(project, runs) }
}

/** The moments that say most, as commands. What the player said comes first, then where the game lost them. */
function suggest(project, runs) {
  const name = called(project), found = [], add = (run, what, at) => {
    if (found.length === LOOK || !run.verified) return // the picture needs a recording that replays to its end
    const stem = run.file.replace(/\.\w+$/, ""), moments = at === undefined ? "" : ` --at ${[...new Set([-120, -60, 0, 60].map(ticks => Math.min(Math.max(at + ticks, 0), run.inputs)))].join()}`
    const command = `./rend replay ${name} ${run.file}${run.current ? "" : ` --rules ${run.rules}`} --sheet ${stem}-${at ?? "end"}.png${moments}`
    if (!found.some(other => other.command === command)) found.push({ run: run.run, what, command })
  }
  const recent = runs.toReversed(), gone = recent.filter(({ left, again }) => left && again === undefined)
  for (const run of recent) for (const { at, says, text, practice } of run.marks) if (!practice) add(run, `${says} at ${seconds(at)} s${text ? `, "${text}"` : ""}`, at)
  for (const run of gone) if (run.outcome === "running") add(run, `left ${seconds(run.inputs - (run.ends.at(-1)?.at ?? run.idle))} s after ${run.ends.length ? "the last end" : "the first key"}`)
  for (const run of gone) if (run.outcome !== "running" && run.ends.length) add(run, `stopped playing after this ${run.outcome}`, run.ends.at(-1).at)
  const losses = runs.filter(({ verified }) => verified).flatMap(run => run.ends.filter(({ outcome }) => outcome === "loss").map(end => ({ run, ...end, took: end.at - end.from })))
  const quickest = losses.sort((a, b) => a.took - b.took)[0]
  if (quickest) add(quickest.run, `the quickest loss, after ${seconds(quickest.took)} s`, quickest.at)
  return found
}

// ---- Text ----

const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`
const many = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`
const plain = text => text.replace(/[^\x20-\x7e\xa0-\u024f]/g, " ") // a stranger wrote it and a terminal prints it

const span = seconds => seconds < 120 ? `${seconds} s` : seconds < 7200 ? `${Math.round(seconds / 60)} min` : seconds < 172800 ? `${Math.round(seconds / 3600)} h` : `${Math.round(seconds / 86400)} days`

function ending({ ends, stopped, error, unread, outcome, left, verified }, typed) {
  if (unread) return "cannot be replayed"
  if (stopped || error) return "the game stopped"
  if (!verified) return "does not replay"
  const last = { win: "won", loss: "lost" }[outcome], before = ends.length - (last ? 1 : 0)
  // A typed game only records a run. Another may show its title screen now.
  return [...(before ? [many(before, "round")] : []), last ?? (!left ? "no end yet" : typed ? "left while playing" : "left before an end")].join(", then ")
}

export function describeAll(games) {
  if (!games.length) return "Nobody has played on a page of ./rend share yet. Start one with ./rend share"
  return games.map(({ game, runs, browsers, visits, seconds, marks, stopped }) => `${game.padEnd(14)}${many(runs, "run").padEnd(10)}${clock(seconds).padStart(6)} of play  ${many(browsers, "browser")}, ${many(visits, "visit")}` +
    `${marks ? `, ${many(marks, "mark")}` : ""}${stopped ? `, stopped ${many(stopped, "time")}` : ""}`).join("\n") + "\n\nSee one with ./rend runs GAME"
}

/** The report for a person. `asked` is the game as a command takes it. */
export function describe({ game, typed, kept, browsers, visits, seconds, runs, look }, asked = game) {
  if (!runs.length) return `Nobody has played ${game} on a page of ./rend share yet. Start one with ./rend share ${asked}`
  const lines = [`${game}: ${many(runs.length, "run")}${kept > runs.length ? ` (the last of ${kept})` : ""}, ${many(browsers, "browser")}, ${many(visits, "visit")}, ${clock(seconds)} of play`, ""]
  const rows = runs.map(run => [String(run.run), run.started.slice(5, 16).replace("T", " "), run.device, clock(run.seconds), ending(run, typed),
    run.again !== undefined ? `again after ${span(run.again)}` : run.back !== undefined ? `back after ${span(run.back)}` : run.left && run.outcome !== "running" ? "then left" : "",
    Object.entries(run.metrics ?? run.ends.at(-1)?.metrics ?? {}).map(([name, value]) => `${name} ${value}`).join("  ")])
  const wide = rows[0].slice(0, -1).map((_, i) => Math.max(...rows.map(row => row[i].length)))
  rows.forEach((row, i) => {
    const run = runs[i]
    lines.push(`  ${row.map((cell, n) => cell.padEnd(wide[n] ?? 0)).join("  ").trimEnd()}${run.current ? "" : `  (earlier rules ${run.rules})`}`)
    for (const { seconds, says, text, practice } of run.marks) lines.push(`       ${says} ${practice ? "in practice" : `at ${seconds} s`}${text ? `: ${plain(text)}` : ""}`)
    const broken = run.error ?? run.stopped?.why ?? run.unread
    if (broken) lines.push(`       ${plain(broken)}${run.stopped ? `. A replay stops there too, at input ${run.stopped.at}` : ""}`)
  })
  lines.push("", "Times are UTC.")
  if (look.length) lines.push("", "Worth a look", ...look.flatMap(({ run, what, command }) => [`  Run ${run}: ${plain(what)}`, `    ${command}`]))
  return lines.join("\n")
}

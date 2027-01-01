// Builds and runs a game's headless campaign worker. The game supplies the rules and an agent. Its
// project names the policies and metrics. The scheduler in worker/ is shared.
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { bloodCache, compilerStamp, tools } from "../lib/tools.mjs"
import { policyNumber } from "./press.mjs"
import { sources, syncFiles, workspace, writeFiles } from "./sources.mjs"

export { writeFiles }
const root = fileURLToPath(new URL("../../", import.meta.url))
const exec = promisify(execFile)
const library = "tools/pixels/worker"
export const flags = ["--release", "--opt", "3", ...(process.platform === "darwin" ? ["--lto", "full"] : [])]
const reuse = 200 // builds in one folder. The compiler adds about 1 MB to its cache each time
const reductions = { sum: ".Sum", max: ".Max", last: ".Last" }
const rowColumns = ["seed", "outcome", "inputs", "hash"]
const totalColumns = ["runs", "wins", "losses", "firstWin", "firstLoss", "longest", "inputs", "hash"]

/**
 * Checks the settings a worker needs and ignores the rest of the project.
 *   name          Blood package and namespace
 *   home          its folder, relative to the repository
 *   typed         whether the world is a struct
 *   words         world size in u32 words. A typed world knows its own
 *   policies      names, in the order the game numbers them
 *   metrics       observation name to "sum", "max" or "last", in the order observe writes them
 *   observations  version passed to observe, default 1
 *   maxTicks      longest campaign, default 36000
 *   text          { row, summary } column names for a plain text report, default JSON
 */
export function readWorker(project) {
  const { name, home, typed = false, words, policies, metrics, observations = 1, maxTicks = 36000, text } = project
  const fail = message => { throw Error(`${name ?? "Project"} worker: ${message}`) }
  const identifier = value => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(value)
  const whole = (value, max) => Number.isInteger(value) && value >= 1 && value <= max
  if (typeof name !== "string" || !/^[a-z][a-z0-9_]{0,47}$/.test(name)) fail("name must be a Blood package name")
  if (name === "trials" || name === "worker_entry") fail("this name belongs to the worker")
  if (typeof home !== "string") fail("home must be a folder")
  if (!existsSync(join(root, home, "package.blood"))) fail(`no package.blood in ${home}`)
  if (!typed && !whole(words, 1 << 26)) fail("words must be a whole number up to 67108864")
  if (!whole(observations, 0xffffffff)) fail("observations must be a version number from 1")
  if (!whole(maxTicks, 0xfffffffe)) fail("maxTicks must be a positive whole number")
  if (!Array.isArray(policies) || !policies.length || !policies.every(name => typeof name === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(name)) ||
      new Set(policies).size !== policies.length) fail("policies must be a list of distinct names")
  if (!metrics || typeof metrics !== "object" || Array.isArray(metrics)) fail("metrics must map names to sum, max or last")
  const fields = Object.entries(metrics)
  if (fields.length > 256) fail("at most 256 metrics are supported")
  for (const [key, reduction] of fields) {
    if (!identifier(key)) fail(`invalid metric name '${key}'`)
    if (!Object.hasOwn(reductions, reduction)) fail(`metric '${key}' must use sum, max or last`)
  }
  if (text) {
    for (const [kind, own] of [["row", rowColumns], ["summary", totalColumns]]) {
      if (!Array.isArray(text[kind]) || !text[kind].length) fail(`text.${kind} must list columns`)
      const unknown = text[kind].find(column => !own.includes(column) && !Object.hasOwn(metrics, column))
      if (unknown !== undefined) fail(`text.${kind} has no column '${unknown}'`)
    }
  }
  return { name, home, edits: project.edits, typed, words, asks: !!project.messages?.server, keys: project.keys ?? 0, width: project.width ?? 1, height: project.height ?? 1, policies, fields, observations, maxTicks, text }
}

const quote = names => names.map(name => JSON.stringify(name)).join(", ")

// A typed world is copied into words for its hash, and Blood wants the length of an array as a number. A worker whose world has
// outgrown it exits with OUTGROWN and says how many words it needs. The next build starts from that number.
const OUTGROWN = 3
const roomFile = name => join(root, ".rend/workers", name, "room")
function room(name) {
  try { return Number(readFileSync(roomFile(name), "utf8")) || 1024 }
  catch (error) { if (error.code === "ENOENT") return 1024; throw error }
}

function entry({ name, typed, words, asks, keys, width, height, policies, fields, observations, maxTicks, text }, places) {
  const read = file => readFileSync(join(root, library, file + ".blood.in"), "utf8"), space = typed && room(name)
  return (read(typed ? "typed" : "entry") + read("main")).replace(/@([A-Z]+)@/g, (_, key) => ({
    PLACES: places ? `, places: [u32; ${places}] = [0; ${places}]` : "",
    CLEAR: places ? `\n        g.places = [0; ${places}]` : "",
    PLAY: (places ? `rend.play.delayed<${name}.World>(mut g.world, mut g.places, input)` : `${name}.World.step(mut g.world, input)\n    true`) + (asks ? ` && rend.play.unheard<${name}.World>(mut g.world)` : ""),
    OBSERVE: fields.length ? name + ".observe(version, g.world, mut fields)" : "0",
    ROOM: space, KEYS: keys, WIDTH: width, HEIGHT: height, GUARD: typed ? `if SIZE / 4 > ${space} {
        std.sys.Stdio.eprintln("\${SIZE / 4}")
        return ${OUTGROWN}
    }
    ` : "",
    GAME: name, WORDS: typed ? "SIZE / 4" : words, VERSION: observations, TICKS: maxTicks, POLICIES: quote(policies),
    FIELDS: fields.map(([key, kind]) => `trials.Field { name: "${key}", reduction: ${reductions[kind]} }`).join(", "),
    ROW: quote(text?.row ?? []), SUMMARY: quote(text?.summary ?? []),
  })[key])
}

/** Every file of the private workspace that builds this worker, by relative path. */
export function workerFiles(project, { tests = false } = {}) {
  const worker = readWorker(project), { packages, files, worker: paths } = sources(project, tests ? "worker-tests" : "worker")
  const settings = join(library, "package.blood")
  files.set(settings, readFileSync(join(root, settings), "utf8"))
  for (const path of paths) files.set(path, readFileSync(join(root, path), "utf8"))
  files.set("workspace.blood", workspace([library, ...packages.map(({ at }) => at), "worker_entry"]))
  files.set("worker_entry/package.blood", `Package { name: "worker_entry", entry: "worker_entry.main", ffi: Ffi {${worker.typed ? ` symbols: ["memcpy"] ` : ""}}, ` +
    `deps: [Dep { name: "trials" }, Dep { name: "${worker.name}" }${worker.typed ? `, Dep { name: "rend" }` : ""}] }\n`)
  files.set("worker_entry/src/main.blood", entry(worker, project.pictures?.places))
  return files
}

let compiler
async function blood() {
  const path = (await exec("./rend", ["blood-path"], { cwd: root })).stdout.trim()
  return { path, version: compilerStamp(path) }
}

/** Runs the pinned compiler in a private workspace and keeps its cache there, so that both go together. */
export async function compile(dir, args) {
  tools("native")
  compiler ??= blood()
  const { path } = await compiler
  try {
    return await exec(path, [args[0], "--db", bloodCache, ...args.slice(1)], { cwd: dir, maxBuffer: 1 << 26 })
  } catch (error) {
    throw Error(`Blood ${args[0]} failed\n${error.stdout ?? ""}${error.stderr || error.message}`, { cause: error })
  }
}

function fingerprint(version, files = []) {
  const hash = createHash("sha256").update([version, process.platform, process.arch, process.env.BLOOD_CPU, process.env.BLOOD_CC, ...flags].join("\0"))
  for (const [name, text] of [...files].sort(([a], [b]) => a < b ? -1 : 1)) hash.update(`\0${name}\0${text.length}\0`).update(text)
  return hash.digest("hex").slice(0, 24)
}

/** Compiles to result/trials. Returns false if the world has outgrown its room, which is larger the next time. */
async function compileWorker(project, { files, version, revision }, source, result) {
  syncFiles(source, files)
  await compile(source, ["build", "worker_entry.main", ...flags, "-o", join(result, "trials")])
  if (fingerprint(version, workerFiles(project)) !== revision) throw Error(`${project.name} changed during the build. Run it again.`)
  // Without arguments a worker only prints its usage, unless its world has outgrown the room.
  let needed
  if (project.typed) await exec(join(result, "trials"), []).catch(error => {
    if (error.code === OUTGROWN) needed = Number(error.stderr)
  })
  if (needed) writeFileSync(roomFile(project.name), String(2 ** Math.ceil(Math.log2(needed))))
  return !needed
}

/** Builds a worker in the new folder `to` from nothing, for measurements. trials() would keep one that another
 *  Clang compiled, because asking for Clang's version every time costs more than it is worth to a player. */
export async function freshTrials(project, to) {
  compiler ??= blood()
  // A copy of the same compiler on another machine has a different cache stamp.
  const { path } = await compiler
  const version = createHash("sha256").update(readFileSync(path)).digest("hex")
  mkdirSync(join(root, ".rend/workers", project.name), { recursive: true }) // for the room
  for (;;) {
    const files = workerFiles(project), revision = fingerprint(version, files), source = join(to, "source")
    mkdirSync(to)
    let done = false
    try {
      done = await compileWorker(project, { files, version, revision }, source, to)
      if (done) return { exe: join(to, "trials"), rules: revision }
    } finally { rmSync(done ? source : to, { recursive: true, force: true }) }
  }
}

const building = new Map()

/** Builds the worker if anything it depends on changed. Returns the executable's path. */
export async function trials(project) {
  compiler ??= blood()
  const { version } = await compiler
  const files = workerFiles(project)
  const revision = fingerprint(version, files)
  const parent = join(root, ".rend/workers", project.name)
  const to = join(parent, revision), exe = join(to, "trials")
  if (existsSync(exe)) return exe
  if (!building.has(to)) building.set(to, build().finally(() => building.delete(to)))
  return await building.get(to) ?? trials(project)

  // A build takes the folder that the last one left, by renaming it. If two start together, the second
  // finds nothing to take and begins with an empty folder. Neither waits or sees the other's files.
  async function build() {
    mkdirSync(parent, { recursive: true })
    const kept = join(parent, ".kept-" + fingerprint(version).slice(0, 8))
    const stage = mkdtempSync(join(parent, ".build-"))
    const source = join(stage, "source"), result = join(stage, "result"), count = join(stage, "builds")
    let builds = 0, reusable = true
    try {
      try {
        renameSync(kept, stage)
        builds = Number(readFileSync(count, "utf8"))
      } catch (error) { if (error.code !== "ENOENT") throw error }
      rmSync(result, { recursive: true, force: true })
      mkdirSync(result)
      if (!await compileWorker(project, { files, version, revision }, source, result)) return null
      // Publish with one rename. Another process building the same revision can win.
      try { renameSync(result, to) }
      catch (error) { if (!existsSync(exe)) throw error }
      return exe
    } catch (error) {
      // An ordinary compiler error leaves a sound cache. One that was killed may not.
      if (error.cause?.signal) reusable = false
      throw error
    } finally {
      try {
        if (!reusable || ++builds >= reuse) throw Error("Start again")
        writeFileSync(count, String(builds))
        renameSync(stage, kept)
      } catch { rmSync(stage, { recursive: true, force: true }) }
    }
  }
}

// Every worker stays under the name of its rules, so an earlier version can play again.
function earlier({ name }, rules) {
  const parent = join(root, ".rend/workers", name)
  const found = /^[0-9a-f]{6,24}$/.test(rules) && existsSync(parent) ? readdirSync(parent).filter(entry => entry.startsWith(rules)) : []
  if (found.length !== 1) throw Error(`${found.length ? "Several builds" : "No build"} of ${name} here match rules '${rules}'`)
  return join(parent, found[0], "trials")
}

/**
 * Plays a batch and returns its totals, with one entry per seed when rows is set.
 * Aborting the signal ends the worker. Any refused or trapped campaign rejects
 * with the lowest seed that reproduces it. The result names its rules. Pass that name
 * back as rules to play the same worker again after an edit. A policy can also be a player named in press.mjs. A profile
 * replaces the one the policy would start with. `built` names another executable of this game. The error of a failed
 * run has its seed.
 */
export async function playTrials(project, { seed = 1, count = 1, policy = project.policies[0], ticks,
  jobs = Math.min(count, 8, availableParallelism()), rows = false, rules, signal, profile, built } = {}) {
  const number = policyNumber(project.policies, policy)
  if (number < 0) throw Error(`Unknown policy '${policy}'. Choose ${project.policies.join(", ")}`)
  const exe = built ?? (rules === undefined ? await trials({ ...project, text: undefined }) : earlier(project, rules))
  const limit = ticks ?? Math.min(14400, project.maxTicks ?? 36000)
  async function play(seed, count) {
    const args = [seed, count, Math.min(jobs, count), number, limit, ...rows ? [] : ["--summary"],
      ...profile === undefined ? [] : ["--profile", profile]].map(String)
    try {
      const { stdout } = await exec(exe, args, { signal, maxBuffer: 1 << 30 })
      const lines = stdout.trimEnd().split("\n").map(line => JSON.parse(line))
      return { lines }
    } catch (error) {
      // Blood ends a trapped program with status 101.
      if (error.code === 101) return { trap: error.stderr.match(/^blood trap: (.*)$/m)?.[1] ?? "unknown trap" }
      if (typeof error.code !== "number") throw error
      const failed = error.stderr.match(/\(seed (\d+)\)$/m)
      throw Object.assign(Error(error.stderr.trim(), { cause: error }), failed && { seed: Number(failed[1]) })
    }
  }

  let { lines, trap } = await play(seed, count)
  if (trap) {
    // Campaigns are deterministic. Halve the range until one seed is left.
    let first = seed, left = count
    while (left > 1) {
      const half = left >> 1
      const result = await play(first, half)
      if (result.trap) left = half
      else {
        first += half
        left -= half
      }
    }
    trap = (await play(first, 1)).trap
    if (!trap) throw Error(`${project.name} ${policy} trapped between seeds ${seed} and ${seed + count - 1}, but not when repeated`)
    throw Object.assign(Error(`${project.name} ${policy} trapped at seed ${first}: ${trap}`), { seed: first, trap })
  }
  const totals = lines.pop()
  if (rules !== undefined && totals?.policy !== policy) throw Error(`Rules ${rules} have a different list of policies`)
  if (totals?.format !== 1 || totals.game !== project.name ||
      (rules === undefined && totals.observations !== (project.observations ?? 1)) ||
      totals.runs !== count || lines.length !== (rows ? count : 0)) throw Error("Incomplete batch.")
  totals.rules = basename(dirname(exe)).slice(0, 12)
  return rows ? { ...totals, rows: lines } : totals
}

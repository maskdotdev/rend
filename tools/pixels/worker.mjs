// Builds and runs a game's headless campaign worker. The game supplies the rules and an agent. Its
// project names the policies and metrics. The scheduler in worker/ is shared.
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
  writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const root = fileURLToPath(new URL("../../", import.meta.url))
const exec = promisify(execFile)
const library = "tools/pixels/worker"
const flags = ["--release", "--opt", "3", ...(process.platform === "darwin" ? ["--lto", "full"] : [])]
const reductions = { sum: ".Sum", max: ".Max", last: ".Last" }
const rowColumns = ["seed", "outcome", "inputs", "hash"]
const totalColumns = ["runs", "wins", "losses", "firstWin", "firstLoss", "longest", "inputs", "hash"]

/**
 * Checks the settings a worker needs and ignores the rest of the project.
 *   name          Blood package and namespace
 *   home          its folder, relative to the repository
 *   words         world size in u32 words
 *   policies      names, in the order the game numbers them
 *   metrics       observation name to "sum", "max" or "last", in the order observe writes them
 *   observations  version passed to observe, default 1
 *   maxTicks      longest campaign, default 36000
 *   text          { row, summary } column names for a plain text report, default JSON
 */
export function readWorker(project) {
  const { name, home, words, policies, metrics, observations = 1, maxTicks = 36000, text } = project
  const fail = message => { throw Error(`${name ?? "Project"} worker: ${message}`) }
  const identifier = value => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(value)
  const whole = (value, max) => Number.isInteger(value) && value >= 1 && value <= max
  if (typeof name !== "string" || !/^[a-z][a-z0-9_]{0,47}$/.test(name)) fail("name must be a Blood package name")
  if (name === "trials" || name === "worker_entry") fail("this name belongs to the worker")
  if (typeof home !== "string" || relative(root, join(root, home)).startsWith("..")) fail("home must be a folder in this repository")
  if (!existsSync(join(root, home, "package.blood"))) fail(`no package.blood in ${home}`)
  if (!whole(words, 1 << 26)) fail("words must be a whole number up to 67108864")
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
  return { name, home, words, policies, fields, observations, maxTicks, text }
}

const quote = names => names.map(name => JSON.stringify(name)).join(", ")

function entry({ name, words, policies, fields, observations, maxTicks, text }) {
  return readFileSync(join(root, library, "entry.blood.in"), "utf8").replace(/@([A-Z]+)@/g, (_, key) => ({
    OBSERVE: fields.length ? name + ".observe(version, world, mut fields)" : "0",
    GAME: name, WORDS: words, VERSION: observations, TICKS: maxTicks, POLICIES: quote(policies),
    FIELDS: fields.map(([key, kind]) => `trials.Field { name: "${key}", reduction: ${reductions[kind]} }`).join(", "),
    ROW: quote(text?.row ?? []), SUMMARY: quote(text?.summary ?? []),
  })[key])
}

const manifest = folder => readFileSync(join(root, folder, "package.blood"), "utf8")

// The game and the workspace packages it needs, found by the names in their manifests.
function packages(home, name) {
  const named = folder => manifest(folder).match(/\bname:\s*"([^"]+)"/)?.[1]
  const members = [...readFileSync(join(root, "workspace.blood"), "utf8").matchAll(/"([^"]+)"/g)].map(match => match[1])
  if (named(home) !== name) throw Error(`${home}/package.blood does not name '${name}'`)
  const found = new Map([[name, home]])
  for (const folder of found.values()) {
    const wanted = manifest(folder).replace(/\btest_deps:\s*\[[^\]]*\]/, "").match(/\bdeps:\s*\[([^\]]*)\]/)?.[1] ?? ""
    for (const [, dependency] of wanted.matchAll(/\bname:\s*"([^"]+)"/g)) {
      if (found.has(dependency)) continue
      const member = members.find(path => existsSync(join(root, path, "package.blood")) && named(path) === dependency)
      if (!member) throw Error(`${folder} depends on '${dependency}', which is not in workspace.blood`)
      found.set(dependency, member)
    }
  }
  return [...found.values()]
}

/** Every file of the private workspace that builds this worker, by relative path. */
export function workerFiles(project, { tests = false } = {}) {
  const worker = readWorker(project)
  const files = new Map()
  const folders = [library, ...packages(worker.home, worker.name)]
  for (const folder of folders) {
    files.set(join(folder, "package.blood"), manifest(folder))
    for (const name of readdirSync(join(root, folder, "src"), { recursive: true }).sort()) {
      if (!name.endsWith(".blood") || name.endsWith("_tests.blood") && !(tests && folder === library)) continue
      files.set(join(folder, "src", name), readFileSync(join(root, folder, "src", name), "utf8"))
    }
  }
  files.set("workspace.blood", `Workspace { members: [${quote([...folders, "worker_entry"])}] }\n`)
  files.set("package.lock", readFileSync(join(root, "package.lock"), "utf8"))
  files.set("worker_entry/package.blood", `Package { name: "worker_entry", entry: "worker_entry.main", ffi: Ffi {}, ` +
    `deps: [Dep { name: "trials" }, Dep { name: "${worker.name}" }] }\n`)
  files.set("worker_entry/src/main.blood", entry(worker))
  return files
}

export function writeFiles(dir, files) {
  for (const [name, text] of files) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
}

let compiler
async function blood() {
  const path = (await exec("./rend", ["blood-path", "--prepare"], { cwd: root })).stdout.trim()
  return { path, version: (await exec(path, ["--version"])).stdout }
}

/** Runs the pinned compiler in a private workspace. */
export async function compile(dir, args) {
  compiler ??= blood()
  const { path } = await compiler
  try {
    return await exec(path, args, { cwd: dir, maxBuffer: 1 << 26 })
  } catch (error) {
    throw Error(`Blood ${args[0]} failed\n${error.stdout ?? ""}${error.stderr || error.message}`)
  }
}

function fingerprint(version, files) {
  const hash = createHash("sha256").update([version, process.platform, process.arch, process.env.BLOOD_CPU, ...flags].join("\0"))
  for (const [name, text] of files) hash.update(`\0${name}\0${text.length}\0`).update(text)
  return hash.digest("hex").slice(0, 24)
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
  return building.get(to)

  // Publish with one rename. Another process building the same revision can win.
  async function build() {
    mkdirSync(parent, { recursive: true })
    const stage = mkdtempSync(join(parent, ".build-"))
    try {
      const source = join(stage, "source"), result = join(stage, "result")
      mkdirSync(result)
      writeFiles(source, files)
      await compile(source, ["build", "worker_entry.main", ...flags, "-o", join(result, "trials")])
      if (fingerprint(version, workerFiles(project)) !== revision) throw Error(`${project.name} changed during the build. Run it again.`)
      try { renameSync(result, to) }
      catch (error) { if (!existsSync(exe)) throw error }
      return exe
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
}

/**
 * Plays a batch and returns its totals, with one entry per seed when rows is set.
 * Aborting the signal ends the worker. Any refused or trapped campaign rejects
 * with the lowest seed that reproduces it.
 */
export async function playTrials(project, { seed = 1, count = 1, policy = project.policies[0], ticks,
  jobs = Math.min(count, 8, availableParallelism()), rows = false, signal } = {}) {
  const number = project.policies.indexOf(policy)
  if (number < 0) throw Error(`Unknown policy '${policy}'. Choose ${project.policies.join(", ")}`)
  const exe = await trials({ ...project, text: undefined })
  const limit = ticks ?? Math.min(14400, project.maxTicks ?? 36000)
  async function play(seed, count) {
    const args = [seed, count, Math.min(jobs, count), number, limit].map(String)
    try {
      const { stdout } = await exec(exe, rows ? args : [...args, "--summary"], { signal, maxBuffer: 1 << 30 })
      const lines = stdout.trimEnd().split("\n").map(line => JSON.parse(line))
      return { lines }
    } catch (error) {
      // Blood ends a trapped program with status 101.
      if (error.code === 101) return { trap: error.stderr.match(/^blood trap: (.*)$/m)?.[1] ?? "unknown trap" }
      if (typeof error.code !== "number") throw error
      throw Error(error.stderr.trim(), { cause: error })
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
    throw Error(`${project.name} ${policy} trapped at seed ${first}: ${trap}`)
  }
  const totals = lines.pop()
  if (totals?.format !== 1 || totals.game !== project.name || totals.observations !== (project.observations ?? 1) ||
      totals.runs !== count || lines.length !== (rows ? count : 0)) throw Error("Incomplete batch.")
  return rows ? { ...totals, rows: lines } : totals
}

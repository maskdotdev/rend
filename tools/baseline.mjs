// node tools/baseline.mjs. Ties one source tree to what its games do without a window: outcomes, hashes, time,
// memory and the bytes of a finished export. See docs/baseline.md. It judges no timing.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs"
import { availableParallelism, cpus, loadavg, release, totalmem } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { isDeepStrictEqual, parseArgs } from "node:util"
import { gzipSync } from "node:zlib"
import { gameArgument, readGame } from "./export/project.mjs"
import { tools } from "./lib/tools.mjs"
import { flags, freshTrials } from "./pixels/worker.mjs"

const FORMAT = "rend.baseline.1"
const root = fileURLToPath(new URL("../", import.meta.url))
const plays = ["quiver:lead", "quiver:snap", "riftfall:duelist", "riftfall:rush"]
const usage = `Usage
  node tools/baseline.mjs [--play GAME:POLICY]... [--export GAME] [--seed N] [--trials N] [--ticks N]
                          [--jobs N] [--repeats N] [--max-download BYTES] [--out DIR]
  node tools/baseline.mjs --against REPORT.json [--max-download BYTES] [--out DIR]
  node tools/baseline.mjs --verify REPORT.json

The first form writes report.json to a new folder in .rend/qa/baseline. --against repeats an earlier report's plays
on this source and fails if a seed ends differently. --verify needs the same source and compiler and plays again.`

const sha256 = data => createHash("sha256").update(data).digest("hex")
const need = (passed, message) => { if (!passed) throw Error(message) }

function run(command, args) {
  const { status, signal, error, stdout, stderr } = spawnSync(command, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
  if (error) throw error
  if (status !== 0) throw Error(`${basename(command)} ${args[0] ?? ""} failed (${signal ?? status})\n${stderr.trim().slice(-2000)}`)
  return { stdout, stderr }
}
const rend = (...args) => JSON.parse(run("./rend", args.map(String)).stdout)
const git = (...args) => run("git", ["--no-optional-locks", ...args]).stdout

// Who made it

/** The commit and everything in this checkout that differs from it. Ignored files are not part of it. */
export function source() {
  const list = text => text.split("\0").filter(Boolean)
  const tracked = list(git("diff", "HEAD", "--name-only", "--no-renames", "-z"))
  const untracked = list(git("ls-files", "--others", "--exclude-standard", "-z"))
  const hash = createHash("sha256").update(git("diff", "HEAD", "--binary", "--no-renames", "--no-ext-diff", "--no-textconv"))
  for (const name of untracked) {
    const path = join(root, name)
    hash.update(`\0${name}\0`).update(sha256(lstatSync(path).isSymbolicLink() ? readlinkSync(path) : readFileSync(path)))
  }
  const dirty = tracked.length + untracked.length > 0
  return { revision: git("rev-parse", "HEAD").trim(), tree: git("rev-parse", "HEAD^{tree}").trim(),
    dirty, tracked, untracked, ...(dirty && { changes: hash.digest("hex") }) }
}

function identity() {
  const first = (command, ...args) => run(command, args).stdout.split("\n")[0]
  const blood = run("./rend", ["blood-path"]).stdout.trim(), [clang, linker] = tools("wasm")
  return {
    source: source(),
    compiler: { blood: first(blood, "--version"), sha256: sha256(readFileSync(blood)), nativeClang: first(tools("native")[0], "--version"),
      workerFlags: flags, bloodCc: process.env.BLOOD_CC ?? null,
      wasmClang: first(clang, "--version"), wasmLinker: first(linker, "--version"), bun: first(tools("bun")[0], "--version") },
    target: { platform: process.platform, arch: process.arch, bloodCpu: process.env.BLOOD_CPU ?? null, renderer: process.env.REND_RENDERER ?? null },
  }
}

/** The names of the parts that differ, such as source.revision. */
export function differences(before, after, path = "") {
  const plain = value => value && typeof value === "object" && !Array.isArray(value)
  if (!plain(before) || !plain(after)) return isDeepStrictEqual(before, after) ? [] : [path]
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .flatMap(key => differences(before[key], after[key], path ? `${path}.${key}` : key))
}

/** Finds accidental and careless edits. Anyone can compute it again, so it is no signature. --verify plays again. */
export function seal({ seal: _, ...report }) { return { ...report, seal: sha256(JSON.stringify(report)) } }

export function openReport(text) {
  const report = JSON.parse(text)
  need(report?.format === FORMAT, `This is not a ${FORMAT} report`)
  need(report.seal === seal(report).seal, "The report was changed after it was written")
  return report
}

/** Opens a report that others are measured against. It must have passed and have every result it was asked for. */
export function openReference(text) {
  const report = openReport(text), { passed, failures, settings, simulations } = report
  need(passed === true && failures?.length === 0, "The earlier report records a failed run. Record one that passes first")
  const complete = settings.plays.length > 0 && report.export?.sha256 &&
    settings.plays.every(play => simulations.find(one => one.play === play)?.rows.length === settings.trials)
  need(complete, "The earlier report is incomplete. Record another one first")
  return report
}

// What the games do

/** Peak resident bytes from the output of time -l on a Mac or GNU time -v. */
export function peakBytes(text) {
  const mac = text.match(/^\s*(\d+)\s+maximum resident set size$/m), gnu = text.match(/Maximum resident set size \(kbytes\): (\d+)/)
  return mac ? Number(mac[1]) : gnu ? Number(gnu[1]) * 1024 : null
}

/** Plays every seed once in one fresh worker process. A row is "seed outcome inputs hash". */
export function playOnce(exe, { seed, trials, jobs, policyNumber, ticks }) {
  const workers = Math.min(jobs, trials), args = [exe, seed, trials, workers, policyNumber, ticks].map(String), time = "/usr/bin/time", start = performance.now()
  const { stdout, stderr } = existsSync(time) ? run(time, [process.platform === "darwin" ? "-l" : "-v", ...args]) : run(exe, args.slice(1))
  const elapsedNs = (performance.now() - start) * 1e6
  const lines = stdout.trimEnd().split("\n").map(line => JSON.parse(line)), totals = lines.pop()
  need(totals.runs === trials && lines.length === trials && lines.every((row, i) => row.seed === seed + i), "The worker skipped a seed")
  need(totals.seed === seed && totals.jobs === workers && totals.ticks === ticks, "The worker played with other settings")
  need(lines.reduce((sum, { inputs }) => sum + inputs, 0) === totals.inputs, "The worker's tick count disagrees with its rows")
  for (const [outcome, key] of [["win", "wins"], ["loss", "losses"], ["unfinished", "unfinished"]]) {
    need(lines.filter(row => row.outcome === outcome).length === totals[key], `The worker's ${key} disagree with its rows`)
  }
  // The process contains the interval that the worker times. Its threads and the one that waits cannot use more than all of it.
  const { wallNs, cpuNs } = totals, slack = 1e7
  need(Number.isSafeInteger(wallNs) && wallNs > 0 && wallNs <= elapsedNs, `The worker reports an impossible time of ${wallNs} ns`)
  need(Number.isSafeInteger(cpuNs) && cpuNs >= 0 && cpuNs <= wallNs * (workers + 1) + slack, `The worker reports an impossible CPU time of ${cpuNs} ns`)
  return { rows: lines.map(({ seed, outcome, inputs, hash }) => `${seed} ${outcome} ${inputs} ${hash}`), totals, peakRssBytes: peakBytes(stderr) }
}

export function firstDifference(before, after) {
  const at = Array.from({ length: Math.max(before.length, after.length) }).findIndex((_, i) => before[i] !== after[i])
  return at < 0 ? undefined : { seed: Number((before[at] ?? after[at]).split(" ")[0]), before: before[at], after: after[at] }
}
const told = ({ seed, before, after }) => `seed ${seed} ended as '${after}', expected '${before}' (seed, outcome, ticks, hash)`

/** The middle, the ends and the spread, which is the distance of the ends as a share of the middle. Null if one is missing. */
export function summarize(values) {
  if (!values.length || values.some(value => !Number.isFinite(value))) return null
  const sorted = values.toSorted((a, b) => a - b), half = sorted.length >> 1, min = sorted[0], max = sorted.at(-1)
  const median = sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
  return { median, min, max, spread: median ? Number(((max - min) / median).toFixed(4)) : 0 }
}
const measured = ["wallMs", "cpuMs", "ticksPerSecond", "peakRssBytes"]
const summary = repeats => Object.fromEntries(measured.map(key => [key, summarize(repeats.map(one => one[key]))]))

/** Plays the same seeds in new processes, first once to warm up, and refuses any difference. */
export function repeat(exe, settings) {
  const warmup = playOnce(exe, settings), { rows, totals } = warmup
  const sample = ({ totals: { wallNs, cpuNs, inputs }, peakRssBytes }) => ({ wallMs: wallNs / 1e6, cpuMs: cpuNs / 1e6,
    ticksPerSecond: Math.round(inputs * 1e9 / wallNs), peakRssBytes })
  const repeats = Array.from({ length: settings.repeats }, (_, i) => {
    const again = playOnce(exe, settings), wrong = firstDifference(rows, again.rows)
    need(!wrong, wrong && `Repeat ${i + 1} is not deterministic: ${told(wrong)}`)
    return sample(again)
  })
  return {
    ticks: totals.inputs, wins: totals.wins, losses: totals.losses, unfinished: totals.unfinished, rowsSha256: sha256(rows.join("\n")),
    warmup: sample(warmup), repeats, summary: summary(repeats), rows,
  }
}

const split = play => { const cut = play.lastIndexOf(":"); return { game: play.slice(0, cut), policy: play.slice(cut + 1) } }

/** Builds one worker for each game from nothing. A policy only changes an argument. */
function workshop(folder) {
  const built = new Map()
  return name => {
    const { game, policy } = split(name), project = readGame(game), policyNumber = project.policies.indexOf(policy)
    need(policyNumber >= 0, `${game} has no policy '${policy}'. Choose ${project.policies.join(", ")}`)
    if (!built.has(game)) built.set(game, (async () => {
      const start = performance.now(), { exe, rules } = await freshTrials({ ...project, text: undefined }, join(folder, "worker-" + project.name))
      return { exe, rules, buildMs: Math.round(performance.now() - start) }
    })())
    return built.get(game).then(worker => ({ ...worker, project, game, policy, policyNumber }))
  }
}

function simulate(play, { exe, rules, buildMs, project, policy, policyNumber }, settings, folder) {
  const worker = { file: relative(folder, exe), sha256: sha256(readFileSync(exe)), buildMs }
  return { play, game: project.name, policy, rules, worker, ...repeat(exe, { ...settings, policyNumber }), recordings: [] }
}

/** The public commands play the same rules in WebAssembly. They must agree with the rows of the machine code. */
function record({ rows }, { project, game, policy }, settings, folder) {
  const lost = rows.find(row => row.split(" ")[1] === "loss")
  return [...new Set([rows[0], lost].filter(Boolean))].map(row => {
    const seed = Number(row.split(" ")[0]), file = `${project.name}-${policy}-${seed}.${project.tape.extension}`, path = join(folder, file)
    const played = rend("playtest", game, "--policy", policy, "--seed", seed, "--ticks", settings.ticks, "--save", path)
    const words = ({ seed, outcome, inputs, hash }) => `${seed} ${outcome === "running" ? "unfinished" : outcome} ${inputs} ${hash}`
    for (const [player, end] of [["WebAssembly", played], ["The replay", rend("replay", game, path)]]) {
      need(words(end) === row, `${player} disagrees with machine code: ${told({ seed, before: row, after: words(end) })}`)
    }
    return { seed, file, sha256: sha256(readFileSync(path)) }
  })
}

// What a player downloads

// A comment, or a script or style with its attributes and text. A quoted value can hold a > and an unquoted one an id.
const ELEMENT = /<!--[^]*?-->|(<(script|style)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'>])*)>)([^]*?)<\/\2(?=[\s/>])[^>]*>/gi
const ATTRIBUTE = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g

function partName(tag, text) {
  if (tag.toLowerCase() === "style") return "styles"
  const attributes = new Map()
  for (const [, name, ...values] of text.matchAll(ATTRIBUTE)) {
    const key = name.toLowerCase()
    if (!attributes.has(key)) attributes.set(key, values.find(value => value !== undefined) ?? "") // the first one counts
  }
  const id = attributes.get("id") ?? "", type = attributes.get("type") ?? ""
  if (id === "bundle") return "rules, engine and art"
  if (id === "host") return "web player"
  if (/^picture\d+$/.test(id)) return "pictures"
  if (/^music\d+$/.test(id)) return "music"
  return /^$|^module$|^(text|application)\/(java|ecma)script\b/i.test(type.trim()) ? "web player" : `data ${id || type}`
}

/** Splits a finished page into parts that add up to its exact size. Tags and comments are markup. */
export function pageParts(page) {
  const parts = {}, add = (name, text) => { (parts[name] ??= []).push(text) }
  let from = 0
  for (const { index, 1: open, 2: tag, 3: attributes, 4: text } of page.matchAll(ELEMENT)) {
    if (!open) continue
    const start = index + open.length
    add("markup", page.slice(from, start))
    add(partName(tag, attributes), text)
    from = start + text.length
  }
  add("markup", page.slice(from))
  return Object.entries(parts).map(([name, texts]) => ({ name, bytes: Buffer.byteLength(texts.join("")), gzipBytes: gzipSync(texts.join(""), { level: 9 }).length }))
    .sort((a, b) => b.bytes - a.bytes)
}

/** One sentence for a download over its declared limit. */
export const overrun = ({ downloadBytes, limitBytes, parts }) => downloadBytes < limitBytes ? undefined
  : `The download has ${downloadBytes} bytes and must stay under ${limitBytes}. Largest: ${parts.slice(0, 3).map(({ name, bytes }) => `${name} ${bytes}`).join(", ")}`

function measureExport(game, maxDownload, folder) {
  const project = readGame(game), out = join(folder, "export")
  const { exports: [made] } = rend("export", game, "--target", "web", "--out", out, "--json")
  const checked = rend("export", "check", game, "--out", out, "--runs", 1, "--json")
  const data = readFileSync(made.artifact), parts = pageParts(data.toString("utf8"))
  need(sha256(data) === made.sha256 && data.length === made.downloadBytes && checked.results[0]?.sha256 === made.sha256, "The export and its receipt disagree")
  need(parts.reduce((sum, { bytes }) => sum + bytes, 0) === data.length, "The parts do not add up to the page")
  return {
    game: project.name, target: "web", artifact: relative(folder, made.artifact), sha256: made.sha256, downloadBytes: data.length, gzipBytes: made.compressedBytes,
    installedBytes: made.installedBytes, limitBytes: Math.min(project.downloadLimit, maxDownload ?? Infinity), projectLimitBytes: project.downloadLimit,
    parts, unpacked: made.files, play: checked.play,
    notes: ["gzipBytes of a part is that part compressed alone, so they do not add up to the page's.",
      "Rules, engine and drawing are linked into one game.wasm. Their shares, and art packed beside them, are not separated."],
  }
}

// What nobody measured

function platforms(exported, completed, requested) {
  const mac = process.platform === "darwin", notRun = "Not exported or run by this command."
  return {
    [`${process.platform}-${process.arch} simulation`]: {
      status: completed === 0 ? "not measured" : completed === requested ? "ran" : "partial",
      scope: `${completed} of ${requested} requested native simulations completed without a window.`,
    },
    web: exported ? { status: "ran headless", scope: "The finished page's module played in Node. No browser opened it." } : { status: "not measured", scope: "The export did not finish." },
    ...Object.fromEntries(["online", "macos", "linux", "windows", "android", "ios-simulator", "ios"].map(name => {
      const refused = name === "linux" ? process.platform !== "linux" : ["macos", "ios", "ios-simulator"].includes(name) && !mac
      return [name, refused ? { status: "unsupported on this host", scope: `The exporter needs ${name === "linux" ? "Linux" : "macOS"}.` } : { status: "not measured", scope: notRun }]
    })),
  }
}
const unmeasured = ["physical devices", "frame pacing", "input latency", "GPU time and memory", "browser and device memory", "battery and heat",
  "cold start", "p99 tick time", "fork time", "allocations per tick", "update download and rollback size"]

/** Everything that changed since an earlier report. Only different results of a seed are failures. */
export function compareReports(before, after) {
  const failures = []
  const simulations = before.simulations.map(then => {
    const now = after.simulations.find(({ play }) => play === then.play)
    if (!now) { failures.push(`${then.play} did not finish`); return { play: then.play, missing: true } }
    const wrong = firstDifference(then.rows, now.rows)
    if (wrong) failures.push(`${then.play}: ${told(wrong)}`)
    const [old, fresh] = [then, now].map(({ repeats }) => summary(repeats))
    return { play: then.play, rules: [then.rules, now.rules], ...(wrong && { firstDifference: wrong }),
      ...Object.fromEntries(measured.map(key => [key, [old[key], fresh[key]]])) }
  })
  const [then, now] = [before.export, after.export], size = (report, name) => report.parts.find(part => part.name === name)?.bytes ?? 0
  const computer = ({ host: { os, cpu, cores, memoryBytes } }) => ({ os, cpu, cores, memoryBytes })
  return { failures, changes: { report: before.seal, identity: differences(before.identity, after.identity),
    host: differences(computer(before), computer(after)), simulations,
    ...(then && now && { download: { bytes: [then.downloadBytes, now.downloadBytes], change: now.downloadBytes - then.downloadBytes,
      parts: Object.fromEntries([...new Set([...then.parts, ...now.parts].map(({ name }) => name))].map(name => [name, size(now, name) - size(then, name)])) } }) } }
}

// Commands

function options() {
  const text = { type: "string" }
  const { values } = parseArgs({ options: { help: { type: "boolean", short: "h" }, play: { ...text, multiple: true }, export: text, seed: text, trials: text,
    ticks: text, jobs: text, repeats: text, "max-download": text, out: text, against: text, verify: text } })
  if (values.help) return
  const { against, verify } = values, fixed = against ?? verify
  need(against === undefined || verify === undefined, "Choose --against or --verify")
  const allowed = verify !== undefined ? ["verify"] : against !== undefined ? ["against", "max-download", "out"] : Object.keys(values)
  const extra = Object.keys(values).find(name => !allowed.includes(name))
  need(!extra, `The earlier report already decides --${extra}`)
  const number = (name, fallback, min, max) => {
    const value = values[name] === undefined ? fallback : /^\d+$/.test(values[name]) ? Number(values[name]) : NaN
    need(value === undefined || value >= min && value <= max, `--${name} must be a whole number from ${min} to ${max}`)
    return value
  }
  const earlier = fixed === undefined ? undefined : openReference(readFileSync(resolve(fixed), "utf8"))
  const game = name => {
    const cut = name.lastIndexOf(":")
    need(cut > 0, `--play needs GAME:POLICY, not '${name}'`)
    return gameArgument(name.slice(0, cut)) + name.slice(cut)
  }
  const settings = earlier?.settings ?? {
    plays: [...new Set((values.play ?? plays).map(game))], export: gameArgument(values.export ?? "quiver"), seed: number("seed", 1, 0, 0xffffffff),
    trials: number("trials", 1000, 1, 100000), ticks: number("ticks", 14400, 1, 36000), jobs: number("jobs", Math.min(4, availableParallelism()), 1, 64),
    repeats: number("repeats", 3, 2, 100),
  }
  need(settings.seed + settings.trials - 1 <= 0xffffffff, "The last seed must fit in 32 bits")
  return { settings, earlier, verify: verify !== undefined && dirname(resolve(verify)), maxDownload: number("max-download", undefined, 1, 32 << 20), out: values.out && resolve(values.out) }
}

async function verifyReport(earlier, folder) {
  const changed = differences(earlier.identity, identity())
  need(!changed.length, `The report belongs to other sources or tools. Different: ${changed.join(", ")}`)
  const files = [...earlier.simulations.flatMap(({ worker, recordings }) => [worker, ...recordings]), { file: earlier.export.artifact, sha256: earlier.export.sha256 }]
  for (const { file, sha256: hash } of files) need(sha256(readFileSync(join(folder, file))) === hash, `${file} was changed after the report`)
  need(!overrun(earlier.export), overrun(earlier.export))
  mkdirSync(join(root, ".rend/qa"), { recursive: true })
  const temporary = mkdtempSync(join(root, ".rend/qa/verify-")), build = workshop(temporary)
  try {
    for (const then of earlier.simulations) {
      const { exe, rules, policyNumber } = await build(then.play)
      need(rules === then.rules, `${then.play} has other rules than the report`)
      const { rows } = playOnce(exe, { ...earlier.settings, policyNumber }), wrong = firstDifference(then.rows, rows)
      need(!wrong, wrong && `${then.play}: ${told(wrong)}`)
      need(sha256(rows.join("\n")) === then.rowsSha256, `${then.play} has another digest than its rows`)
    }
  } finally { rmSync(temporary, { recursive: true, force: true }) }
  console.log(`Verified ${earlier.identity.source.revision.slice(0, 7)}${earlier.identity.source.dirty ? " with local changes" : ""}. ` +
    `${earlier.simulations.length} plays of ${earlier.settings.trials} seeds ended the same. Timing and memory were not compared.`)
}

async function main() {
  const o = options()
  if (!o) return console.log(usage)
  process.chdir(root)
  if (o.verify) return verifyReport(o.earlier, o.verify)
  const { settings, earlier, maxDownload } = o, created = new Date().toISOString(), before = identity()
  const folder = o.out ?? join(root, ".rend/qa/baseline", `${created.replace(/[:.]/g, "-")}-${before.source.revision.slice(0, 7)}`)
  mkdirSync(dirname(folder), { recursive: true })
  mkdirSync(folder, { mode: 0o700 }) // never adds to a folder that exists
  const failures = [], simulations = [], attempt = async (name, work) => {
    console.error(`${name}…`)
    try { return await work() } catch (error) { failures.push(`${name}: ${error.message}`) }
  }
  // The workers are built before the first measurement, and WebAssembly after the last one.
  const build = workshop(folder), workers = new Map()
  for (const name of settings.plays) workers.set(name, await attempt(`build ${name}`, () => build(name)))
  const loadBefore = loadavg()
  for (const [name, worker] of workers) {
    const done = worker && await attempt(name, () => simulate(name, worker, settings, folder))
    if (done) simulations.push(done)
  }
  const loadAfter = loadavg()
  for (const done of simulations) {
    done.recordings = await attempt(`record ${done.play}`, () => record(done, workers.get(done.play), settings, folder)) ?? []
  }
  const exported = await attempt(`export ${settings.export}`, () => measureExport(settings.export, maxDownload, folder))
  if (exported && overrun(exported)) failures.push(`export ${settings.export}: ${overrun(exported)}`)
  const moved = await attempt("identity", () => differences(before, identity()))
  if (moved?.length) failures.push(`The sources or tools changed during the run: ${moved.join(", ")}`)
  const host = { os: release(), cpu: cpus()[0]?.model, cores: cpus().length, memoryBytes: totalmem(), node: process.version, loadBefore, loadAfter }
  const compared = earlier && compareReports(earlier, { identity: before, host, simulations, export: exported })
  if (compared) failures.push(...compared.failures)
  const report = seal({
    format: FORMAT, created, passed: !failures.length, failures, identity: before, host, settings,
    measures: {
      time: "wallMs and cpuMs come from the worker and leave out builds, process start and printing. cpuMs adds up all threads. No threshold applies until these are calibrated.",
      peakRssBytes: "Peak resident memory of the whole native worker process, from /usr/bin/time. It includes the result rows of every seed and the text printed from them, so it grows with trials and is not the memory of one world. Null if /usr/bin/time is missing. This is not GPU, browser or device memory.",
      summary: "Of the repeats without the warmup. spread is (max - min) / median.",
      buildMs: "Time to build this game's worker from nothing. No earlier build or cache of the worker is used. All builds end before the first run.",
    },
    simulations, export: exported ?? null, platforms: platforms(exported, simulations.length, settings.plays.length),
    unmeasured, ...(compared && { against: compared.changes }),
  })
  const file = join(folder, "report.json")
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 })
  for (const { play, ticks, wins, losses, unfinished, summary: { wallMs, cpuMs, peakRssBytes } } of simulations) {
    const time = ({ median, spread }) => `${median.toFixed(1)} ms (spread ${(spread * 100).toFixed(1)}%)`
    console.log(`${play}  ${wins} won, ${losses} lost, ${unfinished} unfinished, ${ticks} ticks, median ${time(wallMs)}, CPU ${time(cpuMs)}, ` +
      (peakRssBytes ? `worker peak with rows ${(peakRssBytes.max / 1048576).toFixed(1)} MiB RSS` : "memory not measured"))
  }
  if (compared?.changes.host.length) console.log(`Do not compare time or memory: another computer made the earlier report (${compared.changes.host.join(", ")})`)
  if (exported) console.log(`${exported.game} web page  ${exported.downloadBytes} bytes: ${exported.parts.map(({ name, bytes }) => `${name} ${bytes}`).join(", ")}`)
  if (compared?.changes.download) console.log(`Download changed by ${compared.changes.download.change} bytes`)
  console.log(file)
  for (const failure of failures) console.error("FAILED " + failure)
  if (failures.length) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error("baseline: " + error.message); process.exitCode = 1 })
}

// ./rend playtest, replay and fork for every game that draws its own pixels.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { readProject } from "../export/project.mjs"
import { batch, defaultTicks, fork, maxTicks, playtest, replay } from "./agent.mjs"
import { native, web } from "./build.mjs"
import { machine } from "./machine.mjs"

const usage = `Usage
  ./rend playtest GAME --policy NAME [--seed N] [--ticks N] [--save FILE]
  ./rend playtest GAME --policy NAME --trials N [--jobs N] [--seed N] [--ticks N]
  ./rend replay GAME FILE [--at N] [--frame FILE.png] [--target headless|macos|web|both]
  ./rend replay GAME FILE --target macos|web|both --evidence DIR
  ./rend fork GAME FILE --at N [--keys KEYS] [--point X,Y] --policy NAME [--ticks N] [--save FILE]

Each command prints one JSON report with the outcome, the game's named metrics and a world hash.

  --policy NAME   an agent listed by the game, optional when there is only one
  --ticks N       stop after N inputs, counted from the start of the recording
  --trials N      play N consecutive seeds in parallel and combine the results
  --at N          choose a recorded input, counted from zero. Replay reports the world
                  just before it. Fork replaces it and then hands over to the policy
  --keys KEYS     key codes or control names joined with +, a key mask, or none
  --point X,Y     move the pointer, in game pixels
  --target NAME   watch a verified recording in the players
  --save FILE     write the recording to a new file
  --frame FILE    write the picture to a new PNG, at --at N or the end of the recording
  --evidence DIR  play the whole recording in developer builds of the players, compare
                  their worlds and pictures with a headless run, then close them. The Mac
                  window plays in real time and must stay visible. Chromium and WebKit run
                  on a simulated clock. The report and captures go to a new folder in DIR

A replacement keeps the recorded keys or pointer when you leave out --keys or --point.
Every recording is verified from its first input before it is shown or forked.`

const allowed = {
  playtest: ["policy", "seed", "ticks", "trials", "jobs", "save"],
  replay: ["at", "frame", "target", "evidence"],
  fork: ["at", "keys", "point", "policy", "ticks", "save"],
}
const maxFile = 2 << 20 // more than an hour that changes input on every tick

function number(value, name, min, max) {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw Error(`--${name} must be a whole number from ${min} to ${max}`)
  }
  return Number(value)
}

function choosePolicy({ name, policies = [] }, choice) {
  if (!policies.length) throw Error(`${name} has no agent policies`)
  const index = choice === undefined && policies.length === 1 ? 0 : policies.indexOf(choice)
  if (index < 0) throw Error(`Choose --policy from ${policies.join(", ")}`)
  return index
}

function readKeys({ keys: max, bindings = {}, controls = {} }, text) {
  if (text === "none") return 0
  if (/^\d+$/.test(text)) {
    const mask = number(text, "keys", 0, max)
    if (mask & ~max) throw Error("--keys contains an unbound bit")
    return mask
  }
  const names = { ...bindings, ...controls }
  return text.split("+").reduce((mask, name) => {
    if (!Object.hasOwn(names, name) || !names[name]) {
      const known = Object.keys(names).filter(key => names[key])
      throw Error(`Unknown key '${name}'. Use none, a mask up to ${max} or ${known.join(", ")}`)
    }
    return mask | names[name]
  }, 0)
}

function readPoint({ width, height }, text) {
  const [x, y, extra] = text.split(",")
  if (y === undefined || extra !== undefined) throw Error("--point needs X,Y in game pixels")
  return [number(x, "point X", 0, width - 1), number(y, "point Y", 0, height - 1)]
}

function change(project, recorded, { keys, point }) {
  let [mask, x, y] = recorded
  if (keys !== undefined) mask = readKeys(project, keys)
  if (point !== undefined) {
    [x, y] = readPoint(project, point)
    mask |= project.controls?.point ?? 0
  }
  return [mask, x, y]
}

function open(world, file) {
  const item = statSync(file)
  if (!item.isFile() || item.size > maxFile) throw Error("The recording must be a file of at most 2 MiB")
  const bytes = readFileSync(file)
  return { bytes, tape: world.codec.openTape(bytes) }
}

function save(file, bytes) {
  if (!file) return undefined
  writeFileSync(file, bytes, { flag: "wx" })
  return file
}

// Build every player before opening the first window.
async function show(project, target, file, tape) {
  const app = target !== "web" && await native(project)
  const page = target !== "macos" && pathToFileURL(await web(project, { tape })).href
  if (app) execFileSync("open", ["-n", app, "--args", "--replay", file])
  if (page) execFileSync(process.platform === "darwin" ? "open" : "xdg-open", [page])
  return { ...(app && { macos: app }), ...(page && { web: page }) }
}

async function runPlaytest(project, o) {
  const policy = choosePolicy(project, o.policy)
  const seed = number(o.seed ?? "1", "seed", 0, 0xffffffff)
  const limit = number(o.ticks ?? String(defaultTicks), "ticks", 1, o.trials === undefined ? maxTicks : 36000)
  const labels = { game: project.name, policy: project.policies[policy] }
  if (o.trials === undefined) {
    if (o.jobs !== undefined) throw Error("--jobs needs --trials")
    const { bytes, ...result } = playtest(await machine(project), { seed, policy, limit })
    return { ...labels, ...result, saved: save(o.save, bytes) }
  }
  if (o.save) throw Error("Save a single run by its seed, without --trials")
  const count = number(o.trials, "trials", 1, 100000)
  const jobs = number(o.jobs ?? String(Math.min(count, 8, availableParallelism())), "jobs", 1, Math.min(64, count))
  if (seed + count - 1 > 0xffffffff) throw Error("The last seed must fit in 32 bits")
  return { ...labels, ...await batch(project, { seed, count, jobs, policy, limit }) }
}

async function runReplay(project, file, o) {
  const target = o.target ?? "headless"
  if (!["headless", "macos", "web", "both"].includes(target)) {
    throw Error("--target must be headless, macos, web or both")
  }
  if (o.evidence !== undefined && target === "headless") throw Error("--evidence needs --target macos, web or both")
  const world = await machine(project, o.frame !== undefined), { bytes, tape } = open(world, file)
  const at = o.at === undefined ? undefined : number(o.at, "at", 0, tape.length - 1)
  let pixels
  const see = o.frame && (() => { pixels = Buffer.from(world.draw()) })
  const result = { game: project.name, ...replay(world, tape, at, see), verified: true }
  if (pixels) {
    const { encodePng } = await import("../lib/png.mjs")
    result.frame = save(o.frame, encodePng({ width: project.width, height: project.height, data: pixels }))
  }
  if (o.evidence !== undefined) {
    const { evidence } = await import("./evidence.mjs")
    const report = { ...result, evidence: await evidence(project, bytes, target, o.evidence) }
    writeFileSync(join(report.evidence.folder, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" })
    return report
  }
  return target === "headless" ? result : { ...result, opened: await show(project, target, file, bytes) }
}

async function runFork(project, file, o) {
  const policy = choosePolicy(project, o.policy)
  if (o.at === undefined) throw Error("Choose the input to replace with --at N")
  if (o.keys === undefined && o.point === undefined) throw Error("Choose the new input with --keys or --point")
  const world = await machine(project), { tape } = open(world, file)
  const at = number(o.at, "at", 0, tape.length - 1)
  const limit = o.ticks === undefined ? undefined : number(o.ticks, "ticks", at + 1, maxTicks)
  const { bytes, ...result } = fork(world, tape, { at, policy, limit, input: change(project, tape.at(at), o) })
  return { game: project.name, policy: project.policies[policy], ...result, saved: save(o.save, bytes) }
}

async function main() {
  const names = [...new Set(Object.values(allowed).flat())]
  const { positionals: [command, game, ...files], values: o } = parseArgs({
    allowPositionals: true,
    options: { ...Object.fromEntries(names.map(name => [name, { type: "string" }])), help: { type: "boolean", short: "h" } },
  })
  if (o.help) return console.log(usage)
  if (!Object.hasOwn(allowed, command)) throw Error("Choose playtest, replay or fork")
  for (const name of Object.keys(o)) if (!allowed[command].includes(name)) throw Error(`${command} has no --${name} option`)
  if (!game || files.length !== (command === "playtest" ? 0 : 1)) {
    throw Error(`Check the arguments with ./rend ${command} ${game ?? "GAME"} --help`)
  }

  // Paths belong to the caller. Projects and builds belong to the checkout.
  const [file] = files.map(path => resolve(path))
  for (const name of ["save", "frame"]) {
    if (o[name] === undefined) continue
    if (!o[name]) throw Error(`--${name} needs a file name`)
    o[name] = resolve(o[name])
    if (existsSync(o[name])) throw Error(`${o[name]} already exists. Choose a new file.`)
  }
  if (o.evidence !== undefined) {
    if (!o.evidence) throw Error("--evidence needs a folder")
    o.evidence = resolve(o.evidence)
  }
  process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
  const project = readProject(game)
  if (project.renderer !== "pixels") throw Error(`${game} does not use the pixel renderer`)
  const report = command === "playtest" ? await runPlaytest(project, o)
    : await (command === "replay" ? runReplay : runFork)(project, file, o)
  console.log(JSON.stringify(report))
}

main().catch(error => { console.error("rend: " + error.message); process.exitCode = 1 })

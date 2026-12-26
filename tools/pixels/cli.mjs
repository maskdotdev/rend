// ./rend run, playtest, replay and fork for every game.
import { change, number } from "./input.mjs"
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { readGame } from "../export/project.mjs"
import { batch, defaultTicks, fork, maxTicks, playtest, replay, scripted } from "./agent.mjs"
import { defaultTarget, launch } from "./launch.mjs"
import { machine } from "./machine.mjs"

const usage = `Usage
  ./rend games [--json]
  ./rend run GAME [--seed N] [--demo] [--target macos|web|both]
  ./rend playtest GAME --inputs SCRIPT.json [--seed N] [--save FILE]
  ./rend playtest GAME --policy NAME [--seed N] [--ticks N] [--save FILE]
  ./rend playtest GAME --policy NAME --trials N [--jobs N] [--seed N] [--ticks N]
  ./rend replay GAME FILE [--at N] [--frame FILE.png] [--target headless|macos|web|both] [--rematch]
  ./rend replay GAME FILE --target macos|web|both --evidence DIR
  ./rend fork GAME FILE --at N [--keys KEYS] [--point X,Y] [--policy NAME|--recorded] [--ticks N] [--save FILE]

Each command prints one JSON report of what it opened, or of the outcome,
the game's named metrics and a world hash.

  --target NAME   open the Mac player, a web page or both. Run picks macos on Apple silicon and
                  web elsewhere. Replay stays headless unless you name a player or add --rematch
  --seed N        start from this seed. Run then leaves the player's save alone
  --demo          watch the game play itself, in games that offer a demo
  --rematch       open a recorded loss at its end, in games that offer practice
  --policy NAME   an agent listed by the game, optional when there is only one
  --inputs FILE   JSON array of steps, e.g. [{"keys":"Space","ticks":2},{"keys":"none"}]
                  Each step sets keys, optional point "X,Y" and duration in ticks (default 1)
  --recorded      follow the original inputs after the replacement, even without a bot
  --ticks N       stop after N inputs, counted from the start of the recording
  --trials N      play N consecutive seeds in parallel and combine the results
  --at N          choose a recorded input, counted from zero. Replay reports the world
                  just before it. Fork replaces it and then hands over to the policy
  --keys KEYS     key codes or control names joined with +, a key mask, or none
  --point X,Y     move the pointer, in game pixels
  --save FILE     write the recording to a new file
  --frame FILE    write the picture to a new PNG, at --at N or the end of the recording
  --evidence DIR  play the whole recording in developer builds of the players, compare
                  their worlds and pictures with a headless run, then close them. The Mac
                  window plays in real time and must stay visible. Chromium and WebKit run
                  on a simulated clock. The report and captures go to a new folder in DIR

A replacement keeps the recorded keys or pointer when you leave out --keys or --point.
Every recording is verified from its first input before it is shown or forked.`

const allowed = {
  run: ["seed", "demo", "target"],
  playtest: ["inputs", "policy", "seed", "ticks", "trials", "jobs", "save"],
  replay: ["at", "frame", "target", "rematch", "evidence"],
  fork: ["recorded", "at", "keys", "point", "policy", "ticks", "save"],
}
const players = ["macos", "web", "both"], switches = ["demo", "rematch", "recorded"]
const maxFile = 2 << 20 // more than an hour that changes input on every tick

function chooseTarget(choice, names) {
  if (!names.includes(choice)) throw Error(`--target must be ${names.slice(0, -1).join(", ")} or ${names.at(-1)}`)
  return choice
}

function choosePolicy({ name, policies = [] }, choice) {
  if (!policies.length) throw Error(`${name} has no agent policies`)
  const index = choice === undefined && policies.length === 1 ? 0 : policies.indexOf(choice)
  if (index < 0) throw Error(`Choose --policy from ${policies.join(", ")}`)
  return index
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

async function runGame(project, { seed: text, demo, target }) {
  const seed = text === undefined ? undefined : number(text, "seed", 0, 0xffffffff)
  const opened = await launch(project, chooseTarget(target ?? defaultTarget, players), { seed, demo })
  return { game: project.name, seed, opened }
}

function script(project, file) {
  const item = statSync(file)
  if (!item.isFile() || item.size > maxFile) throw Error("--inputs needs a JSON file of at most 2 MiB")
  const steps = JSON.parse(readFileSync(file, "utf8"))
  if (!Array.isArray(steps) || !steps.length) throw Error("--inputs needs a nonempty array of input steps")
  let total = 0, xy = [0, 0]
  return steps.map((step, index) => {
    if (!step || typeof step !== "object" || Array.isArray(step) ||
        Object.keys(step).some(key => !["keys", "point", "ticks"].includes(key)) ||
        !(typeof step.keys === "string" || Number.isInteger(step.keys)) ||
        (step.point !== undefined && typeof step.point !== "string")) throw Error(`Invalid input step ${index}`)
    const { ticks = 1, point } = step
    if (!Number.isInteger(ticks) || ticks < 1 || (total += ticks) > maxTicks) {
      throw Error(`Input step ${index} needs positive whole ticks, up to ${maxTicks} in total`)
    }
    const input = change(project, [0, ...xy], { keys: String(step.keys), point })
    xy = input.slice(1)
    return { input, ticks }
  })
}

async function runPlaytest(project, o) {
  const seed = number(o.seed ?? "1", "seed", 0, 0xffffffff)
  if (o.inputs !== undefined) {
    if (["policy", "ticks", "jobs", "trials"].some(key => o[key] !== undefined)) {
      throw Error("--inputs specifies every input. Remove --policy, --ticks, --jobs and --trials")
    }
    const steps = script(project, o.inputs)
    const { bytes, ...result } = scripted(await machine(project), seed, steps)
    return { game: project.name, ...result, saved: save(o.save, bytes) }
  }
  const policy = choosePolicy(project, o.policy)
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
  const { rematch } = o
  const target = chooseTarget(o.target ?? (rematch ? defaultTarget : "headless"), ["headless", ...players])
  if (o.evidence && rematch) throw Error("--evidence replays the recording to the end. Use --rematch separately for interactive practice.")
  if (o.evidence && target === "headless") throw Error("--evidence needs --target macos, web or both")
  if (rematch && target === "headless") throw Error("--rematch opens a player. Use --target macos, web or both")
  if (rematch && !project.history) throw Error(`${project.title} offers no practice`)
  const world = await machine(project, o.frame !== undefined, !!rematch), { bytes, tape } = open(world, file)
  const at = o.at === undefined ? undefined : number(o.at, "at", 0, tape.length - 1)
  let pixels
  const see = o.frame && (() => { pixels = Buffer.from(world.draw()) })
  const result = { game: project.name, ...(project.recordedReplies && { replies: "recorded" }), ...replay(world, tape, at, see), verified: true }
  if (rematch && result.outcome !== "loss") throw Error("--rematch needs a recording that ends in a loss")
  if (rematch && !world.offersRematch) throw Error(`${project.title} offers no practice at the end of this recording`)
  if (pixels) {
    const { encodePng } = await import("../lib/png.mjs")
    const { pictures } = await import("./pictures.mjs")
    const data = await pictures(project, present => present ? present(pixels) : pixels)
    result.frame = save(o.frame, encodePng({ width: project.width, height: project.height, data }))
  }
  if (o.evidence !== undefined) {
    const { evidence } = await import("./evidence.mjs")
    const report = { ...result, evidence: await evidence(project, bytes, target, o.evidence) }
    writeFileSync(join(report.evidence.folder, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" })
    return report
  }
  return target === "headless" ? result
    : { ...result, opened: await launch(project, target, { replay: { file, bytes, rematch } }) }
}

async function runFork(project, file, o) {
  if (o.recorded && o.policy !== undefined) throw Error("Choose either --recorded or --policy")
  const recorded = o.recorded || (!project.policies.length && o.policy === undefined)
  const policy = recorded ? undefined : choosePolicy(project, o.policy)
  if (o.at === undefined) throw Error("Choose the input to replace with --at N")
  if (o.keys === undefined && o.point === undefined) throw Error("Choose the new input with --keys or --point")
  const world = await machine(project), { tape } = open(world, file)
  const at = number(o.at, "at", 0, tape.length - 1)
  const limit = o.ticks === undefined ? undefined : number(o.ticks, "ticks", at + 1, maxTicks)
  const { bytes, ...result } = fork(world, tape, { at, policy, recorded, limit, input: change(project, tape.at(at), o) })
  return { game: project.name, policy: project.policies[policy], ...result, saved: save(o.save, bytes) }
}

async function main() {
  if (process.argv[2] === "games") return (await import("./catalog.mjs")).list(process.argv.slice(3))
  const names = [...new Set(Object.values(allowed).flat())]
  const { positionals: [command, game, ...files], values: o } = parseArgs({
    allowPositionals: true,
    options: { ...Object.fromEntries(names.map(name => [name, { type: switches.includes(name) ? "boolean" : "string" }])),
      help: { type: "boolean", short: "h" } },
  })
  if (o.help) return console.log(usage)
  if (!Object.hasOwn(allowed, command)) throw Error("Choose run, playtest, replay or fork")
  for (const name of Object.keys(o)) if (!allowed[command].includes(name)) throw Error(`${command} has no --${name} option`)
  if (!game || files.length !== Number(["replay", "fork"].includes(command))) {
    throw Error(`Check the arguments with ./rend ${command} ${game ?? "GAME"} --help`)
  }

  // Paths belong to the caller. Projects and builds belong to the checkout.
  const [file] = files.map(path => resolve(path))
  if (o.inputs !== undefined) o.inputs = resolve(o.inputs)
  for (const name of ["save", "frame"]) {
    if (o[name] === undefined) continue
    if (!o[name]) throw Error(`--${name} needs a file name`)
    o[name] = resolve(o[name])
    if (existsSync(o[name])) throw Error(`${o[name]} already exists. Choose a new file.`)
  }
  if (o.evidence !== undefined) {
    if (!o.evidence) throw Error("--evidence needs a folder")
    o.evidence = resolve(o.evidence)
    if (o.evidence === o.frame || (existsSync(o.evidence) && !statSync(o.evidence).isDirectory())) {
      throw Error("--evidence needs a folder separate from the frame file")
    }
  }
  process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
  const project = readGame(game)
  const report = command === "run" ? await runGame(project, o) : command === "playtest" ? await runPlaytest(project, o)
    : await (command === "replay" ? runReplay : runFork)(project, file, o)
  if (project.recordedReplies) report.replies = "recorded"
  console.log(JSON.stringify(report))
}

main().catch(error => { console.error("rend: " + error.message); process.exitCode = 1 })

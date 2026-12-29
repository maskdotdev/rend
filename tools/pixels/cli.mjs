// Opens the players for ./rend run and for a replay that names one, and collects evidence from them.
// Headless replay, pictures, practice, forks and field questions enter tools/export/projects directly.
import { execFileSync } from "node:child_process"
import { number } from "./input.mjs"
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { called, gameArgument, readGame } from "../export/project.mjs"
import { diagnosis } from "../export/resolver.mjs"
import { replay } from "./agent.mjs"
import { defaultTarget, launch } from "./launch.mjs"
import { withPatch } from "./patch.mjs"
import { machine } from "./machine.mjs"
import { tapeBytes } from "./tape.mjs"

const usage = `Usage
  ./rend run GAME [--seed N] [--demo] [--target macos|web|both]
  ./rend replay GAME FILE --target macos|web|both [--at N] [--frame FILE.png]
  ./rend replay GAME FILE --rematch [--at N] [--target macos|web|both]
  ./rend replay GAME FILE --target macos|web|both --evidence DIR [--browser NAME]

Opens a game in its players and prints one JSON report of what it opened. A recording is verified from its first input
before anything opens. Without a player, ./rend replay GAME --help has the rest: worlds, pictures, practice and forks.

  --target NAME   open the Mac player, a web page or both. Run and --rematch pick macos on Apple silicon and
                  web elsewhere
  --seed N        start from this seed and leave the player's save alone
  --demo          watch the game play itself, in games that offer a demo
  --rematch       practice a verified loss. Typed games start before input N with --at N,
                  or up to three seconds before the end. [ and ] seek, R retries, Escape cancels
  --at N          choose a recorded input, counted from zero, and report the world just before it
  --frame FILE    also write the picture there, or at the end of the recording, to a new PNG
  --patch FILE    use the game as it would be with a patch from tune, without applying it
  --json          print the cause, the file and line and what to do next as JSON when the command fails
  --evidence DIR  play the whole recording in developer builds of the players, compare
                  their worlds and pictures with a headless run, then close them. The Mac
                  window plays in real time and must stay visible. Chromium and WebKit run
                  on a simulated clock. The report and captures go to a new folder in DIR
  --browser NAME  with --evidence, use only chromium or webkit

GAME is a name from ./rend games or the path of a game's folder anywhere, such as ../moth.`

const allowed = {
  run: ["seed", "demo", "target", "patch", "json"],
  replay: ["at", "frame", "target", "rematch", "evidence", "browser", "patch", "json"],
}
const players = ["macos", "web", "both"], switches = ["demo", "rematch", "json"]
function chooseTarget(choice) {
  if (!players.includes(choice)) throw Error("--target must be macos, web or both")
  return choice
}

function read(file, project) {
  const item = statSync(file), limit = tapeBytes(project)
  if (!item.isFile() || item.size > limit) throw Error(`The recording must be a file of at most ${limit >> 20} MiB`)
  return readFileSync(file)
}

function open(world, file) {
  const bytes = read(file, world.project)
  return { bytes, tape: world.codec.openTape(bytes) }
}

async function runGame(project, { seed: text, demo, target }) {
  target = chooseTarget(target ?? defaultTarget)
  const seed = text === undefined ? undefined : number(text, "seed", 0, 0xffffffff)
  const opened = await launch(project, target, { seed, demo })
  return { game: project.name, seed, opened }
}

async function runReplay(project, file, o) {
  const { rematch } = o
  if (rematch && o.target === "headless") throw Error("--rematch opens a player. Use --target macos, web or both")
  if (o.evidence !== undefined && o.target === undefined) throw Error("--evidence needs --target macos, web or both")
  const target = chooseTarget(o.target ?? defaultTarget)
  if (o.evidence && rematch) throw Error("--evidence replays the recording to the end. Use --rematch separately for interactive practice.")
  if (o.browser !== undefined) {
    if (o.evidence === undefined || target === "macos") throw Error("--browser goes with --evidence and --target web or both")
    if (!["chromium", "webkit"].includes(o.browser)) throw Error("--browser must be chromium or webkit")
  }
  if (rematch && !project.typed && !project.history) throw Error(`${project.title} offers no practice`)
  const world = await machine(project, false, !!rematch && !project.typed), { bytes, tape } = open(world, file)
  const at = o.at === undefined ? undefined : number(o.at, "at", 0, tape.length - 1)
  const result = { game: project.name, ...(project.recordedReplies && { replies: "recorded" }), ...replay(world, tape, at), verified: true }
  if (rematch && result.outcome !== "loss") throw Error("--rematch needs a recording that ends in a loss")
  if (rematch && project.typed && result.at && result.at.outcome !== "running") throw Error("The run was already over before this input. Choose an earlier --at N")
  if (rematch && !project.typed && !world.offersRematch) throw Error(`${project.title} offers no practice at the end of this recording`)
  if (o.frame) Object.assign(result, picture(project, file, o))
  if (o.evidence !== undefined) {
    const { evidence } = await import("./evidence.mjs")
    const report = { ...result, evidence: await evidence(project, bytes, target, o.evidence, o.browser) }
    writeFileSync(join(report.evidence.folder, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" })
    return report
  }
  return { ...result, opened: await launch(project, target, { replay: { file, bytes, rematch, at: rematch && project.typed ? at : undefined } }) }
}

/** Pictures are drawn by the command without a player. */
function picture(project, file, { at, frame, patch }) {
  const { drawnBy, frame: saved } = JSON.parse(execFileSync("./rend", ["replay", resolve(project.home), file, "--frame", frame,
    ...(at === undefined ? [] : ["--at", at]), ...(patch ? ["--patch", patch] : [])], { maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] }))
  return { ...(drawnBy && { drawnBy }), frame: saved }
}

async function main() {
  const names = [...new Set(Object.values(allowed).flat())]
  const { positionals: [command, game, ...files], values: o } = parseArgs({
    allowPositionals: true, strict: false,
    options: { ...Object.fromEntries(names.map(name => [name, { type: switches.includes(name) ? "boolean" : "string" }])),
      help: { type: "boolean", short: "h" } },
  })
  if (o.help) return console.log(usage)
  if (!Object.hasOwn(allowed, command)) throw Error("Choose run or replay")
  for (const [name, value] of Object.entries(o)) {
    if (!allowed[command].includes(name)) throw Error(`${command} has no --${name} option`)
    if ((value === true) !== switches.includes(name)) throw Error(`--${name} ${value === true ? "needs a value" : "takes no value"}`)
  }
  if (!game || files.length !== Number(command === "replay")) {
    throw Error(`Check the arguments with ./rend ${command} ${game ?? "GAME"} --help`)
  }

  // Paths belong to the caller. Projects and builds belong to the checkout.
  const [file] = files.map(path => resolve(path))
  if (o.frame !== undefined) {
    if (!o.frame) throw Error("--frame needs a file name")
    o.frame = resolve(o.frame)
    if (existsSync(o.frame)) throw Error(`${o.frame} already exists. Choose a new file.`)
  }
  if (o.patch !== undefined) o.patch = resolve(o.patch)
  if (o.evidence !== undefined) {
    if (!o.evidence) throw Error("--evidence needs a folder")
    o.evidence = resolve(o.evidence)
    if (o.evidence === o.frame || (existsSync(o.evidence) && !statSync(o.evidence).isDirectory())) {
      throw Error("--evidence needs a folder separate from the frame file")
    }
  }
  const chosen = asked = gameArgument(game)
  process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
  const own = readGame(chosen)
  const project = o.patch ? withPatch(own, readFileSync(o.patch, "utf8"), o.patch) : own
  if (file && !existsSync(file)) {
    const quoted = "'" + file.replaceAll("'", "'\\''") + "'", [policy] = project.policies ?? []
    throw Error(`There is no recording at ${file}` + (policy ? `\nTry ./rend playtest ${called(project)} --policy ${policy} --seed 1 --save ${quoted}` : ""))
  }
  const report = command === "run" ? await runGame(project, o) : await runReplay(project, file, o)
  if (!report) return
  if (project.recordedReplies) report.replies = "recorded"
  console.log(JSON.stringify(report))
}

let asked
main().catch(error => {
  const { report, text } = diagnosis(process.argv[2], asked, error.message)
  if (process.argv.includes("--json")) console.log(JSON.stringify(report))
  console.error("rend: " + text)
  process.exitCode = 1
})

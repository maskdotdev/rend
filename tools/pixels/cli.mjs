// ./rend run, replay, inspect, fork, check, tune and runs for every game.
import { wheelMessage } from "./wheel.mjs"
import { fingerSteps } from "./fingers.mjs"
import { typedMessage } from "./typing.mjs"
import { change, number } from "./input.mjs"
import { existsSync, lstatSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { called, gameArgument, readGame } from "../export/project.mjs"
import { develop } from "./camera.mjs"
import { check, explain as describeCheck } from "./check.mjs"
import { fork, maxTicks, replay } from "./agent.mjs"
import { describe as explain, earlier, inspect } from "./inspect.mjs"
import { defaultTarget, launch } from "./launch.mjs"
import { withPatch } from "./knobs.mjs"
import { machine } from "./machine.mjs"
import { describe as describeRuns, describeAll, overview, readRuns } from "./runs.mjs"
import { capture, layout, MOST, spread, story } from "./sheet.mjs"
import { explain as describeTune, readPlan, tune } from "./tune.mjs"
import { tapeBytes } from "./tape.mjs"
import { attempt, practice } from "./practice.mjs"

const usage = `Usage
  ./rend games [--json]
  ./rend run GAME [--seed N] [--demo] [--target macos|web|both]
  ./rend playtest GAME --inputs SCRIPT.json [--seed N] [--save FILE]
  ./rend playtest GAME --policy NAME [--seed N] [--ticks N] [--save FILE]
  ./rend playtest GAME --policy NAME --trials N [--jobs N] [--seed N] [--ticks N]
  ./rend playtest GAME --policy NAME --trials N --against RULES
  ./rend playtest GAME --policy NAME --trials N --watch [--json]
  ./rend replay GAME FILE [--at N] [--frame FILE.png] [--target headless|macos|web|both] [--rematch]
  ./rend replay GAME FILE --sheet FILE.png [--at N,N,... | --count N | --when 'CONDITION' [--count N]]
  ./rend replay GAME FILE --at N --practice SCRIPT.json [--practice OTHER.json] [--policy NAME] [--save FILE]
  ./rend replay GAME FILE --target macos|web|both --evidence DIR [--browser NAME]
  ./rend inspect GAME FILE [--at N] [--fields NAMES] [--json]
  ./rend inspect GAME FILE --when 'CONDITION' | --track FIELD,FIELD [--json]
  ./rend inspect GAME FILE --against OTHER [--fields NAMES] [--json]
  ./rend inspect GAME FILE --why --policy NAME [--seconds N] [--json]
  ./rend fork GAME FILE --at N [--keys KEYS] [--point X,Y] [--policy NAME|--recorded] [--ticks N] [--save FILE]
  ./rend check GAME [--seed N] [--full] [--json]
  ./rend tune GAME --goal 'POLICY MEASURE LOW..HIGH' --knob NAME:LOW..HIGH [--seed N] [--seconds N] [--json]
  ./rend tune GAME --plan FILE.json
  ./rend runs [GAME] [--last N] [--json]

Check plays the game with its own agents and with simple ones, says what is broken and fails if anything is.
Tune looks for values of the constants you name that make the game as hard as you ask, and changes no file.
Runs says what people did on the pages of ./rend share, and names the moments worth a look. Without a game it lists
what was played.
Each other command prints one JSON report of what it opened, or of the outcome,
the game's named metrics and a world hash. Inspect prints text unless you add --json.

  --target NAME   open the Mac player, a web page or both. Run picks macos on Apple silicon and
                  web elsewhere. Replay stays headless unless you name a player or add --rematch
  --seed N        start from this seed. Run then leaves the player's save alone
  --demo          watch the game play itself, in games that offer a demo
  --rematch       open a recorded loss at its end, in games that offer practice
  --practice FILE try the steps of a script, as for ./rend playtest --inputs, from the world just before input N of a typed game.
                  Repeat it to compare several tries from that moment. With --policy an agent plays on after
                  each script. Tries touch neither the recording nor a save. --save keeps a single one
  --policy NAME   an agent listed by the game, optional when there is only one
  --screen WxH    choose a stage in game pixels for check, e.g. 390x844
  --recorded      follow the original inputs after the replacement, even without a bot
  --ticks N       stop after N inputs, counted from the start of the recording
  --patch FILE    use the game as it would be with a patch from tune, without applying it
  --last N        with runs, the newest N runs, 20 if you leave it out
  --json          with check, tune, runs and inspect, print one JSON report instead of text.
  --full          let check play about ten times as long
  --at N          choose a recorded input, counted from zero. Replay reports the world
                  just before it. Fork replaces it and then hands over to the policy
  --keys KEYS     key codes or control names joined with +, a key mask, or none
  --point X,Y     move the pointer, in game pixels
  --save FILE     write the recording to a new file
  --frame FILE    write the picture to a new PNG, at --at N or the end of the recording
  --sheet FILE    write one picture with a few labelled moments to a new PNG. Without a choice it shows
                  nine, closer together near the end. --at takes several inputs here, up to the end of
                  the recording. --count spreads N moments evenly. --when takes a condition of inspect
                  and shows where it starts to hold, the first 12 times or --count
  --evidence DIR  play the whole recording in developer builds of the players, compare
                  their worlds and pictures with a headless run, then close them. The Mac
                  window plays in real time and must stay visible. Chromium and WebKit run
                  on a simulated clock. The report and captures go to a new folder in DIR
  --browser NAME  with --evidence, use only chromium or webkit

Inspect answers one question about a recording of a typed world, by the names of its fields.

  --at N          the world just before input N, what input N - 1 changed and its events. Without N, the end
  --fields NAMES  only these fields. A comma separates names, the name of a struct or array means all of
                  it, and * is any one name or index, as in 'lights[*].y'
  --when TEXT     every stretch of moments where a condition holds, such as 'hearts < 3 and speed > 2000'
                  or 'outcome changed'
  --track NAMES   how fields develop. --json has every value
  --against OTHER where another recording parts from this one, and in which fields. Name an earlier build in
                  place of a file to see what an edit to the rules changed first
  --rules NAME    inspect or replay under an earlier build. Builds stay in .rend/pixels/GAME/web, and inspect names the
                  one that made a recording if the current rules did not
  --why           the last input whose change turns a loss into a win when --policy plays on, and the last moment
                  from which it wins without one. It stops after --seconds, 5 if you leave it out

GAME is a name from ./rend games or the path of a game's folder anywhere, such as ../moth.

Tune takes any number of goals and knobs. A plan holds them in a file.

  --goal TEXT     how a policy should do. 'hands wins 40..60%', 'hands lasts 30s 80%..', 'hands reaches distance
                  12000 70..90%' for shares of its runs, or 'dodger distance ..20000' for a metric's average
  --knob TEXT     a whole-number constant of the game that may change, and its range. Add /10 for steps of ten
  --plan FILE     {"goals": {"hands reaches distance": {"12000": "90%..", "36000": "50..70%"}},
                  "knobs": {"SPEED": "100..200"}}
  --seconds N     the longest search, 30 if you leave it out

A replacement keeps the recorded keys or pointer when you leave out --keys or --point.
Every recording is verified from its first input before it is shown or forked.`

const allowed = {
  run: ["seed", "demo", "target", "patch"],
  replay: ["at", "frame", "sheet", "count", "when", "target", "rematch", "evidence", "browser", "rules", "practice", "policy", "save", "patch"],
  inspect: ["at", "fields", "when", "track", "against", "why", "rules", "policy", "seconds", "json", "patch"],
  fork: ["recorded", "at", "keys", "point", "policy", "ticks", "save", "patch"],
  check: ["screen", "seed", "full", "json", "patch"],
  tune: ["goal", "knob", "plan", "seed", "seconds", "json"],
  runs: ["last", "json"],
}
const players = ["macos", "web", "both"], switches = ["demo", "rematch", "recorded", "json", "why", "full"], lists = ["goal", "knob", "practice"]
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

function read(file, project) {
  const item = statSync(file), limit = tapeBytes(project)
  if (!item.isFile() || item.size > limit) throw Error(`The recording must be a file of at most ${limit >> 20} MiB`)
  return readFileSync(file)
}

function open(world, file) {
  const bytes = read(file, world.project)
  return { bytes, tape: world.codec.openTape(bytes) }
}

function save(file, bytes) {
  if (!file) return undefined
  writeFileSync(file, bytes, { flag: "wx" })
  return file
}

async function runGame(project, { seed: text, demo, target }) {
  target = chooseTarget(target ?? defaultTarget, players)
  const seed = text === undefined ? undefined : number(text, "seed", 0, 0xffffffff)
  const opened = await launch(project, target, { seed, demo })
  return { game: project.name, seed, opened }
}

function readStage(game, screen) {
  const own = readGame(game)
  if (screen === undefined) return own
  if (!own.screen) throw Error("--screen needs a game with screen in export.json")
  const [, w, h] = screen.match(/^(\d+)x(\d+)$/) ?? []
  const { min, max, kind, words } = own.screen
  const width = number(w, "screen width", min[0], max[0])
  const height = number(h, "screen height", min[1], max[1])
  return { ...own, width, height, initial: new Uint32Array([kind, words, width, height, 0, 0, 0, 0]) }
}

function script(project, file, option) {
  const item = statSync(file)
  if (!item.isFile() || item.size > maxFile) throw Error(option + " needs a JSON file of at most 2 MiB")
  const steps = JSON.parse(readFileSync(file, "utf8"))
  if (!Array.isArray(steps) || !steps.length) throw Error(option + " needs a nonempty array of input steps")
  let total = 0, xy = [0, 0]
  const fingers = fingerSteps(project)
  return steps.flatMap((step, index) => {
    if (!step || typeof step !== "object" || Array.isArray(step) ||
        Object.keys(step).some(key => !["keys", "point", "ticks", "fingers", "wheel", "typed"].includes(key)) ||
        !(typeof step.keys === "string" || Number.isInteger(step.keys)) ||
        (step.point !== undefined && typeof step.point !== "string")) throw Error(`Invalid input step ${index}`)
    const { ticks = 1, point } = step
    if (!Number.isInteger(ticks) || ticks < 1 || (total += ticks) > maxTicks) {
      throw Error(`Input step ${index} needs positive whole ticks, up to ${maxTicks} in total`)
    }
    const input = change(project, [0, ...xy], { keys: String(step.keys), point })
    xy = input.slice(1)
    // What happens once belongs to the first tick of the step.
    const batch = []
    if (step.fingers !== undefined) batch.push(...fingers(step.fingers, index))
    if (step.wheel !== undefined) batch.push(...wheelMessage(project, step.wheel))
    if (step.typed !== undefined) batch.push(...typedMessage(project, step.typed))
    if (batch.length) {
      const first = { input: [...input, new Uint32Array(batch)], ticks: 1 }
      return ticks === 1 ? first : [first, { input, ticks: ticks - 1 }]
    }
    return { input, ticks }
  })
}

async function runReplay(project, file, o) {
  if (o.practice) return runPractice(project, file, o)
  for (const name of ["policy", "save"]) if (o[name] !== undefined) throw Error(`replay has no --${name} option without --practice`)
  if (o.sheet !== undefined) return runSheet(project, file, o)
  for (const name of ["count", "when"]) if (o[name] !== undefined) throw Error(`--${name} chooses moments for --sheet`)
  const { rematch } = o
  const target = chooseTarget(o.target ?? (rematch ? defaultTarget : "headless"), ["headless", ...players])
  if (o.evidence && rematch) throw Error("--evidence replays the recording to the end. Use --rematch separately for interactive practice.")
  if (o.evidence && target === "headless") throw Error("--evidence needs --target macos, web or both")
  if (rematch && target === "headless") throw Error("--rematch opens a player. Use --target macos, web or both")
  if (o.browser !== undefined) {
    if (o.evidence === undefined || target === "macos") throw Error("--browser goes with --evidence and --target web or both")
    if (!["chromium", "webkit"].includes(o.browser)) throw Error("--browser must be chromium or webkit")
  }
  if (rematch && project.typed) throw Error(`${project.title} offers no practice in a player yet. Use --at N --practice SCRIPT.json`)
  if (rematch && !project.history) throw Error(`${project.title} offers no practice`)
  if (o.rules !== undefined && target !== "headless") throw Error("Only this command knows earlier rules. Leave out --target, --rematch or --rules")
  const world = await machine(project, o.frame !== undefined, !!rematch, o.rules && earlier(project, o.rules)), { bytes, tape } = open(world, file)
  const at = o.at === undefined ? undefined : number(o.at, "at", 0, tape.length - 1)
  let pixels
  const see = o.frame && (() => { pixels = Buffer.from(world.draw()) })
  const result = { game: project.name, ...(project.recordedReplies && { replies: "recorded" }), ...replay(world, tape, at, see), verified: true }
  if (rematch && result.outcome !== "loss") throw Error("--rematch needs a recording that ends in a loss")
  if (rematch && !world.offersRematch) throw Error(`${project.title} offers no practice at the end of this recording`)
  if (pixels) {
    if (lstatSync(o.frame, { throwIfNoEntry: false })) throw Error(`${o.frame} already exists`) // drawing can take a while
    const { encodePng } = await import("../lib/png.mjs")
    const { pictures: [data], drawnBy } = await develop(project, [pixels])
    if (drawnBy) result.drawnBy = drawnBy
    result.frame = save(o.frame, encodePng({ width: project.width, height: project.height, data }))
  }
  if (o.evidence !== undefined) {
    const { evidence } = await import("./evidence.mjs")
    const report = { ...result, evidence: await evidence(project, bytes, target, o.evidence, o.browser) }
    writeFileSync(join(report.evidence.folder, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" })
    return report
  }
  return target === "headless" ? result
    : { ...result, opened: await launch(project, target, { replay: { file, bytes, rematch } }) }
}

async function runPractice(project, file, o) {
  for (const name of ["frame", "sheet", "count", "when", "target", "rematch", "evidence", "browser"]) {
    if (o[name] !== undefined) throw Error(`--practice plays without a window or a picture. Leave out --${name}`)
  }
  if (o.at === undefined) throw Error("Choose the input to practice from with --at N")
  if (o.save && o.practice.length > 1) throw Error("--save keeps one try. Name a single --practice script")
  const at = number(o.at, "at", 0, maxTicks - 1), policy = o.policy === undefined ? undefined : choosePolicy(project, o.policy)
  const scripts = o.practice.map(path => ({ script: path, steps: script(project, path, "--practice") }))
  const branch = await practice(project, read(file, project), { at, dir: o.rules && earlier(project, o.rules) })
  const tries = scripts.map(({ script, steps }) => ({ script, ...attempt(branch, steps, policy) }))
  const saved = o.save && save(o.save, branch.encode())
  branch.cancel()
  return { game: project.name, policy: project.policies[policy], ...branch.parent, verified: true, tries, saved }
}

async function runSheet(project, file, o) {
  for (const name of ["frame", "target", "rematch", "evidence", "browser"]) if (o[name] !== undefined) throw Error(`--sheet draws a picture of its own. Leave out --${name}`)
  if (o.at !== undefined && (o.when !== undefined || o.count !== undefined)) throw Error("Choose the moments with --at, --count or --when")
  const world = await machine(project, true, false, o.rules && earlier(project, o.rules)), { bytes, tape } = open(world, file)
  const count = o.count === undefined ? undefined : number(o.count, "count", 1, MOST)
  let moments, note
  if (o.at !== undefined) {
    moments = o.at.split(",").map(text => number(text.trim(), "at", 0, tape.length))
    if (new Set(moments).size > MOST) throw Error(`--at takes up to ${MOST} moments`)
  } else if (o.when !== undefined) {
    const { starts, spans } = await inspect(project, bytes, { when: o.when, rules: o.rules })
    if (!starts) throw Error(`'${o.when}' never holds in this recording`)
    moments = spans.slice(0, count ?? 12).map(({ from }) => from)
    note = `'${o.when}' starts to hold ${moments.length < starts ? `${starts} times, the first ${moments.length} are here` : "here"}`
  } else moments = count === undefined ? story(tape.length) : spread(tape.length, count)
  const { shots, ...result } = capture(world, tape, moments, () => world.draw())
  const { pictures, drawnBy } = await develop(project, shots.map(({ pixels }) => pixels))
  shots.forEach((shot, i) => { shot.pixels = pictures[i] })
  const { encodePng } = await import("../lib/png.mjs"), sheet = save(o.sheet, encodePng(layout(project, { ...result, shots }, note)))
  return { game: project.name, ...(project.recordedReplies && { replies: "recorded" }), ...result, verified: true, sheet, ...(drawnBy && { drawnBy }), moments: shots.map(({ pixels, ...moment }) => moment) }
}

// `typed` holds the names of the files as they were typed, for the text.
async function runInspect(project, file, o, typed) {
  const policy = o.why ? choosePolicy(project, o.policy) : o.policy
  const seconds = o.seconds === undefined ? undefined : number(o.seconds, "seconds", 1, 3600)
  const report = await inspect(project, read(file, project), { ...o, policy, seconds, other: o.other && read(o.other, project) })
  return o.json ? report : explain(report, { ...typed, game: called(project) })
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

async function runCheck(project, { seed, full, json, patch }) {
  const report = await check(project, { seed: number(seed ?? "1", "seed", 0, 0xffff0000), full })
  // A problem of a patched game only shows with the patch.
  const game = ` ${called(project)} `
  if (patch) for (const finding of report.checks.flatMap(({ findings }) => findings)) {
    finding.commands = finding.commands.map(command => command.startsWith("./rend ") ? command.split(game).join(`${game}--patch ${patch} `) : command)
  }
  if (!report.passed) process.exitCode = 1
  return json ? report : describeCheck(report)
}

async function runTune(project, { goal = [], knob = [], plan, seed, seconds, json }) {
  const file = plan === undefined ? { goals: [], knobs: [] } : readPlan(readFileSync(plan, "utf8"), plan)
  const report = await tune(project, { goals: [...file.goals, ...goal], knobs: [...file.knobs, ...knob], seed: number(seed ?? "1", "seed", 0, 0xff000000),
    seconds: number(seconds ?? "30", "seconds", 1, 3600), note: text => console.error(`${text}.`) })
  if (report.status === "unmet") process.exitCode = 1
  return json ? report : describeTune(report)
}

async function runRuns(project, { last, json }) {
  const report = await readRuns(project, { last: number(last ?? "20", "last", 1, 10000) })
  return json ? report : describeRuns(report, called(project))
}

async function main() {
  const names = [...new Set(Object.values(allowed).flat())]
  const { positionals: [command, game, ...files], values: o } = parseArgs({
    allowPositionals: true,
    options: { ...Object.fromEntries(names.map(name => [name, { type: switches.includes(name) ? "boolean" : "string", multiple: lists.includes(name) }])),
      help: { type: "boolean", short: "h" } },
  })
  if (o.help) return console.log(usage)
  if (!Object.hasOwn(allowed, command)) throw Error("Choose run, replay, inspect, fork, check, tune or runs")
  for (const name of Object.keys(o)) if (!allowed[command].includes(name)) throw Error(`${command} has no --${name} option`)
  if (command === "runs" && !game) {
    if (o.last !== undefined) throw Error("--last needs a game")
    const games = overview((await import("./catalog.mjs")).catalog())
    return console.log(o.json ? JSON.stringify(games) : describeAll(games))
  }
  if (!game || files.length !== Number(["replay", "inspect", "fork"].includes(command))) {
    throw Error(`Check the arguments with ./rend ${command} ${game ?? "GAME"} --help`)
  }

  // Paths belong to the caller. Projects and builds belong to the checkout.
  const [file] = files.map(path => resolve(path))
  if (o.practice) o.practice = o.practice.map(path => resolve(path))
  for (const name of ["save", "frame", "sheet"]) {
    if (o[name] === undefined) continue
    if (!o[name]) throw Error(`--${name} needs a file name`)
    o[name] = resolve(o[name])
    if (existsSync(o[name])) throw Error(`${o[name]} already exists. Choose a new file.`)
  }
  for (const name of ["plan", "patch"]) if (o[name] !== undefined) o[name] = resolve(o[name])
  if (o.evidence !== undefined) {
    if (!o.evidence) throw Error("--evidence needs a folder")
    o.evidence = resolve(o.evidence)
    if (o.evidence === o.frame || (existsSync(o.evidence) && !statSync(o.evidence).isDirectory())) {
      throw Error("--evidence needs a folder separate from the frame file")
    }
  }
  const typed = { file: files[0], other: o.against }, chosen = gameArgument(game)
  if (command === "inspect" && o.against && existsSync(o.against)) o.other = resolve(o.against)
  process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
  const own = readStage(chosen, o.screen)
  const project = o.patch ? withPatch(own, readFileSync(o.patch, "utf8"), o.patch) : own
  const report = command === "run" ? await runGame(project, o)
    : command === "check" ? await runCheck(project, o) : command === "tune" ? await runTune(project, o) : command === "runs" ? await runRuns(project, o)
    : await ({ replay: runReplay, inspect: runInspect, fork: runFork })[command](project, file, o, typed)
  if (!report) return
  if (typeof report === "object" && project.recordedReplies) report.replies = "recorded"
  console.log(typeof report === "string" ? report : JSON.stringify(report))
}

main().catch(error => { console.error("rend: " + error.message); process.exitCode = 1 })

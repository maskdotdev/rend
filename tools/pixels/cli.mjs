// Player launches, pictures, evidence and the remaining host commands.
// Headless replay, practice, forks and field questions enter tools/export/projects directly.
import { execFileSync } from "node:child_process"
import { number } from "./input.mjs"
import { existsSync, lstatSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { called, gameArgument, readGame } from "../export/project.mjs"
import { headless } from "./build.mjs"
import { develop } from "./camera.mjs"
import { replay } from "./agent.mjs"
import * as closeups from "./closeups.mjs"
import { earlier, NAME } from "./earlier.mjs"
import { defaultTarget, launch } from "./launch.mjs"
import { withPatch } from "./patch.mjs"
import { machine } from "./machine.mjs"
import { describe as describeRuns, describeAll, overview, readRuns } from "./runs.mjs"
import { capture, layout, MOST, moments as named, spread, story } from "./sheet.mjs"
import { tapeBytes } from "./tape.mjs"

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
  ./rend replay GAME FILE --sheet FILE.png|FILE.mp4 --at FROM-TO[/STEP] [--crop X,Y,W,H [--zoom N]] [--between N]
                          [--against RULES] [--slow N]
                          [--detail high|balanced|low] [--calm]
  ./rend replay GAME FILE --at N --practice SCRIPT.json [--practice OTHER.json] [--policy NAME] [--save FILE]
  ./rend replay GAME FILE --target macos|web|both --evidence DIR [--browser NAME]
  ./rend inspect GAME FILE [--at N] [--fields NAMES] [--json]
  ./rend inspect GAME FILE --when 'CONDITION' | --track FIELD,FIELD [--json]
  ./rend inspect GAME FILE --against OTHER [--fields NAMES] [--json]
  ./rend inspect GAME FILE --why --policy NAME [--seconds N] [--json]
  ./rend fork GAME FILE --at N [--keys KEYS] [--point X,Y] [--policy NAME|--recorded] [--ticks N] [--save FILE]
  ./rend check GAME [FILE...] [--seed N] [--full] [--json]
  ./rend tune GAME --goal 'POLICY MEASURE LOW..HIGH' --knob NAME:LOW..HIGH [--seed N] [--seconds N] [--json]
  ./rend tune GAME --plan FILE.json
  ./rend runs [GAME] [--last N] [--json]

Check plays the game with its own agents and with simple ones, says what is broken and fails if anything is. With
recordings it also plays those with the game's messages later, twice or never.
Tune looks for values of the constants you name that make the game as hard as you ask, and changes no file.
Runs says what people did on the pages of ./rend share, and names the moments worth a look. Without a game it lists
what was played.
Each other command prints one JSON report of what it opened, or of the outcome,
the game's named metrics and a world hash. Inspect prints text unless you add --json.

  --target NAME   open the Mac player, a web page or both. Run picks macos on Apple silicon and
                  web elsewhere. Replay stays headless unless you name a player or add --rematch
  --seed N        start from this seed. Run then leaves the player's save alone
  --demo          watch the game play itself, in games that offer a demo
  --rematch       practice a verified loss. Typed games start before input N with --at N,
                  or up to three seconds before the end. [ and ] seek, R retries, Escape cancels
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
                  the recording, and ranges such as 480-500 or 480-540/5. --count spreads N moments evenly.
                  --when takes a condition of inspect and shows where it starts to hold, the first 12
                  times or --count. A name that ends in .mp4 makes a silent video of one range, or of
                  the whole recording, and needs ffmpeg
  --crop X,Y,W,H  with --sheet, only this part of the stage in game pixels, and as many moments as fit
  --zoom N        with --crop, up to 8 times as large. Games with quads are really drawn at that size
  --between N     with --sheet, N pictures for each tick, as a display with N times 60 pictures a second
                  shows them, up to 8. Where players show a tick only as a whole, the label says so
  --slow N        with a video, N times as slow, up to 16
  --detail NAME   with --frame or --sheet, draw as on a device set to high, balanced or low, in games with
                  presentation.detail. The run and its hash stay the same
  --calm          with --frame or --sheet, draw as for someone who wants less motion, in the same games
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
                  place of a file to see what an edit to the rules changed first. With --sheet, the same
                  moments of an earlier build below these, when both end the recording alike
  --rules NAME    pictures use a retained web build. Headless commands use the recording build named by inspect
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
  replay: ["at", "frame", "sheet", "count", "when", "crop", "zoom", "between", "against", "slow", "target", "rematch", "evidence", "browser", "rules", "practice", "policy", "save", "patch", "detail", "calm"],
  runs: ["last", "json"],
}
const players = ["macos", "web", "both"], switches = ["demo", "rematch", "json", "calm"], lists = ["practice"]
function chooseTarget(choice, names) {
  if (!names.includes(choice)) throw Error(`--target must be ${names.slice(0, -1).join(", ")} or ${names.at(-1)}`)
  return choice
}

function read(file, project) {
  const item = statSync(file), limit = tapeBytes(project)
  if (!item.isFile() || item.size > limit) throw Error(`The recording must be a file of at most ${limit >> 20} MiB`)
  return readFileSync(file)
}

const details = ["high", "balanced", "low"]
/** Lets `world` draw as a player set to `detail` and `calm` does. docs/drawing.md has the bits. */
function choose(world, { detail = "high", calm }) {
  const bits = details.indexOf(detail) << 16 | (calm ? 1 << 18 : 0), { draw } = world
  if (bits) world.draw = (alpha = 256, ...rest) => draw(alpha | bits, ...rest)
  return world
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

async function runReplay(project, file, o) {
  if (o.practice) {
    const option = ["frame", "sheet", "count", "when", "crop", "zoom", "between", "against", "slow", "target", "rematch", "evidence", "browser"].find(key => o[key] !== undefined)
    throw Error(`--practice plays without a window or a picture. Leave out --${option}`)
  }
  for (const name of ["policy", "save"]) if (o[name] !== undefined) throw Error(`replay has no --${name} option without --practice`)
  if (o.detail !== undefined || o.calm) {
    if (o.sheet === undefined && o.frame === undefined) throw Error("--detail and --calm go with --frame or --sheet")
    if (!project.presentation?.detail) throw Error(`${project.title} draws the same everywhere. Set presentation.detail in its export.json to offer a choice`)
    if (o.detail !== undefined && !details.includes(o.detail)) throw Error("--detail must be high, balanced or low")
  }
  if (o.sheet !== undefined) return runSheet(project, file, o)
  for (const name of ["count", "when", "crop", "zoom", "between", "against", "slow"]) if (o[name] !== undefined) throw Error(`--${name} is for --sheet`)
  const { rematch } = o
  const target = chooseTarget(o.target ?? (rematch ? defaultTarget : "headless"), ["headless", ...players])
  if (o.evidence && rematch) throw Error("--evidence replays the recording to the end. Use --rematch separately for interactive practice.")
  if (o.evidence && target === "headless") throw Error("--evidence needs --target macos, web or both")
  if (rematch && target === "headless") throw Error("--rematch opens a player. Use --target macos, web or both")
  if (o.browser !== undefined) {
    if (o.evidence === undefined || target === "macos") throw Error("--browser goes with --evidence and --target web or both")
    if (!["chromium", "webkit"].includes(o.browser)) throw Error("--browser must be chromium or webkit")
  }
  if (rematch && !project.typed && !project.history) throw Error(`${project.title} offers no practice`)
  if (o.rules !== undefined && target !== "headless") throw Error("Only this command knows earlier rules. Leave out --target, --rematch or --rules")
  const world = choose(await machine(project, o.frame !== undefined, !!rematch && !project.typed, o.rules && earlier(project, o.rules)), o), { bytes, tape } = open(world, file)
  const at = o.at === undefined ? undefined : number(o.at, "at", 0, tape.length - 1)
  let pixels
  const see = o.frame && (() => { pixels = Buffer.from(world.draw()) })
  const result = { game: project.name, ...(project.recordedReplies && { replies: "recorded" }), ...replay(world, tape, at, see), verified: true }
  if (rematch && result.outcome !== "loss") throw Error("--rematch needs a recording that ends in a loss")
  if (rematch && project.typed && result.at && result.at.outcome !== "running") throw Error("The run was already over before this input. Choose an earlier --at N")
  if (rematch && !project.typed && !world.offersRematch) throw Error(`${project.title} offers no practice at the end of this recording`)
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
    : { ...result, opened: await launch(project, target, { replay: { file, bytes, rematch, at: rematch && project.typed ? at : undefined } }) }
}

async function runSheet(project, file, o) {
  for (const name of ["frame", "target", "rematch", "evidence", "browser"]) if (o[name] !== undefined) throw Error(`--sheet draws a picture of its own. Leave out --${name}`)
  if (o.at !== undefined && (o.when !== undefined || o.count !== undefined)) throw Error("Choose the moments with --at, --count or --when")
  const close = closeups.closeUp(o)
  if (close?.video && (o.when !== undefined || o.count !== undefined)) throw Error("A video shows one stretch. Choose it with --at FROM-TO")
  const dir = o.rules && earlier(project, o.rules), world = choose(await machine(project, true, !!close, dir), o), { bytes, tape } = open(world, file)
  const build = basename(dir || dirname(await headless(project))).slice(0, NAME)
  const count = o.count === undefined ? undefined : number(o.count, "count", 1, MOST)
  let moments, note
  if (o.at !== undefined) {
    moments = named(o.at, tape.length)
    if (!close && moments.length > MOST) throw Error(`--at takes up to ${MOST} moments. With --crop X,Y,WIDTH,HEIGHT there is room for more`)
  } else if (o.when !== undefined) {
    // A sheet is a host operation. Ask the same Blood inspector as the terminal
    // for its moments, then require the drawing module to reproduce the tape too.
    const args = ["inspect", resolve(project.home), file, "--when", o.when, "--json"]
    if (o.patch) args.push("--patch", o.patch)
    if (o.rules) args.push("--rules", o.rules)
    const { starts, spans } = JSON.parse(execFileSync("./rend", args, { maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] }))
    if (!starts) throw Error(`'${o.when}' never holds in this recording`)
    moments = spans.slice(0, count ?? 12).map(({ from }) => from)
    note = `'${o.when}' starts to hold ${moments.length < starts ? `${starts} times, the first ${moments.length} are here` : "here"}`
  } else if (!close?.video) moments = count === undefined ? story(tape.length) : spread(tape.length, count)
  const report = { game: project.name, ...(project.recordedReplies && { replies: "recorded" }) }
  if (close) {
    const builds = [{ name: build, world, tape }]
    if (close.video) moments = closeups.footage(moments, tape.length, close.between)
    if (o.against !== undefined) {
      const dir = earlier(project, o.against), name = basename(dir).slice(0, NAME)
      if (name === build) throw Error(`Build ${name} is the one that is already on the sheet. Name another with --against`)
      const world = choose(await machine(project, true, true, dir), o)
      builds.push({ name, world, tape: world.codec.openTape(bytes) })
    }
    const notes = [...(builds.length > 1 ? [] : [`build ${build}`]), ...(o.crop ? [`crop ${o.crop} x${close.view.zoom}`] : []), ...(note ? [note] : [])]
    const { bytes: made, report: result, drawnBy, shown } = await closeups.develop(project, builds, moments, close, notes)
    return { ...report, ...result, verified: true, build, ...(builds[1] && { against: builds[1].name }), sheet: save(o.sheet, made), ...(drawnBy && { drawnBy }), ...shown }
  }
  const { shots, ...result } = capture(world, tape, moments, () => world.draw())
  const { pictures, drawnBy } = await develop(project, shots.map(({ pixels }) => pixels))
  shots.forEach((shot, i) => { shot.pixels = pictures[i] })
  const { encodePng } = await import("../lib/png.mjs"), sheet = save(o.sheet, encodePng(layout(project, { ...result, shots }, note)))
  return { ...report, ...result, verified: true, build, sheet, ...(drawnBy && { drawnBy }), moments: shots.map(({ pixels, ...moment }) => moment) }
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
  if (!Object.hasOwn(allowed, command)) throw Error("Choose run, replay or runs")
  for (const name of Object.keys(o)) if (!allowed[command].includes(name)) throw Error(`${command} has no --${name} option`)
  if (command === "runs" && !game) {
    if (o.last !== undefined) throw Error("--last needs a game")
    const games = overview((await import("./catalog.mjs")).catalog())
    return console.log(o.json ? JSON.stringify(games) : describeAll(games))
  }
  if (!game || files.length !== Number(command === "replay")) {
    throw Error(`Check the arguments with ./rend ${command} ${game ?? "GAME"} --help`)
  }

  // Paths belong to the caller. Projects and builds belong to the checkout.
  const [file] = files.map(path => resolve(path))
  for (const name of ["save", "frame", "sheet"]) {
    if (o[name] === undefined) continue
    if (!o[name]) throw Error(`--${name} needs a file name`)
    o[name] = resolve(o[name])
    if (existsSync(o[name])) throw Error(`${o[name]} already exists. Choose a new file.`)
  }
  if (o.patch !== undefined) o.patch = resolve(o.patch)
  if (o.evidence !== undefined) {
    if (!o.evidence) throw Error("--evidence needs a folder")
    o.evidence = resolve(o.evidence)
    if (o.evidence === o.frame || (existsSync(o.evidence) && !statSync(o.evidence).isDirectory())) {
      throw Error("--evidence needs a folder separate from the frame file")
    }
  }
  const chosen = gameArgument(game)
  process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
  const own = readGame(chosen)
  const project = o.patch ? withPatch(own, readFileSync(o.patch, "utf8"), o.patch) : own
  const report = command === "run" ? await runGame(project, o)
    : command === "runs" ? await runRuns(project, o)
    : await runReplay(project, file, o)
  if (!report) return
  if (typeof report === "object" && project.recordedReplies) report.replies = "recorded"
  console.log(typeof report === "string" ? report : JSON.stringify(report))
}

main().catch(error => { console.error("rend: " + error.message); process.exitCode = 1 })

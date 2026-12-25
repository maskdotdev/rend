import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { readProject, sha256 } from "../export/project.mjs"
import { native, out, web } from "../pixels/build.mjs"
import { defaultTarget, launch } from "../pixels/launch.mjs"
import { build as buildPlayer, buildBatch, demoPage, drillPage, replayPage, root, run, savePreview, seedPage } from "./build.mjs"
import { drillTape, recording, runAgent } from "./search.mjs"

const help = `Fractara · The Siege of Emberfall

  ./rend siege                       Open the Mac and browser players
  ./rend siege native [--seed N]     Open the Mac player
  ./rend siege web [--seed N]        Open the offline browser game
  ./rend siege demo [--target native|web] [--seed N]   Watch 10,000 fighters and take command
  ./rend siege drill [FILE] [--gate] [--save PAGE]    Play one spell from an unfinished Legions recording
  ./rend siege showcase [--save FILE.html|FILE.zip]   Play every Legions mode in one offline page
  ./rend siege showcase --site DIR     Export a static website with Brotli and raw files
  ./rend siege --grand demo          Watch 100,000 fighters and take command
  ./rend siege --grand demo --save FILE.html|FILE.zip   Export an offline playable tour
  ./rend siege --legion              Play with 4,000 defenders and 6,000 invaders
  ./rend siege build [--target both|web|native|agent|session|batch]

  ./rend siege session                 Control a warm battle with one JSON request per line
  ./rend siege batch                   Print the native training library and buffer dimensions
  ./rend siege playtest [--seed N] [--ticks N] [--agent | --cast TICK:SPELL:X:Y]... [--save FILE]
  ./rend siege search [--at N] [--ticks N] [--seed N] [--trials N] [--jobs N] [--cast ...]... [--save FILE]
  ./rend siege sweep [--seed N] [--trials N] [--ticks N] [--jobs N] [--agent | --orders FILE] [--save FILE]
  ./rend siege replay FILE             Verify a saved outcome
  ./rend siege watch FILE [--target both|native|web]   Watch and take over
  ./rend siege watch FILE --save REPLAY.html           Export a playable recording
  ./rend siege convert FILE --save OUT.emb             Turn an original 1,000-fighter case into a player recording

Hold the western gate for one minute. Use --legion for 10,000 or --grand for 100,000
fighters, including sessions, search, sweeps and replays. The default is 1,000.
Space begins or pauses. A lets the agent play. 1, 2 and 3 pick Rally, Firestorm and Frost.
Click to cast. Z rewinds five seconds. Period steps a paused battle. R resets.
F toggles extra frames for displays faster than 60 Hz.
In Legions and Grand Siege, D starts the tour at the opening screen or replays your finished battle.
Click the clock on the result screen or during a replay to jump to a moment.
V or a right-click zooms at the pointer. Pan with the arrows or click the map.
T follows the nearest fighter under the pointer. Press T again to stop following.
H hides or shows the controls. Clicking with them hidden just brings them back.
L toggles terrain lighting. Both H and L let the demo keep directing the camera.
Try ./rend siege --legion watch examples/siege/cases/legions.json for a flawless defense.
Drill starts at 1 HP by default. Use --gate to zoom in on a custom case.
With --save, demo, drill and showcase write a new file and print JSON without opening a window.
The smaller ZIP needs Python 3 with zopfli at build time.

Session replies include suggested targets. Add "survey":false to skip them for one request.
For thousands of choices, use the shared native buffers in examples/siege/batch.py. See docs/batch.md.

In a script use rally, fire or frost. Time is in ticks at 60 Hz. The default seed is 1234.
Example: ./rend siege playtest --cast 60:fire:790:420 --ticks 300 --save first.json
Sweep plays consecutive seeds and saves the hardest one. Search forks a single battle.
Sweep --orders verifies a recording, then gives the same orders at the same ticks on every seed.
Playtest, search, sweep and replay print one JSON record and never open a window.`

// The original siege is an ordinary pixel game. Legions and Grand Siege keep their own players.
async function buildOriginal(target) {
  const project = readProject("emberfall"), files = {}
  if (target !== "web") files.native = await native(project)
  if (target !== "native") files.web = await web(project)
  return files
}

// The Mac player reads its recording from a file. Name it by content so that open players can share it.
function keep(project, bytes) {
  const folder = join(out(project), "recordings"), file = join(folder, sha256(bytes) + ".emb")
  const staged = `${file}.${randomUUID()}`
  mkdirSync(folder, { recursive: true })
  try {
    writeFileSync(staged, bytes)
    renameSync(staged, file)
  } finally { rmSync(staged, { force: true }) }
  return file
}

async function importOriginal(file) {
  const { importCase } = await import("./recording.mjs")
  return importCase(file)
}

async function showOriginal(target, { seed = 1234, file, save }) {
  const project = readProject("emberfall")
  const bytes = file === undefined ? undefined : (await importOriginal(file)).bytes
  if (save !== undefined) {
    const page = readFileSync(await web(project, { tape: bytes }))
    writeFileSync(save, page, { flag: "wx" })
    return console.log(JSON.stringify({ ok: true, file: save, bytes: page.length }))
  }
  const opened = await launch(project, target === "native" ? "macos" : target,
    bytes ? { replay: { file: keep(project, bytes), bytes } } : { seed })
  for (const player of [opened.web, opened.macos]) if (player) console.log(player)
}

const input = process.argv.slice(2)
const flag = input.findIndex(arg => arg === "--legion" || arg === "--grand")
const selected = flag !== -1 && (!input.includes("--") || flag < input.indexOf("--"))
const grand = selected && input[flag] === "--grand"
if (selected) input.splice(flag, 1)
const defaults = (selected ? process.platform === "darwin" : defaultTarget === "macos") ? "both" : "web"
if (input[0] === "--seed" || input[0]?.startsWith("--seed=")) input.unshift(defaults)
const [command, ...args] = input
const demo = command === "demo"
const savingPlayer = (demo || command === "watch") && args.some(arg => /^--save(=|$)/.test(arg))
const preview = command === "drill" || command === "showcase"
const legion = grand ? "grand" : selected || demo || preview
const build = (target, options) => buildPlayer(target, { ...options, legion })
const headless = ["playtest", "search", "sweep", "replay", "session", "batch", "convert"].includes(command) ||
  (preview && args.some(arg => /^--(save|site)(=|$)/.test(arg)))
try {
  if (["--help", "help", "-h"].includes(command) || args.includes("--help")) {
    console.log(help)
  } else if (preview) {
    if (grand) throw new Error("The drill and showcase recordings use --legion. Use --grand demo for 100,000 fighters.")
    const drill = command === "drill"
    const options = { save: { type: "string" }, ...(drill ? { gate: { type: "boolean" } } : { site: { type: "string" } }) }
    const { positionals, values } = parseArgs({ args, allowPositionals: drill, options })
    if (positionals.length > 1) throw new Error("Usage: ./rend siege drill [FILE] [--gate] [--save PAGE]")
    if (!drill && values.save !== undefined && !/\.(html|zip)$/i.test(values.save))
      throw new Error("Use --save FILE.html or --save FILE.zip")
    if (values.site !== undefined && (!values.site || values.save !== undefined))
      throw new Error("Choose --site DIR or --save FILE")
    const { agent, wasm } = await build("session", { viewer: true })
    let result
    if (drill) {
      const example = positionals.length === 0
      const tape = drillTape(agent, example ? join(root, "examples/siege/cases/last-stand.json") : positionals[0])
      await build("web")
      result = { file: drillPage(wasm, tape, { gate: example || !!values.gate, save: values.save }) }
    } else {
      const { showcase } = await import("./showcase.mjs")
      await build("web")
      result = showcase(wasm, agent, values)
    }
    if (headless) console.log(JSON.stringify({ ok: true, ...result }))
    else run(process.platform === "darwin" ? "open" : "xdg-open", [result.file])
  } else if (command === "convert") {
    const { positionals, values: { save } } = parseArgs({ args, allowPositionals: true, options: { save: { type: "string" } } })
    if (legion) throw new Error("convert reads the original 1,000-fighter cases. Leave out --legion and --grand.")
    if (positionals.length !== 1 || !/\.emb$/i.test(save ?? "")) throw new Error("Usage: ./rend siege convert FILE --save OUT.emb")
    const { bytes, outcome } = await importOriginal(positionals[0])
    writeFileSync(save, bytes, { flag: "wx" })
    console.log(JSON.stringify({ ok: true, mode: command, ...outcome, saved: save }))
  } else if (command === "batch") {
    const { values: { save } } = parseArgs({ args, options: { save: { type: "string" } } })
    if (save === undefined) console.log(JSON.stringify({ ok: true, ...buildBatch(legion) }))
    else {
      const { saveWorld } = await import("./session.mjs")
      const { wasm, agent } = await build("session")
      console.log(JSON.stringify({ ok: true, ...await saveWorld(wasm, agent, save, readFileSync(0), legion) }))
    }
  } else if (command === "session") {
    if (args.length) throw new Error("session reads JSON requests from standard input")
    const { agent, wasm } = await build("session")
    const { serve } = await import("./session.mjs")
    await serve(wasm, agent, legion)
  } else if (headless) {
    const { agent } = await build("agent")
    process.exitCode = await runAgent(agent, [command, ...args], legion)
  } else if (command === "build") {
    const { values } = parseArgs({ args, options: { target: { type: "string", default: defaults } } })
    const files = values.target === "batch" ? buildBatch(legion, true)
      : !legion && ["native", "web", "both"].includes(values.target) ? await buildOriginal(values.target)
        : await build(values.target, { fresh: true })
    console.log(JSON.stringify({ ok: true, ...files }))
  } else {
    let target = command || defaults
    let save
    let file
    let seed
    if (command === "watch") {
      const { positionals, values } = parseArgs({
        args, allowPositionals: true, options: { target: { type: "string" }, save: { type: "string" } },
      })
      save = values.save
      target = values.target ?? (save === undefined ? defaults : "web")
      if (positionals.length !== 1 || !["both", "native", "web"].includes(target)) {
        throw new Error("Usage: ./rend siege watch FILE [--target both|native|web] [--save REPLAY.html]")
      }
      if (save !== undefined && (target !== "web" || !/\.html$/i.test(save))) {
        throw new Error("Use --save REPLAY.html for a web recording")
      }
      file = positionals[0]
    } else {
      const options = { seed: { type: "string" } }
      if (demo) {
        options.target = { type: "string" }
        options.save = { type: "string" }
      }
      const { values } = parseArgs({ args, options })
      if (demo) {
        save = values.save
        target = values.target ?? (save === undefined && process.platform === "darwin" ? "native" : "web")
        if (save !== undefined && (target !== "web" || !/\.(html|zip)$/i.test(save))) {
          throw new Error("Use --save FILE.html or FILE.zip for a web demo")
        }
      }
      if (!["native", "web", "both"].includes(target) || (demo && target === "both")) throw new Error("See ./rend help siege")
      if (values.seed !== undefined) {
        if (!/^\d+$/.test(values.seed) || Number(values.seed) > 0xffffffff) throw new Error("--seed must be an integer in 0..4294967295")
        seed = Number(values.seed)
      }
    }
    if (!legion) await showOriginal(target, { seed, file, save })
    else {
      const tape = file === undefined ? undefined : recording((await build("agent")).agent, file, legion)
      const files = await build(target)
      const flags = []
      if (seed !== undefined) {
        if (files.web) files.web = seedPage(seed, legion, demo)
        flags.push("--seed", String(seed))
      } else if (demo && files.web) files.web = demoPage(legion)
      if (demo) flags.push("--demo")
      if (tape) {
        if (files.web) files.web = replayPage(tape, legion)
        flags.push("--watch", tape.toString("base64"))
      }
      if (save !== undefined) {
        const page = readFileSync(files.web)
        const bytes = /\.zip$/i.test(save) ? (await import("./compact.mjs")).compress(page) : page
        const file = savePreview("Emberfall.html", bytes, save)
        console.log(JSON.stringify({ ok: true, file, bytes: bytes.length }))
      } else {
        for (const target of ["web", "native"]) {
          if (!files[target]) continue
          console.log(files[target])
          if (target === "native" && flags.length) run("open", ["-n", files.native, "--args", ...flags])
          else run(process.platform === "darwin" ? "open" : "xdg-open", [files[target]])
        }
      }
    }
  }
} catch (error) {
  if (headless || savingPlayer) console.log(JSON.stringify({ ok: false, mode: command, message: error.message }))
  else console.error("rend siege: " + error.message)
  process.exitCode = error.status ?? 2
}

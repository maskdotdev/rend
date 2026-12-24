import { parseArgs } from "node:util"
import { build as buildPlayer, demoPage, replayPage, run } from "./build.mjs"
import { recording, runAgent } from "./search.mjs"

const help = `Fractara · The Siege of Emberfall

  ./rend siege                       Open the Mac and browser players
  ./rend siege native                Open the Mac player
  ./rend siege web                   Open the offline browser game
  ./rend siege demo [--target native|web]   Watch 10,000 fighters and take command
  ./rend siege --legion              Play with 4,000 defenders and 6,000 invaders
  ./rend siege build [--target both|web|native|agent|session]

  ./rend siege session                 Control a warm battle with one JSON request per line
  ./rend siege playtest [--seed N] [--ticks N] [--agent | --cast TICK:SPELL:X:Y]... [--save FILE]
  ./rend siege search [--at N] [--ticks N] [--seed N] [--trials N] [--jobs N] [--cast ...]... [--save FILE]
  ./rend siege sweep [--seed N] [--trials N] [--ticks N] [--jobs N] [--agent] [--save FILE]
  ./rend siege replay FILE             Verify a saved outcome
  ./rend siege watch FILE [--target both|native|web]   Watch and take over

Hold the western gate for one minute. Add --legion to any command to switch from
the original 1,000 fighters to 10,000, including sessions, search, sweeps and replays.
Space begins or pauses. A lets the agent play. 1, 2 and 3 pick Rally, Firestorm and Frost.
Click to cast. Z rewinds five seconds. Period steps a paused battle. R resets.
F toggles extra frames for displays faster than 60 Hz.
In Legions, V or a right-click zooms at the pointer. Pan with the arrows or click the map.
H hides or shows the controls. Clicking with them hidden just brings them back.
The demo follows the action until you issue a command. H keeps the camera moving.
Try ./rend siege --legion watch examples/siege/cases/legions.json for a flawless defense.

In a script use rally, fire or frost. Time is in ticks at 60 Hz. The default seed is 1234.
Example: ./rend siege playtest --cast 60:fire:790:420 --ticks 300 --save first.json
Sweep plays consecutive seeds and saves the hardest one. Search forks a single battle.
Playtest, search, sweep and replay print one JSON record and never open a window.`

const input = process.argv.slice(2)
const flag = input.indexOf("--legion")
const selected = flag !== -1 && (!input.includes("--") || flag < input.indexOf("--"))
if (selected) input.splice(flag, 1)
const [command, ...args] = input
const demo = command === "demo"
const legion = selected || demo
const build = (target, options) => buildPlayer(target, { ...options, legion })
const defaults = process.platform === "darwin" ? "both" : "web"
const headless = ["playtest", "search", "sweep", "replay", "session"].includes(command)
try {
  if (["--help", "help", "-h"].includes(command) || args.includes("--help")) {
    console.log(help)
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
    console.log(JSON.stringify({ ok: true, ...await build(values.target, { fresh: true }) }))
  } else {
    let target = command || defaults
    let tape
    if (demo) {
      const { values } = parseArgs({ args, options: { target: { type: "string", default: process.platform === "darwin" ? "native" : "web" } } })
      if (!["web", "native"].includes(values.target)) throw new Error("Usage: ./rend siege demo [--target native|web]")
      target = values.target
    } else if (command === "watch") {
      const { positionals, values } = parseArgs({
        args, allowPositionals: true, options: { target: { type: "string", default: defaults } },
      })
      if (positionals.length !== 1 || !["both", "native", "web"].includes(values.target)) {
        throw new Error("Usage: ./rend siege watch FILE [--target both|native|web]")
      }
      target = values.target
      tape = recording((await build("agent")).agent, positionals[0], legion)
    } else if (args.length || !["web", "native", "both"].includes(target)) {
      throw new Error("See ./rend help siege")
    }
    const files = await build(target)
    if (demo && files.web) files.web = demoPage()
    if (tape && files.web) files.web = replayPage(tape, legion)
    for (const target of ["web", "native"]) {
      if (!files[target]) continue
      console.log(files[target])
      if (target === "native" && demo) run("open", ["-n", files.native, "--args", "--demo"])
      else if (target === "native" && tape) run("open", ["-n", files.native, "--args", "--watch", tape.toString("base64")])
      else run(process.platform === "darwin" ? "open" : "xdg-open", [files[target]])
    }
  }
} catch (error) {
  if (headless) console.log(JSON.stringify({ ok: false, mode: command, message: error.message }))
  else console.error("rend siege: " + error.message)
  process.exitCode = 2
}

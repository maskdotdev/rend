import { parseArgs } from "node:util"
import { build, replayPage, run } from "./build.mjs"
import { recording, runAgent } from "./search.mjs"

const help = `Fractara · The Siege of Emberfall

  ./rend siege                       Open the Mac and browser players
  ./rend siege native                Open the Mac player
  ./rend siege web                   Open the offline browser game
  ./rend siege build [--target both|web|native|agent|session]

  ./rend siege session                 Control a warm battle with one JSON request per line
  ./rend siege playtest [--seed N] [--ticks N] [--agent | --cast TICK:SPELL:X:Y]... [--save FILE]
  ./rend siege search [--at N] [--ticks N] [--seed N] [--trials N] [--jobs N] [--cast ...]... [--save FILE]
  ./rend siege replay FILE             Verify a saved outcome
  ./rend siege watch FILE [--target both|native|web]   Watch and take over

Four hundred defenders hold the western gate against six hundred invaders for one minute.
Space begins or pauses. A lets the agent play. 1, 2 and 3 pick Rally, Firestorm and Frost.
Click to cast. Z rewinds five seconds. Period steps a paused battle. R resets.
F toggles extra frames for displays faster than 60 Hz.

In a script use rally, fire or frost. Time is in ticks at 60 Hz. The default seed is 1234.
Example: ./rend siege playtest --cast 60:fire:790:420 --ticks 300 --save first.json
Playtest, search and replay print one JSON record and never open a window.`

const [command, ...args] = process.argv.slice(2)
const defaults = process.platform === "darwin" ? "both" : "web"
const headless = ["playtest", "search", "replay", "session"].includes(command)
try {
  if (["--help", "help", "-h"].includes(command) || args.includes("--help")) {
    console.log(help)
  } else if (command === "session") {
    if (args.length) throw new Error("session reads JSON requests from standard input")
    const { agent, wasm } = await build("session")
    const { serve } = await import("./session.mjs")
    await serve(wasm, agent)
  } else if (headless) {
    const { agent } = await build("agent")
    process.exitCode = await runAgent(agent, [command, ...args])
  } else if (command === "build") {
    const { values } = parseArgs({ args, options: { target: { type: "string", default: defaults } } })
    console.log(JSON.stringify({ ok: true, ...await build(values.target, { fresh: true }) }))
  } else {
    let target = command || defaults
    let tape
    if (command === "watch") {
      const { positionals, values } = parseArgs({
        args, allowPositionals: true, options: { target: { type: "string", default: defaults } },
      })
      if (positionals.length !== 1 || !["both", "native", "web"].includes(values.target)) {
        throw new Error("Usage: ./rend siege watch FILE [--target both|native|web]")
      }
      target = values.target
      tape = recording((await build("agent")).agent, positionals[0])
    } else if (args.length || !["web", "native", "both"].includes(target)) {
      throw new Error("See ./rend help siege")
    }
    const files = await build(target)
    if (tape && files.web) files.web = replayPage(tape)
    for (const target of ["web", "native"]) {
      if (!files[target]) continue
      console.log(files[target])
      if (target === "native" && tape) run("open", ["-n", files.native, "--args", "--watch", tape.toString("base64")])
      else run(process.platform === "darwin" ? "open" : "xdg-open", [files[target]])
    }
  }
} catch (error) {
  if (headless) console.log(JSON.stringify({ ok: false, mode: command, message: error.message }))
  else console.error("rend siege: " + error.message)
  process.exitCode = 2
}

import { parseArgs } from "node:util"
import { build, run } from "./build.mjs"
import { runAgent } from "./search.mjs"

const help = `Fractara · The Siege of Emberfall

  ./rend siege                       Open the Mac and browser players
  ./rend siege native                Open the Mac player
  ./rend siege web                   Open the offline browser game
  ./rend siege build [--target both|web|native|agent]

  ./rend siege playtest [--seed N] [--ticks N] [--agent | --cast TICK:SPELL:X:Y]... [--save FILE]
  ./rend siege search [--at N] [--ticks N] [--seed N] [--trials N] [--jobs N] [--cast ...]... [--save FILE]
  ./rend siege replay FILE

Four hundred defenders hold the western gate against six hundred invaders for one minute.
Space begins or pauses. A lets the agent play. 1, 2 and 3 pick Rally, Firestorm and Frost.
Click to cast. Z rewinds five seconds. Period steps a paused battle. R resets.

In a script use rally, fire or frost. Time is in ticks at 60 Hz. The default seed is 1234.
Example: ./rend siege playtest --cast 60:fire:790:420 --ticks 300 --save first.json
Playtest, search and replay print one JSON record and never open a window.`

const [command, ...args] = process.argv.slice(2)
const defaults = process.platform === "darwin" ? "both" : "web"
const headless = ["playtest", "search", "replay"].includes(command)
try {
  if (["--help", "help", "-h"].includes(command) || args.includes("--help")) {
    console.log(help)
  } else if (headless) {
    const { agent } = await build("agent")
    process.exitCode = await runAgent(agent, [command, ...args])
  } else if (command === "build") {
    const { values } = parseArgs({ args, options: { target: { type: "string", default: defaults } } })
    console.log(JSON.stringify({ ok: true, ...await build(values.target, { fresh: true }) }))
  } else {
    if (args.length || (command && !["web", "native"].includes(command))) throw new Error("See ./rend help siege")
    const files = await build(command || defaults)
    for (const target of ["web", "native"]) {
      if (!files[target]) continue
      console.log(files[target])
      run(process.platform === "darwin" ? "open" : "xdg-open", [files[target]])
    }
  }
} catch (error) {
  if (headless) console.log(JSON.stringify({ ok: false, mode: command, message: error.message }))
  else console.error("rend siege: " + error.message)
  process.exitCode = 2
}

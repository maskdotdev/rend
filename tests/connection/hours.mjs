// node tests/connection/hours.mjs [CHECK...] [--seeds N] [--seed N]
// Hours of bad connection in a moment: the page's own module against the example server's own rules, in a world whose time is a
// number. The first seed is another one every time. Repeat a failure with --seed.
import { parseArgs } from "node:util"
import { open } from "../../platform/web/connection.mjs"
import { checks, hour } from "./checks.mjs"

const { values, positionals } = parseArgs({ allowPositionals: true, options: { seeds: { type: "string", default: "40" }, seed: { type: "string" } } })
let failed = 0
const say = (name, from, more = "") => console.log(`${name.padEnd(20)} ${String(Math.round(performance.now() - from)).padStart(5)} ms  ${more}`)
const run = async (name, act) => {
  const from = performance.now()
  try { say(name, from, await act() ?? "") } catch (error) { failed++; say(name, from, "FAILED"); console.error(error) }
}
if (values.seed === undefined) for (const [name, check] of Object.entries(checks)) if (!positionals.length || positionals.includes(name)) await run(name, () => check(open))
if (!positionals.length || positionals.includes("hour")) {
  const first = values.seed === undefined ? Math.floor(Math.random() * 1e6) : Number(values.seed), many = values.seed === undefined ? Number(values.seeds) : 1
  console.log(`hours with the seeds ${first} to ${first + many - 1}`)
  const all = [], from = performance.now()
  for (let seed = first; seed < first + many; seed++) {
    try { all.push(await hour(open, seed)) } catch (error) { failed++; console.error(`seed ${seed}:`, error) }
  }
  const sum = name => all.reduce((sum, one) => sum + one[name], 0), most = name => Math.round(Math.max(...all.map(one => one[name])))
  if (all.length) say(`${all.length} hours`, from, `${sum("asked")} requests done once, ${sum("steered")} steerings of at most ${most("late")} ms by the page's clock, ${sum("sockets")} connections of ${sum("tabs")} pages, clocks at most ${most("off")} ms off`)
}
if (failed) process.exit(1)

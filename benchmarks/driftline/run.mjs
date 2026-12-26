// Drives the same routes with several drivers and compares them. Each driver takes the bot's place
// in a copy of the real rules, so it holds buttons like a player and can do nothing else.
//
//   node benchmarks/driftline/run.mjs [routes] [driver ...] [--hands] [--json]
import { readFileSync, mkdirSync } from "node:fs"
import { compileArcade } from "../../site/cartridges.mjs"
import { createGame, INPUT_WORDS } from "../../platform/web/game.mjs"

const ALL = { idle: "Holds nothing", dodger: "Only steers", pilot: "The shipped bot", daring: "Takes the risks" }
// With --hands a driver has a person's hands. It plans four times a second, holds or releases a
// button for at least a twelfth of a second, and every plan starts up to 50 ms early or late.
const [PLAN, PRESS, JITTER] = [15, 5, 3]
const args = process.argv.slice(2)
const json = args.includes("--json")
const hands = args.includes("--hands")
const routes = Number(args.find((a) => /^\d+$/.test(a)) ?? 200)
const chosen = args.filter((a) => ALL[a])
const read = (path) => readFileSync(path, "utf8")
const rules = read("examples/driftline/src/road.blood")
const drivers = read("examples/driftline/src/drivers.blood").replace(/^namespace .*\n/, "")
const scene = "namespace driftline\nfn landscape(a: cabinet.Round<Car>, mut c: rend.Canvas) {}\n"
const hook = "-> u32 { chauffeur(a) }"
if (rules.split(hook).length !== 2) throw Error("The bot's hook has moved.")
mkdirSync(".rend/site", { recursive: true })

const middle = (list, part = 0.5) => list.toSorted((a, b) => a - b)[Math.floor((list.length - 1) * part)]
async function drive(name) {
  const bytes = await compileArcade("driftline", { rules: rules.replace(hook, `-> u32 { ${name === "pilot" ? "chauffeur" : name}(a) }`) + drivers, scene })
  const game = await createGame(bytes)
  const runs = []
  for (let seed = 1; seed <= routes; seed++) {
    let state = new Uint32Array(32)
    const input = new Uint32Array(INPUT_WORDS)
    const send = (ticks, op, value) => {
      input.fill(0)
      input.set([2, ticks, op, value], 0)
      input[6] = 0xffffffff
      input.set(state, 8)
      state = game.step(input).slice(0, 32)
    }
    send(0, 4, seed * 7919)
    send(0, 13, 1)
    if (!hands) while (!state[3]) send(8, 0, 0)
    else {
      let chance = seed
      const random = (n) => ((chance = (Math.imul(chance, 1664525) + 1013904223) >>> 0) >>> 8) % n
      let plan = []
      send(0, 13, 0)
      while (!state[3]) {
        if (state[1] % PLAN === 0) {
          // Watch the driver for a moment, then come back and copy it.
          const here = state
          const held = []
          send(0, 13, 1)
          while (held.length < PLAN && !state[3]) {
            send(1, 0, 0)
            held.push(state[29])
          }
          state = here
          const shift = random(2 * JITTER + 1) - JITTER
          for (let i = 0; i < held.length; i += PRESS) {
            const part = held.slice(i, i + PRESS)
            const mask = part.toSorted((a, b) => part.filter((m) => m === b).length - part.filter((m) => m === a).length)[0]
            plan = plan.filter(([tick]) => tick < here[1] + i + shift).concat([[here[1] + i + shift, mask]])
          }
        }
        while (plan.length && plan[0][0] <= state[1]) {
          const [, mask] = plan.shift()
          if (mask !== state[29]) send(0, 14, mask)
        }
        send(1, 0, 0)
      }
    }
    const time = state[19]
    runs.push({
      seed: seed * 7919, won: state[3] === 2, late: state[3] === 1 && time === 0, points: state[2], hearts: state[4], seconds: state[1] / 60,
      stage: Math.min(5, Math.floor(state[5] / 12000) + 1), left: time / 60, close: state[22] & 65535, slings: state[22] >>> 16,
      drift: (state[23] & 65535) / 60, chain: state[23] >>> 16, grade: state[24],
    })
  }
  const won = runs.filter((r) => r.won)
  const share = (part) => Math.round((100 * part.length) / runs.length) + "%"
  const mean = (key, list = runs) => list.length ? +(list.reduce((n, r) => n + r[key], 0) / list.length).toFixed(1) : null
  const points = runs.map((r) => r.points)
  return {
    runs,
    row: {
      driver: ALL[name] + (hands ? ", by hand" : ""), finished: share(won), "out of time": share(runs.filter((r) => r.late)), crashed: share(runs.filter((r) => !r.won && !r.late)),
      "score 10%": middle(points, 0.1), median: middle(points), "90%": middle(points, 0.9), stage: mean("stage"),
      "finish s": mean("seconds", won), "clock left": mean("left", won), hearts: mean("hearts", won), close: mean("close"), slings: mean("slings"),
      "drift s": mean("drift"), chain: mean("chain"), grades: [0, 1, 2, 3, 4, 5].map((g) => runs.filter((r) => r.grade === g).length).join("/"),
    },
  }
}
const results = await Promise.all((chosen.length ? chosen : Object.keys(ALL)).map(drive))
if (json) console.log(JSON.stringify(results))
else console.table(results.map((r) => r.row))

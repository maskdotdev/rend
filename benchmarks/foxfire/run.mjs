// Plays the same trails with several players and compares them. Each one holds buttons like a person
// and can look ahead only by playing on from a copy of the world.
//
//   node benchmarks/foxfire/run.mjs [trails] [--setting N] [--only bot,planner] [--rules FILE] [--json]
import { readFileSync, mkdirSync } from "node:fs"
import { availableParallelism } from "node:os"
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads"
import { compileArcade } from "../../site/cartridges.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { fromModule } from "../../tools/pixels/machine.mjs"
import { ACTION, ALTERNATE } from "../../platform/web/buttons.mjs"

const PLAYERS = {
  idle: "Holds nothing",
  hopper: "One hop when danger is near",
  survivor: "Jumps any way that avoids a hit",
  bot: "The shipped bot",
  steady: "The bot, presses up to 50 ms late",
  clumsy: "The bot, presses up to 100 ms late",
  planner: "Plans two moves, 2.2 seconds ahead",
  thrifty: "Plans the same way, never dashes",
  chaser: "Plans the same way, keeps the chain alive",
}
const LENGTH = 39168 // of the trail
const [HIT, SPRING, BLAZE, BURN] = [3, 4, 5, 6]

const singles = []
for (const wait of [0, 5, 10, 16, 23]) {
  for (const hold of [2, 14, 26, 70]) singles.push([[wait, ACTION, hold]])
  singles.push([[wait, ALTERNATE, 2]])
}
const pairs = singles.flatMap((first) =>
  [3, 14, 28, 44].flatMap((wait) =>
    [[ACTION, 2], [ACTION, 26], [ACTION, 70], [ALTERNATE, 2]].map((move) => [...first, [wait, ...move]]),
  ),
)
const dodges = [
  [[0, ACTION, 2]],
  [[0, ACTION, 26]],
  [[0, ACTION, 14], [4, ACTION, 20]],
  [[4, ACTION, 2]],
  [[8, ACTION, 14]],
  [[0, ACTION, 80]],
]

function play(game, name, seed, setting) {
  const words = Object.fromEntries(Object.entries(game.project.fields).map(([field, [at]]) => [field.toUpperCase(), at]))
  const { TICK, POINTS, OUTCOME, HEARTS, DISTANCE, TAILS, SPARKS, CHAIN, HELD, SETTING } = words
  const count = {}
  let longest = 0
  function step(state, ticks, mask, real = false) {
    game.restore(state)
    for (; ticks > 0 && !game.s[OUTCOME]; ticks--) game.tick(mask)
    if (real) note()
    return game.s.slice()
  }
  function note() {
    for (const { id } of game.events()) count[id] = (count[id] ?? 0) + 1
    longest = Math.max(longest, game.s[CHAIN])
  }
  // Plays a list of [wait, button, hold] and then nothing. Stops at the first hit.
  function imagine(state, moves, horizon) {
    const start = state[HEARTS]
    let time = 0
    let hit = 0
    function go(ticks, mask) {
      if (!ticks || hit) return
      while (ticks > 0 && time < horizon && !state[OUTCOME] && !hit) {
        const n = Math.min(ticks, 6, horizon - time)
        state = step(state, n, mask)
        time += n
        ticks -= n
        if (state[HEARTS] < start) hit = time
      }
    }
    for (const [wait, button, hold] of moves) {
      go(wait, 0)
      go(hold, button)
    }
    go(horizon - time, 0)
    return { state, hit }
  }
  game.reset(seed)
  game.s[SETTING] = setting
  let state = game.s.slice()
  let chance = seed + 1
  const random = (n) => ((chance = (Math.imul(chance, 1664525) + 1013904223) >>> 0) >>> 8) % n
  const late = { steady: 4, clumsy: 7 }[name]
  let plan = []
  let wanted = 0
  const queue = []
  const lay = (moves) => {
    plan = moves.flatMap(([wait, button, hold]) => [...Array(wait).fill(0), ...Array(hold).fill(button)])
    plan.push(0)
  }
  // The rest of the current plan as moves again.
  function rest() {
    const moves = []
    for (let i = 0; i < plan.length; ) {
      let wait = 0
      let hold = 0
      for (; i < plan.length && !plan[i]; i++) wait++
      const button = plan[i]
      for (; i < plan.length && plan[i] === button; i++) hold++
      if (hold) moves.push([wait, button, hold])
    }
    return moves
  }
  // A tap that ends before the next tick still counts for that tick, as on the page.
  let held = 0
  let taps = 0
  const press = (mask) => {
    taps |= mask & ~held
    held = mask
  }
  function choose() {
    const base = state[POINTS]
    const value = (moves) => {
      const { state: end, hit } = imagine(state, moves, 132)
      if (hit) return hit - 5000
      const chain = name === "chaser" ? end[CHAIN] * 25 : 0
      return end[POINTS] - base + end[TAILS] * 40 + end[SPARKS] + chain
    }
    const menu = [...singles, ...pairs.filter((_, n) => (n * 7 + state[TICK]) % 5 === 0)].filter(
      (moves) => name !== "thrifty" || moves.every(([, button]) => button === ACTION),
    )
    let best = rest()
    let most = value(best)
    for (let moves of menu) {
      // A held button has to come up before it can go down again.
      if (state[HELD]) moves = [[moves[0][0] + 1, ...moves[0].slice(1)], ...moves.slice(1)]
      const points = value(moves)
      if (points > most) [most, best] = [points, moves]
    }
    lay(best)
  }
  while (!state[OUTCOME]) {
    if (late) {
      // See what the bot would hold now, then do the same a little later.
      game.restore(state)
      game.s[HELD] = 0 // the bot starts with empty hands
      const mask = game.agent(0)
      if (mask !== wanted) queue.push([state[TICK] + random(late), (wanted = mask)])
      while (queue[0]?.[0] <= state[TICK]) press(queue.shift()[1])
    } else if (name === "hopper" || name === "survivor") {
      if (!plan.length && imagine(state, [], 22).hit) {
        if (name === "hopper") lay(dodges[0])
        else lay(dodges.toSorted((a, b) => (imagine(state, b, 66).hit || 999) - (imagine(state, a, 66).hit || 999))[0])
      }
      press(plan.shift() ?? 0)
    } else if (name !== "idle" && name !== "bot") {
      if (!plan.length || state[TICK] % 4 === 0) choose()
      press(plan.shift() ?? 0)
    }
    if (name === "bot") {
      game.tick(game.agent(0)) // it plans in notes that a restored world would not have
      note()
      state = game.s.slice()
    } else {
      state = step(state, 1, held | taps, true)
      taps = 0
    }
  }
  return {
    name, seed, won: state[OUTCOME] === 2, points: state[POINTS], course: state[DISTANCE] / LENGTH, tails: state[TAILS],
    seconds: state[TICK] / 60, hits: count[HIT] ?? 0, dashes: count[BLAZE] ?? 0, tricks: (count[SPRING] ?? 0) + (count[BURN] ?? 0), chain: longest,
  }
}

if (!isMainThread) {
  const { module, world } = workerData
  const game = await fromModule({ ...readGame("foxfire"), ...JSON.parse(world) }, module)
  parentPort.on("message", ([name, seed, setting]) => parentPort.postMessage(play(game, name, seed, setting)))
} else {
  const args = process.argv.slice(2)
  const option = (name, other) => {
    const at = args.indexOf("--" + name)
    return at < 0 ? other : args.splice(at, 2)[1]
  }
  const setting = Number(option("setting", 2))
  const names = option("only", Object.keys(PLAYERS).join()).split(",")
  const rules = option("rules", "examples/foxfire/src/trail.blood")
  const trails = Number(args.find((a) => /^\d+$/.test(a)) ?? 40)
  mkdirSync(".rend/site", { recursive: true })
  const read = (path) => readFileSync(path, "utf8")
  const built = await compileArcade("foxfire", {
    rules: read(rules),
    scene: read("examples/foxfire/src/scene.blood"),
  })
  // The slow players first, so no worker is left with one at the end.
  const jobs = names
    .toReversed()
    .flatMap((name) => Array.from({ length: trails }, (_, i) => [name, i * 7919, setting]))
  const runs = []
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(8, availableParallelism() - 3)) }, () => {
      const worker = new Worker(new URL(import.meta.url), { workerData: built })
      return new Promise((done, fail) => {
        const next = () => (jobs.length ? worker.postMessage(jobs.shift()) : done(worker.terminate()))
        worker.on("error", fail)
        worker.on("message", (run) => {
          runs.push(run)
          next()
        })
        next()
      })
    }),
  )
  if (args.includes("--json")) console.log(JSON.stringify(runs))
  else
    console.table(
      names.map((name) => {
        const player = PLAYERS[name]
        const own = runs.filter((r) => r.name === name)
        const points = own.map((r) => r.points).toSorted((a, b) => a - b)
        const mean = (key, digits = 1) => +(own.reduce((n, r) => n + r[key], 0) / own.length).toFixed(digits)
        const part = (p) => points[Math.floor((points.length - 1) * p)]
        return {
          player, finished: Math.round((100 * own.filter((r) => r.won).length) / own.length) + "%",
          course: Math.round(mean("course", 3) * 100) + "%", "score 10%": part(0.1), median: part(0.5), "90%": part(0.9),
          hits: mean("hits"), dashes: mean("dashes"), tricks: mean("tricks"), chain: mean("chain"), tails: mean("tails"),
        }
      }),
    )
}

// One warm siege for an agent. Each line in is a JSON request, each line out is its JSON reply.
// The clock moves only on `advance`. A fork is one copy of the game's 64 KiB, with no replay.
//
//   {"op":"observe"}                              add "fighters":true for all fighters
//   {"op":"reset","seed":1234}                    a new siege, marks stay
//   {"op":"advance","ticks":60}                   stops early if the siege ends
//   {"op":"cast","action":"fire","x":790,"y":420} rally, fire or frost, takes no time
//   {"op":"mark","name":"gate"}                   keeps this moment, or replaces that mark
//   {"op":"restore","name":"gate"}                goes back to it, as often as you like
//   {"op":"save","path":"gate.json"}              replays the casts natively, then writes a new case
//
// Every success describes the siege as it now stands. `cooldowns` are ticks until a spell is ready.
// `crowds` are [x, y, count] places to aim, at most one each near the gate (x < 420), along the line
// (x < 960) and in the rear. For guards `count` is how many a rally there would reach. For beasts it
// is how many a fire would hit, and the wider frost reaches at least as many. A fighter is
// [id, team, class, x, y, hp], in stage pixels. With hp 0 it lies where it fell until it returns.
// A failure is {"ok":false,"message":...} and leaves the siege as it was.
import { once } from "node:events"
import { readFile } from "node:fs/promises"
import { saveSession } from "./search.mjs"

// From examples/siege/src/layout.blood, control.blood and battle.blood.
const Seed = 1, Tick = 2, Phase = 3, Gate = 4, Kills = 5, Losses = 6, Cooldowns = 16, Casts = 23
const Fighters = 128, rallyRadius = 150, fireRadius = 105
// Decode either Blood layout without inflating the roster for ordinary observations.
const small = { words: 16384, stride: 12, guards: 400, count: 1000,
  hp: (s, u) => s[u + 2], role: (s, u) => s[u + 3], x: (s, u) => s[u] >>> 8, y: (s, u) => s[u + 1] >>> 8 }
const large = { words: 32768, stride: 3, guards: 4000, count: 10000,
  hp: (s, u) => s[u + 1] & 255, role: (s, u) => (s[u + 1] >>> 29) % 3,
  x: (s, u) => (s[u] & 65535) >>> 5, y: (s, u) => s[u] >>> 21 }
const spells = ["rally", "fire", "frost"] // actions 1, 2 and 3
const verdicts = ["fighting", "held", "breached"]
const classes = { guard: ["sword", "archer", "mage"], beast: ["skitterer", "archer", "brute"] }
const maxMarks = 32, maxLine = 4096
const whole = (min, max) => [(v) => Number.isInteger(v) && v >= min && v <= max, `a whole number from ${min} to ${max}`]
const fields = {
  fighters: [(v) => v === undefined || typeof v === "boolean", "true or false"],
  seed: whole(0, 0xffffffff), ticks: whole(1, 3600), x: whole(0, 1535), y: whole(0, 863),
  action: [(v) => spells.includes(v), "rally, fire or frost"],
  name: [(v) => typeof v === "string" && /^[\w-]{1,32}$/.test(v), "1 to 32 letters, digits, _ or -"],
  path: [(v) => typeof v === "string" && v !== "" && !v.includes("\0"), "the path of a new file"],
}
const requests = {
  observe: ["fighters"], reset: ["seed"], advance: ["ticks"], cast: ["action", "x", "y"],
  mark: ["name"], restore: ["name"], save: ["path"],
}

function parse(line) {
  if (line.length > maxLine) throw new Error(`a request is at most ${maxLine} characters`)
  const request = JSON.parse(line)
  if (!request || typeof request !== "object" || Array.isArray(request)) throw new Error("a request must be a JSON object")
  const { op, ...given } = request
  if (typeof op !== "string" || !Object.hasOwn(requests, op)) throw new Error(`op must be one of ${Object.keys(requests).join(", ")}`)
  const extra = Object.keys(given).find((name) => !requests[op].includes(name))
  if (extra !== undefined) throw new Error(`${op} does not take ${JSON.stringify(extra)}`)
  for (const name of requests[op]) {
    const [valid, expected] = fields[name]
    if (!valid(given[name])) throw new Error(`${name} must be ${expected}`)
  }
  return request
}

// Each living fighter contributes only to aim points within a spell's radius. Compute the
// same score as scanning every fighter at every point, in fighter ID order to preserve ties.
const columns = 42, rows = 18, step = 32, left = 196, top = 160
function survey(s, layout, first, end, radius, weights) {
  weights.fill(0)
  let living = 0
  const r2 = radius * radius
  for (let id = first; id < end; id++) {
    const u = Fighters + id * layout.stride
    if (!layout.hp(s, u)) continue
    ++living
    const x = layout.x(s, u) - left, y = layout.y(s, u) - top
    const x0 = Math.max(0, Math.ceil((x - radius) / step))
    const x1 = Math.min(columns - 1, Math.floor((x + radius) / step))
    const y0 = Math.max(0, Math.ceil((y - radius) / step))
    const y1 = Math.min(rows - 1, Math.floor((y + radius) / step))
    for (let j = y0; j <= y1; ++j) {
      const dy2 = (y - j * step) ** 2
      for (let i = x0; i <= x1; ++i) {
        const d2 = (x - i * step) ** 2 + dy2
        // One point per fighter, with a fraction to favor the better centered circle on ties.
        if (d2 <= r2) weights[j * columns + i] += 1 + (1 - d2 / r2) / 1000
      }
    }
  }
  const best = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  for (let i = 0; i < weights.length; i++) {
    const x = left + (i % columns) * step
    const part = x < 420 ? 0 : x < 960 ? 1 : 2
    if (weights[i] > best[part][2]) best[part] = [x, top + Math.floor(i / columns) * step, weights[i]]
  }
  return { living, crowds: best.filter(([, , w]) => w).map(([x, y, w]) => [x, y, Math.floor(w)]) }
}

const accept = (status) => { if (status !== 1) throw new Error("the game refused it") }
const score = (s) => ({ verdict: verdicts[s[Phase]], tick: s[Tick], gate: s[Gate], kills: s[Kills], losses: s[Losses] })

function roster(s, layout) {
  return Array.from({ length: layout.count }, (_, id) => {
    const at = Fighters + id * layout.stride, team = id < layout.guards ? "guard" : "beast"
    return [id, team, classes[team][layout.role(s, at)], layout.x(s, at), layout.y(s, at), layout.hp(s, at)]
  })
}

function describe(s, layout, weights) {
  const guards = survey(s, layout, 0, layout.guards, rallyRadius, weights)
  const beasts = survey(s, layout, layout.guards, layout.count, fireRadius, weights)
  return {
    seed: s[Seed], ...score(s), casts: s[Casts],
    cooldowns: Object.fromEntries(spells.map((spell, i) => [spell, s[Cooldowns + i]])),
    living: { guards: guards.living, beasts: beasts.living },
    crowds: { guards: guards.crowds, beasts: beasts.crowds },
  }
}

// The game logs each cast it accepts, so a restored mark brings back exactly its own.
const casts = (s) => Array.from({ length: s[Casts] }, (_, i) => {
  const Log = s.length - 744
  const cast = s[Log + 2 * i], place = s[Log + 2 * i + 1]
  return { tick: cast & 65535, action: spells[(cast >>> 16) - 1], x: place & 65535, y: place >>> 16 }
})

// `wasmPath` is the siege module and `agentPath` the native build of play.c. Resolves when stdin ends.
export async function serve(wasmPath, agentPath, legion = false) {
  const layout = legion ? large : small
  const Words = layout.words
  const module = await WebAssembly.compile(await readFile(wasmPath))
  const marks = new Map()
  const weights = new Float64Array(columns * rows)
  const backup = new Uint32Array(Words)
  let game, address, summary
  // The memory can grow and detach older views, so take a new one for each use.
  const state = () => new Uint32Array(game.memory.buffer, address, Words)
  async function boot() {
    game = (await WebAssembly.instantiate(module)).exports
    game.__wasm_call_ctors()
    address = game.blood_alloc(4 * Words, 16)
    if (!address) throw new Error("the game has no memory for a siege")
  }

  function play(ticks, action, x, y) {
    const { verdict, tick } = score(state())
    if (verdict !== "fighting") throw new Error(`the siege ended at tick ${tick}: ${verdict}. Reset or restore a mark`)
    const wait = action && state()[Cooldowns + action - 1]
    if (wait) throw new Error(`${spells[action - 1]} is ready in ${wait} ticks`)
    accept(game.siege_play(ticks, action, x, y, address, Words))
    return state()[Tick] - tick
  }

  const run = {
    observe() {},
    reset({ seed }) { accept(game.siege_reset(seed, address, Words)) },
    advance: ({ ticks }) => ({ advanced: play(ticks, 0, 0, 0) }),
    cast({ action, x, y }) { play(0, spells.indexOf(action) + 1, x, y) },
    mark({ name }) {
      if (!marks.has(name) && marks.size === maxMarks) throw new Error(`all ${maxMarks} marks are taken. Reuse a name`)
      marks.set(name, { words: state().slice(), summary })
      return { marks: [...marks.keys()] }
    },
    restore({ name }) {
      if (!marks.has(name)) throw new Error(`there is no mark named ${name}`)
      const slot = marks.get(name)
      state().set(slot.words)
      summary = slot.summary
    },
    save({ path }) {
      const s = state()
      return saveSession(agentPath, path, s[Seed], s[Tick], casts(s), s)
    },
  }

  async function reply(line) {
    let answer, changing = false
    try {
      const request = parse(line)
      const op = request.op
      changing = op === "reset" || op === "cast" || op === "advance"
      if (changing) backup.set(state())
      const result = run[op](request)
      if (changing) summary = undefined
      summary ??= describe(state(), layout, weights)
      answer = { ok: true, op, ...result, ...summary }
      if (request.fighters) answer.fighters = roster(state(), layout)
    } catch (error) {
      // A trap can leave the module itself unusable, not just the siege.
      if (changing) {
        if (error instanceof WebAssembly.RuntimeError) await boot()
        state().set(backup)
      }
      answer = { ok: false, message: error.message }
    }
    if (!process.stdout.write(JSON.stringify(answer) + "\n")) await once(process.stdout, "drain")
  }

  await boot()
  run.reset({ seed: 1234 })
  let rest = ""
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    const lines = (rest + chunk).split("\n")
    rest = lines.pop().slice(0, maxLine + 1) // Keep one byte beyond the limit for a precise refusal.
    for (const line of lines) await reply(line)
  }
  if (rest) await reply(rest)
}

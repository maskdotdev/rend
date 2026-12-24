// One warm siege for an agent. Each line in is a JSON request, each line out is its JSON reply.
// The clock moves only on `advance`. A fork copies the current session once, with no replay.
//
//   {"op":"observe"}                              add "fighters":true for all fighters
//   {"op":"reset","seed":1234}                    a new siege, marks stay
//   {"op":"advance","ticks":60}                   stops early if the siege ends
//   {"op":"cast","action":"fire","x":790,"y":420} rally, fire or frost, takes no time
//   {"op":"mark","name":"gate"}                   keeps this moment, or replaces that mark
//   {"op":"restore","name":"gate"}                goes back to it, as often as you like
//   {"op":"save","path":"gate.json"}              replays the casts natively, then writes a new case
//
// Any request also takes "survey":false, which leaves out `living` and `crowds`, the slow part of a reply.
//
// Every success describes the siege as it now stands. `cooldowns` are ticks until a spell is ready.
// `crowds` are [x, y, count] places to aim, at most one each near the gate (x < 420), along the line
// (x < 960) and in the rear. For guards `count` is how many a rally there would reach. For beasts it
// is how many a fire would hit, and the wider frost reaches at least as many. A fighter is
// [id, team, class, x, y, hp], in stage pixels. With hp 0 it lies where it fell until it returns.
// A failure is {"ok":false,"message":...} and leaves the siege as it was.
import { once } from "node:events"
import { readFile } from "node:fs/promises"
import { roster as rules } from "./rosters.mjs"
import { makeSurvey } from "./aim.mjs"
import { saveSession } from "./search.mjs"

// From examples/siege/src/layout.blood, control.blood and battle.blood.
const Seed = 1, Tick = 2, Phase = 3, Gate = 4, Kills = 5, Losses = 6, Cooldowns = 16
const Mode = 20, Auto = 22, Casts = 23, MaxCasts = 372
const Fighters = 128
// Decode either Blood layout without inflating the roster for ordinary observations.
const small = { stride: 12,
  hp: (s, u) => s[u + 2], role: (s, u) => s[u + 3], x: (s, u) => s[u] >>> 8, y: (s, u) => s[u + 1] >>> 8 }
const large = { stride: 3,
  hp: (s, u) => s[u + 1] & 255, role: (s, u) => (s[u + 1] >>> 29) % 3,
  x: (s, u) => (s[u] & 65535) >>> 5, y: (s, u) => s[u] >>> 21 }
const spells = ["rally", "fire", "frost"] // actions 1, 2 and 3
const verdicts = ["fighting", "held", "breached"]
const classes = { guard: ["sword", "archer", "mage"], beast: ["skitterer", "archer", "brute"] }
const maxMarks = 32, maxLine = 4096
const whole = (min, max) => [(v) => Number.isInteger(v) && v >= min && v <= max, `a whole number from ${min} to ${max}`]
const flag = [(v) => v === undefined || typeof v === "boolean", "true or false"]
const fields = {
  fighters: flag, survey: flag,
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
  const names = [...requests[op], "survey"]
  const extra = Object.keys(given).find((name) => !names.includes(name))
  if (extra !== undefined) throw new Error(`${op} does not take ${JSON.stringify(extra)}`)
  for (const name of names) {
    const [valid, expected] = fields[name]
    if (!valid(given[name])) throw new Error(`${name} must be ${expected}`)
  }
  return request
}

const accept = (status) => { if (status !== 1) throw new Error("the game refused it") }
const score = (s) => ({ verdict: verdicts[s[Phase]], tick: s[Tick], gate: s[Gate], kills: s[Kills], losses: s[Losses] })

function roster(s, layout) {
  return Array.from({ length: layout.count }, (_, id) => {
    const at = Fighters + id * layout.stride, team = id < layout.guards ? "guard" : "beast"
    return [id, team, classes[team][layout.role(s, at)], layout.x(s, at), layout.y(s, at), layout.hp(s, at)]
  })
}

function describe(s, survey) {
  return {
    seed: s[Seed], ...score(s), casts: s[Casts],
    cooldowns: Object.fromEntries(spells.map((spell, i) => [spell, s[Cooldowns + i]])),
    ...survey?.(s),
  }
}

// The game logs each cast it accepts, so a restored mark brings back exactly its own.
const casts = (s) => Array.from({ length: s[Casts] }, (_, i) => {
  const Log = s.length - MaxCasts * 2
  const cast = s[Log + 2 * i], place = s[Log + 2 * i + 1]
  return { tick: cast & 65535, action: spells[(cast >>> 16) - 1], x: place & 65535, y: place >>> 16 }
})

// A policy can hand the commander control or take it back. Cases store
// orders, so replay the orders with the controller off. All combat state
// and the full log must still pass the same byte comparison as a session.
export function saveWorld(exe, path, bytes, legion) {
  const { words, version } = rules(legion)
  if (bytes.length !== 4 * words) throw new Error("Wrong world size for this roster")
  const s = new Uint32Array(words)
  new Uint8Array(s.buffer).set(bytes)
  if (s[0] !== version || s[Casts] > MaxCasts || s[Auto] > 1) throw new Error("Invalid policy world")
  if (s[Auto]) {
    s[Auto] = 0
    if (!s[Tick] && !s[Casts]) s[Mode] = 0
  }
  return saveSession(exe, path, s[Seed], s[Tick], casts(s), s)
}

// `wasmPath` is the siege module and `agentPath` the native build of play.c. Resolves when stdin ends.
export async function serve(wasmPath, agentPath, legion = false) {
  const layout = { ...rules(legion), ...(legion ? large : small) }
  const Words = layout.words
  const module = await WebAssembly.compile(await readFile(wasmPath))
  const marks = new Map()
  const survey = makeSurvey(layout, Fighters)
  const backup = new Uint32Array(Words)
  let game, address
  // Holds the full summary of the current state once one is asked for. Marks of this state share it.
  let view = {}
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
      marks.set(name, { words: state().slice(), view })
      return { marks: [...marks.keys()] }
    },
    restore({ name }) {
      if (!marks.has(name)) throw new Error(`there is no mark named ${name}`)
      const slot = marks.get(name)
      state().set(slot.words)
      view = slot.view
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
      if (changing) view = {} // A new object, since marks may still hold the old one.
      const summary = request.survey === false ? describe(state()) : (view.full ??= describe(state(), survey))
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

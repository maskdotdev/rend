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

// The module exports one function, rend_world. Commands and observations are defined in
// examples/siege/src/rollout.blood. The state between calls belongs to the game.
const Seed = 1, Tick = 2, Phase = 3, Gate = 4, Kills = 5, Losses = 6, Cooldowns = 7, Casts = 10, Advanced = 12
const Score = 16, Orders = 4 * 372
const Reset = 4, TakeCommand = 5
const fighter = { stride: 2,
  x: (s, u) => s[u] & 65535, y: (s, u) => s[u] >>> 16, hp: (s, u) => s[u + 1] & 255, role: (s, u) => s[u + 1] >>> 8 }
const spells = ["rally", "fire", "frost"] // actions 1, 2 and 3
const verdicts = ["fighting", "held", "breached"]
const classes = ["sword", "archer", "mage", "skitterer", "archer", "brute"] // three for each team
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

const score = (s) => ({ verdict: verdicts[s[Phase]], tick: s[Tick], gate: s[Gate], kills: s[Kills], losses: s[Losses] })

const roster = (s, { count, guards, stride, role, x, y, hp }) => Array.from({ length: count }, (_, id) => {
  const at = Score + id * stride
  return [id, id < guards ? "guard" : "beast", classes[role(s, at)], x(s, at), y(s, at), hp(s, at)]
})

function describe(s, survey) {
  return {
    seed: s[Seed], ...score(s), casts: s[Casts],
    cooldowns: Object.fromEntries(spells.map((spell, i) => [spell, s[Cooldowns + i]])),
    ...survey?.(s),
  }
}

const load = async (path) => WebAssembly.compile(await readFile(path))

async function open(module, { count, words }) {
  const game = (await WebAssembly.instantiate(module)).exports
  game.__wasm_call_ctors()
  const state = game.blood_alloc(4 * (words + 3 + Score + Math.max(Orders, count * fighter.stride)), 16) >>> 0
  if (!state) throw new Error("the game has no memory for a siege")
  const command = state + 4 * words, seen = command + 12
  // The memory can grow and detach older views, so take a new one for each use.
  const view = (at, length) => new Uint32Array(game.memory.buffer, at, length)
  // Returns the score and any extra view asked for by its length. The next step overwrites both.
  function step(ticks, action, a, b, extra = 0) {
    view(command, 3).set([action, a, b])
    if (game.rend_world(ticks, command, 3, state, words, seen, Score + extra) !== 1) throw new Error("the game refused it")
    return view(seen, Score + extra)
  }
  return { step, look: (extra) => step(0, 0, 0, 0, extra), state: () => view(state, words) }
}

// The game logs each cast it accepts, so a restored mark brings back exactly its own.
function save(world, exe, path, legion) {
  const s = world.look(Orders)
  const casts = Array.from({ length: s[Casts] }, (_, i) => {
    const [tick, spell, x, y] = s.subarray(Score + 4 * i)
    return { tick, action: spells[spell - 1], x, y }
  })
  return saveSession(exe, path, s[Seed], s[Tick], casts, world.state(), legion)
}

// A policy can hand the commander control or take it back. Cases store
// orders, so replay the orders with the controller off. All combat state
// and the full log must still pass the same byte comparison as a session.
export async function saveWorld(wasmPath, agentPath, path, bytes, legion = false) {
  const layout = rules(legion)
  if (bytes.length !== 4 * layout.words) throw new Error("Wrong world size for this roster")
  const world = await open(await load(wasmPath), layout)
  const s = world.state()
  new Uint8Array(s.buffer, s.byteOffset, s.byteLength).set(bytes)
  try { world.step(0, TakeCommand, 0, 0) } catch { throw new Error("Invalid policy world") }
  return save(world, agentPath, path, legion)
}

// `wasmPath` is the training.world module and `agentPath` the native build of play.c. Resolves when stdin ends.
export async function serve(wasmPath, agentPath, legion = false) {
  const layout = { ...rules(legion), ...fighter }
  const everyone = layout.count * layout.stride
  const module = await load(wasmPath)
  const marks = new Map()
  const survey = makeSurvey(layout, Score)
  const backup = new Uint32Array(layout.words)
  let world = await open(module, layout)
  // Holds the full summary of the current state once one is asked for. Marks of this state share it.
  let view = {}

  function play(ticks, action, x, y) {
    const s = world.look(), { verdict, tick } = score(s)
    if (verdict !== "fighting") throw new Error(`the siege ended at tick ${tick}: ${verdict}. Reset or restore a mark`)
    const wait = action && s[Cooldowns + action - 1]
    if (wait) throw new Error(`${spells[action - 1]} is ready in ${wait} ticks`)
    return world.step(ticks, action, x, y)[Advanced]
  }

  const run = {
    observe() {},
    reset({ seed }) { world.step(0, Reset, seed, 0) },
    advance: ({ ticks }) => ({ advanced: play(ticks, 0, 0, 0) }),
    cast({ action, x, y }) { play(0, spells.indexOf(action) + 1, x, y) },
    mark({ name }) {
      if (!marks.has(name) && marks.size === maxMarks) throw new Error(`all ${maxMarks} marks are taken. Reuse a name`)
      marks.set(name, { words: world.state().slice(), view })
      return { marks: [...marks.keys()] }
    },
    restore({ name }) {
      if (!marks.has(name)) throw new Error(`there is no mark named ${name}`)
      const slot = marks.get(name)
      world.state().set(slot.words)
      view = slot.view
    },
    save: ({ path }) => save(world, agentPath, path, legion),
  }

  async function reply(line) {
    let answer, changing = false
    try {
      const request = parse(line)
      const op = request.op
      changing = op === "reset" || op === "cast" || op === "advance"
      if (changing) backup.set(world.state())
      const result = run[op](request)
      if (changing) view = {} // A new object, since marks may still hold the old one.
      const summary = request.survey === false ? describe(world.look()) : (view.full ??= describe(world.look(everyone), survey))
      answer = { ok: true, op, ...result, ...summary }
      if (request.fighters) answer.fighters = roster(world.look(everyone), layout)
    } catch (error) {
      // A trap can leave the module itself unusable, not just the siege.
      if (changing) {
        if (error instanceof WebAssembly.RuntimeError) world = await open(module, layout)
        world.state().set(backup)
      }
      answer = { ok: false, message: error.message }
    }
    if (!process.stdout.write(JSON.stringify(answer) + "\n")) await once(process.stdout, "drain")
  }

  run.reset({ seed: 1234 })
  let rest = ""
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    const lines = (rest + chunk).split("\n")
    rest = lines.pop().slice(0, maxLine + 1) // Keep one byte beyond the limit for a precise refusal.
    for (const line of lines) await reply(line)
  }
  if (rest) await reply(rest)
}

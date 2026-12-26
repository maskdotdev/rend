// Browser input and presentation only. Every rule, pilot decision, score,
// checkpoint and draw packet comes from the two Blood cartridges.
import { createRenderer } from "./renderer.mjs"
import { createGame, frameHash, INPUT_WORDS, readEvents } from "./game.mjs"
import { LEFT, RIGHT, ACTION, ALTERNATE } from "./buttons.mjs"

// A pentatonic step up for each event level.
const SCALE = [1, 1.122, 1.26, 1.498, 1.682, 2, 2.245, 2.52]

// `keys`, `pads` and `touch` say which button of the game a key, an on-screen button or a finger holds
// down. `touch` gets the place on the picture, 0 at the left edge and 1 at the right.
// `cues` gives a sound to each event a game reports, and `voice` the sounds that never stop. sound.mjs
// explains both. The event ids are named at the top of a game's rules.
// Pairs of text are for touch first and then for keys. `ended` words the result of a run. `routes`
// names what a new seed changes, for a game that has more than one.
export const games = {
  foxfire: {
    title: "Foxfire",
    verb: "Jump",
    help: "Tails multiply your score. Wisps and long chains grow them.",
    controls: [
      "Tap to hop, hold to leap, tap again in midair. Tap the left side to dash through thorns.",
      "Space to hop, hold to leap, press again in midair · → or D to dash through thorns",
    ],
    takeover: ["Tap to jump", "Space to jump"],
    parameter: "Jump strength",
    values: ["13", "14.2", "15.4", "16.6", "17.8"],
    unit: "px/tick",
    score: "points",
    routes: "Trail",
    preview: 182,
    keys: {
      Space: ACTION,
      ArrowUp: ACTION,
      KeyW: ACTION,
      ArrowRight: ALTERNATE,
      KeyD: ALTERNATE,
      ShiftLeft: ALTERNATE,
      ShiftRight: ALTERNATE,
    },
    pads: { left: [ALTERNATE, "Dash →"], right: [ACTION, "↑ Jump"] },
    touch: (x) => (x < 0.33 ? ALTERNATE : ACTION),
    chime: 7,
    cues: {
      1: { sound: "jump", pitch: [1, 1.21] },
      2: { sound: "wisp", gain: 0.3, pitch: [0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.26] },
      3: [{ sound: "impact", gain: 0.58 }, { noise: [1800, 120], time: 0.35, gain: 0.25 }],
      4: [
        { tone: [392, 588], wave: "triangle", time: 0.2, gain: 0.2, pitch: SCALE },
        { tone: [1176], wave: "sine", time: 0.34, gain: 0.07, after: 0.05, pitch: SCALE },
      ],
      5: [
        { noise: [500, 5600], time: 0.36, gain: 0.26 },
        { tone: [160, 420], wave: "sawtooth", time: 0.24, gain: 0.05 },
      ],
      6: [
        { noise: [4200, 260], time: 0.24, gain: 0.3 },
        { tone: [294], wave: "triangle", time: 0.18, gain: 0.16, pitch: SCALE },
      ],
      7: [
        { tone: [659], wave: "triangle", time: 0.14, gain: 0.14 },
        { tone: [988], wave: "triangle", time: 0.32, gain: 0.14, after: 0.09 },
      ],
      8: { noise: [900, 200], time: 0.16, gain: 0.22 },
      9: [
        { tone: [392], wave: "triangle", time: 0.9, gain: 0.15 },
        { tone: [588], wave: "triangle", time: 0.9, gain: 0.15, after: 0.12 },
        { tone: [784], wave: "triangle", time: 1.2, gain: 0.15, after: 0.24 },
      ],
    },
    ended(state) {
      const stage = [27648, 17280, 8064, 0].findIndex((start) => state[5] >= start)
      const name = ["Shrine Steps", "Crow Pass", "Lantern Road", "Maple Path"][stage]
      const tails = state[20] + (state[20] === 1 ? " tail" : " tails")
      return state[3] === 2
        ? {
            title: "Shrine reached",
            detail: state[4] + (state[4] === 1 ? " heart" : " hearts") + " and " + tails + " left",
          }
        : {
            title: "Lost on " + name,
            detail: Math.floor((state[5] / state[6]) * 100) + "% of the way with " + tails,
          }
    },
  },
  driftline: {
    title: "Driftline",
    verb: "Drift",
    help: "Beat the clock. Pass close and drift the bends to score and earn boost.",
    controls: [
      "Steer with your left thumb. Hold Drift through bends, Boost on the straights.",
      "← → steer · Space drift · ↑ boost",
    ],
    takeover: ["Tap either side to steer", "← → to steer"],
    parameter: "Steering speed",
    values: ["8", "10", "12", "14", "16"],
    unit: "units/tick",
    score: "points",
    routes: "Route",
    preview: 330,
    keys: {
      ArrowLeft: LEFT,
      KeyA: LEFT,
      ArrowRight: RIGHT,
      KeyD: RIGHT,
      Space: ALTERNATE,
      ArrowDown: ALTERNATE,
      KeyS: ALTERNATE,
      ArrowUp: ACTION,
      KeyW: ACTION,
    },
    pads: {
      left: [LEFT, "←"],
      right: [RIGHT, "→"],
      alternate: [ALTERNATE, "Drift"],
      action: [ACTION, "Boost"],
    },
    touch: (x) => (x < 0.5 ? LEFT : RIGHT),
    speed: (state) => Math.round((state[13] & 65535) / 10),
    chime: 10,
    cues: {
      1: { sound: "pass", gain: 0.26 },
      2: [
        { sound: "pass", gain: 0.42, pitch: [1.1, 1.14, 1.18, 1.22, 1.26, 1.3, 1.34, 1.4] },
        { tone: [784], wave: "triangle", time: 0.16, gain: 0.13, pitch: SCALE },
      ],
      3: [
        { noise: [500, 5200], time: 0.42, gain: 0.2 },
        { tone: [330, 990], wave: "sawtooth", time: 0.26, gain: 0.06 },
      ],
      4: [{ sound: "impact", gain: 0.62 }, { noise: [2600, 120], time: 0.5, gain: 0.3 }],
      5: { noise: [3800, 1500], band: 3, time: 0.16, gain: 0.2 },
      6: { noise: [2400, 700], band: 9, time: 0.75, gain: 0.5 },
      7: { noise: [1300, 2300], band: 7, time: 0.14, gain: 0.3 },
      8: [
        { noise: [300, 4200], time: 0.5, gain: 0.3 },
        { tone: [70, 190], wave: "sawtooth", time: 0.4, gain: 0.12 },
      ],
      9: [
        { tone: [659], wave: "triangle", time: 0.12, gain: 0.15, pitch: SCALE },
        { tone: [988], wave: "triangle", time: 0.24, gain: 0.15, after: 0.08, pitch: SCALE },
      ],
      10: [
        { tone: [523], wave: "square", time: 0.12, gain: 0.07 },
        { tone: [784], wave: "square", time: 0.12, gain: 0.07, after: 0.1 },
        { tone: [1047], wave: "square", time: 0.34, gain: 0.07, after: 0.2 },
      ],
      11: { tone: [1320], wave: "square", time: 0.07, gain: 0.07 },
      12: [
        { tone: [523], wave: "triangle", time: 0.9, gain: 0.16 },
        { tone: [659], wave: "triangle", time: 0.9, gain: 0.16, after: 0.12 },
        { tone: [784], wave: "triangle", time: 1.1, gain: 0.16, after: 0.24 },
        { tone: [1047], wave: "triangle", time: 1.3, gain: 0.16, after: 0.36 },
      ],
      13: { tone: [1900, 1500], wave: "square", time: 0.03, gain: 0.03 },
    },
    // Four gears, each pulling from low revs again. The tires sing louder the further the tail is out.
    voice(state) {
      if (state[3]) return {}
      const speed = (state[13] & 65535) / 3700
      const gear = Math.min(3, Math.floor(speed * 4))
      const slide = Math.abs((state[14] & 65535) - 1024) / 1000
      const boost = state[18] >>> 16 ? 1 : 0
      const revs = 52 + (speed * 4 - gear) * 58 + gear * 9
      return {
        engine: { tone: revs, wave: "sawtooth", gain: 0.045 + boost * 0.02 },
        block: { tone: revs / 2, wave: "square", gain: 0.035 },
        wind: { noise: 300 + speed * speed * 1500, gain: speed * speed * 0.09 + boost * 0.08 },
        ...(slide > 0.08 && { tires: { noise: 1500 + slide * 900, band: 8, gain: 0.08 + slide * 0.32 } }),
      }
    },
    ended(state) {
      const won = state[3] === 2
      const drift = (state[23] >>> 16).toLocaleString("en-US")
      return {
        title: won ? "Grade " + "DCBAS"[state[24] - 1] : state[4] ? "Out of time" : "Wrecked",
        detail:
          (won ? (state[1] / 60).toFixed(1) + " s" : "Stage " + (1 + Math.floor(state[5] / 12000)) + " of 5") +
          " · " +
          (state[22] & 65535) +
          " close passes · best drift " +
          drift,
      }
    },
  },
}

export async function cartridge(canvas, name, { installed = null, build = 0 } = {}) {
  if (!Object.hasOwn(games, name)) throw Error("Choose a Rend game")
  const base = "/art/" + name
  const background = installed ? null : new Image()
  if (background) background.src = base + ".webp"
  const renderer = createRenderer(canvas, { installed: Boolean(installed), largeAtlas: true })
  const module = installed
    ? installed.wasm
    : fetch(base + (build ? "-" + build : "") + ".wasm", { mode: "same-origin", redirect: "error" }).then(
        (r) => {
          if (!r.ok) throw Error("Can't load " + name)
          return r.arrayBuffer()
        },
      )
  async function prepare() {
    await background?.decode()
    const urls = installed?.urls || {
      vert: "/art/stage.vert",
      frag: base + ".frag",
      atlas: base + ".png",
      lake: background.src,
    }
    const stage = await renderer.prepare({ ...urls, material: [0, 1, 1, 0] }, { lakeImage: background })
    stage.commit()
  }
  const [bytes] = await Promise.all([module, prepare()])
  let program = await createGame(bytes, { largeAtlas: true })
  let activeBytes = bytes
  const request = new Uint32Array(INPUT_WORDS)
  const state = request.subarray(8)
  const events = new Map()
  let packets = 0,
    hash = 0
  function send(ticks = 0, op = 0, argument = 0, show = true) {
    request.set([2, ticks, op, argument, 0, 0, state[1], 0])
    const out = show ? program.frame(request) : program.step(request)
    state.set(out.subarray(0, 32))
    for (const { id, level } of readEvents(out)) events.set(id, Math.max(level, events.get(id) ?? 0))
    if (show) {
      packets = out[32]
      hash = frameHash(out)
      renderer.draw(out)
    }
    return state
  }
  function preview() {
    request.fill(0)
    send(0, 13, 1, false)
    for (let ticks = games[name].preview; ticks > 0; ticks -= 8) send(Math.min(8, ticks), 0, 0, false)
    send()
  }
  // Test the edited cartridge against the live checkpoint before retiring
  // the previous program. Leave the running build intact on failure.
  async function replace(bytes) {
    const next = await createGame(bytes, { largeAtlas: true })
    const resume = request.slice()
    resume.set([2, 0, 0, 0, 0, 0, state[1], 0])
    try {
      if (!next.canStep) throw Error("This game needs both rend_frame and rend_step.")
      const head = next.step(resume).slice(0, 32)
      const out = next.frame(resume)
      if (!head.every((v, i) => v === out[i])) throw Error("The drawn frame and headless step disagree.")
      renderer.draw(out)
      state.set(head)
      packets = out[32]
      hash = frameHash(out)
    } catch (e) {
      next.destroy()
      throw e
    }
    program.destroy()
    program = next
    activeBytes = bytes
  }
  // What happened since the last call, as [id, level]. Discard it after a jump in time.
  function drain() {
    const list = [...events]
    events.clear()
    return list
  }
  return {
    send,
    drain,
    state,
    preview,
    replace,
    prepare,
    get bytes() {
      return activeBytes.byteLength
    },
    get module() {
      return activeBytes
    },
    get hash() {
      return hash.toString(16).padStart(8, "0")
    },
    get packets() {
      return packets
    },
    destroy() {
      program.destroy()
      renderer.destroy()
    },
  }
}

// Replays carry the seed, the inputs and a final state checksum. Never restore
// state supplied by a URL. Re-simulate it with the same Blood cartridge first.
//
// 2.<last tick>.<checksum>.<seed>.<inputs>, numbers after the first in base 36.
// Each input is the ticks since the one before it, seven bits to a byte with
// the lowest first, then a byte with the operation - 10 and its argument.
// Operations are 12 setting, 13 bot on or off and 14 the buttons now held.
const LIMIT = { ticks: 20000, inputs: 8192, text: 16000 }
const ARGUMENTS = { 12: 4, 13: 1, 14: 15 }
function digest(state) {
  let hash = 2166136261
  for (const word of state) hash = Math.imul(hash ^ word, 16777619)
  return (hash >>> 0).toString(36)
}
export function timeline(game) {
  const { state, send } = game
  const tape = []
  const frames = []
  let replay = null,
    cursor = 0,
    rewound = false
  function record(op, arg = 0) {
    send(0, op, arg, false)
    tape.push([state[1], op, arg])
    frames[state[1]] = state.slice()
  }
  function reset(setting = 2, seed = 0) {
    tape.length = frames.length = 0
    replay = null
    rewound = false
    cursor = 0
    send(0, 4, seed, false)
    record(12, setting)
    game.drain()
  }
  function apply() {
    while (replay && replay.moves[cursor]?.[0] === state[1]) {
      const [, op, arg] = replay.moves[cursor++]
      record(op, arg)
    }
  }
  function advance(ticks) {
    for (let i = 0; i < ticks && !state[3] && !state[10]; i++) {
      if (replay && state[1] === replay.end) break
      send(1, 0, 0, false)
      apply()
      frames[state[1]] = state.slice()
    }
  }
  // Nobody's fingers are on the buttons that a recording, the bot or an earlier moment held.
  function release() {
    if (state[8]) record(13, 0)
    else if (state[29]) record(14, 0)
  }
  function fork() {
    if (!replay) return
    replay = null
    release()
  }
  function rewind() {
    fork()
    rewound = true
    const tick = Math.max(0, state[1] - 120)
    state.set(frames[tick])
    frames.length = tick + 1
    while (tape.at(-1)?.[0] > tick) tape.pop()
    release()
    send(0, 6)
    game.drain()
  }
  function encode() {
    const end = state.slice()
    end[10] = 0
    if (tape.length > LIMIT.inputs) throw Error("This run has too many inputs to share in a link.")
    let bytes = "",
      last = 0
    for (const [tick, op, arg] of tape) {
      let wait = tick - last
      last = tick
      for (; wait > 127; wait >>= 7) bytes += String.fromCharCode((wait & 127) | 128)
      bytes += String.fromCharCode(wait, ((op - 10) << 4) | arg)
    }
    const text = btoa(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
    const code = ["2", state[1], digest(end), state[28].toString(36), text].join(".")
    if (code.length > LIMIT.text) throw Error("This run is too long to share in a link.")
    return code
  }
  function open(code) {
    if (code.startsWith("1.")) throw Error("It was made with an earlier version of this game.")
    if (code.length > LIMIT.text || !/^2\.[0-9]{1,5}\.[a-z0-9]{1,7}\.[a-z0-9]{1,7}\.[A-Za-z0-9_-]+$/.test(code))
      throw Error("Invalid recording.")
    const [, endText, checksum, seedText, encoded] = code.split(".")
    const end = Number(endText),
      seed = parseInt(seedText, 36),
      moves = []
    let bytes
    try {
      bytes = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"))
    } catch {
      throw Error("Invalid recording.")
    }
    if (end < 1 || end > LIMIT.ticks || seed > 0xffffffff) throw Error("Invalid recording length.")
    for (let i = 0, tick = 0; i < bytes.length; ) {
      let byte,
        shift = 0
      do {
        byte = bytes.charCodeAt(i++)
        tick += (byte & 127) << shift
        shift += 7
      } while (byte > 127 && shift < 21)
      const code = bytes.charCodeAt(i++)
      const op = 10 + (code >> 4),
        arg = code & 15
      if (
        !(byte <= 127 && i <= bytes.length && tick <= end && arg <= ARGUMENTS[op]) ||
        moves.length === LIMIT.inputs
      )
        throw Error("Invalid recorded input.")
      moves.push([tick, op, arg])
    }
    if (moves[0][0] !== 0 || moves[0][1] !== 12) throw Error("Missing game settings.")
    function start() {
      reset(moves[0][2], seed)
      cursor = 1
      replay = { moves, end }
      apply()
    }
    start()
    advance(end)
    game.drain()
    if (state[1] !== end || cursor !== moves.length || digest(state) !== checksum) {
      reset()
      throw Error("This recording doesn't match the game.")
    }
    start()
  }
  return {
    reset,
    record,
    advance,
    rewind,
    open,
    encode,
    fork,
    get playing() {
      return Boolean(replay)
    },
    // The player drove all of it at the normal setting, without going back.
    get unaided() {
      return !replay && !rewound && tape.every(([, op, arg]) => op === 14 || (op === 12 && arg === 2))
    },
    get finished() {
      return replay?.end === state[1]
    },
  }
}

// Browser input and presentation only. Every rule, pilot decision, score,
// checkpoint and draw packet comes from the two Blood cartridges.
import { createRenderer } from "./renderer.mjs"
import { createGame, frameHash, INPUT_WORDS } from "./game.mjs"

export const games = {
  foxfire: {
    title: "Foxfire",
    verb: "Jump",
    parameter: "Jump strength",
    values: ["13", "14.2", "15.4", "16.6", "17.8"],
    unit: "px/tick",
    score: "wisps",
    preview: 98,
  },
  driftline: {
    title: "Driftline",
    verb: "Steer",
    parameter: "Steering speed",
    values: ["4", "6", "8", "10", "12"],
    unit: "% lane/tick",
    score: "cars passed",
    preview: 23,
  },
}

export async function cartridge(canvas, name, { installed = null, build = 0 } = {}) {
  if (!Object.hasOwn(games, name)) throw Error("Choose a Rend game")
  const base = "/art/" + name
  const background = installed ? null : new Image()
  if (background) background.src = base + ".webp"
  const renderer = createRenderer(canvas, { installed: Boolean(installed) })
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
  let program = await createGame(bytes)
  let activeBytes = bytes
  const request = new Uint32Array(INPUT_WORDS)
  const state = request.subarray(8)
  let packets = 0,
    hash = 0
  function send(ticks = 0, op = 0, argument = 0, show = true) {
    request.set([2, ticks, op, argument, 0, 0, state[1], 0])
    const out = show ? program.frame(request) : program.step(request)
    state.set(out.subarray(0, 32))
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
    const next = await createGame(bytes)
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
  return {
    send,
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

// Replays carry inputs and a final state checksum only. Never restore state
// supplied by a URL. Re-simulate it with the same Blood cartridge first.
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
    cursor = 0
  function record(op, arg = 0) {
    send(0, op, arg, false)
    tape.push([state[1], op, arg])
    frames[state[1]] = state.slice()
  }
  function reset(setting = 2) {
    tape.length = frames.length = 0
    replay = null
    cursor = 0
    send(0, 4, 0, false)
    record(12, setting)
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
  function fork() {
    if (!replay) return
    replay = null
    if (state[8]) record(13, 0)
  }
  function rewind() {
    fork()
    const tick = Math.max(0, state[1] - 120)
    state.set(frames[tick])
    frames.length = tick + 1
    while (tape.at(-1)?.[0] > tick) tape.pop()
    if (state[8]) record(13, 0)
    send(0, 6)
  }
  function encode() {
    const end = state.slice()
    end[10] = 0
    if (tape.length > 1024) throw Error("This run has too many inputs to share in a link.")
    const bytes = tape
      .map(([tick, op, arg]) => String.fromCharCode(tick >> 8, tick & 255, ((op - 10) << 4) | arg))
      .join("")
    return ["1", state[1], digest(end), btoa(bytes).replaceAll("+", "-").replaceAll("/", "_")].join(".")
  }
  function open(code) {
    if (code.length > 4200 || !/^1\.[0-9]{1,4}\.[a-z0-9]{1,7}\.[A-Za-z0-9_-]+$/.test(code))
      throw Error("Invalid recording.")
    const [, endText, checksum, encoded] = code.split(".")
    const end = Number(endText),
      moves = []
    const bytes = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"))
    if (end < 1 || end > 5000 || bytes.length % 3 || bytes.length > 3072)
      throw Error("Invalid recording length.")
    for (let i = 0; i < bytes.length; i += 3) {
      const tick = (bytes.charCodeAt(i) << 8) + bytes.charCodeAt(i + 1)
      const op = 10 + (bytes.charCodeAt(i + 2) >> 4),
        arg = bytes.charCodeAt(i + 2) & 15
      if (
        tick < (moves.at(-1)?.[0] ?? 0) ||
        tick > end ||
        op > 13 ||
        arg > (op === 12 ? 4 : op === 13 ? 1 : 0)
      )
        throw Error("Invalid recorded input.")
      moves.push([tick, op, arg])
    }
    if (moves[0][0] !== 0 || moves[0][1] !== 12) throw Error("Missing game settings.")
    function start() {
      reset(moves[0][2])
      cursor = 1
      replay = { moves, end }
      apply()
    }
    start()
    advance(end)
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
    get finished() {
      return replay?.end === state[1]
    },
  }
}

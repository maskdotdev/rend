// Browser input and presentation only. Every rule, move of the bot, score and draw packet comes from the two Blood games.
// They run in the same session as every other Rend game, and their state is the struct World.
import { createRenderer } from "./renderer.mjs"
import { checkOutput, frameHash } from "./game.mjs"
import { connect } from "./machine.mjs"
import { pixelTape } from "./tape.mjs"
import { secondFormat } from "./old-links.mjs"
import { LEFT, RIGHT, ACTION, ALTERNATE } from "./buttons.mjs"
// The sounds belong to the games. The server sends examples/NAME/sound.mjs under these names.
import * as driftline from "./driftline-sound.mjs"
import * as foxfire from "./foxfire-sound.mjs"

// `keys`, `pads` and `touch` say which button of the game a key, an on-screen button or a finger holds
// down. `touch` gets the place on the picture, 0 at the left edge and 1 at the right.
// `cues` and `voice` come from the game. `voice`, `speed` and `ended` read the fields of its World by name.
// `length` is the distance to the finish. `reads` lists the fields that only this game's page needs.
// Pairs of text are for touch first and then for keys. `ended` words the result of a run. `routes`
// names what a new seed changes, for a game that has more than one.
const WON = 2 // of `outcome` in World. 1 is a loss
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
    length: 39168,
    reads: ["tails"],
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
    cues: foxfire.cues,
    ended(fox) {
      const stage = [27648, 17280, 8064, 0].findIndex((start) => fox.distance >= start)
      const name = ["Shrine Steps", "Crow Pass", "Lantern Road", "Maple Path"][stage]
      const tails = fox.tails + (fox.tails === 1 ? " tail" : " tails")
      return fox.outcome === WON
        ? {
            title: "Shrine reached",
            detail: fox.hearts + (fox.hearts === 1 ? " heart" : " hearts") + " and " + tails + " left",
          }
        : {
            title: "Lost on " + name,
            detail: Math.floor((fox.distance / this.length) * 100) + "% of the way with " + tails,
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
    length: 60000,
    reads: ["speed", "slide", "burning", "close", "best", "rank"],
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
    speed: (car) => Math.round(car.speed / 10),
    chime: 10,
    cues: driftline.cues,
    voice: driftline.voice,
    ended(car) {
      const won = car.outcome === WON
      return {
        title: won ? "Grade " + "DCBAS"[car.rank - 1] : car.hearts ? "Out of time" : "Wrecked",
        detail:
          (won ? (car.tick / 60).toFixed(1) + " s" : "Stage " + (1 + Math.floor(car.distance / 12000)) + " of 5") +
          " · " +
          car.close +
          " close passes · longest chain " +
          car.best,
      }
    },
  },
}

/**
 * One game without a picture, from the bytes of its module. `info` has its project and the format of its recordings.
 * `world` reads the fields of World by name. `keys` are the buttons of the last tick, whoever held them.
 */
export async function session(bytes, { project, format }, visual = false) {
  const module = await WebAssembly.compile(bytes)
  if (WebAssembly.Module.imports(module).length) throw Error("The game needs a standalone Wasm module.")
  const { exports } = await WebAssembly.instantiate(module, {})
  exports.__wasm_call_ctors()
  const machine = connect(project, pixelTape(format), exports, { visual })
  const { s, notes } = machine
  const views = {
    uint32_t: s,
    int32_t: new Int32Array(s.buffer, s.byteOffset, s.length),
    float: new Float32Array(s.buffer, s.byteOffset, s.length),
  }
  const world = Object.defineProperties(
    {},
    Object.fromEntries(
      Object.entries(project.fields).map(([name, [at, type]]) => [
        name,
        { enumerable: true, get: () => views[type][at] },
      ]),
    ),
  )
  const events = new Map()
  let keys = 0,
    bot = false,
    held = 0,
    taps = 0 // presses that no tick has seen
  // A tap shorter than a tick still counts, and pressing a button again takes a tick without it first.
  function fingers() {
    const again = taps & keys
    const next = (held | taps) & ~again
    taps = again
    return next
  }
  return {
    world,
    machine,
    get keys() {
      return keys
    },
    get bot() {
      return bot
    },
    set bot(on) {
      bot = Boolean(on)
      held = taps = 0
    },
    get over() {
      return machine.outcome() !== "running"
    },
    reset(seed = 0, setting = 2) {
      machine.reset(seed)
      keys = held = taps = 0
      bot = false
      this.tune(setting)
      events.clear()
    },
    /** Changes the one setting of the rules, also in the middle of a run. */
    tune(setting) {
      s[project.fields.setting[0]] = setting
    },
    /** The buttons a player holds from now on. Touching one takes over from the bot. Letting go of one does not. */
    hold(mask) {
      if (mask && bot) this.bot = false
      taps |= mask & ~held
      held = mask
    },
    release() {
      held = taps = 0
    },
    /** Plays one tick, with `exact` buttons instead of the player's when a recording gives them. */
    tick(exact) {
      keys = (bot ? machine.agent(0) : (exact ?? fingers())) & project.keys // a game refuses buttons it doesn't have
      machine.tick(keys)
      for (const { id, level } of machine.events()) events.set(id, Math.max(level, events.get(id) ?? 0))
    },
    advance(ticks) {
      for (; ticks > 0 && !this.over; ticks--) this.tick()
    },
    /** What happened since the last call, as [id, level]. Discard it after a jump in time. */
    drain() {
      const list = [...events]
      events.clear()
      return list
    },
    snapshot: () => ({ state: s.slice(), notes: notes.slice(), keys, bot }),
    restore(moment) {
      machine.restore(moment.state)
      notes.set(moment.notes)
      keys = moment.keys
      bot = moment.bot
      held = taps = 0
    },
    /** The draw list of this moment, checked before any of it reaches the renderer. */
    draw() {
      const frame = machine.draw()
      const packets = new Uint32Array(frame.buffer, frame.byteOffset, frame.byteLength / 4)
      checkOutput(packets, { largeAtlas: true })
      return packets
    },
    hash: () => machine.codec.worldHash(s),
  }
}

/** The module and the facts about a game that this server offers. `build` names one of the site's presets. */
export async function load(name, build = 0) {
  const get = async (path) => {
    const response = await fetch(path, { mode: "same-origin", redirect: "error" })
    if (!response.ok) throw Error("Can't load " + name)
    return response
  }
  const base = "/art/" + name
  const [wasm, info] = await Promise.all([
    get(base + (build ? "-" + build : "") + ".wasm").then((r) => r.arrayBuffer()),
    get(base + ".json").then((r) => r.json()),
  ])
  return { wasm, info }
}

// An edit can rename a field of World. The page would show nonsense without these.
const READS = ["tick", "seed", "setting", "points", "outcome", "hearts", "distance"]
function check({ fields }, { reads }) {
  const missing = [...READS, ...reads].filter((name) => !fields[name])
  if (missing.length)
    throw Error("The page reads " + missing.join(", ") + " from World. Keep " + (missing.length > 1 ? "them" : "it") + " there as a u32 or an i32.")
}

// Ticks that a new build must play on a copy of the run before it may replace the old one.
const TRIAL = 60

export async function cartridge(canvas, name, { installed = null, build = 0 } = {}) {
  if (!Object.hasOwn(games, name)) throw Error("Choose a Rend game")
  const base = "/art/" + name
  const background = installed ? null : new Image()
  if (background) background.src = base + ".webp"
  const renderer = createRenderer(canvas, { installed: Boolean(installed), largeAtlas: true })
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
  const [{ wasm, info }] = await Promise.all([installed ?? load(name, build), prepare()])
  let project = info.project
  let bytes = wasm
  check(project, games[name])
  let run = await session(bytes, info, true)
  let packets = 0,
    hash = 0
  function show(frame) {
    packets = frame[32]
    hash = frameHash(frame)
    renderer.draw(frame)
  }
  return {
    get world() {
      return run.world
    },
    /** What plays now. A new build replaces it, so never keep it. */
    get session() {
      return run
    },
    draw: () => show(run.draw()),
    /** The bot for a few seconds, as a picture to look at before the first run. */
    preview() {
      run.reset()
      run.bot = true
      run.advance(games[name].preview)
      run.drain()
      show(run.draw())
    },
    /**
     * Plays on with another build of the same game. `world` describes its World. A build whose World has other fields
     * can't read the old run, so it starts over and this returns true. Any failure leaves the running build alone.
     */
    async replace(next, world = {}) {
      const changed = { ...project, ...world }
      check(changed, games[name])
      const candidate = await session(next, { ...info, project: changed }, true)
      const fresh = changed.layout !== project.layout
      const { seed, setting } = run.world
      candidate.reset(seed, setting)
      if (fresh) candidate.bot = run.bot
      else candidate.restore(run.snapshot())
      const start = candidate.snapshot()
      const frame = candidate.draw().slice()
      candidate.advance(TRIAL)
      candidate.draw()
      candidate.restore(start)
      candidate.drain()
      show(frame)
      run = candidate
      project = changed
      bytes = next
      return fresh
    },
    prepare,
    get info() {
      return { ...info, project }
    },
    get bytes() {
      return bytes.byteLength
    },
    get module() {
      return bytes
    },
    get hash() {
      return hash.toString(16).padStart(8, "0")
    },
    get packets() {
      return packets
    },
    destroy: () => renderer.destroy(),
  }
}

// Replays carry the seed, the inputs and a checksum of the final world. Never restore a world supplied by a URL.
// Play it again with the same Blood game first.
//
// 3.<last tick>.<checksum>.<seed>.<inputs>, numbers after the first in base 36.
// Each input is the ticks since the one before it, seven bits to a byte with
// the lowest first, then a byte with the operation - 10 and its argument.
// Operations are 12 setting, 13 bot on or off and 14 the buttons held from the next tick on.
const LIMIT = { ticks: 20000, inputs: 8192, text: 16000 }
const [SETTING, BOT, HOLD] = [12, 13, 14]
const ARGUMENTS = { [SETTING]: 4, [BOT]: 1, [HOLD]: 15 }
const BACK = 120 // ticks of a rewind

/** Plays, records and replays the runs of a cartridge. */
export function timeline(game) {
  const tape = []
  const frames = []
  let replay = null,
    cursor = 0,
    rewound = false
  const now = () => game.world.tick
  const note = (op, arg) => tape.push([now(), op, arg])
  const keep = () => {
    frames[now()] = game.session.snapshot()
  }
  function reset(setting = 2, seed = 0) {
    tape.length = frames.length = 0
    replay = null
    rewound = false
    cursor = 0
    game.session.reset(seed, setting)
    note(SETTING, setting)
    keep()
  }
  function tune(setting) {
    game.session.tune(setting)
    note(SETTING, setting)
    keep()
  }
  function watch(on) {
    game.session.bot = on
    note(BOT, on ? 1 : 0)
    keep()
  }
  function apply() {
    while (replay && replay.moves[cursor]?.[0] === now()) {
      const [, op, arg] = replay.moves[cursor++]
      const { session } = game
      if (op === SETTING) tune(arg)
      else if (op === BOT) {
        replay.old?.letGo(session)
        watch(arg === 1)
        // Whoever plays next went on with the last buttons, unless the recording says otherwise at this same tick.
        replay.keys = replay.old ? 0 : session.keys
      } else if (!replay.old || arg || !session.bot) {
        if (replay.old && session.bot) {
          replay.old.letGo(session)
          watch(false)
        }
        replay.keys = arg
      }
    }
  }
  function advance(ticks) {
    for (let i = 0; i < ticks && !game.session.over; i++) {
      if (replay && now() === replay.end) break
      const { session } = game
      const [tick, before] = [now(), session.keys]
      session.tick(replay?.keys)
      if (!session.bot && session.keys !== before) tape.push([tick, HOLD, session.keys])
      apply()
      keep()
    }
  }
  // Nobody's fingers are on the buttons that a recording, the bot or an earlier moment held.
  function release() {
    if (game.session.bot) watch(false)
    game.session.release()
  }
  function fork() {
    if (!replay) return
    replay = null
    release()
  }
  function hold(mask) {
    fork()
    if (mask && game.session.bot) watch(false)
    game.session.hold(mask)
  }
  function rewind() {
    fork()
    rewound = true
    const tick = Math.max(0, now() - BACK)
    game.session.restore(frames[tick])
    frames.length = tick + 1
    // Buttons noted at this tick were first held in the next one.
    while (tape.at(-1)[0] > tick || (tape.at(-1)[0] === tick && tape.at(-1)[1] === HOLD)) tape.pop()
    release()
    game.session.drain()
  }
  const digest = () => game.session.hash().toString(36)
  function encode() {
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
    const code = ["3", now(), digest(), game.world.seed.toString(36), text].join(".")
    if (code.length > LIMIT.text) throw Error("This run is too long to share in a link.")
    return code
  }
  function open(code) {
    const old = "This recording was made with an earlier version of this game."
    if (code.startsWith("1.")) throw Error(old)
    if (code.length > LIMIT.text || !/^[23]\.[0-9]{1,5}\.[a-z0-9]{1,7}\.[a-z0-9]{1,7}\.[A-Za-z0-9_-]+$/.test(code))
      throw Error("Invalid recording.")
    const [version, endText, checksum, seedText, encoded] = code.split(".")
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
    if (moves[0][0] !== 0 || moves[0][1] !== SETTING) throw Error("Missing game settings.")
    const second = version === "2" ? secondFormat(game.info.project) : null
    function start() {
      reset(moves[0][2], seed)
      cursor = 1
      replay = { moves, end, keys: 0, old: second }
      apply()
    }
    start()
    advance(end)
    const reached = now() === end && cursor === moves.length
    if (!reached || (second ? second.digest(game.session, replay.keys) : digest()) !== checksum) {
      reset()
      throw Error(second ? old : "This recording doesn't match the game.")
    }
    start()
    game.session.drain()
  }
  return {
    reset,
    tune,
    watch,
    hold,
    release: () => game.session.release(),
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
      return !replay && !rewound && tape.every(([, op, arg]) => op === HOLD || (op === SETTING && arg === 2))
    },
    get finished() {
      return replay?.end === now()
    },
  }
}

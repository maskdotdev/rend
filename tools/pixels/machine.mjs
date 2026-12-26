// Runs a game from its Wasm module without a window or access to a player's save.
// Scripted play takes the raw simulation path. An interactive machine runs the whole
// session, so a test can open the same disposable practice as a player.
//
// A game with a typed world runs here too. Its session takes one World where others take a word count, and
// a bot's notes beside the world. The machine still sees the world as words, to hash, copy and restore it.
import { readFileSync } from "node:fs"
import { inflateSync } from "node:zlib"
import { tapeCodec } from "./tape.mjs"
import { artwork, wasm } from "./build.mjs"
import { FRAME, NOTES } from "./world.mjs"

// Values shared with the Blood session and both players.
const SEEDED = 0 // access, never persistent
const INTERACTIVE = 0, REPLAY = 2, SCRIPTED = 3 // input sources
const RECORD = 1, REMATCH = 256, DISPOSABLE = 512, WAIT = 1024 // flags in the first output word
const EVENTS = 3 // two words of a typed game's output, eight events of `id << 3 | level`
const VISIBLE = 4, RECALL = 7, OUTPUT_WORDS = 16
const OUTCOMES = ["running", "win", "loss"]
const ART_LIMIT = 16 << 20, PACKETS = 32

export async function machine(project, visual = false, interactive = false) {
  const [module, packed] = await Promise.all([wasm(project, true), visual && project.renderer !== "draw" && project.art && artwork(project)])
  const art = packed && inflateSync(readFileSync(packed).subarray(4), { maxOutputLength: ART_LIMIT })
  return fromModule(project, readFileSync(module), { art, visual, interactive })
}

/** A machine for the bytes of any module of this game, such as an earlier build. */
export async function fromModule(project, bytes, options) {
  const { instance: { exports: game } } = await WebAssembly.instantiate(bytes, {})
  game.__wasm_call_ctors()
  const sized = project.renderer === "draw" ? { ...project, words: (game.rend_size() >>> 0) / 4 } : project
  return connect(sized, tapeCodec(sized), game, options)
}

export function connect(project, codec, game, { art, visual = false, interactive = false } = {}) {
  const { words, history = 0 } = project, typed = project.renderer === "draw"
  const pixels = !visual ? 0 : typed ? FRAME : project.frameWords ?? project.width * project.height
  const metricNames = Object.keys(project.metrics ?? {})
  const rules = project.tape.magic.length
  if (art && art.length % 4) throw Error("The artwork must contain whole words.")

  // Every array is a pointer and a word count. An empty one keeps a valid pointer.
  const array = count => {
    const at = game.blood_alloc(Math.max(1, count) * 4, 16) >>> 0
    if (!at || at % 16) throw Error("Wasm allocation failed.")
    return [at, count]
  }
  const room = array(words), journal = array(interactive ? history : 0), earlier = array(interactive || visual ? words : 0)
  // A typed session counts worlds.
  const one = ([at, count]) => [at, typed ? Math.min(count, 1) : count]
  const run = one(room), before = one(earlier), notes = array(typed ? NOTES : 0)
  const output = array(OUTPUT_WORDS), measured = array(metricNames.length)
  const [sprites, wall, screen] = visual
    ? [art ? art.length / 4 : 0, project.backdrop ? project.width * project.height : 0, pixels].map(array) : []
  const empty = ([at]) => [at, 0]
  const session = [...typed ? [] : interactive ? journal : empty(journal), ...interactive ? before : empty(before)]

  const memory = game.memory.buffer
  const view = ([at, count]) => new Uint32Array(memory, at, count)
  const s = view(room), past = view(journal), previous = view(earlier), o = view(output), metrics = view(measured)
  const plans = view(notes)
  // Blood refuses a world whose memory holds, say, a bool of 7, even to reset it. Later runs reuse a real one.
  s.fill(0)
  previous.fill(0)
  if (art) new Uint8Array(memory, sprites[0], art.length).set(art)

  // Growing memory detaches every view, so nothing read afterwards could be trusted.
  function ask(name, ...args) {
    const result = game[name](...args) >>> 0
    if (memory !== game.memory.buffer) throw Error("Wasm memory grew during " + name)
    return result
  }
  function check(name, ...args) {
    if (ask(name, ...args) !== 1) throw Error("Wasm refused " + name)
  }
  if (visual && !typed) check("rend_prepare", ...sprites, ...wall)

  let visible = s, fork = null, flags = 0, revision = 0
  function present() {
    flags = o[0]
    visible = s
    if (!(flags & DISPOSABLE)) return
    const at = o[VISIBLE]
    if (at + words > history) throw Error("The game shows a world outside its history.")
    if (fork?.byteOffset !== past.byteOffset + at * 4) fork = past.subarray(at, at + words)
    visible = fork
  }

  let swapped
  function bgra() {
    const rgba = view(screen)
    swapped ??= new Uint32Array(pixels)
    for (let i = 0; i < pixels; i++) {
      const p = rgba[i]
      swapped[i] = (p & 0xff00ff00) | (p >>> 16 & 255) | (p & 255) << 16
    }
    return Buffer.from(swapped.buffer)
  }

  return {
    project, codec, s, bytes: memory.byteLength,
    get visible() { return visible },
    get offersRematch() { return (flags & REMATCH) !== 0 },
    get practicing() { return visible !== s },
    get waiting() { return visible !== s && (flags & WAIT) !== 0 },
    get recallTicks() { return interactive ? o[RECALL] : 0 },
    // A search can try many actions at one moment of a live rematch. A
    // bookmark belongs to that loss alone and never comes from a file.
    bookmark() {
      if (visual || !interactive || visible === s) throw Error("Open a headless rematch first.")
      const saved = [past, previous, o].map(words => [words, words.slice()]), owner = revision
      return () => {
        if (owner !== revision) throw Error("The original run has changed.")
        for (const [words, copy] of saved) words.set(copy)
        present()
      }
    },
    reset(seed, profile = 0, version = rules) {
      check("rend_open", seed, profile, version, SEEDED, ...run, ...session, ...output)
      if (visual && !interactive) previous.set(s)
      plans.fill(0)
      visible = s
      flags = 0
      revision++
    },
    // Returns 1 when the run advanced, 2 while practice is on screen and 3 back at the untouched run.
    tick(keys, x = 0, y = 0, allow = true) {
      if (visual && !interactive) previous.set(s)
      const source = !interactive ? SCRIPTED : allow ? INTERACTIVE : REPLAY
      check("rend_advance", keys, x, y, source, ...run, ...session, ...output)
      if (!interactive) return 1
      present()
      if (visible !== s) return 2
      revision++
      return flags & RECORD ? 1 : 3
    },
    agent: policy => ask("rend_agent", ...run, policy, ...typed ? notes : []),
    profile: () => ask("rend_profile", ...run),
    startProfile: policy => typed ? 0 : ask("rend_start_profile", policy),
    // What a typed game reported in the last tick.
    events: () => [0, 1, 2, 3, 4, 5, 6, 7].map(i => o[EVENTS + (i >> 2)] >>> i % 4 * 8 & 255).filter(Boolean)
      .map(code => ({ id: code >> 3, level: code & 7 })),
    outcome() {
      if (!typed && !project.policies.length) return "running"
      const result = OUTCOMES[ask("rend_outcome", ...run)]
      if (!result) throw Error("Wasm refused rend_outcome")
      return result
    },
    // The game's own measurements of the genuine run, by name.
    action: (index, a = 0, b = 0, c = 0) => ask("rend_action", index, a, b, c),
    restore(state) {
      if (visual || interactive || !(state instanceof Uint32Array) || state.length !== words) {
        throw Error("Only a simulation can restore its own complete world.")
      }
      s.set(state)
      plans.fill(0) // they belong to the world that was here
      revision++
    },
    observe(state = s) {
      if (!(state instanceof Uint32Array) || state.length !== words) throw Error("Expected a complete world.")
      // Search snapshots are detached copies. Use the existing run buffer and put it back.
      const copy = state.buffer !== memory ? s.slice() : null
      if (copy) s.set(state)
      try {
        if (metricNames.length && ask("rend_observe", copy ? run[0] : state.byteOffset, run[1], ...measured) !== metricNames.length) {
          throw Error("Wasm refused the requested observation version or metric count.")
        }
      } finally {
        if (copy) s.set(copy)
      }
      return Object.fromEntries(metricNames.map((name, i) => [name, metrics[i]]))
    },
    // The view is borrowed until the next draw. It holds packets or the browser's pixels, or the Mac's
    // with `bgra`. Scripted play has no history to show over the picture. A typed game draws the words
    // of one frame, up to its last packet.
    draw(alpha = 256, asBgra = false) {
      if (!visual) throw Error("This machine has no display.")
      if (typed) {
        check("rend_draw", ...run, ...before, alpha, ...screen, ...output)
        const frame = view(screen)
        return frame.subarray(0, 40 + 12 * frame[PACKETS])
      }
      check("rend_draw", ...run, ...(interactive ? journal : empty(journal)), ...before,
        ...sprites, ...wall, alpha, ...screen, ...output)
      return asBgra && !project.presentation ? bgra() : Buffer.from(memory, screen[0], pixels * 4)
    },
  }
}

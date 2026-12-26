// Runs a game from its Wasm module without a window or access to a player's save.
// Scripted play takes the raw simulation path. An interactive machine runs the whole
// session, so a test can open the same disposable practice as a player.
import { readFileSync } from "node:fs"
import { inflateSync } from "node:zlib"
import { tapeCodec } from "./tape.mjs"
import { artwork, wasm } from "./build.mjs"

// Values shared with the Blood session and both players.
const SEEDED = 0 // access, never persistent
const INTERACTIVE = 0, REPLAY = 2, SCRIPTED = 3 // input sources
const RECORD = 1, REMATCH = 256, DISPOSABLE = 512, WAIT = 1024 // flags in the first output word
const VISIBLE = 4, RECALL = 7, OUTPUT_WORDS = 16
const OUTCOMES = ["running", "win", "loss"]
const ART_LIMIT = 16 << 20

export async function machine(project, visual = false, interactive = false) {
  const [module, packed] = await Promise.all([wasm(project, true), visual && project.art && artwork(project)])
  const art = packed && inflateSync(readFileSync(packed).subarray(4), { maxOutputLength: ART_LIMIT })
  return fromModule(project, readFileSync(module), { art, visual, interactive })
}

export async function fromModule(project, bytes, options) {
  const { instance: { exports: game } } = await WebAssembly.instantiate(bytes, {})
  game.__wasm_call_ctors()
  return connect(project, tapeCodec(project), game, options)
}

export function connect(project, codec, game, { art, visual = false, interactive = false } = {}) {
  const { words, history = 0 } = project
  const pixels = visual ? project.frameWords ?? project.width * project.height : 0
  const metricNames = Object.keys(project.metrics ?? {})
  const rules = project.tape.magic.length
  if (art && art.length % 4) throw Error("The artwork must contain whole words.")

  // Every array is a pointer and a word count. An empty one keeps a valid pointer.
  const array = count => {
    const at = game.blood_alloc(Math.max(1, count) * 4, 16) >>> 0
    if (!at || at % 16) throw Error("Wasm allocation failed.")
    return [at, count]
  }
  const run = array(words), journal = array(interactive ? history : 0), before = array(interactive || visual ? words : 0)
  const output = array(OUTPUT_WORDS), measured = array(metricNames.length)
  const [sprites, wall, screen] = visual
    ? [art ? art.length / 4 : 0, project.backdrop ? project.width * project.height : 0, pixels].map(array) : []
  const empty = ([at]) => [at, 0]
  const session = interactive ? [...journal, ...before] : [...empty(journal), ...empty(before)]

  const memory = game.memory.buffer
  const view = ([at, count]) => new Uint32Array(memory, at, count)
  const s = view(run), past = view(journal), previous = view(before), o = view(output), metrics = view(measured)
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
  if (visual) check("rend_prepare", ...sprites, ...wall)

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
    agent: policy => ask("rend_agent", ...run, policy),
    profile: () => ask("rend_profile", ...run),
    startProfile: policy => ask("rend_start_profile", policy),
    outcome() {
      if (!project.policies.length) return "running"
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
      revision++
    },
    observe(state = s) {
      if (!(state instanceof Uint32Array) || state.length !== words) throw Error("Expected a complete world.")
      // Search snapshots are detached copies. Use the existing run buffer and put it back.
      const copy = state.buffer !== memory ? s.slice() : null
      if (copy) s.set(state)
      try {
        if (metricNames.length && ask("rend_observe", copy ? run[0] : state.byteOffset, words, ...measured) !== metricNames.length) {
          throw Error("Wasm refused the requested observation version or metric count.")
        }
      } finally {
        if (copy) s.set(copy)
      }
      return Object.fromEntries(metricNames.map((name, i) => [name, metrics[i]]))
    },
    // The view is borrowed until the next draw. It holds packets or the browser's pixels, or the Mac's
    // with `bgra`. Scripted play has no history to show over the picture.
    draw(alpha = 256, asBgra = false) {
      if (!visual) throw Error("This machine has no display.")
      check("rend_draw", ...run, ...(interactive ? journal : empty(journal)), ...before,
        ...sprites, ...wall, alpha, ...screen, ...output)
      return asBgra && !project.presentation ? bgra() : Buffer.from(memory, screen[0], pixels * 4)
    },
  }
}

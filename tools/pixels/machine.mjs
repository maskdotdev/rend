// Runs a game from its Wasm module without a window or access to a player's save.
// Scripted play takes the raw simulation path. An interactive machine runs the whole
// session, so a test can open the same disposable practice as a player.
//
// A typed world runs here too. Its session counts worlds where others count words, and a bot's notes take the place
// of the history. The machine still sees the world as words, to hash, copy and restore it.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { inflateSync } from "node:zlib"
import { tapeCodec } from "./tape.mjs"
import { artwork, headless } from "./build.mjs"
import { createCodec } from "../../platform/web/messages.mjs"

// Values shared with the Blood session and both players.
const SEEDED = 0 // access, never persistent
const INTERACTIVE = 0, REPLAY = 2, SCRIPTED = 3 // input sources
const RECORD = 1, REMATCH = 256, DISPOSABLE = 512, WAIT = 1024 // flags in the first output word
const VISIBLE = 4, RECALL = 7, OUTPUT_WORDS = 16
const OUTCOMES = ["running", "win", "loss"]
const ART_LIMIT = 16 << 20

/** How many words of a drawn frame count, whether it holds a list or packets. */
export const usedWords = frame => 40 + (frame[0] === 5 ? 8 * (frame[32] + frame[33]) + 4 * frame[38] : 12 * frame[32])

/** Whether a sprite of a list has an outline, which a game can leave out of its shaders. */
export function outlined(list) {
  for (let at = 40, end = at + 8 * list[32]; at < end; at += 8) if ((list[at + 7] & 255) === 1 && list[at + 6] >>> 10 & 1023) return true
  return false
}

// Word 2 of a refused list tells the author what to change.
export const drawErrors = {
  1: "Raise presentation.quads.",
  2: "World.draw drew a side below 0 or an effect over 1000.",
  3: "World.draw chose a missing page. Check Canvas.page against presentation.atlas.",
  4: "Enable presentation.clips, open positive boxes at zero camera turn and close only open boxes.",
  5: "Use at most 255 different clip boxes and open at most 255 at once.",
  6: "World.draw chose an empty picture place. Wait for World.loaded before choosing that page.",
  7: "Enable presentation.squares and pictures to draw square letters.",
}

// Why a world with a rend.Server refused a tick, by the word that it leaves in place of its requests.
export const askErrors = {
  0xffffffff: "World asked for more in one tick than messages.requests in export.json allows. Raise it, up to 64, or ask for less.",
  0xfffffffe: "World asked for something with more words than messages.words in export.json allows. Raise it, up to 1024.",
}

// The first tick marks a request as new. Only a file still pending on the next tick can arrive.
export function pictureMessage(kind, places, inbox) {
  let n = 2
  for (let i = 0; i < places.length; i++) {
    if (places[i] >>> 30 !== 2) continue
    inbox[n++] = i
    inbox[n++] = places[i] & 0x3fffffff
  }
  if (n === 2) return
  inbox[0] = kind
  inbox[1] = n - 2
  return inbox.subarray(0, n)
}

/** `dir` names the folder of an earlier build whose rules should play. */
export async function machine(project, visual = false, interactive = false, dir) {
  const [module, packed] = await Promise.all([dir ? join(dir, "game.wasm") : headless(project), visual && project.art && artwork(project)])
  const art = packed && inflateSync(readFileSync(packed).subarray(4), { maxOutputLength: ART_LIMIT })
  const world = await fromModule(project, readFileSync(module), { art, visual, interactive })
  return dir && !measures(world) ? fromModule({ ...project, metrics: {} }, readFileSync(module), { art, visual, interactive }) : world
}

/** Whether a machine can measure what the project names today. An earlier build may have had other metrics. */
export function measures(world) {
  world.reset(1)
  try { return !!world.observe() } catch { return false }
}

function opened(module) {
  const { exports } = new WebAssembly.Instance(module, {})
  exports.__wasm_call_ctors()
  return exports
}

/** A machine for the bytes of any module of this game, such as an earlier build. */
export async function fromModule(project, bytes, options) {
  const { module, instance: { exports: game } } = await WebAssembly.instantiate(bytes, {})
  game.__wasm_call_ctors()
  const sized = project.typed ? { ...project, words: (game.rend_size() >>> 0) / 4 } : project
  // connect allocates too and may grow the memory, so the view waits for it. This stays out of connect, which the site serves.
  const at = game.rend_press && game.blood_alloc(12, 16) >>> 0
  if (at === 0) throw Error("Wasm allocation failed.")
  const world = connect(sized, tapeCodec(sized), game, options)
  if (project.messages?.codec) {
    // `codec` is the one for recordings. This one may need more memory, and the views of a machine do not survive that.
    // It keeps nothing, so it can run beside the world.
    let own
    world.wire = createCodec(project.messages.codec, () => own ??= opened(module), undefined, () => { own = undefined })
  }
  if (!at) return world
  const { keys, width, height } = project, pressed = new Uint32Array(game.memory.buffer, at, 3)
  return Object.assign(world, {
    // [keys, x, y] of a simple player, or nothing when the game's own policy decides. The next call reuses the array.
    press: (policy, seed, tick) => game.rend_press(policy, seed, tick, keys, width, height, at, 3) ? pressed : undefined,
  })
}

export function connect(project, codec, game, { art, visual = false, interactive = false } = {}) {
  const { words, history = 0, typed } = project, span = typed ? 1 : words // the site serves this function alone, so it imports nothing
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
  const room = array(words), journal = array(interactive || typed ? history : 0), earlier = array(interactive || visual ? words : 0)
  const counted = ([at, count]) => [at, Math.min(count, span)]
  const run = counted(room), before = counted(earlier)
  const output = array(OUTPUT_WORDS), happened = array(2), measured = array(metricNames.length)
  const [sprites, wall, screen] = visual
    ? [art ? art.length / 4 : 0, project.backdrop ? project.width * project.height : 0, pixels].map(array) : []
  const empty = ([at]) => [at, 0]
  // Notes exist in every run. A history and an earlier world would only slow a script down.
  const session = [...interactive || typed ? journal : empty(journal), ...interactive ? before : empty(before)]

  const memory = game.memory.buffer
  const view = ([at, count]) => new Uint32Array(memory, at, count)
  const s = view(room), past = view(journal), previous = view(earlier), o = view(output), metrics = view(measured)
  // A typed history starts with 32 bot notes, then the two lengths and the request and input buffers.
  const places = project.pictures && past.subarray(-project.pictures.places)
  const server = project.messages?.server, tail = history - (places?.length ?? 0) - (server?.part ?? 0)
  const inbox = project.messages && past.subarray(34 + project.messages.words, tail - (project.keyboard ? 2 : 0))
  function deliver(batch) {
    if (batch !== undefined) {
      if (!inbox || !(batch instanceof Uint32Array) || batch.length > inbox.length) throw Error("Invalid message batch for this game.")
      inbox.set(batch)
    }
    if (inbox) past[32] = batch?.length ?? 0
  }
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
    if (ask(name, ...args) === 1) return
    if (name === "rend_draw" && project.frameSpan) {
      const why = drawErrors[view(screen)[2]]
      if (why) throw Error(why)
    }
    const lost = server && name === "rend_advance" && askErrors[past[tail + 1]]
    throw Error(lost || "Wasm refused " + name)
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

  // The view is borrowed until the next draw.
  function frame(alpha) {
    if (!visual) throw Error("This machine has no display.")
    check("rend_draw", ...run, ...session.slice(0, 2), ...before,
      ...sprites, ...wall, alpha, screen[0], project.frameSpan ?? pixels, ...output)
    const shown = view(screen)
    if (project.presentation?.outlines === false && outlined(shown)) throw Error("World.draw gave a sprite an outline. Take outlines out of presentation to show it.")
    return project.frameSpan ? shown.subarray(0, usedWords(shown)) : shown // a list may be shorter than its memory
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
    places,
    // Only a new headless input gets synthetic arrivals. A recording supplies its own batch.
    arrivals() { if (places) return pictureMessage(project.pictures.kind, places, inbox) },
    project, codec, s, output: o, notes: past, bytes: memory.byteLength, // the notes of a typed game's bot take the place of a history
    get visible() { return visible },
    get offersRematch() { return (flags & REMATCH) !== 0 },
    get practicing() { return visible !== s },
    get waiting() { return visible !== s && (flags & WAIT) !== 0 },
    get recallTicks() { return interactive && !typed ? o[RECALL] : 0 },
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
    reset(seed, profile = 0, version = rules, initial = project.initial) {
      deliver(initial)
      check("rend_open", seed, profile, version, SEEDED, ...run, ...session, ...output)
      if (visual && !interactive) previous.set(s)
      visible = s
      flags = 0
      revision++
    },
    // Returns 1 when the run advanced, 2 while practice is on screen and 3 back at the untouched run.
    tick(keys, x = 0, y = 0, batch, allow = true) {
      deliver(batch)
      if (visual && !interactive) previous.set(s)
      const source = !interactive ? SCRIPTED : allow ? INTERACTIVE : REPLAY
      check("rend_advance", keys, x, y, source, ...run, ...session, ...output)
      if (!interactive) return 1
      present()
      if (visible !== s) return 2
      revision++
      return flags & RECORD ? 1 : 3
    },
    // A borrowed view of the last request. A simulation never sends it.
    request() {
      if (!inbox) throw Error("This game has no messages.")
      return past.subarray(34, 34 + past[33])
    },
    // Adds the message that makes true what facts.mjs wrote into the history.
    facts: () => ask("rend_facts", ...run, ...journal),
    agent: policy => ask("rend_agent", ...run, policy, ...journal),
    profile: () => ask("rend_profile", ...run),
    startProfile: policy => typed ? 0 : ask("rend_start_profile", policy),
    // What a typed game reported in the last tick.
    events: () => (check("rend_events", ...run, ...happened), [...new Uint8Array(memory, happened[0], 8)]).filter(Boolean)
      .map(code => ({ id: code >> 3, level: code & 7 })),
    outcome() {
      if (!typed && !project.policies.length) return "running"
      const result = OUTCOMES[ask("rend_outcome", ...run)]
      if (!result) throw Error("Wasm refused rend_outcome")
      return result
    },
    // The game's own measurements of the genuine run, by name.
    action: (index, a = 0, b = 0, c = 0) => ask("rend_action", index, a, b, c),
    restore(state, output, pictures) {
      if (interactive || !(state instanceof Uint32Array) || state.length !== words) {
        throw Error("Only a simulation can restore its own complete world.")
      }
      s.set(state)
      if (output) o.set(output)
      if (visual) previous.set(state)
      if (typed) past.fill(0) // the notes belong to the world that was here
      if (pictures) places.set(pictures)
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
    // The bytes are borrowed until the next draw. They hold packets or the browser's pixels, or the Mac's
    // with `bgra`. Scripted play has no history to show over the picture.
    draw(alpha = 256, asBgra = false) {
      const { buffer, byteOffset, byteLength } = frame(alpha)
      return asBgra && !project.presentation ? bgra() : Buffer.from(buffer, byteOffset, byteLength)
    },
    frame,
  }
}

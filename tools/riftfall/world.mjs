// A visual replay and a command build the same world from an initial profile
// and player inputs. No untrusted state, drawing or persistent profile access.
import { readFileSync } from "node:fs"
import { inflateSync } from "node:zlib"
import { wasm, artwork, project } from "./build.mjs"
import { tapeCodec } from "../pixels/tape.mjs"

export const { Tape, openTape, worldHash } = tapeCodec(project)
export const names = ["home", "play", "draft", "pause", "loss", "win", "armory", "guide"]
export const policies = ["idle", "scout", "rush", "kite", "breach", "eclipse", "duelist"]
// The optional challenge needs a previous victory, never the user's actual save.
export const freshProfile = policy => policies[policy] === "eclipse" ? 1 << 22 : 0
const boons = ["Tempered Iron", "Long Edge", "Quick Tempo", "Echo Strike", "Ember Trail",
  "Blink Step", "Deep Well", "Captive Sun", "Stout Heart", "Glass Crown", "Blood Feast", "Thorn Ward"]
export function draftCards(s) { return Array.from(s.slice(48, 51), b => boons[b]) }

export function summary(s) {
  return { seed: s[1], mode: names[s[0]], room: s[5] + 1, ticks: s[3], health: s[18],
    challenge: s[78] ? "eclipse" : s[40] ? "breach" : "campaign", perfectDodges: s[77],
    maxHealth: s[19], kills: s[32], shards: s[33], bank: s[6], peakEnemies: s[43],
    boons: [...s[73].toString(16)].filter(x => x !== "0").map(id => boons[parseInt(id, 16) - 1]),
    hash: worldHash(s) }
}

const { words } = project, pixels = project.width * project.height
export async function machine(visual = false, interactive = false) {
  const files = await Promise.all([wasm(), visual && artwork()])
  const { instance: { exports: game } } = await WebAssembly.instantiate(readFileSync(files[0]), {})
  game.__wasm_call_ctors()
  const raw = visual && inflateSync(readFileSync(files[1]).subarray(4), { maxOutputLength: 6 << 20 })
  const count = visual ? raw.length / 4 : 0
  const alloc = n => {
    const ptr = game.blood_alloc(n * 4, 16) >>> 0
    if (!ptr || ptr % 16) throw Error("Wasm allocation failed.")
    return ptr
  }
  const current = alloc(words)
  const [before, art, wall, screen] = visual ? [words, count, pixels, pixels].map(alloc) : []
  const journalWords = interactive ? game.rf_log_words() : 0
  const log = interactive ? alloc(journalWords) : 0
  const memory = game.memory.buffer
  const s = new Uint32Array(memory, current, words)
  const previous = visual && new Uint32Array(memory, before, words)
  const journal = interactive && new Uint32Array(memory, log, journalWords)
  const fork = interactive && journal.subarray(words, 2 * words)
  let visible = s, light = 0, revision = 0
  if (visual) new Uint8Array(memory, art, raw.length).set(raw)
  let cached = -1, advance = "rf_tick"
  function check(name, ...args) {
    if (game[name](...args) !== 1 || memory !== game.memory.buffer) throw Error("Wasm refused " + name)
  }
  if (visual) check("rf_prepare", art, count, wall, pixels)
  return {
    s, bytes: memory.byteLength,
    get visible() { return visible },
    get practicing() { return visible !== s },
    get waiting() { return visible !== s && (game.rf_light(log, journalWords) & 255) === 2 },
    get recallTicks() { return interactive ? (game.rf_light(log, journalWords) >>> 8) & 255 : 0 },
    // A search can try many actions at one moment of a live rematch. A
    // bookmark belongs to that loss alone and never comes from a file.
    bookmark() {
      if (visual || !interactive || visible !== fork) throw Error("Open a headless rematch first.")
      const checkpoint = journal.slice(), owner = revision
      return () => {
        if (owner !== revision) throw Error("The original run has changed.")
        journal.set(checkpoint)
        visible = fork
      }
    },
    reset(seed, profile = 0, version = 2) {
      if (version !== 1 && version !== 2) throw Error("Unsupported replay rules.")
      advance = version === 1 ? "rf_tick_v1" : "rf_tick"
      check("rf_reset", seed, profile, current, words)
      if (visual) previous.set(s)
      if (interactive) check("rf_log_reset", version, log, journalWords)
      visible = s
      light = 0
      revision++
    },
    tick(keys, x = 0, y = 0, allow = true) {
      if (visual) previous.set(visible)
      if (!interactive) {
        check(advance, keys, x, y, current, words)
        return 1
      }
      const status = game.rf_live(keys, x, y, Number(allow), current, words, log, journalWords)
      if (status < 1 || status > 3 || memory !== game.memory.buffer) throw Error("Wasm refused rf_live")
      visible = status === 2 ? fork : s
      if (status !== 2) revision++
      if (visual) {
        const next = status === 2 ? game.rf_light(log, journalWords) : 0
        if ((light === 0) !== (next === 0) || (light >>> 16) !== (next >>> 16)) previous.set(visible)
        light = next
      }
      return status
    },
    agent: policy => game.rf_agent(current, words, policy),
    profile: () => game.rf_profile(current, words) >>> 0,
    // The view is borrowed until the next draw. The same scene decoder, filters,
    // art and 32-bit color path as the two players, including Mac's channel swap.
    draw(alpha = 256, bgra = false) {
      if (!visual) throw Error("This machine has no display.")
      const room = game.rf_room(visible.byteOffset, words)
      if (room !== cached) check("rf_wall", room, art, count, wall, pixels)
      cached = room
      check("rf_screen", visible.byteOffset, words, before, words, art, count, wall, pixels, alpha,
        log, journalWords, screen, pixels)
      if (bgra) check("rf_swap", screen, pixels)
      return Buffer.from(memory, screen, pixels * 4)
    },
  }
}

// A branch replays the verified prefix, changes one real card press, then
// returns control to the selected policy. The original file is never changed.
export function play(world, { seed = 1, policy = 1, limit = 14400, replay, fork, card, profile = freshProfile(policy) } = {}) {
  const { s } = world
  if (replay) {
    seed = replay.seed
    profile = replay.profile
    if (!fork) limit = replay.length
  }
  world.reset(seed, profile, replay?.version)
  const tape = new Tape(seed, profile, replay?.version), drafts = []
  let changed = false
  for (let i = 0; i < limit; i++) {
    if ((!replay || changed) && (s[0] === 4 || s[0] === 5)) break
    let input
    if (s[0] === 2 && s[4] === 0) {
      drafts.push({ room: s[5] + 1, tick: i, hash: worldHash(s), cards: draftCards(s) })
      if (fork && drafts.length === fork) {
        if (i + 2 > limit) throw Error("Too few ticks to choose a card at draft " + fork + ".")
        // Release the key from the last swing before choosing the replacement card.
        changed = true
        input = [0, 0, 0]
      }
    }
    if (!input && changed && drafts.length === fork && s[0] === 2 && s[4] === 1) input = [512 << (card - 1), 0, 0]
    if (!input && replay && !changed) {
      if (i >= replay.length) break
      input = replay.at(i)
    }
    if (!input) input = [world.agent(policy), 0, 0]
    world.tick(...input)
    if (!tape.append(...input)) throw Error("Replay duration exceeds one hour.")
  }
  if (fork && !changed) throw Error("The run did not reach draft " + fork + " within the tick limit.")
  if (replay && !fork && worldHash(s) !== replay.finalHash) throw Error("Replay diverged from the recorded state.")
  return { ...summary(s), drafts, inputs: tape.length, bytes: tape.encode(s) }
}

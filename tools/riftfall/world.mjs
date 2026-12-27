import { project } from "./build.mjs"
import { tapeCodec } from "../pixels/tape.mjs"
import { machine as create } from "../pixels/machine.mjs"

export const { Tape, openTape, worldHash } = tapeCodec(project)
export const policies = project.policies
export const machine = (visual, interactive) => create(project, visual, interactive)
export const names = ["home", "play", "draft", "pause", "loss", "win", "armory", "guide", "map"]
// Choices the game makes for offline searches. The order matches search.blood.
export const choose = { profile: 0, card: 1, score: 2, watch: 3, leave: 4, rescueKeys: 5,
  rescueResult: 6, rescueTiming: 7, rescueButton: 8 }
const challenges = ["campaign", "breach", "eclipse", "ancestral-pit", "under-city-works", "iron-monastery",
  "fracture-point", "mother-tree", "hunters-blind", "drowned-altar", "dragon-lair", "anchor-crucible", "bloom-conservatory"]
challenges.push(...challenges.slice(3).map(name => name + "-eclipse"))
const boons = ["Tempered Iron", "Long Edge", "Quick Tempo", "Echo Strike", "Ember Trail",
  "Blink Step", "Deep Well", "Captive Sun", "Stout Heart", "Glass Crown", "Blood Feast", "Thorn Ward"]
// Picks and cards are packed as one hex digit each, the id plus one.
export const boonNames = packed =>
  [...packed.toString(16)].filter(x => x !== "0").map(id => boons[parseInt(id, 16) - 1])

export function summary(world, state = world.s) {
  const seen = world.observe(state)
  return { seed: seen.seed, mode: names[seen.mode], room: seen.room + 1, ticks: seen.ticks, health: seen.health,
    challenge: challenges[seen.challenge], perfectDodges: seen.perfectDodges,
    maxHealth: seen.maxHealth, kills: seen.kills, shards: seen.shards, bank: seen.bank,
    peakEnemies: seen.peakEnemies, boons: boonNames(seen.picked), hash: worldHash(state) }
}

// A branch replays the verified prefix, changes one real card press, then
// returns control to the selected policy. The original file is never changed.
export function play(world, { seed = 1, policy = 1, limit = 14400, replay, fork, card,
  profile = world.action(choose.profile, policy) } = {}) {
  const { s } = world
  if (replay) {
    seed = replay.seed
    profile = replay.profile
    if (!fork) limit = replay.length
  }
  world.reset(seed, profile, replay?.version)
  const tape = new Tape(seed, profile, replay?.version), drafts = []
  let changed = false, press = null
  for (let i = 0; i < limit; i++) {
    const seen = world.observe(s)
    if ((!replay || changed) && seen.ended) break
    let input = press
    press = null
    if (seen.opened) {
      drafts.push({ room: seen.room + 1, tick: i, hash: worldHash(s), cards: boonNames(seen.cards) })
      if (fork && drafts.length === fork) {
        if (i + 2 > limit) throw Error("Too few ticks to choose a card at draft " + fork + ".")
        // Release the key from the last swing before choosing the replacement card.
        changed = true
        input = [0, 0, 0]
        press = [world.action(choose.card, card - 1), 0, 0]
      }
    }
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
  return { ...summary(world), drafts, inputs: tape.length, bytes: tape.encode(s) }
}

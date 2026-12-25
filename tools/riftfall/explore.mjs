// Offline playtest search. It replays a verified recording up to one numbered draft, then plays
// every card path from there to a win, a loss or the tick limit. Paths share all common ticks.
// The game ranks the runs and presses the cards. This file only walks the tree.
import { Tape, boonNames, choose, names, policies, summary, worldHash } from "./world.mjs"

const MAX_TICKS = 216000 // the longest tape, one hour

function whole(name, value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw Error(`Explore needs a whole ${name} from ${min} to ${max}.`)
  }
}

// Replays up to the requested draft and returns its tick. Drafts are counted over the whole
// recording, as play() does, whatever runs and pauses come before.
function seek(world, replay, fork, limit) {
  world.reset(replay.seed, replay.profile, replay.version)
  for (let tick = 0, seen = 0; ; tick++) {
    const found = world.observe(world.s).opened && ++seen === fork
    if (!found && tick === replay.length) {
      throw Error(`No branch at draft ${fork}: the recording reaches ${seen}.`)
    }
    // A branch needs one tick to release the keys and one to press a card.
    if (limit - tick < 2) throw Error(`A limit of ${limit} ticks is too small to branch at draft ${fork}.`)
    if (found) return tick
    world.tick(...replay.at(tick))
  }
}

// `limit` and every `inputs` or `fastest` count recorded ticks from the start of the tape, prefix
// included. A path that ends before its last draft is one path, so 81 is the most there can be.
export function explore(world, replay, { fork = 1, policy = 1, limit = 14400 } = {}) {
  whole("fork", fork, 1, MAX_TICKS)
  whole("policy", policy, 0, policies.length - 1)
  whole("limit", limit, 1, MAX_TICKS)

  const { s } = world
  const observe = () => world.observe(s)
  const start = seek(world, replay, fork, limit)
  const root = observe()
  const origin = { fork, tick: start, room: root.room + 1, hash: worldHash(s), policy: policies[policy] }

  // Only the keys after the fork are stored. The search leaves the cursor at 0,0.
  const keys = new Uint32Array(limit - start)
  const path = []
  const best = { score: -1, end: 0, path: [], keys: new Uint32Array(keys.length), state: null }
  const options = boonNames(root.cards).map((boon, i) => (
    { card: i + 1, boon, wins: 0, losses: 0, timeouts: 0, fastest: null, health: null, kills: 0 }))
  const presses = options.map((_, card) => world.action(choose.card, card))
  const fastest = options.map(() => -1)
  let paths = 0, simulated = start, full = 0

  function step(tick, key) {
    keys[tick - start] = key
    world.tick(key, 0, 0)
    simulated++
  }

  // Full ties keep the path found first, so the result never depends on anything but the inputs.
  function finish(end, seen, card) {
    const option = options[card], mode = names[seen.mode]
    const score = world.action(choose.score, seen.progress, end)
    paths++
    full += end
    option.kills = Math.max(option.kills, seen.kills)
    if (mode === "win") {
      option.wins++
      if (score > fastest[card]) {
        fastest[card] = score
        option.fastest = end
        option.health = seen.health
      }
    } else if (mode === "loss") option.losses++
    else option.timeouts++

    if (score > best.score) {
      best.score = score
      best.end = end
      best.path = path.slice()
      best.keys.set(keys.subarray(0, end - start))
      best.state = s.slice()
    }
  }

  function advance(tick, level, card) {
    let seen = observe()
    while (names[seen.mode] === "play" && tick < limit) {
      step(tick++, world.agent(policy))
      seen = observe()
    }
    if (seen.opened && limit - tick >= 2) branch(tick, level, card)
    else finish(tick, seen, card)
  }

  // Later runs are never entered, so the drafts left in this one bound the tree.
  function branch(tick, level, first) {
    if (level === root.draftsLeft) throw Error("The run opened more drafts than it has chambers.")
    step(tick, 0) // let go of the last swing, so the card is a fresh press
    const save = s.slice()
    for (const [card, press] of presses.entries()) {
      if (card) world.restore(save)
      path.push(card + 1)
      step(tick + 1, press)
      advance(tick + 2, level + 1, first ?? card)
      path.pop()
    }
  }

  branch(start, 0, null)

  const tape = new Tape(replay.seed, replay.profile, replay.version)
  for (let i = 0; i < start; i++) tape.append(...replay.at(i))
  for (let i = start; i < best.end; i++) tape.append(best.keys[i - start], 0, 0)

  const result = summary(world, best.state)
  const boons = result.boons.slice(-best.path.length)
  const picks = best.path.map((card, i) => ({ card, boon: boons[i] }))

  return {
    origin, options,
    best: { ...result, inputs: best.end, picks },
    // `full` is what the same paths would cost if each were replayed from its first tick.
    stats: { paths, simulated, full, saved: full - simulated },
    bytes: tape.encode(best.state),
  }
}

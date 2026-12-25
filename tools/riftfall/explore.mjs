// Offline playtest search. It replays a verified recording up to one numbered draft, then plays
// every card path from there to a win, a loss or the tick limit. Paths share all common ticks.
import { Tape, draftCards, policies, summary, worldHash } from "./world.mjs"

// World words and values, named as in state.blood.
const MODE = 0, AGE = 4, ROOM = 5, HP = 18, KILLS = 32
const PLAY = 1, DRAFT = 2, LOSS = 4, WIN = 5
const LAST_ROOM = 4, ONE = 512, CARDS = 3
const MAX_TICKS = 216000 // the longest tape, one hour
const PROGRESS = [ROOM, KILLS, HP] // ranks runs without a win, most important first

function whole(name, value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw Error(`Explore needs a whole ${name} from ${min} to ${max}.`)
  }
}

// The earliest win leads, then the healthiest. Without a win, the furthest run leads.
// Full ties keep the path found first, so the result never depends on anything but the inputs.
function beats(s, end, best) {
  if (!best.end) return true
  const won = s[MODE] === WIN
  if (won !== (best.state[MODE] === WIN)) return won
  if (won) return end !== best.end ? end < best.end : s[HP] > best.state[HP]
  for (const word of PROGRESS) {
    if (s[word] !== best.state[word]) return s[word] > best.state[word]
  }
  return false
}

// Replays up to the requested draft and returns its tick. Drafts are counted over the whole
// recording, as play() does, whatever runs and pauses come before. Age is zero only once per draft.
function seek(world, replay, fork, limit) {
  const { s } = world
  world.reset(replay.seed, replay.profile, replay.version)
  for (let tick = 0, seen = 0; ; tick++) {
    const found = s[MODE] === DRAFT && s[AGE] === 0 && ++seen === fork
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
  const start = seek(world, replay, fork, limit)
  const origin = { fork, tick: start, room: s[ROOM] + 1, hash: worldHash(s), policy: policies[policy] }

  // Only the keys after the fork are stored. The search leaves the cursor at 0,0.
  const keys = new Uint32Array(limit - start)
  const path = []
  const best = { end: 0, path: [], keys: new Uint32Array(keys.length), state: s.slice() }
  // One snapshot per draft left in this run. Later runs are never entered.
  const saves = Array.from({ length: LAST_ROOM - s[ROOM] }, () => new Uint32Array(s.length))

  const options = draftCards(s).map((boon, i) => (
    { card: i + 1, boon, wins: 0, losses: 0, timeouts: 0, fastest: null, health: null, kills: 0 }))
  let paths = 0, simulated = start, full = 0

  function step(tick, key) {
    keys[tick - start] = key
    world.tick(key, 0, 0)
    simulated++
  }

  function finish(end, option) {
    paths++
    full += end
    option.kills = Math.max(option.kills, s[KILLS])
    if (s[MODE] === WIN) {
      option.wins++
      if (option.wins === 1 || end < option.fastest || (end === option.fastest && s[HP] > option.health)) {
        option.fastest = end
        option.health = s[HP]
      }
    } else if (s[MODE] === LOSS) option.losses++
    else option.timeouts++

    if (beats(s, end, best)) {
      best.end = end
      best.path = path.slice()
      best.keys.set(keys.subarray(0, end - start))
      best.state.set(s)
    }
  }

  function advance(tick, level, option) {
    while (s[MODE] === PLAY && tick < limit) step(tick++, world.agent(policy))
    if (s[MODE] === DRAFT && limit - tick >= 2) branch(tick, level, option)
    else finish(tick, option)
  }

  function branch(tick, level, option) {
    if (level === saves.length) throw Error("The run opened more drafts than it has chambers.")
    const save = saves[level]
    step(tick, 0) // let go of the last swing, so the card is a fresh press
    save.set(s)
    for (let card = 0; card < CARDS; card++) {
      if (card) s.set(save)
      path.push(card + 1)
      step(tick + 1, ONE << card)
      advance(tick + 2, level + 1, option || options[card])
      path.pop()
    }
  }

  branch(start, 0, null)

  const tape = new Tape(replay.seed, replay.profile, replay.version)
  for (let i = 0; i < start; i++) tape.append(...replay.at(i))
  for (let i = start; i < best.end; i++) tape.append(best.keys[i - start], 0, 0)

  const result = summary(best.state)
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

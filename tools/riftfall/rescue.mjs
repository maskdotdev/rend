// Finds last-second saves in a verified defeat. It replays the tape once, opens Last Light's WATCH,
// and from each of the last eight ticks tries every dodge, then holds the sword key.
// Everything happens in the practice fork: the lost run, its bank and its profile are only read.
// The game supplies the keys and ranks the attempts.
import { choose, names, worldHash } from "./world.mjs"

const PRACTICE = 2, RETURNED = 3 // results of world.tick
const FIRST_LEAD = 8

// Labels for the game's rescue options. The first eight are also its headings, clockwise from east.
const MOVES = [
  { move: "E", press: "D+X" },
  { move: "SE", press: "S+D+X" },
  { move: "S", press: "S+X" },
  { move: "SW", press: "S+A+X" },
  { move: "W", press: "A+X" },
  { move: "NW", press: "W+A+X" },
  { move: "N", press: "W+X" },
  { move: "NE", press: "W+D+X" },
  { move: "stand", press: null }, // control: strike without a dodge
]
const STANCES = ["open", "swing", "queued", "dash"]

// Attempts carry the game's two scores beside the reported row. Full ties keep the first one tried.
const order = (a, b) => b.result - a.result || b.timing - a.timing

function count(rows) {
  const counts = { win: 0, draft: 0, play: 0, loss: 0 }
  for (const row of rows) counts[row.outcome]++
  return counts
}

function hint(world, row) {
  const { press } = MOVES.find(m => m.move === row.move)
  const act = press ? `tap ${press} together, then hold Z` : "hold Z"
  if (world.action(choose.rescueButton, row.lead) === 3) return `On the defeat screen press 3 (Last dodge), then ${act}.`
  const ms = Math.round(row.lead * 1000 / 60)
  return `On the defeat screen press 1 (Replay my fall), and ${row.lead} ticks (${ms} ms) before death ${act}.`
}

function practice(world, keys) {
  if (world.tick(keys) !== PRACTICE) throw Error("Practice closed during the search.")
}

// The first tick makes the move. The game answers later ones with the sword key alone.
function attempt(world, start, lead, option, limit) {
  let now = start, ticks = 0, dash = start.dash
  let after, dodge = null, turned = false, echo = start.echoTurned
  while (ticks < limit && names[now.mode] === "play") {
    practice(world, world.action(choose.rescueKeys, option, ticks))
    ticks++
    now = world.observe(world.visible)
    if (ticks === 1) after = STANCES[now.stance]
    // A cooldown or hit stop can delay the dodge, and an earlier request can take its place.
    // Record the dash that really began. Its counter only rises when one starts.
    if (!dodge && now.dash > dash) dodge = { tick: ticks, move: MOVES[now.heading]?.move ?? null }
    dash = now.dash
    if (!echo && now.echoTurned) turned = true
    echo = now.echoTurned
  }
  const outcome = names[now.mode], kills = now.kills - start.kills
  if (!["win", "draft", "play", "loss"].includes(outcome)) throw Error(`Practice reached an unexpected mode: ${outcome}.`)
  return {
    row: { lead, move: MOVES[option].move, outcome, health: now.health, kills,
      perfect: now.perfectDodges - start.perfectDodges, stance: after, dodge, echoTurned: turned,
      ticks, pastDeath: ticks - lead },
    result: world.action(choose.rescueResult, now.mode, now.health, kills),
    timing: world.action(choose.rescueTiming, now.mode, ticks, lead),
  }
}

function summarize(world, lead, start, tried) {
  const ranked = tried.slice().sort(order).map(a => a.row)
  const best = ranked[0].outcome === "loss" ? null : ranked[0]
  const moves = outcome => ranked.filter(r => r.outcome === outcome).map(r => r.move)
  return { lead, stance: STANCES[start.stance], dodgeCooldown: start.dodgeCooldown, counts: count(ranked),
    perfect: ranked.filter(r => r.perfect > 0).length,
    wins: moves("win"), drafts: moves("draft"), survives: moves("play"),
    best, hint: best && hint(world, best) }
}

// Each attempt includes the first press. Reaching the time limit alive counts as play.
export function rescue(world, replay, ticks = 300) {
  if (!Number.isInteger(ticks) || ticks < FIRST_LEAD || ticks > 3600) {
    throw Error("Rescue needs a whole number of ticks from 8 to 3600.")
  }
  // Rebuild the journal with the recording's original rules, ignoring practice hotkeys.
  const { s } = world
  const mode = state => names[world.observe(state).mode]
  world.reset(replay.seed, replay.profile, replay.version)
  for (let i = 0; i < replay.length; i++) world.tick(...replay.at(i), undefined, false)
  if (worldHash(s) !== replay.finalHash) throw Error("Replay diverged from the recorded state.")
  if (mode(s) !== "loss") throw Error("Rescue needs a recording that ends in defeat.")
  const recall = world.recallTicks, profile = world.profile()
  if (!recall) throw Error("This defeat has no combat left to rewind.")
  practice(world, world.action(choose.watch))

  const attempts = [], leads = []
  let watched = 0, branched = 0
  for (let lead = Math.min(FIRST_LEAD, recall); lead > 0; lead--) {
    for (; watched < recall - lead; watched++) practice(world, 0)
    if (mode(world.visible) !== "play") throw Error("The rewound fight ended before its recorded death.")
    const start = world.observe(world.visible), restore = world.bookmark()
    const tried = MOVES.map((_, option) => {
      restore()
      const result = attempt(world, start, lead, option, ticks)
      branched += result.row.ticks
      return result
    })
    restore() // back to watching, for the next lead
    attempts.push(...tried)
    leads.push(summarize(world, lead, start, tried))
  }

  // Left alone, the rewound fight must still end in the recorded death.
  for (; watched < recall; watched++) practice(world, 0)
  if (mode(world.visible) !== "loss") throw Error("The rewound fight did not repeat its recorded death.")
  if (world.tick(world.action(choose.leave)) !== RETURNED || world.practicing) throw Error("Practice did not return to the lost run.")
  if (worldHash(s) !== replay.finalHash || world.profile() !== profile) {
    throw Error("Practice changed the lost run.")
  }

  const rows = attempts.sort(order).map(a => a.row)
  const saved = rows[0].outcome !== "loss"
  return {
    seed: replay.seed, hash: replay.finalHash, limit: ticks,
    verdict: rows[0].outcome,
    best: saved ? rows[0] : null,
    hint: saved ? hint(world, rows[0]) : null,
    furthest: saved ? null : rows.reduce((a, b) => b.pastDeath > a.pastDeath ? b : a),
    counts: count(rows), leads, rows,
    stats: { attempts: rows.length, originalInputs: replay.length, watched, branched },
  }
}

// Finds last-second saves in a verified defeat. It replays the tape once, opens Last Light's WATCH,
// and from each of the last eight ticks tries every dodge, then holds the sword key.
// Everything happens in the practice fork: the lost run, its bank and its profile are only read.
//
import { names, worldHash } from "./world.mjs"

// World words and values, named as in state.blood.
const MODE = 0, HP = 18, SWORD = 22, DASH = 24, DASH_CD = 25, KILLS = 32
const QUEUE = 67, BURST_DIR = 70, BUFFERED = 72, PARRIES = 77, ECHO_TURNED = 290
const PLAY = 1, LOSS = 4
const LEFT = 1, RIGHT = 2, UP = 4, DOWN = 8, STRIKE = 16, EVADE = 32, BACK = 256, ONE = 512
const PRACTICE = 2, RETURNED = 3 // results of world.tick
const FIRST_LEAD = 8, MENU_LEAD = 6 // the Last dodge button hands over six ticks before death

// The first eight are in the game's own order, so BURST_DIR indexes them.
const MOVES = [
  { move: "E", keys: RIGHT, press: "D+X" },
  { move: "SE", keys: DOWN | RIGHT, press: "S+D+X" },
  { move: "S", keys: DOWN, press: "S+X" },
  { move: "SW", keys: DOWN | LEFT, press: "S+A+X" },
  { move: "W", keys: LEFT, press: "A+X" },
  { move: "NW", keys: UP | LEFT, press: "W+A+X" },
  { move: "N", keys: UP, press: "W+X" },
  { move: "NE", keys: UP | RIGHT, press: "W+D+X" },
  { move: "stand", keys: 0, press: null }, // control: strike without a dodge
]
const RANK = { win: 0, draft: 1, play: 2, loss: 3 }

// Outcome, health, kills, then time: a quick win or a late death. Both use the recorded death as
// their clock, so an early takeover gains nothing. Full ties go to the lead nearest the menu's.
function order(a, b) {
  const later = a.pastDeath - b.pastDeath
  const time = a.outcome === "play" ? 0 : a.outcome === "loss" ? -later : later
  return RANK[a.outcome] - RANK[b.outcome] || b.health - a.health || b.kills - a.kills || time ||
    Math.abs(a.lead - MENU_LEAD) - Math.abs(b.lead - MENU_LEAD)
}

function stance(s) {
  if (s[DASH]) return "dash"
  if (s[QUEUE] || s[BUFFERED]) return "queued"
  return s[SWORD] ? "swing" : "open"
}

function count(rows) {
  const counts = { win: 0, draft: 0, play: 0, loss: 0 }
  for (const row of rows) counts[row.outcome]++
  return counts
}

function hint(row) {
  const { press } = MOVES.find(m => m.move === row.move)
  const act = press ? `tap ${press} together, then hold Z` : "hold Z"
  if (row.lead === MENU_LEAD) return `On the defeat screen press 3 (Last dodge), then ${act}.`
  const ms = Math.round(row.lead * 1000 / 60)
  return `On the defeat screen press 1 (Replay my fall), and ${row.lead} ticks (${ms} ms) before death ${act}.`
}

function practice(world, keys) {
  if (world.tick(keys) !== PRACTICE) throw Error("Practice closed during the search.")
}

// One tick of the move, then the sword key alone until the fight ends or the ticks run out.
function attempt(world, start, lead, { move, keys }, limit) {
  let now = start, ticks = 0, dash = start[DASH]
  let after, dodge = null, turned = false, echo = start[ECHO_TURNED]
  while (ticks < limit && now[MODE] === PLAY) {
    practice(world, ticks === 0 && keys ? keys | EVADE : STRIKE)
    ticks++
    now = world.visible
    if (ticks === 1) after = stance(now)
    // A cooldown or hit stop can delay the dodge, and an earlier request can take its place.
    // Record the dash that really began. Its counter only rises when one starts.
    if (!dodge && now[DASH] > dash) dodge = { tick: ticks, move: MOVES[now[BURST_DIR]]?.move ?? null }
    dash = now[DASH]
    if (!echo && now[ECHO_TURNED]) turned = true
    echo = now[ECHO_TURNED]
  }
  const outcome = names[now[MODE]]
  if (!(outcome in RANK)) throw Error(`Practice reached an unexpected mode: ${outcome}.`)
  return { lead, move, outcome, health: now[HP], kills: now[KILLS] - start[KILLS],
    perfect: now[PARRIES] - start[PARRIES], stance: after, dodge, echoTurned: turned,
    ticks, pastDeath: ticks - lead }
}

function summarize(lead, start, rows) {
  const ranked = rows.slice().sort(order)
  const best = ranked[0].outcome === "loss" ? null : ranked[0]
  const moves = outcome => ranked.filter(r => r.outcome === outcome).map(r => r.move)
  return { lead, stance: stance(start), dodgeCooldown: start[DASH_CD], counts: count(rows),
    perfect: rows.filter(r => r.perfect > 0).length,
    wins: moves("win"), drafts: moves("draft"), survives: moves("play"),
    best, hint: best && hint(best) }
}

// Each attempt includes the first press. Reaching the time limit alive counts as play.
export function rescue(world, replay, ticks = 300) {
  if (!Number.isInteger(ticks) || ticks < FIRST_LEAD || ticks > 3600) {
    throw Error("Rescue needs a whole number of ticks from 8 to 3600.")
  }
  // Rebuild the journal with the recording's original rules, ignoring practice hotkeys.
  const { s } = world
  world.reset(replay.seed, replay.profile, replay.version)
  for (let i = 0; i < replay.length; i++) world.tick(...replay.at(i), false)
  if (worldHash(s) !== replay.finalHash) throw Error("Replay diverged from the recorded state.")
  if (s[MODE] !== LOSS) throw Error("Rescue needs a recording that ends in defeat.")
  const recall = world.recallTicks, profile = world.profile()
  if (!recall) throw Error("This defeat has no combat left to rewind.")
  practice(world, ONE)

  const rows = [], leads = []
  let watched = 0, branched = 0
  for (let lead = Math.min(FIRST_LEAD, recall); lead > 0; lead--) {
    for (; watched < recall - lead; watched++) practice(world, 0)
    if (world.visible[MODE] !== PLAY) throw Error("The rewound fight ended before its recorded death.")
    const start = world.visible.slice(), restore = world.bookmark()
    const tried = MOVES.map(move => {
      restore()
      const row = attempt(world, start, lead, move, ticks)
      branched += row.ticks
      return row
    })
    restore() // back to watching, for the next lead
    rows.push(...tried)
    leads.push(summarize(lead, start, tried))
  }

  // Left alone, the rewound fight must still end in the recorded death.
  for (; watched < recall; watched++) practice(world, 0)
  if (world.visible[MODE] !== LOSS) throw Error("The rewound fight did not repeat its recorded death.")
  if (world.tick(BACK) !== RETURNED || world.practicing) throw Error("Practice did not return to the lost run.")
  if (worldHash(s) !== replay.finalHash || world.profile() !== profile) {
    throw Error("Practice changed the lost run.")
  }

  rows.sort(order)
  const saved = rows[0].outcome !== "loss"
  return {
    seed: replay.seed, hash: replay.finalHash, limit: ticks,
    verdict: rows[0].outcome,
    best: saved ? rows[0] : null,
    hint: saved ? hint(rows[0]) : null,
    furthest: saved ? null : rows.reduce((a, b) => b.pastDeath > a.pastDeath ? b : a),
    counts: count(rows), leads, rows,
    stats: { attempts: rows.length, originalInputs: replay.length, watched, branched },
  }
}

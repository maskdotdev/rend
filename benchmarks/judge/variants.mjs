// SPOILERS. Whoever rates the games must not read this file.
//
// Five existing games and the edits that make their variants. A patch is [file, old text, new text]. The old
// text must occur exactly once, so a change to a game breaks the build instead of quietly testing nothing.
//
// `inputs` are the keys a bot may use, by name. `progress` is the one number a bot may read, scaled so that a
// whole run is worth about 1000. `opening` are key masks that lead from a reset to the first moment of play.
// `about` is what the page says for every variant of a game, so it gives nothing away. `settings` replace some
// of a project's.
//
// What a player cannot know yet: `reroll(s, below)` draws the unseen future again and leaves the picture as it
// is. Where the seed fixes the whole course that is impossible, so a plan stops where the picture ends, `ahead`
// further than `position` was when the player looked. A variant with another view has its own `ahead`.
const LEFT = 1, RIGHT = 2
const distance = s => s[5]
const course = s => 1000 * s.distance / s.length + 100 * s.hearts

// Quiver hashes its seed for each ring. This finds another seed that shows the ring on screen in the same place.
const RINGS = 0x9e3779b9
const undo = odd => { let x = odd; for (let i = 0; i < 5; i++) x = Math.imul(x, 2 - Math.imul(odd, x)); return x }
function quiverRoll(seed, n) {
  let h = Math.imul(seed + Math.imul(n, RINGS), 0x85ebca6b)
  h = Math.imul(h ^ h >>> 15, 0xc2b2ae35)
  return (h ^ h >>> 16) >>> 0
}
function quiverSeed(roll, n) {
  let h = Math.imul(roll ^ roll >>> 16, undo(0xc2b2ae35))
  return Math.imul(h ^ h >>> 15 ^ h >>> 30, undo(0x85ebca6b)) - Math.imul(n, RINGS) >>> 0
}
function otherRings(s, below) {
  const n = s[9] > 0 ? s[7] - 1 : s[7], roll = quiverRoll(s[0], n) // while a hit is celebrated, the old ring shows
  const pick = (from, fits) => { let at = below(from); while (!fits(at)) at = (at + 1) % from; return at }
  let next = (below(256) << 24 | (roll >>> 16 & 255) << 16) >>> 0
  next += pick(256, b => ((next >>> 8) + b) % 17 === (roll >>> 8) % 17) << 8
  next += pick(256, b => (next + b) % 33 === roll % 33)
  s[0] = quiverSeed(next, n)
}

export const games = {
  quiver: {
    host: "pixels", inputs: { hold: 8 }, progress: m => 1000 * m.hits / 3,
    reroll: otherRings,
    about: "Hit three rings with five arrows. Hold Space, a finger or the mouse to draw, let go to shoot.",
    settings: { controls: { primary: 8 } }, // the game asks for touch, but its export binds none
  },
  embers: {
    host: "pixels", inputs: { left: LEFT, right: RIGHT }, progress: m => 1000 * m.ticks / 1800 - 200 * m.hits,
    position: s => s[1], ahead: 47, // ticks an ember falls before it can hurt
    about: "Dodge for thirty seconds with ← and →, or hold either side of the screen. After a round, press again to start another.",
  },
  riftfall: {
    host: "pixels", opening: [0, 128, 0],
    inputs: { left: LEFT, right: RIGHT, up: 4, down: 8, strike: 16, dodge: 32, nova: 64 },
    progress: m => Math.min(800, 4 * m.kills) + 2 * m.health,
    // The whole arena is on screen, and every warning is stored. Later arrivals and marks come from these two.
    reroll: (s, below) => { s[1] = below(2 ** 32); s[2] = below(2 ** 32) },
    about: "Choose Begin. Move with WASD or arrows, strike with Z, dodge with X, and use C for a nova when Focus is full.",
  },
  foxfire: {
    host: "stage", inputs: { jump: 4, dash: 8 }, progress: course,
    position: distance, ahead: 470, // a crow, which flies to meet the fox, enters the screen this far off
    about: "Reach the end. Space hops, hold it to leap, press again in midair. → dashes through thorns.",
  },
  driftline: {
    host: "stage", inputs: { left: LEFT, right: RIGHT, boost: 4, drift: 8 }, progress: course,
    position: distance, ahead: 1900, // a car signals a change of lanes, and the next bend shows, this far off
    about: "Beat the clock. Steer with ← →, hold Space to drift through bends, ↑ boosts once the meter has some charge.",
  },
}

const quiver = "examples/quiver/src/quiver.blood", bow = "examples/quiver/src/view.blood"
const embers = "examples/embers/src/embers.blood"
const blade = "examples/riftfall/src/blade.blood", foes = "examples/riftfall/src/foes.blood"
const trail = "examples/foxfire/src/trail.blood", woods = "examples/foxfire/src/scene.blood", road = "examples/driftline/src/road.blood"

export const variants = [
  { id: "quiver-asis", game: "quiver", intent: "Unchanged.", patch: [] },
  { id: "quiver-barn", game: "quiver", intent: "Worse. Rings so large that any strong shot hits.", patch: [
    [quiver, "const RING: i32 = 13", "const RING: i32 = 30"],
    [bow, "rend.disc(mut p, WIDTH, tx, ty, 4, 10,", "rend.disc(mut p, WIDTH, tx, ty, 4, 23,"],
    [bow, "rend.disc(mut p, WIDTH, tx, ty, 2, 7,", "rend.disc(mut p, WIDTH, tx, ty, 2, 15,"],
  ] },
  { id: "quiver-slow", game: "quiver", intent: "Worse. The bow takes three times as long to draw.", patch: [
    [quiver, "        s[DRAW] += 1\n", "        if s[CLOCK] % 3 == 0 { s[DRAW] += 1 }\n"],
  ] },
  { id: "quiver-mute", game: "quiver", intent: "Worse. No aiming dots, arrow trail or burst on a hit.", patch: [
    [bow, "for i in 2..10i32 {", "for i in 2..2i32 {"],
    [bow, "for i in 0..40i32 {", "for i in 0..0i32 {"],
    [bow, "if s[CHEER] == 0 { return }", "if s[CHEER] <= CHEER_TICKS { return }"],
  ] },
  { id: "quiver-gold", game: "quiver", intent: "Perhaps better. A hit in the gold center returns the arrow.", patch: [
    [quiver, "{ s[CENTERS] += 1 }", "{\n                s[CENTERS] += 1\n                s[SHOTS] -= 1\n            }"],
  ] },

  { id: "embers-asis", game: "embers", intent: "Unchanged.", patch: [] },
  { id: "embers-lull", game: "embers", intent: "Worse. A third as many embers, so mostly waiting.", patch: [
    [embers, "const GAP: u32 = 7 ", "const GAP: u32 = 22 "],
  ] },
  { id: "embers-mute", game: "embers", intent: "Worse. Nothing shows a hit or the hearts left.", patch: [
    [embers, "if s[HURT] > 0 { 0xff5060 } else { 0x9fd8ff }", "0x9fd8ff"],
    [embers, "for i in 0..s[HP] {", "for i in 0..0u32 {"],
  ] },
  { id: "embers-graze", game: "embers", intent: "Perhaps better. Near misses win back a heart.", patch: [
    [embers, "{ s[GRAZE] += 1 }", "{\n        s[GRAZE] += 1\n        if s[GRAZE] % 24 == 0 && s[HP] < 3 { s[HP] += 1 }\n    }"],
  ] },
  { id: "embers-storm", game: "embers", ahead: 35, intent: "Perhaps better. Faster feet under a faster, thicker rain.", patch: [
    [embers, "const WALK: i32 = 2", "const WALK: i32 = 4"],
    [embers, "const FALL: i32 = 3", "const FALL: i32 = 4"],
    [embers, "const GAP: u32 = 7 ", "const GAP: u32 = 5 "],
  ] },

  { id: "riftfall-asis", game: "riftfall", intent: "Unchanged.", patch: [] },
  { id: "riftfall-sponge", game: "riftfall", intent: "Worse. Monsters take three times the damage.", patch: [
    [foes, "[42, 32, 135, 2200, 1]", "[126, 96, 405, 4400, 1]"],
  ] },
  { id: "riftfall-nova", game: "riftfall", intent: "Worse. The nova is free, so nothing else is worth using.", patch: [
    [blade, "    s[FOCUS] -= FOCUS_FULL\n", ""],
  ] },
  { id: "riftfall-mute", game: "riftfall", intent: "Worse. Blows given and taken have no flash, sound, shake or pause.", patch: [
    [blade, "    s[u + RED] = 8\n", ""],
    [blade, "    s[CUES] |= HIT\n    blade_shake(mut s, 2)\n", ""],
    [blade, "        s[HOLD] = 2\n", ""],
    [blade, "        s[HOLD] = 1\n", "        s[HOLD] = 0\n"],
    [blade, "    s[HURT] = HURT_LASTS\n", ""],
    [blade, "    s[CUES] |= DAMAGE\n    blade_shake(mut s, 6)\n", ""],
  ] },
  { id: "riftfall-quick", game: "riftfall", intent: "Perhaps better. A quicker hero: running, swinging and dodging.", patch: [
    [blade, "const RUN_PACE: i32 = 4", "const RUN_PACE: i32 = 5"],
    [blade, "if s[TRAVEL] % 6 == 0 { 2 } else { 3 }", "if s[TRAVEL] % 2 == 0 { 3 } else { 4 }"],
    [blade, "BLADE_REST: [u32; 3] = [18, 13, 28]", "BLADE_REST: [u32; 3] = [13, 10, 20]"],
    [blade, "if s[KIT] == 1 { 60 } else { 72 }", "if s[KIT] == 1 { 50 } else { 50 }"],
  ] },

  { id: "foxfire-asis", game: "foxfire", intent: "Unchanged.", patch: [] },
  { id: "foxfire-stone", game: "foxfire", intent: "Worse. Removes gliding, so a leap falls like a stone.", patch: [
    [trail, "if holding && g.velocity < 0 - FALL && g.glide > 0 {", "if holding && g.velocity < 0 - 1000 && g.glide > 0 {"],
    [woods, "KEEP HOLDING TO GLIDE", "MIND THE THORNS"],
  ] },
  { id: "foxfire-blaze", game: "foxfire", intent: "Worse. Dashing costs nothing and beats everything.", patch: [
    [trail, "if a.game.tails < 2 {", "if a.game.tails < 1 {"],
    [trail, "                a.game.tails -= 1\n", ""],
  ] },
  { id: "foxfire-fans", game: "foxfire", intent: "Perhaps better. Tails grow twice as fast, so there is more to spend.", patch: [
    [trail, "{ 6 + tails * 2 }", "{ 3 + tails }"],
    [trail, "const LINKS: u32 = 3 ", "const LINKS: u32 = 2 "],
  ] },

  { id: "driftline-asis", game: "driftline", intent: "Unchanged.", patch: [] },
  { id: "driftline-empty", game: "driftline", intent: "Worse. Removes all other traffic.", patch: [
    [road, "    if beat >= BEATS { return .None }\n", "    if beat <= BEATS { return .None }\n"],
  ] },
  { id: "driftline-barge", game: "driftline", intent: "Worse. The car answers the wheel late and weakly.", patch: [
    [road, "(8 + setting.to_i32() * 2) * 16", "(8 + setting.to_i32() * 2) * 11"],
    [road, "if side != 0 { 22 } else { 30 }", "if side != 0 { 9 } else { 9 }"],
  ] },
  { id: "driftline-turbo", game: "driftline", intent: "Perhaps better. The boost meter fills three times as fast.", patch: [
    [road, "std.num.min(g.boost + amount, FULL)", "std.num.min(g.boost + amount * 3, FULL)"],
  ] },
]

// Play from the title with the same buttons as the browser. No test profile
// grants a seal, and no write to the world or the input history skips a gate.
import { Tape, openTape, play, summary, worldHash } from "../../tools/riftfall/world.mjs"

const MODE = 0, ROOM = 5, BANK = 6, MUTE = 9, SELECTED = 10, ECLIPSE = 78, SEALS = 291, DUNGEON = 292
const PLAY = 1, DRAFT = 2, LOSS = 4, WIN = 5, MAP = 8
const NOVA = 64, ENTER = 128, BACK = 256, CLICK = 4096, QUIET = 8192
const lengths = [5, 5, 6, 6, 6, 6, 7, 7, 8, 8]

export function journey(check, world, reader) {
  const { s } = world
  let tape = new Tape(41, 0)
  function tick(keys, x = 0, y = 0) {
    world.tick(keys, x, y)
    if (!tape.append(keys, x, y)) throw Error("Journey recording full")
  }
  function tap(keys, x, y) {
    tick(keys, x, y)
    tick(0)
  }
  function fight(d, agent) {
    check.same([s[MODE], s[ROOM], s[DUNGEON]], [PLAY, 0, d], "entered dungeon " + d)
    const rooms = new Set()
    for (let i = 0; i < 14400 && (s[MODE] === PLAY || s[MODE] === DRAFT); ++i) {
      if (s[MODE] === PLAY) rooms.add(s[ROOM])
      tick(world.agent(agent))
    }
    check.ok(s[MODE] === WIN || s[MODE] === LOSS, "reached a result in " + d)
    return rooms.size
  }
  world.reset(41)
  tap(QUIET)
  tap(NOVA)
  tap(CLICK, 150, 284)
  tap(ENTER)
  check.same([s[MODE], s[SELECTED]], [MAP, 5], "cannot skip the first dungeon in a pair")
  let expected = 0, bank = 0, visited = 0
  for (let lane = 0; lane < 5; ++lane) {
    tap(CLICK, 198, 104 + 36 * lane)
    for (const d of [lane + 1, lane + 6]) {
      // The first result's primary action goes straight to the paired dungeon.
      tap(ENTER)
      const count = fight(d, 1)
      visited += count
      expected += 3 ** lane
      check.same([s[MODE], count, s[SEALS], s[MUTE]], [WIN, lengths[d - 1], expected, 1], "cleared " + d)
      check.ok(s[BANK] > bank, "paid out once for " + d)
      bank = s[BANK]
    }
    tap(BACK)
    check.same(s[MODE], MAP, "return to the map")
  }
  const full = world.profile()
  check.same([visited, full >>> 24], [64, 242], "the entire map in one save word")
  check.same(play(reader, { replay: openTape(tape.encode(s)) }).hash, worldHash(s), "connected journey replays")
  for (let d = 1; d <= 10; ++d) {
    world.reset(41, full)
    tape = new Tape(41, full)
    check.same(world.profile(), full, "unsigned save survives reload")
    tap(NOVA)
    tap(CLICK, 130, 104 + 36 * (d - 1))
    tap(CLICK, 881, 450)
    check.same(s[ECLIPSE], 1, "shadow enabled")
    fight(d, 5)
    check.same(s[SEALS], 242, "a repeat clear cannot add a seal")
    const run = summary(world)
    check.ok(run.challenge.endsWith("-eclipse"), "named rematch")
    const again = play(reader, { replay: openTape(tape.encode(s)) })
    check.same([again.hash, again.challenge], [run.hash, run.challenge], "Eclipse rematch replays")
  }
}

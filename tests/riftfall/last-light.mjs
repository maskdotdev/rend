// These are genuine, unedited input recordings. Play each through both the
// headless API and the optional journal that ships in the desktop and web hosts.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { machine, openTape, play, Tape, worldHash } from "../../tools/riftfall/world.mjs"

export const fixture = name => readFileSync(new URL("./cases/" + name + ".rfr", import.meta.url))
const WATCH = 512, REWIND = 1024, LAST_DODGE = 2048, BACK = 256, MUTE = 8192, BLUR = 65536
const STRIKE = 16, EVADE = 32, RIGHT = 2, UP = 4

export async function checkLastLight() {
  const world = await machine(false, true)
  const reference = await machine()
  const { s } = world
  const input = key => assert.equal(world.tick(key), 2, "practice tick escaped into the recording")
  function load(name, allow = true) {
    const tape = openTape(fixture(name))
    play(reference, { replay: tape })
    world.reset(tape.seed, tape.profile, tape.version)
    for (let i = 0; i < tape.length; ++i) assert.equal(world.tick(...tape.at(i), undefined, allow), 1)
    assert.deepEqual(s, reference.s)
    assert.equal(worldHash(s), tape.finalHash)
    return tape
  }

  // The exact next input after a blur is replaced by a strike. The canceled
  // dodge must already be gone, even if the player takes over while watching.
  for (const lead of [180, 6]) {
    for (const option of [lead === 6 ? LAST_DODGE : REWIND, WATCH]) {
      const tape = load("pause-" + lead)
      input(option)
      if (option === WATCH) for (let i = 0; i < 180 - lead; ++i) input(0)
      const p = world.visible
      assert.deepEqual([p[67], p[72], p[79], p[25], p[16]], [0, 0, 0, 1, 592])
      input(STRIKE)
      assert.deepEqual([p[24], p[16]], [0, 592])
      assert.equal(worldHash(s), tape.finalHash)
    }
  }

  const loss = load("46-loss", false)
  const original = s.slice()
  const profile = world.profile()
  const recording = new Tape(loss.seed, loss.profile)
  for (let i = 0; i < loss.length; ++i) recording.append(...loss.at(i))
  const encoded = recording.encode(s)
  const checkOriginal = () => {
    assert.deepEqual(s, original)
    assert.equal(world.profile(), profile)
    assert.deepEqual(recording.encode(s), encoded)
  }
  assert.deepEqual([loss.length, s[0], s[6], s[8], s[18], s[1026]], [4993, 4, 219, 0, 0, 13])
  input(WATCH)
  for (let i = 0; i < 180; ++i) input(0)
  assert.deepEqual(world.visible, original)
  checkOriginal()
  input(REWIND)
  const start = world.visible.slice()
  const rewind = world.bookmark()
  for (let i = 0; i < 19; ++i) input(0)
  assert.equal(world.visible[3], start[3])
  input(RIGHT)
  assert.equal(world.visible[3], start[3] + 1)
  input(MUTE)
  assert.notEqual(world.visible[9], s[9])
  assert.equal(world.tick(BLUR), 3)
  assert.equal(world.visible, s)
  assert.throws(rewind, /original run has changed/)
  assert.throws(() => world.bookmark(), /Open a headless rematch/)
  checkOriginal()

  // A real late dodge and a held strike can reverse the outcome in this fight.
  for (const option of [WATCH, LAST_DODGE]) {
    input(option)
    if (option === WATCH) for (let i = 0; i < 174; ++i) input(0)
    else input(0)
    const p = world.visible
    assert.deepEqual([p[3], p[18], p[1026]], [s[3] - 6, 5, 40])
    input(RIGHT | UP | EVADE)
    for (let i = 0; i < 300 && p[0] === 1; ++i) input(STRIKE)
    assert.deepEqual([p[0], p[6], p[8], p[18], p[33]], [5, 219, 0, 13, 219])
    checkOriginal()
    assert.equal(world.tick(BACK), 3)
    assert.equal(world.tick(BACK), 3, "held Back left the original result")
    checkOriginal()
  }
  assert.equal(world.tick(0), 1)
  assert.equal(world.tick(16384), 1, "normal retry was lost")
  assert.deepEqual([s[0], s[6], s[8], s[33]], [1, 219, 0, 0])

  const win = load("46-win")
  for (let i = 0; i < 4987; ++i) assert.deepEqual(win.at(i), loss.at(i))
  assert.deepEqual([s[0], s[8], s[18]], [5, 1, 13])
  // The same input streams live on both sides of the rule change. A legacy
  // recording must retain its historical result, including the old missed dodge.
  assert.equal(load("left-before").version, 1)
  assert.equal(s[70], 0)
  assert.equal(load("left-after").version, 2)
  assert.equal(s[70], 4)
  assert.equal(load("echo-before").version, 1)
  assert.deepEqual([s[18], s[34]], [97, 13])
  assert.equal(load("echo-after").version, 2)
  assert.deepEqual([s[18], s[34]], [97, 11])
  // Use both full histories. In seed 3 the knight is midway through a
  // northwest swing and still has five ticks of dodge cooldown. Releasing
  // left early has to carry the choice all the way to the white ring.
  let reversals = 0
  for (const [name, hp, kills] of [["all-three", 2, 2], ["echo-fall", 6, 4]]) {
    const tape = load(name)
    const saved = s.slice(), profile = world.profile()
    const resume = (option, delay, hold) => {
      input(option)
      if (option === WATCH) for (let i = 0; i < 174; ++i) input(0)
      const p = world.visible, before = p.slice()
      assert.deepEqual([p[18], p[156]], [hp, 6])
      if (hold) assert.deepEqual([p[21], p[22], p[25]], [5, 9, 5])
      for (let i = 0; i < 6; ++i) input((i === delay ? EVADE : 0) | Number(i < hold))
      assert.deepEqual([p[18], p[32] - before[32], p[46] - before[46], p[77] - before[77], p[290]],
        [hp, kills, kills, 1, 1])
      if (hold) assert.equal(p[70], 4, "the buffered dodge lost its westward heading")
      assert.equal(p[33], before[33])
      for (let i = 0; i < 75; ++i) input(0)
      assert.equal(p[0], 1)
      assert.equal(world.tick(BACK), 3)
      assert.deepEqual(s, saved)
      assert.equal(worldHash(s), tape.finalHash)
      assert.equal(world.profile(), profile)
      reversals++
    }
    for (const option of [WATCH, LAST_DODGE]) {
      if (name === "echo-fall") resume(option, 0, 0)
      else for (let delay = 0; delay <= 4; delay++) {
        for (let hold = delay + 1; hold <= 6; hold++) resume(option, delay, hold)
      }
    }
  }
  assert.equal(reversals, 42)
  console.log("Last Light passed both blur boundaries, both boss endings, practice isolation and 42 Echo reversals.")
}

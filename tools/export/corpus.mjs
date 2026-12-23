// One fixed play per game, for the game.wasm found inside a finished export. rend_frame and rend_step run
// in separate instances and must agree on every header word. The expected numbers follow from the rules,
// not from a recording, so a deliberate change to the rules has to change them here.
import { createGameSync, frameHash } from "../../platform/web/game.mjs"

const OPERATIONS = ["render", "down", "up", "cancel", "new game", "help", "suspend", "resume"]
const [RENDER, DOWN, UP, CANCEL, NEW_GAME, HELP, SUSPEND, RESUME] = OPERATIONS.keys()
const [EXPECTED_TICK, STATE, DRAWS, HEADER] = [6, 8, 32, 40] // word offsets
const SHARED = { tick: 1, score: 2, held: 4, pointer: 5, suspended: 10 }
const GAMES = {
  sunskip: { script: sunskip, sprites: true, words: { ...SHARED,
    best: 3, phase: 6, age: 7, jump: 11, sand: 12, crab: 13, gap: 14, pressed: 33, width: 36, height: 37 } },
  wispwake: { script: wispwake, sprites: false, words: { ...SHARED,
    streak: 3, help: 6, rounds: 7, progress: 8, next: 9, last: 11, correct: 12, age: 13, best: 14,
    control: 33, command: 34, pause: 35 } },
}

/**
 * Plays the script once with drawing, then `runs - 1` times through rend_step alone, checking every header.
 * `runs` changes no other field of the result. For headless speed, subtract the time of a single run.
 * Throws at the first difference and names the action.
 */
export function playCorpus(name, bytes, { runs = 1 } = {}) {
  if (!Object.hasOwn(GAMES, name)) throw Error(`No corpus for '${name}'. Expected ${Object.keys(GAMES).join(" or ")}`)
  if (!Number.isSafeInteger(runs) || runs < 1) throw Error(`runs must be a positive integer, got ${runs}`)
  const play = new Play(name, bytes)
  GAMES[name].script(play)
  play.refuse("a stale tick", 5, EXPECTED_TICK, play.state[1] + 1)
  play.refuse("another schema", 3, STATE, 2)
  play.refuse("a damaged checkpoint", 4, STATE + 31, 1)
  for (let run = 2; run <= runs; run++) play.replay(run)
  const { log, state, words, relaunches, refusals, hash, marks } = play
  return {
    game: name, runs, actions: log.length, ticks: log.reduce((sum, { request }) => sum + request[0], 0),
    relaunches, refusals, score: state[words.score], best: state[words.best], hash, checkpoint: digest(state), marks,
  }
}

/** FNV-1a over whole words, like frameHash. */
const digest = (words) => words.reduce((hash, word) => Math.imul(hash ^ word, 16777619) >>> 0, 2166136261)

class Play {
  input = Uint32Array.of(2, ...Array(39).fill(0))
  state = new Uint32Array(32)
  paused = 0
  log = [] // each action's request words and the header it returned
  hash = 2166136261 // of every frame's hash, in order
  marks = {}
  relaunches = 0
  refusals = 0

  constructor(name, bytes) {
    Object.assign(this, { name, bytes, words: GAMES[name].words, at: "launch" })
    this.launch()
  }

  launch() {
    const open = () => this.try(() => createGameSync(this.bytes, { sprites: GAMES[this.name].sprites }))
    Object.assign(this, { drawn: open(), headless: open() })
  }

  fail(problem, cause) { throw Error(`${this.name} corpus, ${this.at}: ${problem}`, { cause }) }
  try(call) { try { return call() } catch (error) { this.fail(error.message, error) } }

  act(operation, { ticks = 0, x = 0, y = 0, pointer = 0 } = {}) {
    this.at = `action ${this.log.length + 1} (${OPERATIONS[operation]} at tick ${this.state[1]})`
    const request = [ticks, operation, x, y, pointer, this.state[1], this.paused]
    this.input.set(request, 1)
    this.input.set(this.state, STATE)
    this.frame = this.try(() => this.drawn.frame(this.input))
    const header = this.frame.slice(0, HEADER)
    header[DRAWS] = 0
    this.step(header)
    this.state.set(header.subarray(0, 32))
    this.hash = Math.imul(this.hash ^ frameHash(this.frame), 16777619) >>> 0
    this.log.push({ request, header })
    return this
  }

  step(header) {
    const stepped = this.try(() => this.headless.step(this.input))
    for (let i = 0; i < HEADER; i++) {
      if (stepped[i] !== header[i]) this.fail(`rend_step returned ${stepped[i]} in word ${i}, expected ${header[i]}`)
    }
    return stepped
  }

  /** Repeats every action from a new game, passing on only what rend_step returns. */
  replay(run) {
    this.input.fill(0, STATE)
    for (const [i, { request, header }] of this.log.entries()) {
      this.at = `run ${run}, action ${i + 1}`
      this.input.set(request, 1)
      this.input.set(this.step(header).subarray(0, 32), STATE)
    }
  }

  /** Both entries must refuse the current checkpoint once input `word` is `value`. */
  refuse(what, status, word, value) {
    this.at = `refusing ${what}`
    this.input.set([0, RENDER, 0, 0, 0, this.state[1], 0, ...this.state], 1)
    this.input[word] = value
    for (const [game, entry] of [[this.drawn, "frame"], [this.headless, "step"]]) {
      let refusal
      try { game[entry](this.input) } catch (error) { refusal = error }
      if (refusal?.status !== status) this.fail(`rend_${entry} gave ${refusal?.message ?? "a result"}, expected status ${status}`)
    }
    this.refusals++
  }

  /** Continues from the checkpoint in new instances, as after an app restart. */
  relaunch() {
    const before = this.picture()
    this.launch()
    if (this.picture() !== before) this.fail("a relaunch drew a different frame")
    this.relaunches++
    return this
  }

  picture() { return frameHash(this.act(RENDER).frame) }
  tap(x = 480, y = 270) { return this.act(DOWN, { x, y, pointer: 7 }).act(UP, { x, y, pointer: 7 }) }
  wait(ticks) {
    for (; ticks > 0; ticks -= 8) this.act(RENDER, { ticks: Math.min(ticks, 8) })
    return this
  }

  expect(fields) {
    for (const [field, expected] of Object.entries(fields)) {
      const actual = this.frame[this.words[field]]
      if (actual !== expected) this.fail(`${field} is ${actual}, expected ${expected}`)
    }
  }

  /** Requires `count` sprites whose atlas rectangle starts at `x`, `y`. */
  shows(what, x, y, count) {
    let found = 0
    for (let at = HEADER; at < HEADER + this.frame[DRAWS] * 12; at += 12) {
      if (this.frame[at] === 1 && this.frame[at + 5] === x && this.frame[at + 6] === y) found++
    }
    if (found !== count) this.fail(`the frame shows ${what} ${found} times, expected ${count}`)
  }

  /** Reports a moment worth comparing between exports. */
  mark(name) {
    const [hash, tick, score] = [this.picture(), this.state[1], this.state[2]]
    this.marks[name] = { tick, score, hash, checkpoint: digest(this.state) }
  }
}

// Distances are in 1/16 pixel. The first crab starts at 6400 and walks 36 a tick, one more after each
// point. A runner on the sand meets it at tick 136 of the run, and has passed it at 150.
function sunskip(play) {
  const [TITLE, PLAYING, OVER] = [0, 1, 2]
  play.act(RENDER).expect({ tick: 0, score: 0, best: 0, phase: TITLE, crab: 6400, gap: 3840, width: 960, height: 540 })
  play.shows("the title", 0, 208, 1)
  play.wait(8).tap().expect({ tick: 8, phase: PLAYING, age: 0, jump: 0, crab: 6400 })
  play.wait(125).act(DOWN, { pointer: 7 }).expect({ pressed: 1, held: 1, pointer: 7, jump: 1, crab: 1900 })
  play.wait(15).act(SUSPEND).expect({ suspended: 1, held: 0, pointer: 0, jump: 16, crab: 1360 })
  play.relaunch().act(DOWN, { pointer: 7 }).expect({ pressed: 0, held: 0 })
  play.act(RESUME).expect({ tick: 148, suspended: 0, phase: PLAYING, jump: 16, crab: 1360 })
  play.wait(9).expect({ phase: PLAYING, score: 0, crab: 1036 })
  play.wait(1).expect({ tick: 158, phase: PLAYING, age: 150, score: 1, best: 1, jump: 26, crab: 1000 })
  play.shows("the jump", 384, 0, 1)
  play.shows("the digit 1", 329, 152, 2) // score and best
  play.mark("cleared")

  play.wait(89).expect({ phase: PLAYING, jump: 0, crab: 1547 })
  play.wait(1).expect({ phase: OVER, age: 0, score: 1, best: 1, crab: 1510 }) // into the second crab
  play.shows("the fall", 416, 0, 1)
  play.wait(19).tap().expect({ phase: OVER, age: 19, score: 1 }) // too soon to be meant as a retry
  play.wait(1).tap().expect({ tick: 268, phase: PLAYING, age: 0, score: 0, best: 1, jump: 0, sand: 0, crab: 6400, gap: 3840 })
  play.mark("retried")
  play.act(NEW_GAME).expect({ tick: 0, phase: TITLE, score: 0, best: 1, crab: 6400 })

  // The press starts the run at once. A second one would jump.
  play.act(DOWN, { pointer: 7 }).expect({ pressed: 1, held: 1, pointer: 7, phase: PLAYING, jump: 0 })
  play.act(CANCEL, { pointer: 7 }).expect({ pressed: 0, held: 0, pointer: 0, phase: PLAYING, jump: 0 })
  play.act(UP, { pointer: 7 }).expect({ tick: 0, pressed: 0, held: 0, pointer: 0, phase: PLAYING, jump: 0 })
  play.wait(125).tap().wait(105).tap() // a jump for each crab
  play.wait(23).expect({ phase: PLAYING, score: 1, best: 1, crab: 1029 })
  play.wait(1).expect({ tick: 254, phase: PLAYING, score: 2, best: 2, jump: 25, crab: 992 })
  play.mark("improved")
}

// The first tune is A D D A D. 1 is the teal spirit on the left, 2 the coral one on the right.
function wispwake(play) {
  const places = { 1: { x: 345, y: 290, pointer: 7 }, 2: { x: 615, y: 290, pointer: 7 } }
  const tap = (side) => play.act(DOWN, places[side]).act(UP, places[side])
  const hit = (side, hits) => {
    play.expect({ next: side })
    tap(side).expect({ control: side, command: side, last: side, correct: 1, age: 0, score: hits * 100 })
    play.expect({ streak: hits, best: hits, progress: hits % 5, rounds: Math.floor(hits / 5) })
    play.wait(12)
  }
  play.act(RENDER).expect({ tick: 0, score: 0, best: 0, next: 1, last: 0, age: 120 })
  play.wait(8)
  tap(2).expect({ tick: 8, control: 2, last: 2, correct: 0, score: 0, streak: 0, progress: 0 })
  play.act(NEW_GAME).expect({ tick: 0, score: 0, next: 1, last: 0, age: 120 })

  hit(1, 1)
  play.act(HELP).wait(8).expect({ tick: 12, age: 12, help: 1 }) // time stands still
  tap(2).expect({ help: 0, control: 4, command: 0, score: 100, progress: 1 }) // only closes help

  hit(2, 2)
  const running = play.picture()
  for (const paused of [1, 0]) {
    play.tap(906, 48).expect({ control: 3, command: 0, pause: 1, score: 200 })
    play.paused = paused // the host's part
    if ((play.picture() === running) === Boolean(paused)) play.fail(`paused ${paused} drew the wrong frame`)
  }

  hit(2, 3)
  // Letting go would score. After a cancel it must not.
  play.act(DOWN, places[1]).expect({ held: 1, pointer: 7 })
  play.act(CANCEL, places[1]).expect({ held: 0, pointer: 0, control: 0, command: 0, score: 300 })
  play.act(UP, places[1]).expect({ tick: 36, held: 0, pointer: 0, control: 0, command: 0, score: 300, progress: 3 })

  play.act(DOWN, places[1]).expect({ held: 1, pointer: 7 })
  play.act(SUSPEND).expect({ suspended: 1, held: 0, pointer: 0 })
  play.relaunch().act(RESUME).act(UP, places[1]) // the press ended with the suspend
  play.expect({ tick: 36, suspended: 0, control: 0, score: 300, progress: 3 })

  hit(1, 4)
  hit(2, 5)
  play.expect({ tick: 60, score: 500, rounds: 1, progress: 0, next: 2 })
  play.shows("the happy teal spirit", 384, 0, 1)
  play.shows("the happy coral spirit", 384, 128, 1)
  play.mark("won")
  tap(1).expect({ control: 1, correct: 0, score: 500, streak: 0, best: 5, rounds: 1, progress: 0, next: 2 })
  play.mark("missed")
}

// The practice checks of worlds.mjs. Run one with node tests/pixels/worlds.mjs practice, tries or arrivals.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { readGame } from "../../tools/export/project.mjs"
import { fork } from "./reference-fork.mjs"
import { playtest, replay } from "../../tools/pixels/agent.mjs"
import { native, wasm, web } from "../../tools/pixels/build.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { attempt, practice as open } from "./reference-practice.mjs"
import { block, forget, moth } from "./moth.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), exec = promisify(execFile)
const facts = ({ outcome, inputs, metrics, hash }) => ({ outcome, inputs, metrics, hash })
const hold = (keys, ticks) => ({ input: [keys, 0, 0], ticks })
const DODGER = 0, STILL = 1

// The Moth with a best score that it saves.
function keeper() {
  const edits = [["    x: i32 = 160,", "    x: i32 = 160, best: u32 = 0,"], ["w = World { seed }", "w = World { seed, best: profile }"],
    ["            w.passed += 1\n", "            w.passed += 1\n            w.best = std.num.max(w.best, w.passed)\n"],
    ["    fn outcome(", "    fn profile(w: Self) -> u32 { w.best }\n\n    fn outcome("]]
  return moth(text => edits.reduce((text, [before, after]) => {
    assert.equal(text.split(before).length, 2, `the page no longer has '${before}'`)
    return text.replace(before, after)
  }, text), { save: { mac: "MothBest", web: "moth.best" }, tape: { magic: ["MOT1"], extension: "moth", profile: 1023 } })
}

/** A lost run whose last two seconds the page's bot survives, and the input to practice from. */
function lost(world) {
  for (let seed = 1; seed < 60; seed++) {
    const run = playtest(world, { seed, policy: STILL })
    if (run.outcome !== "loss" || run.inputs < 200) continue
    // Between two of the bot's thoughts, where a note left behind would show.
    const at = run.inputs - 122 - (run.inputs - 122) % 6 + 1, tape = world.codec.openTape(run.bytes)
    const branch = fork(world, tape, { at, input: [0, 0, 0], policy: DODGER })
    if (branch.outcome === "win") return { run, at, tape, branch }
  }
  throw Error("No seed of the Moth is lost by standing still and won by the bot")
}

// Blood leaves everything below a folder called tests out of a build.
function fixture(name) {
  const dir = mkdtempSync(join(root, ".rend/qa/practice-"))
  forget(dir)
  cpSync(join(root, "tests/games", name), join(dir, name), { recursive: true })
  return readGame(join(dir, name))
}

function recordedResize(world) {
  const at = 420, tape = new world.codec.Tape(4, 0)
  world.reset(4)
  for (let i = 0; i < 600; i++) {
    const batch = i === at ? Uint32Array.of(1, 6, 400, 700, 0, 0, 0, 0) : undefined
    world.tick(0, 0, 0, batch)
    tape.append(0, 0, 0, batch)
  }
  const bytes = tape.encode(world.s)
  return { run: { bytes }, at, tape: world.codec.openTape(bytes) }
}

// Both actual players face the same loss. Compare their visible worlds with an independent replay.
export async function practiceFixture(screen = false) {
  const project = screen ? fixture("compass") : keeper(), world = await machine(project)
  const { run, at, tape } = screen ? recordedResize(world) : lost(world)
  const before = (tick, press = false) => {
    world.reset(tape.seed, tape.profile)
    for (let i = 0; i < tick; i++) world.tick(...tape.at(i))
    if (press) world.tick(1, 0, 0, tape.at(tick)[3])
    return world.s.slice()
  }
  // A script can keep pressing after losing. The game stays over for the whole tail.
  function extended() {
    const copy = new world.codec.Tape(tape.seed, tape.profile)
    for (let i = 0; i < tape.length; i++) copy.append(...tape.at(i))
    for (let i = 0; i < 240; i++) copy.append(0, 0, 0)
    return copy.encode(before(tape.length))
  }
  return { project, bytes: run.bytes, at, length: tape.length, before, hash: world.codec.worldHash, extended }
}

/** Rewind, win, lose, retry and cancel, next to a live run that must not notice. */
export async function practice() {
  const project = keeper(), { run, at, tape, branch } = lost(await machine(project)), original = run.bytes.slice()

  // A player's own run with a save and a bot's notes.
  const live = await machine(project, false, true)
  live.reset(9, 3)
  for (let tick = 0; tick < 100; tick++) live.tick(live.agent(DODGER))
  assert.ok(live.notes.some(Boolean))
  const own = () => ({ world: live.s.slice(), notes: live.notes.slice(), session: live.output.slice(), profile: live.profile() })
  const before = own()

  const game = await open(project, run.bytes, { at })
  assert.deepEqual([facts(game.parent), game.parent.at.tick, game.ticks], [facts(run), at, 0])
  const first = game.look()
  assert.deepEqual([first.inputs, first.outcome, first.hash], [at, "running", game.parent.at.hash])

  // The recorded input loses again, bit for bit. A try that is over waits for a retry.
  const defeat = attempt(game, [hold(0, 1000)])
  assert.deepEqual([facts(defeat), defeat.practiced], [facts(run), run.inputs - at])
  assert.throws(() => game.tick(0), /This try is over/)

  // The bot wins, however often and after whatever else was tried. A fork of the same moment ends in the same world.
  const win = attempt(game, [hold(0, 1)], DODGER)
  assert.deepEqual(facts(win), facts(branch))
  const alone = attempt(game, [], DODGER)
  attempt(game, [hold(1, 33)], DODGER)
  assert.deepEqual(attempt(game, [], DODGER), alone, "a retry must forget the notes of the try before")
  assert.deepEqual(attempt(game, [hold(0, 1)], DODGER), win)

  // A kept try is an ordinary recording, for a machine that never practiced. It still opens with the old profile.
  const kept = game.encode(), fresh = await machine(project), child = fresh.codec.openTape(kept)
  assert.deepEqual(facts(replay(fresh, child)), facts(branch))
  assert.deepEqual(Buffer.from(kept), Buffer.from(branch.bytes))
  assert.ok(fresh.profile() > tape.profile, "this try would have been a new best score")
  assert.equal(child.profile, tape.profile)

  // A refused input ends the try and not the practice.
  game.retry()
  assert.deepEqual([game.ticks, game.look()], [0, first])
  assert.throws(() => game.encode(), /at least one input/)
  assert.throws(() => game.tick(4), /refused rend_advance/)
  for (const use of [() => game.tick(0), () => game.look(), () => game.encode()]) assert.throws(use, /Retry or cancel/)
  assert.deepEqual(attempt(game, [hold(0, 1)], DODGER), win)

  game.retry()
  game.tick(2)
  game.cancel()
  game.cancel()
  for (const use of [() => game.tick(0), () => game.retry(), () => game.agent(DODGER), () => game.look(), () => game.encode(), () => game.ticks]) {
    assert.throws(use, /was cancelled/)
  }
  assert.deepEqual(own(), before, "practice reached the live run")
  assert.deepEqual(run.bytes, original, "practice changed the recording")
  // Another practice of the same recording knows nothing of the first.
  assert.deepEqual(attempt(await open(project, run.bytes, { at }), [hold(0, 1)], DODGER), win)

  // Nothing opens from a recording that does not hold, or after its end.
  const torn = run.bytes.slice()
  torn[30] ^= 1
  await assert.rejects(open(project, torn, { at }), /checksum/)
  fresh.reset(tape.seed, tape.profile)
  const wrong = new fresh.codec.Tape(tape.seed, tape.profile)
  wrong.append(0, 0, 0)
  await assert.rejects(open(project, wrong.encode(fresh.s), { at: 0 }), /diverged/)
  await assert.rejects(open(project, run.bytes, { at: run.inputs }), /input index/)
  await assert.rejects(open(project, run.bytes), /input to start from/)
  await assert.rejects(open(readGame("riftfall"), run.bytes, { at }), /needs a typed world/)
}

/** The command, with the files that it must leave alone. */
export async function tries() {
  const project = moth(), { run, at, branch } = lost(await machine(project)), dir = mkdtempSync(join(root, ".rend/qa/practice-"))
  forget(dir)
  writeFileSync(join(root, project.home, "export.json"), block("export.json"))
  const file = (name, content) => {
    const path = join(dir, name)
    if (content) writeFileSync(path, content)
    return path
  }
  const steps = (...list) => JSON.stringify(list)
  const tape = file("lost.moth", run.bytes), won = file("won.moth"), stay = file("stay.json", steps({ keys: "none" })), none = file("none.json", steps())
  const left = file("left.json", steps({ keys: "ArrowLeft", ticks: 20 }, { keys: "none", ticks: 5 }))
  const rend = (from, ...args) => exec("./rend", ["replay", "./" + project.home, from, ...args], { cwd: root })
  const report = async (...args) => JSON.parse((await rend(tape, "--at", String(at), ...args)).stdout)
  const fails = (message, ...args) => assert.rejects(rend(tape, ...args), error => error.code === 1 && message.test(error.stderr), args.join(" "))
  const [both, plain, kept] = await Promise.all([
    report("--practice", stay, "--practice", left, "--practice", stay, "--policy", "dodger"),
    report("--practice", left),
    report("--practice", stay, "--policy", "dodger", "--save", won),
  ])
  assert.deepEqual([both.outcome, both.hash, both.at.tick, both.verified, both.saved], ["loss", run.hash, at, true, undefined])
  assert.deepEqual(facts(both.tries[0]), facts(branch))
  assert.deepEqual(both.tries[2], both.tries[0])
  assert.notEqual(both.tries[1].hash, both.tries[0].hash)
  assert.deepEqual([plain.tries[0].practiced, plain.tries[0].outcome], [25, "running"])
  assert.equal(kept.saved, won)
  assert.deepEqual(facts(JSON.parse((await rend(won)).stdout)), facts(branch))
  assert.deepEqual(readFileSync(tape), Buffer.from(run.bytes))

  const from = ["--at", String(at), "--practice", stay]
  await Promise.all([
    fails(/--at N/, "--practice", stay),
    fails(/keeps one try/, ...from, "--practice", left, "--save", file("two.moth")),
    fails(/already exists/, ...from, "--save", tape),
    fails(/Leave out --target/, ...from, "--target", "web"),
  ])
  await Promise.all([
    fails(/--practice needs a nonempty/, "--at", "5", "--practice", none),
    fails(/no --policy option without --practice/, "--policy", "dodger"),
    fails(/--at/, "--rematch", "--target", "web", "--at", String(run.inputs)),
  ])
  assert.ok(!existsSync(file("two.moth")))
  await assert.rejects(rend(won, "--rematch", "--target", "web"), /ends in a loss/)
  // Intercept the OS opener only. Build exactly what the public command would have launched.
  const mac = process.platform === "darwin", silicon = mac && process.arch === "arm64"
  const opener = file(mac ? "open" : "xdg-open", '#!/bin/sh\nprintf "%s\\n" "$@" >> "$OPEN_LOG"\n')
  chmodSync(opener, 0o755)
  const log = file("launch.log")
  const { stdout } = await exec("./rend", ["replay", "./" + project.home, tape, "--at", String(at), "--rematch", "--target", silicon ? "both" : "web"],
    { cwd: root, env: { ...process.env, PATH: dir + ":" + process.env.PATH, OPEN_LOG: log } })
  const { opened, hash, verified } = JSON.parse(stdout)
  assert.deepEqual([hash, verified], [run.hash, true])
  const page = await web(project, { tape: run.bytes, rematch: true, at })
  assert.equal(opened.web, pathToFileURL(page).href)
  assert.notEqual(page, await web(project, { tape: run.bytes, rematch: true, at: 0 }))
  if (silicon) assert.equal(opened.macos, await native(project, { rematch: true }))
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [
    ...silicon ? ["-n", opened.macos, "--args", "--rematch", tape, "--at", String(at)] : [], opened.web,
  ])
  const plainModule = new WebAssembly.Module(readFileSync(await wasm(project)))
  assert.ok(!WebAssembly.Module.exports(plainModule).some(e => e.name.startsWith("rend_practice")))
  assert.ok(!readFileSync(await web(project), "utf8").includes("rend_practice"))
  assert.deepEqual(readFileSync(tape), Buffer.from(run.bytes))
}

/** Recorded messages: a stage that changes size, and pictures that arrive while somebody practices. */
export async function arrivals() {
  const size = (w, h) => Uint32Array.of(1, 6, w, h, 0, 0, 0, 0)
  const compass = fixture("compass"), world = await machine(compass), tape = new world.codec.Tape(4, 0)
  world.reset(4)
  for (let tick = 0; tick < 60; tick++) {
    const input = [tick % 9 === 0 ? 1 : 0, 0, 0, tick === 20 ? size(800, 500) : tick === 30 ? size(400, 700) : undefined]
    world.tick(...input)
    tape.append(...input)
  }
  const bytes = tape.encode(world.s), recorded = world.codec.openTape(bytes)
  for (const at of [0, 25, 30]) {
    const game = await open(compass, bytes, { at }), expected = facts(fork(world, recorded, { at, input: [4, 0, 0], policy: 0, limit: at + 200 }))
    for (let round = 0; round < 2; round++) assert.deepEqual(facts(attempt(game, [hold(4, 1)], 0, 200)), expected, `compass from ${at}`)
  }
  // A try may choose another size at the very input where the recording did.
  const game = await open(compass, bytes, { at: 30 })
  game.tick(0, 0, 0, size(900, 600))
  assert.equal(game.look().metrics.width, 900)
  assert.deepEqual(facts(replay(world, world.codec.openTape(game.encode()))), facts(game.look()))

  const walk = fixture("walk"), rooms = await machine(walk), run = playtest(rooms, { seed: 1, limit: 400 })
  for (const at of [1, 7, 150]) {
    const branch = fork(rooms, rooms.codec.openTape(run.bytes), { at, input: [0, 0, 0], limit: at + 300 })
    const game = await open(walk, run.bytes, { at })
    for (let round = 0; round < 2; round++) assert.deepEqual(facts(attempt(game, [hold(0, 1)], 0, 300)), facts(branch), `walk from ${at}`)
    assert.deepEqual(Buffer.from(game.encode()), Buffer.from(branch.bytes))
  }
}

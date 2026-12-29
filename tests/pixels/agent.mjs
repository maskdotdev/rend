// node tests/pixels/agent.mjs [--players] [GAME...]
// Checks the machine against a tiny game written here, then plays real projects through
// ./rend. --players also builds both players and records what would have been opened.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseArgs, promisify } from "node:util"
import { crc32, inflateSync } from "node:zlib"
import { decodePng } from "../../tools/lib/png.mjs"
import { tapeCodec, tapeFormat } from "../../tools/pixels/tape.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { fork } from "./reference-fork.mjs"
import { playtest, replay } from "../../tools/pixels/agent.mjs"
import { native, out, web } from "../../tools/pixels/build.mjs"
import { quadCamera } from "../../tools/pixels/camera.mjs"
import { pictures as painted } from "../../tools/pixels/pictures.mjs"
import { connect, machine } from "../../tools/pixels/machine.mjs"

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { players: { type: "boolean" } } })
const games = positionals.length ? positionals : ["riftfall"]
process.chdir(fileURLToPath(new URL("../../", import.meta.url)))

// Three presses win and nine ticks lose. Key 2 opens practice, 4 leaves it and 8 freezes it.
const project = { name: "tiny", tape: { magic: ["TNY1", "TNY2", "TNY3"] }, width: 2, height: 1, words: 4, history: 12, keys: 15,
  policies: ["wait", "press"], metrics: { presses: "sum", time: "max" } }
const RULES = 3, PRACTICE = 8

function hash(words) {
  return words.reduce((sum, word) => Math.imul(sum ^ word, 16777619) >>> 0, 2166136261)
}

class Tape {
  inputs = []
  constructor(seed, profile, version = RULES) { Object.assign(this, { seed, profile, version }) }
  get length() { return this.inputs.length }
  append(...input) { return this.inputs.push(input) > 0 }
  encode(world) { return JSON.stringify({ ...this, finalHash: hash(world) }) }
}
function openTape(text) {
  const { inputs, ...tape } = JSON.parse(text)
  return { ...tape, length: inputs.length, at: tick => inputs[tick] }
}
const codec = { Tape, openTape, worldHash: hash }

function tinyGame() {
  const memory = new WebAssembly.Memory({ initial: 1 })
  const words = (at, count) => {
    assert.ok(at > 0 && at % 16 === 0, "every array needs an aligned pointer")
    return new Uint32Array(memory.buffer, at, count)
  }
  let next = 16
  const calls = []
  const step = (world, keys) => { world[0]++; world[1] += keys & 1 }
  return {
    memory, calls,
    blood_alloc(bytes) {
      const at = next
      next += Math.ceil(bytes / 16) * 16
      return at
    },
    rend_open(seed, profile, version, access, r, rn, h, hn, p, pn, o, on) {
      calls.push({ open: { seed, profile, version, access, sizes: [rn, hn, pn, on] } })
      const run = words(r, rn)
      run.set([0, 0, profile, seed])
      if (pn) words(p, pn).set(run)
      words(o, on).fill(0)
      return 1
    },
    rend_advance(keys, x, y, source, r, rn, h, hn, p, pn, o, on) {
      calls.push({ advance: { source, sizes: [rn, hn, pn, on] } })
      if (keys > 15) return 0
      const run = words(r, rn), out = words(o, on)
      if (source === 3) { step(run, keys); return 1 }
      const history = words(h, hn), practice = history.subarray(PRACTICE, PRACTICE + 4)
      const open = (out[0] & 512) !== 0
      words(p, pn).set(open ? practice : run)
      out[7] = 5
      if (open && keys & 4) out[0] = 0
      else if (source === 0 && (open || keys & 2)) {
        if (!open) practice.set(run)
        else if (!(keys & 8)) step(practice, keys)
        out[0] = keys & 8 ? 512 | 1024 : 512
        out[4] = PRACTICE
      } else {
        step(run, keys)
        out[0] = 1
      }
      return 1
    },
    rend_prepare(a, an, w, wn) { calls.push({ prepare: [an, wn] }); return 1 },
    rend_draw(r, rn, h, hn, p, pn, a, an, w, wn, alpha, px, count, o, on) {
      words(px, count).set([0xff112233, (hn << 8 | words(p, pn)[0]) >>> 0])
      return 1
    },
    rend_agent: (r, rn, policy) => policy,
    rend_profile: (r, rn) => words(r, rn)[2],
    rend_start_profile: policy => policy * 7,
    rend_outcome(r, rn) {
      const [time, presses] = words(r, rn)
      return presses >= 3 ? 1 : time >= 9 ? 2 : 0
    },
    rend_observe(r, rn, m, mn) {
      const [time, presses] = words(r, rn)
      words(m, mn).set([presses, time])
      return 2
    },
  }
}

function checkMachine() {
  const game = tinyGame(), world = connect(project, codec, game)
  world.reset(9, 4)
  assert.deepEqual(game.calls.pop().open, { seed: 9, profile: 4, version: RULES, access: 0, sizes: [4, 0, 0, 16] })
  assert.equal(world.tick(1), 1)
  assert.deepEqual(game.calls.pop().advance, { source: 3, sizes: [4, 0, 0, 16] }, "scripted play needs no history")
  assert.deepEqual([...world.s], [1, 1, 4, 9])
  assert.deepEqual(world.observe(), { presses: 1, time: 1 })
  assert.deepEqual([world.outcome(), world.profile(), world.startProfile(1), world.visible], ["running", 4, 7, world.s])
  assert.throws(() => world.tick(16), /Wasm refused rend_advance/)
  assert.throws(() => world.draw(), /no display/)
  assert.throws(() => world.bookmark(), /Open a headless rematch/)

  const live = connect(project, codec, tinyGame(), { interactive: true })
  live.reset(1)
  assert.equal(live.tick(1), 1)
  assert.throws(() => live.bookmark(), /Open a headless rematch/)
  assert.equal(live.tick(2, 0, 0, undefined, false), 1, "a recorded input opened practice")
  const original = live.s.slice()
  assert.equal(live.tick(2), 2)
  const practice = live.visible, restore = live.bookmark()
  assert.deepEqual([live.practicing, live.waiting, live.recallTicks], [true, false, 5])
  assert.equal(live.tick(8), 2)
  assert.equal(live.waiting, true)
  assert.equal(live.tick(1), 2)
  assert.deepEqual([practice[1], live.visible === practice], [original[1] + 1, true])
  restore()
  assert.deepEqual([practice[1], live.waiting], [original[1], false])
  assert.equal(live.tick(4), 3)
  assert.equal(live.visible, live.s)
  assert.deepEqual(live.s, original, "practice changed the run")
  assert.throws(restore, /original run has changed/)

  for (const interactive of [false, true]) {
    const game = tinyGame(), view = connect(project, codec, game, { visual: true, interactive })
    assert.deepEqual(game.calls.pop(), { prepare: [0, 0] }, "art and a backdrop are optional")
    view.reset(1)
    for (let i = 0; i < 3; i++) view.tick(0)
    const history = interactive ? project.history : 0
    assert.deepEqual([...view.draw()], [0x33, 0x22, 0x11, 0xff, 2, history, 0, 0], "previous tick and history")
    assert.deepEqual([...view.draw(256, true)], [0x11, 0x22, 0x33, 0xff, 0, history, 2, 0], "Mac channel order")
    assert.deepEqual([...view.draw().subarray(0, 4)], [0x33, 0x22, 0x11, 0xff], "a swap changed the picture")
  }

  const outside = tinyGame(), advance = outside.rend_advance
  outside.rend_advance = (...args) => {
    const result = advance(...args)
    new Uint32Array(outside.memory.buffer, args[10], 16)[4] = 9
    return result
  }
  const lost = connect(project, codec, outside, { interactive: true })
  lost.reset(1)
  assert.throws(() => lost.tick(2), /outside its history/)

  const growing = tinyGame(), grown = connect(project, codec, growing)
  grown.reset(1)
  growing.rend_agent = () => growing.memory.grow(1)
  assert.throws(() => grown.agent(0), /memory grew/)
  assert.throws(() => grown.tick(0), /memory grew/, "a detached world stayed in use")
}

function checkPlay() {
  const game = tinyGame(), world = connect(project, codec, game)
  const { bytes, ...lost } = playtest(world, { seed: 5, policy: 0 })
  assert.deepEqual([lost.outcome, lost.inputs, lost.metrics], ["loss", 9, { presses: 0, time: 9 }])
  assert.equal(playtest(world, { limit: 4 }).outcome, "running")

  // Old rules and an arbitrary profile must survive the branch.
  const old = new Tape(5, 2, 1)
  world.reset(5, 2, 1)
  for (const input of [[0, 1, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0], [0, 0, 0]]) {
    world.tick(...input)
    old.append(...input)
  }
  const parent = openTape(old.encode(world.s))
  const seen = replay(world, parent, 3)
  assert.deepEqual([seen.at.tick, seen.at.input, seen.at.metrics], [3, [0, 1, 0], { presses: 1, time: 3 }])
  const branch = fork(world, parent, { at: 3, input: [1, 1, 0], policy: 1 })
  assert.deepEqual([branch.outcome, branch.inputs, branch.parent], ["win", 5, parent.finalHash])
  assert.deepEqual(branch.at, { ...seen.at, replacement: [1, 1, 0] })
  const child = openTape(branch.bytes)
  assert.deepEqual([child.seed, child.profile, child.version], [5, 2, 1])
  assert.equal(game.calls.findLast(call => call.open).open.version, 1, "the branch ran under other rules")
  assert.deepEqual(Array.from({ length: 5 }, (_, i) => child.at(i)),
    [[0, 1, 0], [1, 0, 0], [0, 0, 0], [1, 1, 0], [1, 0, 0]])
  assert.equal(replay(world, child).hash, branch.hash)
  assert.equal(fork(world, parent, { at: 0, input: [1, 0, 0], limit: 1 }).inputs, 1)

  const shown = at => {
    const times = []
    replay(world, parent, at, () => times.push(world.observe().time))
    return times
  }
  assert.deepEqual([shown(0), shown(3), shown()], [[0], [3], [5]], "a picture came from another moment")
  assert.throws(() => replay(world, { ...parent, finalHash: 0 }, undefined, () => assert.fail("drew a diverged run")), /diverged/)

  for (const at of [-1, 5, 1.5]) assert.throws(() => fork(world, parent, { at, input: [0, 0, 0] }), /input index/)
  assert.throws(() => fork(world, parent, { at: 3, input: [0, 0, 0], limit: 3 }), /tick limit/)
  assert.throws(() => fork(world, { ...parent, finalHash: 0 }, { at: 0, input: [0, 0, 0] }), /diverged/)
}

const exec = promisify(execFile)
const rend = async (...args) => JSON.parse((await exec("./rend", args.map(String))).stdout)
async function refused(message, ...args) {
  const error = await rend(...args).then(() => null, error => error)
  assert.ok(error, args.join(" ") + " was accepted")
  assert.equal(error.code, 1)
  assert.match(error.stderr, message)
}

// Reads back only what the writer promises: three chunks, 8 bit RGBA and unfiltered rows.
function readPng(path) {
  const png = readFileSync(path), chunks = []
  assert.equal(png.toString("latin1", 0, 8), "\x89PNG\r\n\x1a\n")
  for (let at = 8; at < png.length;) {
    const end = at + 12 + png.readUInt32BE(at)
    assert.equal(crc32(png.subarray(at + 4, end - 4)), png.readUInt32BE(end - 4))
    chunks.push([png.toString("latin1", at + 4, at + 8), png.subarray(at + 8, end - 4)])
    at = end
  }
  assert.deepEqual(chunks.map(([type]) => type), ["IHDR", "IDAT", "IEND"])
  const [[, header], [, data]] = chunks, width = header.readUInt32BE(0), height = header.readUInt32BE(4)
  assert.deepEqual([...header.subarray(8)], [8, 6, 0, 0, 0])
  const rows = inflateSync(data), stride = width * 4 + 1
  assert.equal(rows.length, stride * height)
  const pixels = Buffer.concat(Array.from({ length: height }, (_, y) => {
    assert.equal(rows[y * stride], 0)
    return rows.subarray(y * stride + 1, (y + 1) * stride)
  }))
  return { width, height, pixels }
}

// Compares each PNG with the pixels of a separate machine that plays only that far.
async function checkFrames(project, tape, parent, file) {
  const { name, width, height } = project, view = await machine(project, true), pictures = [], frames = []
  const moments = [0, parent.length >> 1, parent.length - 1, undefined]
  const path = at => file(`frame-${at ?? "end"}.png`)
  const [plain, ...reports] = await Promise.all([rend("replay", name, tape), ...moments.map(at =>
    rend("replay", name, tape, ...(at === undefined ? [] : ["--at", at]), "--frame", path(at)))])
  for (const [i, at] of moments.entries()) {
    const { frame, at: moment, ...report } = reports[i]
    assert.deepEqual([frame, report, moment?.tick], [path(at), plain, at])
    view.reset(parent.seed, parent.profile, parent.version)
    for (let tick = 0; tick < (at ?? parent.length); tick++) view.tick(...parent.at(tick))
    assert.equal(view.codec.worldHash(view.s), (moment ?? plain).hash)
    const picture = readPng(path(at))
    assert.deepEqual([picture.width, picture.height], [width, height])
    frames.push(Buffer.from(view.draw()))
    pictures.push(picture.pixels)
  }
  await painted(project, async paint => {
    const quads = project.presentation?.quads && await quadCamera(project)
    const draw = quads ? frame => quads(new Uint32Array(frame.buffer, frame.byteOffset, frame.length / 4), width, height) : paint ?? (frame => frame)
    for (const [i, at] of moments.entries()) assert.ok(pictures[i].equals(await draw(frames[i])), `${name} saved other pixels at ${at ?? "the end"}`)
  })
  assert.ok(!pictures[0].equals(pictures[3]), "the first and final frames should differ")

  // One moment on a sheet is the world of the frame. Several may come in any order.
  const shot = moments[1], [one, some, even] = await Promise.all([["--at", shot], ["--at", `${parent.length},0,${shot},0`], ["--count", 5]].map((how, i) =>
    rend("replay", name, tape, ...how, "--sheet", file(`sheet-${i}.png`))))
  assert.deepEqual([one.moments, one.hash], [[{ tick: shot, input: parent.at(shot), outcome: reports[1].at.outcome, metrics: reports[1].at.metrics }], plain.hash])
  assert.deepEqual(some.moments.map(({ tick }) => tick), [0, shot, parent.length])
  assert.deepEqual([even.moments.length, even.moments[0].tick, even.moments[4].tick], [5, 0, parent.length])
  assert.equal(one.sheet, file("sheet-0.png"))
  // A close-up has the pixels of the frame. Quads are drawn again at the larger size, and others repeat their pixels.
  if (reports[1].drawnBy === undefined) {
    const view = { x: width >> 2, y: height >> 2, w: 60, h: 40 }, zoom = 2, near = file("near.png")
    const { build, moments: [moment] } = await rend("replay", name, tape, "--at", shot, "--crop", Object.values(view), "--zoom", zoom, "--sheet", near)
    assert.deepEqual([build.length, moment.tick], [12, shot])
    const page = decodePng(readFileSync(near)), whole = pictures[1], left = 8, top = page.height - 2 * 20 - 2 * 8 - view.h * zoom
    const at = (data, stride, x, y) => data.subarray((y * stride + x) * 4, (y * stride + x) * 4 + 3)
    let off = 0
    for (let y = 0; y < view.h * zoom; y++) for (let x = 0; x < view.w * zoom; x++) {
      const pixel = at(page.data, page.width, left + x, top + y), from = at(whole, width, view.x + Math.floor(x / zoom), view.y + Math.floor(y / zoom))
      off += Number(!pixel.equals(from))
    }
    if (!project.presentation?.quads) assert.equal(off, 0, `${name} close up has ${off} other pixels`)
    else assert.ok(off < view.w * view.h * zoom * zoom, `${name} close up shows something else`)
  }
  if (project.typed) {
    const found = await rend("replay", name, tape, "--when", "tick == 7 or tick == 9 or tick > 20", "--count", 2, "--sheet", file("sheet-when.png"))
    assert.deepEqual(found.moments.map(({ tick }) => tick), [7, 9])
  }
}

async function checkCommands(name, dir) {
  const project = readGame(name), { openTape } = tapeCodec(project)
  const file = path => join(dir, path)
  const ticks = 600, policy = project.policies.at(-1), tape = file("run"), branch = file("branch")

  const saved = await rend("playtest", name, "--policy", policy, "--ticks", ticks, "--save", tape)
  const { game, policy: played, saved: path, ...run } = saved
  assert.deepEqual([game, played, path], [name, policy, tape])
  assert.deepEqual(Object.keys(run.metrics), Object.keys(project.metrics ?? {}))
  const bytes = readFileSync(tape), parent = openTape(bytes)
  const reference = playtest(await machine(project), { policy: project.policies.length - 1, limit: ticks })
  assert.ok(bytes.equals(reference.bytes), "native recording differs from the WebAssembly player")
  assert.deepEqual([parent.length, parent.finalHash], [run.inputs, run.hash])

  // The last tick is the shortest branch. A middle tick leaves the agent time to diverge.
  const at = parent.length >> 1, recorded = parent.at(at), last = parent.length - 1
  const [seen, forked, short] = await Promise.all([
    rend("replay", name, tape, "--at", at),
    rend("fork", name, tape, "--at", at, "--keys", "none", "--policy", policy, "--ticks", ticks, "--save", branch),
    rend("fork", name, tape, "--at", last, "--point", "1,0", "--policy", policy, "--ticks", last + 1),
  ])
  const { at: moment, ...verified } = seen
  assert.deepEqual(verified, { game: name, ...run, verified: true })
  assert.deepEqual([moment.tick, moment.input], [at, recorded])
  assert.deepEqual(forked.at, { ...moment, replacement: [0, recorded[1], recorded[2]] })
  assert.equal(forked.parent, run.hash)
  const [keys] = parent.at(last)
  assert.deepEqual([short.inputs, short.at.replacement], [last + 1, [(keys | (project.controls?.point ?? 0)) >>> 0, 1, 0]])
  const child = openTape(readFileSync(branch))
  assert.deepEqual([child.seed, child.profile, child.version, child.length],
    [parent.seed, parent.profile, parent.version, forked.inputs])
  for (let i = 0; i < at; i++) assert.deepEqual(child.at(i), parent.at(i))
  assert.deepEqual(child.at(at), forked.at.replacement)

  // The native worker must agree with one Wasm run for each seed.
  const seeds = [1, 2, 3, 4]
  const batchOf = (count, jobs) => rend("playtest", name, "--policy", policy, "--ticks", ticks, "--trials", count, "--jobs", jobs)
  const [reopened, one, four, ...runs] = await Promise.all([rend("replay", name, branch), batchOf(1, 1), batchOf(4, 2),
    ...seeds.map(seed => rend("playtest", name, "--policy", policy, "--ticks", ticks, "--seed", seed))])
  assert.equal(reopened.hash, forked.hash)
  assert.deepEqual([one.hash, one.inputs, one.metrics], [run.hash, run.inputs, run.metrics])
  const won = runs.filter(r => r.outcome === "win"), fell = runs.filter(r => r.outcome === "loss")
  assert.deepEqual([four.wins, four.losses, four.firstWin, four.firstLoss], [won.length, fell.length, won[0]?.seed, fell[0]?.seed])
  assert.equal(four.inputs, runs.reduce((sum, r) => sum + r.inputs, 0))
  for (const [metric, kind] of Object.entries(project.metrics ?? {})) {
    const values = runs.map(r => r.metrics[metric])
    const expected = { sum: values.reduce((a, b) => a + b, 0), max: Math.max(...values), last: values.at(-1) }[kind]
    assert.equal(four.metrics[metric], expected, metric)
  }

  await checkFrames(project, tape, parent, file)
  const first = readFileSync(file("frame-0.png"))

  const corrupt = Buffer.from(bytes)
  corrupt[corrupt.length - 8] ^= 1
  writeFileSync(file("corrupt"), corrupt)
  writeFileSync(file("cut"), bytes.subarray(0, bytes.length - 4))
  // A valid checksum over the wrong final world gets past the file checks.
  const words = new Uint32Array(Uint8Array.from(bytes).buffer), { finalHashWord, checksumWord } = tapeFormat(project)
  words[finalHashWord] ^= 1
  words[checksumWord] = 0
  words[checksumWord] = tapeCodec(project).worldHash(words)
  writeFileSync(file("diverged"), new Uint8Array(words.buffer))
  symlinkSync(file("nowhere"), file("link"))
  const change = ["fork", name, tape, "--at", at, "--keys", "none", "--policy", policy]
  const wrong = [
    [/--evidence needs --target/, "replay", name, tape, "--evidence", file("nowhere")],
    [/--evidence needs a folder/, "replay", name, tape, "--evidence", tape, "--target", "web"],
    [/--rematch separately/, "replay", name, tape, "--rematch", "--target", "web", "--evidence", file("nowhere")],
    [/diverged/, "replay", name, file("diverged"), "--target", "web", "--evidence", file("nowhere")],
    [/checksum/, "replay", name, file("corrupt"), "--target", "web", "--evidence", file("nowhere")],
    [/already exists/, "playtest", name, "--policy", policy, "--save", tape],
    [/already exists/, ...change, "--save", tape],
    [/Replay/, "replay", name, file("corrupt")],
    [/Replay/, "replay", name, file("cut")],
    [/--policy/, "playtest", name, "--policy", "nobody"],
    [/--trials/, "playtest", name, "--policy", policy, "--trials", 2, "--save", file("many")],
    [/--trials/, "playtest", name, "--policy", policy, "--jobs", 2],
    [/32 bits/, "playtest", name, "--policy", policy, "--trials", 2, "--seed", 0xffffffff],
    [/--ticks/, "playtest", name, "--policy", policy, "--ticks", 0],
    [/--at/, "replay", name, tape, "--at", parent.length],
    [/--target/, "replay", name, tape, "--target", "phone"],
    [/no --save/, "replay", name, tape, "--save", file("page")],
    [/--keys or --point/, "fork", name, tape, "--at", at, "--policy", policy],
    [/Unknown key/, ...change.with(6, "Nope")],
    [/--keys/, ...change.with(6, project.keys + 1)],
    [/point X/, ...change, "--point", project.width + ",0"],
    [/--ticks/, ...change, "--ticks", at],
    [/Check the arguments/, "replay", name],
    [/already exists/, "replay", name, tape, "--frame", tape],
    [/already exists/, "replay", name, tape, "--frame", file("frame-0.png")],
    [/already exists/, "replay", name, tape, "--frame", file("link")],
    [/--frame/, "replay", name, tape, "--frame", ""],
    [/checksum/, "replay", name, file("corrupt"), "--frame", file("none")],
    [/diverged/, "replay", name, file("diverged"), "--frame", file("none")],
    [/diverged/, "replay", name, file("diverged"), "--at", 0, "--frame", file("none")],
    [/--at/, "replay", name, tape, "--at", parent.length, "--frame", file("none")],
    [/already exists/, "replay", name, tape, "--sheet", tape],
    [/checksum/, "replay", name, file("corrupt"), "--sheet", file("none")],
    [/diverged/, "replay", name, file("diverged"), "--at", "0,1", "--sheet", file("none")],
    [/--at must be a whole number/, "replay", name, tape, "--at", `0,${parent.length + 1}`, "--sheet", file("none")],
    [/--at must be a whole number/, "replay", name, tape, "--at", "0,,1", "--sheet", file("none")],
    [/up to 24 moments/, "replay", name, tape, "--at", Array.from({ length: 25 }, (_, i) => i).join(), "--sheet", file("none")],
    [/--count must be/, "replay", name, tape, "--count", 25, "--sheet", file("none")],
    [/Choose the moments/, "replay", name, tape, "--count", 2, "--at", 1, "--sheet", file("none")],
    [/Leave out --frame/, "replay", name, tape, "--frame", file("none"), "--sheet", file("none")],
    [/for --sheet/, "replay", name, tape, "--count", 2],
    [/outside the stage/, "replay", name, tape, "--at", 1, "--crop", `${project.width - 1},0,2,1`, "--sheet", file("none")],
    [/diverged/, "replay", name, file("diverged"), "--at", "0-9", "--between", 2, "--sheet", file("none")],
    [project.typed ? /never holds/ : /without names/, "replay", name, tape, "--when", "tick < 0", "--sheet", file("none")],
    [/no --frame/, "playtest", name, "--policy", policy, "--frame", file("none")],
  ]
  // A few at a time keeps other work on this machine responsive.
  for (let i = 0; i < wrong.length; i += 6) await Promise.all(wrong.slice(i, i + 6).map(([message, ...args]) =>
    refused(args.includes("--rematch") && !(project.history && !project.typed) ? /offers no practice|--rematch separately/ : message, ...args)))
  assert.deepEqual(readFileSync(tape), bytes, "the original recording changed")
  assert.deepEqual(readFileSync(file("frame-0.png")), first, "a saved frame changed")
  assert.deepEqual([file("none"), file("nowhere")].filter(existsSync), [], "a refused replay left a picture")

  if (options.players) await checkPlayers(name, tape, file)
  return `${name} ${run.inputs} inputs, ${wrong.length} refusals`
}

// Replaces the system opener, so the real builds run without taking over the screen.
async function checkPlayers(name, tape, file) {
  const project = readGame(name), bytes = readFileSync(tape)
  const mac = process.platform === "darwin", silicon = mac && process.arch === "arm64"
  const bin = file("bin"), log = file("opened"), target = silicon ? "both" : "web"
  mkdirSync(bin)
  const opener = join(bin, mac ? "open" : "xdg-open")
  writeFileSync(opener, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n`)
  chmodSync(opener, 0o755)
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH }
  const app = silicon && await native(project)
  const page = async options => pathToFileURL(await web(project, options)).href
  const stable = join(out(project), project.title + ".html"), home = pathToFileURL(stable).href

  // Runs one command and requires exactly these pages and Mac arguments, in the order they open.
  async function opens({ url, args }, ...command) {
    writeFileSync(log, "")
    const { stdout } = await exec("./rend", command.map(String), { env })
    assert.deepEqual(readFileSync(log, "utf8").split("\n").slice(0, -1),
      [...(args ? [["-n", app, "--args", ...args].join(" ")] : []), ...(url ? [url] : [])], command.join(" "))
    return stdout
  }
  async function reports(expected, ...command) {
    const { opened, ...report } = JSON.parse(await opens(expected, ...command))
    assert.deepEqual(opened, { ...(expected.args && { macos: app }), ...(expected.url && { web: expected.url }) })
    return report
  }
  async function opensNothing(message, ...command) {
    writeFileSync(log, "")
    const error = await exec("./rend", command.map(String), { env }).then(() => null, error => error)
    assert.match(error?.stderr ?? "accepted", message, command.join(" "))
    assert.deepEqual([error.code, error.stdout, readFileSync(log, "utf8")], [1, "", ""])
  }
  const on = (url, ...args) => ({ url, args: silicon && args })

  assert.deepEqual(await reports(silicon ? { args: [] } : { url: home }, "run", name), { game: name })
  await reports(on(home), "run", name, "--target", target)
  assert.deepEqual(readFileSync(stable), readFileSync(await web(project)))
  assert.deepEqual(await reports(on(await page() + "?seed=0", "--seed", 0), "run", name, "--seed", 0, "--target", target),
    { game: name, seed: 0 })
  // Several launches may replace the stable page at once.
  await Promise.all([1, 2, 3, 4].map(() => exec("./rend", ["run", name, "--target", "web"], { env })))
  assert.deepEqual(readFileSync(stable), readFileSync(await web(project)))
  assert.deepEqual(readdirSync(out(project)).filter(entry => entry.includes(".html")), [project.title + ".html"])

  const demo = ["run", name, "--demo", "--seed", 7, "--target", target]
  if (project.demo) await reports(on(await page({ demo: true }) + "?seed=7", "--demo", "--seed", 7), ...demo)
  else await opensNothing(/has no demo/, ...demo)

  const watched = on(await page({ tape: bytes }), "--replay", tape), picture = file("watched.png")
  const { frame, ...seen } = await reports(watched, "replay", name, tape, "--target", target, "--frame", picture)
  assert.deepEqual([frame, seen], [picture, await rend("replay", name, tape)])
  assert.deepEqual(readFileSync(picture), readFileSync(file("frame-end.png")))

  for (const bad of ["corrupt", "cut", "diverged"]) await opensNothing(/Replay/, "replay", name, file(bad), "--target", target)
  await opensNothing(/--target/, "run", name, "--target", "headless")
  await opensNothing(/--seed/, "run", name, "--seed", 2 ** 32)
  await opensNothing(/no --policy/, "run", name, "--policy", project.policies[0])
  await opensNothing(/Check the arguments/, "run", name, tape)
  await opensNothing(/No offline export/, "run", "no_such_game")
  await opensNothing(/Use --target/, "replay", name, tape, "--rematch", "--target", "headless")
  if (!project.history) await opensNothing(/no practice/, "replay", name, tape, "--rematch", "--target", target)
  if (name === "riftfall") await checkRiftfall({ project, file, target, on, page, home, opens, reports, opensNothing })
}

// A real defeat opens practice through either command. The older command keeps its plain lines.
async function checkRiftfall({ project, file, target, on, page, home, opens, reports, opensNothing }) {
  const recording = name => fileURLToPath(new URL(`../riftfall/cases/${name}.rfr`, import.meta.url))
  const loss = recording("46-loss"), win = recording("46-win"), bytes = readFileSync(loss)
  const practice = on(await page({ tape: bytes, rematch: true }), "--rematch", loss)
  const lost = await reports(practice, "replay", "riftfall", loss, "--rematch", "--target", target)
  assert.deepEqual([lost.outcome, lost.verified], ["loss", true])
  await reports(practice.args ? { args: practice.args } : practice, "replay", "riftfall", loss, "--rematch")
  await opensNothing(/ends in a loss/, "replay", "riftfall", win, "--rematch", "--target", target, "--frame", file("won.png"))
  await opensNothing(/diverged/, "replay", "riftfall", file("diverged"), "--rematch", "--target", target)
  assert.ok(!existsSync(file("won.png")), "a refused rematch left a picture")

  const macos = practice.args && await native(project), lines = url => url + "\n" + (macos ? macos + "\n" : "")
  const legacy = (expected, ...args) => opens(expected, "riftfall", ...args)
  assert.equal(await legacy({ url: home }, "web"), home + "\n")
  if (macos) {
    assert.equal(await legacy({ args: [] }), macos + "\n")
    assert.equal(await legacy({ args: ["--seed", 3] }, "native", "--seed", 3), macos + "\n")
  }
  const demo = await page({ demo: true }), watched = await page({ tape: bytes })
  assert.equal(await legacy(on(demo, "--demo"), "demo", "--target", target), lines(demo))
  for (const [expected, ...flags] of [[on(watched, "--replay", loss)], [practice, "--rematch"]]) {
    const output = await legacy(expected, "replay", loss, ...flags, "--target", target), end = output.indexOf("\n") + 1
    const { mode, verified } = JSON.parse(output.slice(0, end))
    assert.deepEqual([mode, verified, output.slice(end)], ["loss", true, lines(expected.url)])
  }
  await opensNothing(/ends in defeat/, "riftfall", "replay", win, "--rematch")
  await opensNothing(/Choose web or native/, "riftfall", "replay", loss, "--rematch", "--target", "headless")
}

checkMachine()
checkPlay()
const runs = fileURLToPath(new URL("../../.rend/qa/runs/", import.meta.url))
mkdirSync(runs, { recursive: true })
for (const name of games) {
  const dir = mkdtempSync(join(runs, "pixels-"))
  try { console.log(await checkCommands(name, dir)) }
  finally { rmSync(dir, { recursive: true, force: true }) }
}
console.log("Pixel playtests passed")

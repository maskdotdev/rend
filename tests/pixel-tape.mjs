// The JavaScript and C recording players must accept, refuse and play the same bytes
// for every project. Expected files are packed here by hand. Riftfall's recordings are
// also read by the codec that wrote them, kept in riftfall/reference-tape.mjs.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"
import vm from "node:vm"
import { tapeScript } from "../tools/pixels/build.mjs"
import { tapeCodec, tapeHeader } from "../tools/pixels/tape.mjs"
import { tools } from "../tools/lib/tools.mjs"
import * as reference from "./riftfall/reference-tape.mjs"

const root = fileURLToPath(new URL("..", import.meta.url))
const riftfall = JSON.parse(readFileSync(join(root, "examples/riftfall/export.json"), "utf8"))
// Exercise the frozen codec on its exact two original formats as well as
// testing the current game's wider profile and new magic across both players.
const legacy = { ...riftfall, tape: { magic: ["RFR1", "RFR2"], profile: 0xffffff } }
const small = { words: 7, width: 320, height: 180, keys: 7, tape: { magic: ["TINY"], profile: 0 } }
const largest = { words: 1, width: 1024, height: 1024, keys: 0xffffffff,
  tape: { magic: ["BIG1", "BIG2", "BIG3"], profile: 0xffffffff } }
const maxTicks = 216000

function hash(words) {
  let value = 0x811c9dc5
  for (const word of words) value = Math.imul(value ^ word, 0x01000193) >>> 0
  return value
}

function random(seed) {
  let x = seed
  return limit => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return (x >>> 0) % limit
  }
}

const bytesOf = words => {
  const bytes = Buffer.alloc(words.length * 4)
  words.forEach((word, i) => bytes.writeUInt32LE(word >>> 0, i * 4))
  return bytes
}
const wordsOf = bytes => Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readUInt32LE(i * 4))

function sign(words) {
  words[5] = 0
  words[5] = hash(words)
  return bytesOf(words)
}

// The same toy rules as pixel-tape.c.
function simulate(project, { version, seed, profile }, inputs) {
  const world = new Uint32Array(project.words)
  world[0] = seed ^ profile
  inputs.forEach(([keys, x, y], tick) => {
    const at = tick % world.length
    world[at] = Math.imul(world[at] ^ keys, 31) + x * 7 + y * version + world[0]
  })
  return world
}

function expected(project, run) {
  const magic = Buffer.from(project.tape.magic[run.version - 1], "latin1").readUInt32LE()
  const words = [magic, run.seed, run.profile, run.inputs.length, hash(simulate(project, run, run.inputs)), 0]
  let last, length = 0
  for (const input of run.inputs) {
    if (last && input.every((value, i) => value === last[i]) && length < 4096) {
      words[words.length - 1] += 2 ** 20
      length++
    } else {
      words.push(input[0], input[1] + input[2] * 1024)
      length = 1
    }
    last = input
  }
  return sign(words)
}

function makeRuns(project) {
  const pick = random(0x51f15eed)
  const { keys, width, height, tape } = project
  const from = (...values) => values[pick(values.length)]
  const value = max => from(0, max, pick(2 ** 32) % (max + 1))
  const input = () => [value(keys), value(width - 1), value(height - 1)]
  const run = (inputs, i) => ({ version: 1 + i % tape.magic.length, seed: from(0, 0xffffffff, pick(2 ** 32)),
    profile: value(tape.profile), inputs })
  const hold = (count, held = input()) => Array(count).fill(held)
  const traces = [hold(1), hold(4095), hold(4096), hold(4097), hold(maxTicks),
    Array.from({ length: maxTicks }, (_, i) => [i & 1, width - 1, height - 1])]
  for (let i = 0; i < 60; i++) {
    traces.push(Array.from({ length: 1 + pick(12) }, () => hold(from(1, 1, 2, 1 + pick(300), 4096))).flat())
  }
  return traces.map(run)
}

async function build(dir, name, project) {
  const own = join(dir, name)
  mkdirSync(own)
  writeFileSync(join(own, "pixel_tape_format.h"), tapeHeader(project))
  const exe = join(own, "tape")
  await promisify(execFile)(process.env.CC || tools("native")[0], ["-std=c11", "-O1", "-g", "-Wall", "-Wextra", "-Werror",
    "-fsanitize=address,undefined", "-fno-sanitize-recover=all", "-I", own, "-Iplatform/native/macos",
    "tests/pixel-tape.c", "-o", exe], { cwd: root })
  // The native reader can hang waiting for EOF on a large stdin pipe. Give each project its own file.
  const records = join(own, "input")
  return (mode, input = Buffer.alloc(0)) => {
    writeFileSync(records, input, { mode: 0o600 })
    const stdin = openSync(records, "r")
    try {
      return execFileSync(exe, [mode], { stdio: [stdin, "pipe", "inherit"], maxBuffer: 256 << 20,
        timeout: 60_000, killSignal: "SIGKILL" })
    } finally {
      closeSync(stdin)
    }
  }
}

function writeAll(native, runs) {
  const output = native("write", Buffer.concat(runs.map(({ version, seed, profile, inputs }) =>
    bytesOf([version, seed, profile, inputs.length, ...inputs.flat()]))))
  let at = 0
  const files = runs.map(() => {
    const size = output.readUInt32LE(at)
    return output.subarray(at + 4, at += 4 + size)
  })
  assert.equal(at, output.length)
  return files
}

function readAll(native, files) {
  const output = native("read", Buffer.concat(files.flatMap(file => [bytesOf([file.length]), file])))
  let at = 0
  const next = () => output.readUInt32LE((at += 4) - 4)
  const tapes = files.map(() => {
    if (!next()) return null
    const [version, seed, profile, length, finalHash, matches] = Array.from({ length: 6 }, next)
    const inputs = output.subarray(at, at += length * 12)
    return { version, seed, profile, length, finalHash, matches: matches === 1, inputs }
  })
  assert.equal(at, output.length)
  return tapes
}

function open(project, codec, file) {
  let tape
  try { tape = codec.openTape(new Uint8Array(file)) }
  catch (error) { return { refused: error.message } }
  const { version, seed, profile, length, finalHash } = tape
  const inputs = Array.from({ length }, (_, i) => tape.at(i))
  const matches = codec.worldHash(simulate(project, tape, inputs)) === finalHash
  return { version, seed, profile, length, finalHash, matches, inputs: bytesOf(inputs.flat()) }
}

// Both players, and the reference where one exists, must agree about every file.
function compare(project, codecs, native, files) {
  const inC = readAll(native, files)
  return files.map((file, i) => {
    const [first, ...others] = codecs.map(codec => open(project, codec, file))
    for (const other of others) assert.deepEqual(other, first, "file " + i)
    assert.match(first.refused ?? "Replay ", /^Replay /)
    assert.deepEqual(inC[i], first.refused ? null : first, `C and JavaScript disagree about file ${i}: ${first.refused}`)
    return first
  })
}

function damaged(project, base) {
  const pick = random(0x2545f491)
  const words = wordsOf(base), signed = [], raw = []
  for (let size = 0; size < base.length; size++) raw.push(base.subarray(0, size))
  raw.push(Buffer.concat([base, Buffer.alloc(1)]), Buffer.concat([base, Buffer.alloc(8)]))
  for (let bit = 0; bit < base.length * 8; bit++) {
    const file = Buffer.from(base)
    file[bit >> 3] ^= 1 << (bit & 7)
    raw.push(file)
    if (bit >> 5 !== 5) signed.push(sign(wordsOf(file)))
  }
  const { width, height, keys, tape } = project
  const edges = [0, 1, maxTicks, maxTicks + 1, keys, keys + 1, tape.profile, tape.profile + 1, width - 1, width,
    (height - 1) * 1024, height * 1024, 0xfff00000, 0xffffffff]
  for (let i = 0; i < 1500; i++) {
    const edited = [...words]
    for (let n = 1 + pick(3); n--;) edited[pick(edited.length)] = pick(4) ? edges[pick(edges.length)] : pick(2 ** 32)
    if (pick(3) === 0) edited.length = 6 + 2 * pick((edited.length - 6) / 2 + 1)
    signed.push(sign(edited))
  }
  return { raw, signed }
}

function checkRefusals(project, codecs, native, base) {
  const { raw, signed } = damaged(project, base)
  for (const tape of compare(project, codecs, native, raw)) assert.ok(tape.refused)
  const results = compare(project, codecs, native, signed)
  assert.ok(results.some(tape => tape.refused) && results.some(tape => !tape.refused))

  // One tick, or one run, past the longest recording.
  const { width, height } = project
  const magic = wordsOf(base)[0]
  const runs = Array.from({ length: maxTicks + 1 }, (_, i) => [i & 1, 0]).flat()
  const long = compare(project, codecs, native, [
    sign([magic, 1, 0, maxTicks, 0, 0, ...runs.slice(0, -2)]),
    sign([magic, 1, 0, maxTicks + 1, 0, 0, ...runs]),
    sign([magic, 1, 0, maxTicks, 0, 0, ...runs.slice(0, -4), 0, 2 ** 20 * 4095]),
    sign([magic, 1, 0, maxTicks + 1, 0, 0, ...Array.from({ length: 52 }, () => [0, 0xfff00000]).flat(), 0, 2 ** 20 * 3008]),
  ])
  assert.deepEqual(long.map(tape => tape.refused), [undefined, "Replay file is too long",
    "Replay runs exceed the tick count", "Replay tick count is out of range"])

  const { Tape } = codecs[0]
  const tape = new Tape(1, 0)
  assert.throws(() => tape.append(0, width, 0), /x must be/)
  assert.throws(() => tape.append(0, 0, height), /y must be/)
  assert.throws(() => tape.append(project.keys + 1, 0, 0), /keys must be/)
  assert.throws(() => new Tape(1, project.tape.profile + 1), /profile must be/)
  assert.throws(() => new Tape(1, 0, project.tape.magic.length + 1), /unsupported rules/)
  assert.throws(() => new Tape(1, 0, 0), /unsupported rules/)
  assert.throws(() => tape.encode(new Uint32Array(project.words + 1)), /world must have/)
  assert.equal(tape.length, 0)
  return raw.length + signed.length + long.length
}

// A valid file can still describe a run that these rules do not reproduce.
function checkDivergence(project, codecs, native) {
  const run = { version: 1, seed: 9, profile: 0, inputs: [[1, 2, 3], [1, 2, 3], [0, 5, 4], [1, 0, 0]] }
  const edits = [w => w, w => { w[1] ^= 1 }, w => { w[4] ^= 1 }, w => { w[6] ^= 1 }, w => { w[7] ^= 1 },
    w => { w[7] += 2 ** 20; w[3]++ }]
  const files = edits.map(edit => {
    const words = wordsOf(expected(project, run))
    edit(words)
    return sign(words)
  })
  const results = compare(project, codecs, native, files)
  assert.deepEqual(results.map(tape => tape.matches), [true, false, false, false, false, false])
}

// The bundled copy must behave like the module, with nothing left to look up in the page.
async function bundled(project) {
  const script = await tapeScript(project)
  assert.doesNotMatch(script, /\bformat\.|\bexport\b|\bimport\b/)
  const code = script + "return { Tape, openTape, worldHash }"
  // An array from another realm still counts as a Uint32Array.
  const elsewhere = vm.runInNewContext("new Uint32Array([1, 2, 3])")
  const codec = new Function(code)()
  assert.equal(codec.worldHash(elsewhere), hash([1, 2, 3]))
  return codec
}

function checkSettings() {
  const wide = { ...small, width: 1536, height: 864, keys: 8 }
  const { Tape, openTape } = tapeCodec(wide)
  const tape = new Tape(1, 0)
  assert.throws(() => tape.append(1, 0, 0), /reserved key bits/)
  assert.throws(() => new Tape(1, 0, "1"), /unsupported rules/)
  for (let i = 0; i < 2049; i++) tape.append(8, 1535, 863)
  const bytes = tape.encode(new Uint32Array(wide.words))
  assert.equal(bytes.length, 40)
  assert.deepEqual(openTape(bytes).at(2048), [8, 1535, 863])
  const broken = [
    [{ width: 4097 }, /width from 1 to 4096/], [{ height: 0 }, /height from 1/], [{ words: 1.5 }, /words from 1/],
    [{ keys: 0 }, /keys from 1/], [{ keys: 2 ** 32 }, /keys from 1/],
    [{ tape: undefined }, /need tape settings/], [{ tape: { magic: ["TINY"], profile: 2 } }, /tape.profile to be/],
    [{ tape: { magic: ["TINY"] } }, /tape.profile from 0/], [{ tape: { magic: [], profile: 0 } }, /different magic/],
    [{ tape: { magic: ["ONE1", "ONE1"], profile: 0 } }, /different magic/],
    [{ tape: { magic: ["LONGER"], profile: 0 } }, /different magic/],
    [{ tape: { magic: ["TINY"], profile: 0, ticks: 9 } }, /unsupported setting 'ticks'/],
  ]
  for (const [change, message] of broken) {
    for (const make of [tapeCodec, tapeHeader]) assert.throws(() => make({ ...small, ...change }), message)
  }
  for (const file of ["tools/pixels/tape.mjs", "platform/web/pixel-tape.mjs", "platform/native/macos/pixel_tape.h"]) {
    assert.doesNotMatch(readFileSync(join(root, file), "utf8"), /\brift|RFR|16384|\b960\b|\b540\b|0x3ffff\b/i, file)
  }
}

async function checkProject(dir, name, project) {
  const native = await build(dir, name, project)
  native("limits")
  const codecs = [tapeCodec(project), await bundled(project)]
  if (project === legacy) codecs.push(reference)
  const runs = makeRuns(project)
  const files = runs.map(run => expected(project, run))
  const inC = writeAll(native, runs)
  runs.forEach((run, i) => {
    assert.ok(files[i].equals(inC[i]), `${name} run ${i} from C`)
    for (const { Tape } of codecs) {
      const tape = new Tape(run.seed, run.profile, run.version)
      for (const input of run.inputs) assert.ok(tape.append(...input))
      assert.ok(files[i].equals(tape.encode(simulate(project, run, run.inputs))), `${name} run ${i} from JavaScript`)
      if (run.inputs.length === maxTicks) assert.equal(tape.append(0, 0, 0), false)
    }
  })
  compare(project, codecs, native, files).forEach((tape, i) => {
    const { version, seed, profile, inputs } = runs[i]
    assert.deepEqual(tape, { version, seed, profile, length: inputs.length, finalHash: tape.finalHash,
      matches: true, inputs: bytesOf(inputs.flat()) })
  })
  const { keys, width, height, tape: { magic, profile } } = project
  const base = expected(project, { version: magic.length, seed: 77, profile, inputs: [
    [keys, width - 1, height - 1], [keys, width - 1, height - 1], [0, 1, 0], [0, 0, 1], [1, 0, 0]] })
  const refusals = checkRefusals(project, codecs, native, base)
  checkDivergence(project, codecs, native)
  if (project === riftfall || project === legacy) {
    const cases = join(root, "tests/riftfall/cases")
    const history = readdirSync(cases).filter(file => file.endsWith(".rfr")).map(file => readFileSync(join(cases, file)))
    assert.equal(history.length, 10)
    for (const tape of compare(project, codecs, native, history)) assert.equal(tape.refused, undefined)
  }
  return { runs: runs.length, damaged: refusals }
}

export async function checkTapes() {
  checkSettings()
  mkdirSync(join(root, ".rend"), { recursive: true })
  const dir = mkdtempSync(join(root, ".rend/pixel-tape-"))
  try {
    const projects = Object.entries({ legacy, riftfall, small, largest })
    const results = await Promise.all(projects.map(([name, project]) => checkProject(dir, name, project)))
    console.log("Tapes", JSON.stringify(Object.fromEntries(projects.map(([name], i) => [name, results[i]]))))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await checkTapes()

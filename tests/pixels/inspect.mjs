// node tests/pixels/inspect.mjs [CHECK]
// Checks ./rend inspect. Expected values come from raw words, forks and edits whose effect is known, never from the
// code that is being tested.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { constants, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { readProject } from "../../tools/export/project.mjs"
import { fork } from "./reference-fork.mjs"
import { playtest } from "../../tools/pixels/agent.mjs"
import { keyNames, plain, readFields, viewOf } from "../../tools/pixels/fields.mjs"
import { headless } from "../../tools/pixels/build.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { layouts } from "../../tools/pixels/world.mjs"
import { block, forget, moth as example, tidy } from "./moth.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), exec = promisify(execFile)
process.chdir(root)
const change = (before, after) => text => {
  assert.equal(text.split(before).length, 2, `the page no longer has '${before}'`)
  return text.replace(before, after)
}
const rend = async (...args) => (await exec("./rend", args.map(String), { maxBuffer: 1 << 26 })).stdout
const json = async (...args) => JSON.parse(await rend(...args, "--json"))
const refuses = (message, ...args) => assert.rejects(rend(...args), error => error.code === 1 && message.test(error.stderr) && !error.stdout, args.join(" "))
const folder = () => { const dir = mkdtempSync(join(root, ".rend/qa/inspect-")); forget(dir); return dir }

/** Names, values of every type and conditions, on a header and bytes written by hand. */
function fields() {
  const guard = (type, size, align) => `_Static_assert(sizeof(${type}) == ${size}, "");\n_Static_assert(_Alignof(${type}) == ${align}, "");\n`
  const type = layouts("typedef uint8_t g_Kind;\ntypedef struct g_Foe {\n    int16_t x;\n    g_Kind kind;\n    bool on;\n} g_Foe;\n" + guard("g_Foe", 4, 2) +
    "typedef struct g_World {\n    uint32_t tick;\n    int32_t debt;\n    g_Foe foes[2][3];\n    uint64_t wide;\n    int64_t deep;\n    float heat;\n    int8_t tiny[4];\n    double far;\n} g_World;\n" + guard("g_World", 64, 8)).get("g_World")
  const { fields } = readFields(type), bytes = Buffer.alloc(64), view = viewOf(new Uint8Array(bytes.buffer, bytes.byteOffset, 64))
  bytes.writeUInt32LE(4000000000, 0)
  bytes.writeInt32LE(-5, 4)
  bytes.writeInt16LE(-300, 8 + 5 * 4) // foes[1][2]
  bytes[8 + 5 * 4 + 2] = 200
  bytes[8 + 5 * 4 + 3] = 1
  bytes.writeBigUInt64LE(2n ** 64n - 1n, 32)
  bytes.writeBigInt64LE(-7n, 40)
  bytes.writeFloatLE(0.1, 48)
  bytes.writeInt8(-1, 53)
  bytes.writeDoubleLE(2.5, 56)
  const read = path => { const field = fields.find(f => f.path === path); return plain(field.read(view), field.kind) }
  for (const [path, value] of [["tick", 4000000000], ["debt", -5], ["foes[1][2].x", -300], ["foes[1][2].kind", 200], ["foes[1][2].on", true], ["foes[0][0].on", false],
    ["wide", "18446744073709551615"], ["deep", -7], ["heat", 0.1], ["tiny[1]", -1], ["far", 2.5]]) assert.equal(read(path), value, path)
  assert.equal(fields.length, 2 + 6 * 3 + 2 + 1 + 4 + 1)

  assert.deepEqual(Object.entries(readFields(type, 1).left), [["foes[0]", 2], ["foes", 1], ["tiny", 3]])
}

// Pattern and condition unit tests live in projects/fields_tests.blood.
// All interactive questions below must go through the public Blood command.
function moth(edit) {
  const game = example(edit)
  writeFileSync(join(game.home, "export.json"), block("export.json"))
  return game
}

const commands = new WeakMap()
async function inspect(project, bytes, { other, ...options }) {
  const dir = folder(), file = join(dir, "one")
  writeFileSync(file, bytes)
  if (other) {
    options.against = join(dir, "other")
    writeFileSync(options.against, other)
  }
  const args = ["inspect", project.home, file]
  for (const [name, value] of Object.entries(options)) {
    args.push("--" + name)
    if (value !== true) args.push(name === "policy" ? project.policies[value] : value)
  }
  const result = await json(...args)
  commands.set(result, args)
  return result
}
const describe = report => rend(...commands.get(report))

/** Every answer about one Moth, against the words of the world. They are five numbers and then eight lights of four. */
async function moments() {
  const project = moth(), world = await machine(project)
  const seed = [...Array(50).keys()].find(seed => { const { inputs, outcome } = playtest(world, { seed, policy: 0 }); return inputs > 600 && outcome === "loss" })
  const { bytes, ...run } = playtest(world, { seed, policy: 0 }), tape = world.codec.openTape(bytes)
  const worlds = [], events = []
  world.reset(seed)
  for (let tick = 0; tick <= tape.length; tick++) {
    worlds.push(new Int32Array(world.s))
    events.push(world.events())
    if (tick < tape.length) world.tick(...tape.at(tick))
  }
  const passed = 3, x = 4, light = (i, field) => 5 + 4 * i + ["x", "y", "speed", "drop"].indexOf(field), last = tape.length

  for (const at of [0, 1, 200, last]) {
    const { at: found, ...end } = await inspect(project, bytes, { at: String(at) }), words = worlds[at]
    assert.deepEqual([end.outcome, end.inputs, end.hash, end.verified], [run.outcome, run.inputs, run.hash, true])
    assert.deepEqual([found.tick, found.world.x, found.world["lights[3].y"], found.world["lights[7].drop"]], [at, words[x], words[light(3, "y")], words[light(7, "drop")]])
    assert.equal(found.input?.keys, at < last ? tape.at(at)[0] : undefined)
    assert.equal(found.by?.keys, at ? tape.at(at - 1)[0] : undefined)
    const moved = at ? [...words].filter((value, i) => value !== worlds[at - 1][i]).length : undefined
    assert.equal(found.changed && Object.keys(found.changed).length, moved)
    if (at) assert.deepEqual(found.changed.tick, [at - 1, at])
  }
  assert.ok(worlds.flatMap(words => [...words]).some(value => value < 0), "a light starts above the picture, at a negative y")
  const some = await inspect(project, bytes, { at: "200", fields: "lights[*].y" })
  assert.deepEqual(Object.values(some.at.world), Array.from({ length: 8 }, (_, i) => worlds[200][light(i, "y")]))
  const text = await describe(await inspect(project, bytes, { at: "200" }))
  assert.match(text, new RegExp(`lights\\[3\\]: x ${worlds[200][light(3, "x")]}  y ${worlds[200][light(3, "y")]}  speed`))
  assert.match(text, /Moment 200 of \d+, 3\.3 s\. Input 199 was (left|right|none)/)

  // Stretches, from a plain scan of the same words.
  const scan = test => worlds.flatMap((words, i) => test(words, worlds[i - 1]) && !(i && test(worlds[i - 1], worlds[i - 2])) ? [i] : [])
  for (const [condition, test] of [["lights[2].y > 100 and x < 160", words => words[light(2, "y")] > 100 && words[x] < 160],
    ["passed changed", (words, before) => !!before && words[passed] !== before[passed]], ["x > lights[0].x or lights[0].y < 0", words => words[x] > words[light(0, "x")] || words[light(0, "y")] < 0]]) {
    const { spans } = await inspect(project, bytes, { when: condition }), starts = scan(test)
    assert.ok(starts.length > 1, condition)
    assert.deepEqual(spans.map(({ from }) => from), starts, condition)
    for (const { from, to } of spans) assert.ok(test(worlds[to - 1], worlds[to - 2]) && (to > last || !test(worlds[to], worlds[to - 1])), `${condition} from ${from} to ${to}`)
  }
  const never = await inspect(project, bytes, { when: "passed > 100000" })
  assert.deepEqual([never.starts, never.spans, never.ranges.passed], [0, [], [0, worlds[last][passed]]])
  assert.match(await describe(never), /never holds at any of \d+ moments\.\n  passed runs from 0 to \d+/)

  const { track } = await inspect(project, bytes, { track: "x,passed,seed,lights[0].y" })
  assert.deepEqual(track.x.values, worlds.map(words => words[x]))
  const { min, max, values } = track.x
  assert.deepEqual([min[1], values[min[0]], max[1], values[max[0]]], [Math.min(...values), min[1], Math.max(...values), max[1]])
  assert.deepEqual(track.seed.steps, [[0, seed]])
  for (const points of Object.values(track)) for (const [tick, value] of points.steps ?? points.turns ?? []) assert.equal(points.values[tick], value)

  // A final world that is not the recorded one, under a correct checksum, and a damaged file.
  const refused = (file, message, question = {}) => assert.rejects(inspect(project, file, question), message)
  const forged = new Uint32Array(bytes.slice().buffer), [final, checksum] = [4, 5]
  forged[final] ^= 1
  forged[checksum] = 0
  forged[checksum] = world.codec.worldHash(forged)
  for (const question of [{ at: "3" }, { when: "x < 0" }, { track: "x" }, { why: true, policy: 0 }, { against: "file", other: bytes }]) {
    await refused(new Uint8Array(forged.buffer), /does not play out as recorded.*No build of .* reproduces it either/, question)
  }
  const torn = bytes.slice()
  torn[30] ^= 1
  await refused(torn, /checksum/)
  await refused(bytes, /World has no field 'moths'/, { at: "3", fields: "moths" })
  await refused(bytes, /--at must be a whole number from 0 to/, { at: String(last + 1) })
  await refused(bytes, /one question at a time, not --at and --when/, { at: "1", when: "x < 0" })

  // The same run, and one that a fork made. Its first input and its first field are known.
  const same = await inspect(project, bytes, { against: "file", other: bytes })
  assert.deepEqual([same.inputs, same.worlds, same.moments], [null, null, last + 1])
  assert.match(await describe(same), /The inputs are the same\.\nThe worlds never differ/)
  const at = 200, [keys] = tape.at(at), other = fork(world, tape, { at, input: [keys === 1 ? 2 : 1, 0, 0], policy: 0 })
  const parted = await inspect(project, bytes, { against: "file", other: other.bytes })
  assert.deepEqual([parted.inputs.tick, parted.inputs.a.keys, parted.inputs.b.keys, parted.worlds.tick], [at, keys, keys === 1 ? 2 : 1, at + 1])
  assert.deepEqual(Object.keys(parted.worlds.fields), ["x"])
  assert.equal(parted.worlds.fields.x[0], worlds[at + 1][x])
  assert.deepEqual(parted.sides.map(({ hash }) => hash), [run.hash, other.hash])
  assert.equal((await inspect(project, bytes, { against: "file", other: other.bytes, fields: "seed" })).worlds, null)
}

/** 64 KiB of every type for two minutes. Nothing may flood the output or play the run again for each tick. */
async function wide() {
  const project = moth(text => change("    x: i32 = 160,", "    x: i32 = 160, heat: f32 = 0.1, on: [bool; 4] = [true; 4], spare: u32 = 0, big: u64 = 1, trail: [[i32; 2]; 8000] = [[0; 2]; 8000],")(
    change("        w.tick += 1\n", "        w.tick += 1\n        w.on[1] = !w.on[1]\n        w.big += 1 << 50\n        w.heat = w.heat + 0.5\n        w.trail[(w.tick % 8000).to_u64()][1] = 0 - w.tick.to_i32()\n")(
      change("const LONG: u32 = 1800", "const LONG: u32 = 7200")(change("if apart(w.lights[i].x, w.x) < REACH {", "if w.tick > 9000 {")(text)))))
  const world = await machine(project), { bytes, inputs } = playtest(world, { seed: 1, policy: 0 })
  assert.deepEqual([inputs, world.s.length > 16000], [7200, true])
  const began = performance.now(), ask = question => inspect(project, bytes, question)
  const at = await ask({ at: "100" })
  assert.deepEqual([at.at.leftOut, at.at.world["trail[15][1]"], at.at.world["trail[16][0]"]], [{ trail: 7984 }, -15, undefined])
  assert.deepEqual([at.at.world.heat, at.at.world["on[0]"], at.at.world["on[1]"], at.at.changed["trail[100][1]"]], [50.1, true, true, [0, -100]])
  const text = await describe(at)
  assert.match(text, /trail has 7984 more entries\. See all with --fields 'trail' or one with --fields 'trail\[16\]'/)
  assert.ok(text.length < 3000 && JSON.stringify(at).length < 4000)
  assert.deepEqual((await ask({ at: "100", fields: "trail[100]" })).at.world, { "trail[100][0]": 0, "trail[100][1]": -100 })
  assert.deepEqual((await ask({ when: "heat >= 2.6 and heat < 3.6" })).spans.map(({ from, to }) => [from, to]), [[5, 7]])
  assert.equal((await ask({ when: "trail changed" })).moments, 7200)
  const big = (await ask({ track: "big" })).track.big.values
  assert.deepEqual([big[0], big[1], big[100]], [1, 2 ** 50 + 1, String(100n * 2n ** 50n + 1n)])
  await assert.rejects(ask({ track: "trail" }), /names 16000 numbers\. Track at most 64/)
  assert.equal((await ask({ against: "file", other: bytes })).worlds, null)
  // Seven questions. A tool that starts over for every tick would take hours.
  const ms = performance.now() - began
  assert.ok(ms < 20000, `seven questions took ${Math.round(ms)} ms`)
  console.log(`seven questions about 7,200 ticks of ${world.s.length * 4} bytes took ${Math.round(ms)} ms`)
}

/** An edit whose first effect is known, read from a recording made before it. */
async function edits() {
  const project = moth(), file = join(root, project.home, "src/moth.blood"), first = readFileSync(file, "utf8")
  const { bytes, inputs } = playtest(await machine(project), { seed: 3, policy: 0 })
  const ask = question => inspect(project, bytes, question), { rules: old, track: expected } = await ask({ track: "passed,x" })
  const scored = expected.passed.values.findIndex(value => value === 1)

  writeFileSync(file, change("            w.passed += 1", "            w.passed += 2")(first))
  await assert.rejects(ask({ at: "5" }), new RegExp(`does not play out as recorded.*Rules ${old} still reproduce it\\. .*--rules ${old}.*--against ${old}`))
  const { sides, worlds, compared } = await ask({ against: old })
  assert.deepEqual([compared, worlds.tick, worlds.fields, sides.map(({ recorded }) => recorded)], ["rules", scored, { passed: [1, 2] }, [true, false]])
  assert.deepEqual((await ask({ rules: old, track: "x" })).track.x.values, expected.x.values)
  assert.deepEqual((await ask({ against: old, fields: "x,lights" })).worlds, null, "this edit touches only the score")
  await assert.rejects(ask({ rules: old, why: true, policy: 0 }), /fork, which plays the current rules/)

  // Fields meet by name, although a new one moved them all.
  writeFileSync(file, change("    tick: u32 = 0, seed", "    fresh: u32 = 7, tick: u32 = 0, seed")(change("std.num.max(w.x - 2, 0)", "std.num.max(w.x - 3, 0)")(first)))
  const moved = await ask({ against: old }), left = expected.x.values.findIndex((x, i) => i && x < expected.x.values[i - 1])
  assert.ok(left > 0)
  assert.deepEqual([moved.worlds.tick, moved.worlds.fields, moved.missing], [left, { x: [expected.x.values[left], expected.x.values[left] - 1] }, { a: ["fresh"], b: [] }])
  assert.match(await describe(moved), /Only B has fresh\.\n/)

  // Rules that trap still show where they part.
  writeFileSync(file, change("            w.passed += 1", "            w.passed = w.passed / (w.seed - 3)")(first))
  const trapped = await ask({ against: old })
  assert.deepEqual([trapped.worlds, trapped.sides[1].outcome, trapped.sides[1].inputs, trapped.sides[0].inputs], [null, "trapped", scored - 1, inputs])

  await assert.rejects(ask({ against: "0123456789ab" }), new RegExp(`No build of .* matches rules '0123456789ab'\\. These are left, newest first: .*${old}`))
  const kept = join(root, ".rend/recorders", project.name)
  const name = readdirSync(kept).find(name => name.startsWith(old))
  rmSync(join(kept, name), { recursive: true })
  await assert.rejects(ask({ at: "5" }), /No build of .* left in .* reproduces it either\. Check out the rules that made it/)
}

/** Many recordings in one command, made by the WebAssembly player. A bad one never hides behind the others or stops them. */
async function many() {
  const project = moth(), file = join(root, project.home, "src/moth.blood"), first = readFileSync(file, "utf8"), dir = folder()
  const world = await machine(project), ending = project.tape.extension, runs = [3, 4, 5, 6].map(seed => playtest(world, { seed, policy: 0 }))
  const keep = (at, name, bytes) => { mkdirSync(join(dir, at), { recursive: true }); writeFileSync(join(dir, at, `${name}.${ending}`), bytes) }
  const verify = async (...args) => {
    const { code = 0, stdout, stderr } = await exec("./rend", ["replay", "./" + project.home, ...args]).catch(error => error)
    return { code, report: stdout && JSON.parse(stdout), stderr }
  }
  const total = list => list.reduce((sum, { inputs }) => sum + inputs, 0), [, ...sound] = runs
  sound.forEach(({ bytes }, i) => keep("good", i, bytes))
  writeFileSync(join(dir, "good/notes.txt"), "not a recording")
  const good = await verify(join(dir, "good"))
  assert.deepEqual([good.code, good.stderr, good.report.recordings, good.report.inputs, good.report.verified, good.report.failed], [0, "", 3, total(sound), true, undefined])
  assert.equal(Object.values(good.report.outcomes).reduce((a, b) => a + b), 3)

  // One altered input, one false hash and one cut file between sound ones, each sealed like a real recording.
  const seal = bytes => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
    let sum = 2166136261
    for (let at = 0; at < bytes.length; at += 4) sum = Math.imul(sum ^ (at === 20 ? 0 : view.getUint32(at, true)), 16777619) >>> 0
    view.setUint32(20, sum, true)
    return bytes
  }
  const pressed = Buffer.from(runs[1].bytes), lying = Buffer.from(runs[2].bytes)
  pressed[24] ^= 1
  lying[16] ^= 1
  keep("bad", 1, runs[1].bytes); keep("bad", 2, seal(pressed)); keep("bad", 3, seal(lying)); keep("bad", 4, runs[2].bytes.slice(0, -4)); keep("bad", 5, runs[3].bytes)
  const bad = await verify(join(dir, "bad"))
  assert.deepEqual([bad.code, bad.report.verified, bad.report.recordings, bad.report.inputs], [1, false, 5, runs[1].inputs + runs[3].inputs])
  assert.deepEqual(bad.report.failed.map(({ file }) => file), [2, 3, 4].map(n => join(dir, "bad", `${n}.${ending}`)))
  for (const [i, reason] of [/diverged|stopped at input/, /names \d+$/, /too short|incomplete|checksum/i].entries()) assert.match(bad.report.failed[i].reason, reason)
  assert.match(bad.stderr, /3 of 5 recordings do not replay\. In .*2\.\w+: Replay [^]*\nRepeat it with \.\/rend replay .*2\.\w+\n$/)

  // Rules that trap for seed 3 alone end the worker twice, and the recordings behind each still play.
  writeFileSync(file, change("            w.passed += 1", "            w.passed += 1 + 0 * (w.seed / (w.seed - 3))")(first))
  for (const [i, run] of [runs[1], runs[0], runs[2], runs[0], runs[3]].entries()) keep("trap", i, run.bytes)
  const trap = await verify(join(dir, "trap"))
  assert.deepEqual([trap.code, trap.report.recordings, trap.report.inputs], [1, 5, total(sound)])
  assert.deepEqual(trap.report.failed.map(({ file }) => file), [1, 3].map(n => join(dir, "trap", `${n}.${ending}`)))
  for (const { reason } of trap.report.failed) assert.match(reason, /^Replay stopped at input \d+ of \d+/)

  mkdirSync(join(dir, "empty"))
  const one = join(dir, "good", `0.${ending}`)
  await refuses(/has no recordings that end in/, "replay", "./" + project.home, join(dir, "empty"))
  await refuses(/no such file/, "replay", "./" + project.home, one, join(dir, "missing"))
  for (const [option, ...value] of [["at", 1], ["frame", join(dir, "none.png")], ["sheet", join(dir, "none.png")], ["target", "web"], ["rematch"]]) {
    await refuses(new RegExp(`--${option} is for a single recording`), "replay", "./" + project.home, one, one, "--" + option, ...value)
  }
  await refuses(/--target is for a single recording/, "replay", "./" + project.home, join(dir, "good"), "--target", "web")
  assert.ok(!readdirSync(dir).includes("none.png"))

  // A world of words, with the recordings of every version that Riftfall still plays.
  const cases = readdirSync(join(root, "tests/riftfall/cases")).filter(name => name.endsWith(".rfr"))
  const old = JSON.parse(await rend("replay", "riftfall", "tests/riftfall/cases"))
  assert.deepEqual([old.recordings, old.verified], [cases.length, true])
}

/** Both games of the site through the public command, on recordings of their own. */
async function games() {
  const dir = folder()
  for (const [name, policy, field] of [["driftline", "dodger", "speed"], ["foxfire", "survivor", "height"]]) {
    const file = join(dir, name), saved = JSON.parse(await rend("playtest", name, "--policy", policy, "--seed", 5, "--save", file)), before = readFileSync(file)
    const project = readProject(name), world = await machine(project), tape = world.codec.openTape(before)
    const [end, tracked, hits, half] = await Promise.all([json("inspect", name, file), json("inspect", name, file, "--track", field), json("inspect", name, file, "--when", "hurt changed and hurt > 1"),
      json("inspect", name, file, "--at", tape.length >> 1)])
    assert.deepEqual([end.hash, end.metrics, end.at.world.points, end.at.tick], [saved.hash, saved.metrics, saved.metrics.points, saved.inputs])
    assert.equal(tracked.track[field].values.length, saved.inputs + 1)
    assert.equal(tracked.track[field].values[tape.length >> 1], half.at.world[field])
    assert.ok(hits.spans.every(({ values }) => values.hurt > 1))
    const text = await rend("inspect", name, file, "--at", tape.length >> 1)
    assert.match(text, new RegExp(`${field} ${half.at.world[field]}\\b`))
    assert.match(await rend("inspect", name, file, "--against", file), /The worlds never differ/)
    assert.deepEqual(readFileSync(file), before, "a question must not change the recording")
    // Names of keys go back into --keys.
    for (let keys = 0; keys <= project.keys; keys++) if (!(keys & ~project.keys)) {
      const mask = keyNames(project, keys).split("+").reduce((sum, key) => sum | (key === "none" ? 0 : project.controls[key]), 0)
      assert.equal(mask, keys)
    }
  }
  const file = join(dir, "driftline")
  await Promise.all([refuses(/riftfall keeps its world in numbered words without names\. Use \.\/rend replay riftfall FILE --at N/, "inspect", "riftfall", file),
    refuses(/Did you mean hearts\?/, "inspect", "driftline", file, "--when", "heart < 3"), refuses(/Choose --policy from/, "inspect", "driftline", file, "--why"),
    refuses(/--policy and --seconds go with --why/, "inspect", "driftline", file, "--policy", "daring"), refuses(/this one was won/, "inspect", "driftline", file, "--why", "--policy", "daring"),
    refuses(/Check the arguments/, "inspect", "driftline"), refuses(/--fields goes with --at or --against/, "inspect", "driftline", file, "--track", "x", "--fields", "x")])
}

/** The printed command wins, and no single change after it does. */
async function why() {
  const dir = folder(), project = readProject("driftline"), world = await machine(project), seed = 73
  const file = join(dir, "lost.dft"), lost = JSON.parse(await rend("playtest", "driftline", "--policy", "daring", "--seed", seed, "--save", file))
  assert.equal(lost.outcome, "loss", "daring should lose this seed. Choose another after an edit to the rules")
  const tape = world.codec.openTape(readFileSync(file))
  for (const policy of ["daring", "hands"]) {
    const ask = ["inspect", "driftline", file, "--why", "--policy", policy, "--seconds", 60], [{ why }, text] = await Promise.all([json(...ask), rend(...ask)])
    assert.ok(why.finished && why.tries > 1)
    const [command] = text.match(/\.\/rend fork .*/), args = command.split(" ").slice(1)
    const branch = JSON.parse(await rend(...args))
    assert.deepEqual([branch.outcome, branch.at.tick, branch.hash], ["win", why.change.at, why.change.fork.hash], command)
    const index = project.policies.indexOf(policy)
    assert.ok(why.change.at > why.over - 128, "the search tries each of these moments")
    for (let at = why.change.at + 1; at < why.over; at++) for (let keys = 0; keys <= project.keys; keys++) {
      if (keys !== tape.at(at)[0]) assert.notEqual(fork(world, tape, { at, input: [keys, 0, 0], policy: index }).outcome, "win", `${policy} wins with ${keys} at ${at}`)
    }
    assert.match(text, new RegExp(`evidence from ${why.tries} tries with ${policy} .* not proof`))
    // The recorded input again, so that the policy takes over one moment later.
    if (policy === "hands") assert.equal(fork(world, tape, { at: why.open.at - 1, input: tape.at(why.open.at - 1), policy: index }).outcome, "win")
    else assert.equal(why.open.at, null, "this bot made the recording, so it loses again from any moment")
  }
}

/** What went wrong first. Every fault is planted here, and Wasm says independently where it shows. */
const faults = () => planted(moth(), 0, 3), numbers = () => planted(readProject("quiver"), readProject("quiver").policies.indexOf("snap"), 2, "quiver")

async function failure(...args) {
  const error = await rend(...args).then(() => assert.fail("no failure from " + args.join(" ")), error => error)
  assert.deepEqual([error.code, error.stdout], [1, ""], error.stderr)
  return error.stderr
}

async function planted(project, policy, seed, name) {
  const dir = folder(), put = (name, bytes) => { const file = join(dir, name); writeFileSync(file, bytes); return file }
  const world = await machine(project), { bytes } = playtest(world, { seed, policy }), tape = world.codec.openTape(bytes)
  const game = name ?? project.home, intact = put("intact-" + project.name, bytes)
  // The first tick from the middle on where another key moves the world at once and also changes how the run ends.
  const play = change => {
    const worlds = [], other = new world.codec.Tape(tape.seed, tape.profile)
    world.reset(tape.seed, tape.profile)
    worlds.push(world.s.slice())
    for (let tick = 0; tick < tape.length; tick++) {
      const input = change?.at === tick ? [change.keys, ...tape.at(tick).slice(1, 3)] : tape.at(tick).slice(0, 3)
      other.append(...input)
      world.tick(...input)
      worlds.push(world.s.slice())
    }
    return { worlds, bytes: other.encode(world.s) }
  }
  const right = play().worlds
  let at = tape.length >> 1, keys, wrong
  for (;; at++) {
    keys = tape.at(at)[0] ? 0 : project.keys & -project.keys
    wrong = play({ at, keys })
    if ([at + 1, tape.length].every(moment => wrong.worlds[moment].some((word, i) => word !== right[moment][i]))) break
  }
  // One altered input under a correct checksum. The tape still promises the world of the intact run.
  const forged = new Uint32Array(wrong.bytes.slice().buffer), reseal = words => {
    words[5] = 0
    words[5] = world.codec.worldHash(words)
    return new Uint8Array(words.buffer)
  }
  forged[4] = tape.finalHash
  const altered = put("altered-" + project.name, reseal(forged)), ended = world.codec.worldHash(wrong.worlds.at(-1))
  const word = wrong.worlds[at + 1].findIndex((value, i) => value !== right[at + 1][i])
  const said = await failure("inspect", game, altered, "--against", intact)
  assert.match(said, /first recording does not play out as recorded/)
  assert.match(said, new RegExp(`Input ${at} is the first that differs: (none|${keyNames(project, keys)}) here and .* in the other`))
  const [, moment, field, here, there] = said.match(/worlds first differ at moment (\d+), where (\S+) is (\S+) here and (\S+) in the other/)
  assert.deepEqual([Number(moment), Number(here), Number(there)], [at + 1, new Int32Array(wrong.worlds[at + 1].buffer)[word], new Int32Array(right[at + 1].buffer)[word]])
  if (name) assert.equal(field, `words[${word}]`)
  else assert.match(field, /^[a-z]/)
  // The printed command repeats that one input on the intact run.
  const args = said.match(/Repeat it with \.\/rend (.*)/)[1].split(" ")
  assert.equal(JSON.parse(await rend(...args)).hash, world.codec.worldHash(wrong.worlds[at + 1]))
  assert.match(await failure("inspect", game, intact, "--against", altered), new RegExp(`second recording does not play out.*Input ${at} is the first that differs`))

  // Without another tape the end is all that is known. No command goes on from it or saves anything.
  for (const args of [["replay"], ["fork", "--at", at, "--keys", "none", "--recorded", "--save", join(dir, "never")]]) {
    const [op, ...rest] = args
    assert.match(await failure(op, game, altered, ...rest), new RegExp(`Replay diverged from the recorded state.*${tape.length} inputs end in world hash ${ended}, and the recording names ${tape.finalHash}`))
    assert.ok(!readdirSync(dir).includes("never"))
  }
  // Only the promise is wrong, not an input.
  const claim = new Uint32Array(bytes.slice().buffer)
  claim[4] ^= 1
  assert.match(await failure("inspect", game, put("claim-" + project.name, reseal(claim)), "--against", intact), /The inputs and worlds are the same in every moment, so only the final hash is wrong/)

  // Damage that nobody sealed. An intact copy says where it is.
  const torn = bytes.slice(), last = torn.length - 8
  torn[last] ^= 1
  const bent = await failure("inspect", game, put("torn-" + project.name, torn), "--against", intact)
  assert.match(bent, /checksum does not match/)
  assert.match(bent, new RegExp(`first differs from the other at byte ${last}, in the run of inputs that starts at ${tape.length - (new Uint32Array(bytes.slice().buffer).at(-1) >>> 20) - 1}`))
  assert.match(await failure("inspect", game, put("short-" + project.name, bytes.slice(0, last)), "--against", intact), new RegExp(`checksum does not match.*ends at byte ${last} of ${bytes.length}`))
  for (const file of ["torn", "short"]) assert.match(await failure("replay", game, join(dir, `${file}-${project.name}`)), /checksum does not match/)
  assert.deepEqual(new Uint8Array(readFileSync(intact)), new Uint8Array(bytes), "nothing may change the parent")
}

/** Rules that changed since. Every command that replays names the first moment, not only inspect. */
async function rules() {
  const project = moth(), file = join(root, project.home, "src/moth.blood"), text = readFileSync(file, "utf8"), intact = join(folder(), "rules")
  writeFileSync(intact, playtest(await machine(project), { seed: 3, policy: 0 }).bytes)
  const { rules, track } = await json("inspect", project.home, intact, "--track", "passed"), scored = track.passed.values.indexOf(1)
  writeFileSync(file, change("            w.passed += 1", "            w.passed += 2")(text))
  for (const args of [["replay"], ["replay", "--target", "web"], ["fork", "--at", 1, "--keys", "none", "--recorded"]]) {
    const [op, ...rest] = args, said = await failure(op, project.home, intact, ...rest)
    // Only a replay without a player can take the name of that build.
    assert.equal(said.includes(`Add --rules ${rules}`), op === "replay" && !rest.length, said)
    assert.match(said, new RegExp(`Replay diverged.*Rules ${rules} still reproduce it.*first differ at moment ${scored}, where passed is 2 here and 1 under those rules`))
    assert.match(said, new RegExp(`\\./rend inspect .* --against ${rules} --fields passed`))
  }
}

/** A worker whose snapshot breaks in memory. Nothing may play on from a moment that the recording did not have. */
async function snapshots() {
  const copy = folder(), project = moth(), { home, name } = project, kept = join(copy, "kept"), file = join(copy, "run"), save = join(copy, "never")
  for (const path of ["rend", "workspace.blood", "package.lock", ".blood", "engine", "platform", "tools", "examples"]) {
    try { cpSync(join(root, path), join(copy, path), { recursive: true, mode: constants.COPYFILE_FICLONE, filter: path => !path.includes("node_modules") }) }
    catch (error) { if (error.code !== "ENOENT") throw error }
  }
  cpSync(join(root, home), join(copy, "games", name), { recursive: true })
  mkdirSync(join(copy, ".rend"))
  // The tool that reads commands is the same one. Only the recorder it builds is not.
  for (const path of ["toolchain", "projects"]) symlinkSync(join(root, ".rend", path), join(copy, ".rend", path))
  const run = async (...args) => (await exec(join(copy, "rend"), args.map(String), { cwd: copy, maxBuffer: 1 << 26 })).stdout
  const game = "./games/" + name, worker = join(copy, "tools/pixels/worker/branch.blood.in"), text = readFileSync(worker, "utf8")
  await run("playtest", game, "--policy", "dodger", "--seed", 3, "--save", file)
  const before = readFileSync(file), script = join(copy, "wait.json"), rest = ["--at", 60, "--keys", "left", "--recorded"]
  writeFileSync(script, '[{"keys":"none","ticks":5}]')
  await run("fork", game, file, ...rest, "--save", kept)
  const live = readFileSync(kept), { at } = JSON.parse(await run("inspect", game, file, "--at", 60, "--fields", "x", "--json"))
  const header = readFileSync(join(dirname(await headless(project)), "game.h"), "utf8")
  const type = layouts(header).get(name + "_World"), x = readFields(type).fields.find(field => field.path === "x")
  // The word that x reads.
  const word = Array.from({ length: type.size / 4 }, (_, i) => i).find(i => x.read(viewOf(new Uint8Array(Uint32Array.from({ length: type.size / 4 }, (_, n) => Number(n === i)).buffer))) === 1)
  assert.ok(word >= 0)
  for (const [part, index, says] of [["world", word, `Word ${word} of the world, x, is (\\S+), and the recording gives ${at.world.x}\\b`], ["notes", 0, "Word 0 of the notes is \\d+, and the recording gives \\d+"]]) {
    writeFileSync(worker, change("                moment.sum = moment_sum(run)\n", `                moment.sum = moment_sum(run)\n                moment.${part}[${index}] = moment.${part}[${index}] ^ 1\n`)(text))
    for (const args of [["fork", ...rest, "--save", save], ["replay", "--at", 60, "--practice", script, "--save", save]]) {
      const [op, ...more] = args, error = await run(op, game, file, ...more).then(() => assert.fail(`${op} went on from a damaged ${part}`), error => error)
      assert.deepEqual([error.code, error.stdout], [1, ""], error.stderr)
      assert.match(error.stderr, new RegExp(`The snapshot before input 60 is damaged\\. ${says}`))
    }
    assert.ok(!readdirSync(copy).includes("never"))
    assert.deepEqual([readFileSync(file), readFileSync(kept)], [before, live], "a failed branch must leave both files alone")
  }
}

const checks = { fields, moments, wide, edits, faults, numbers, rules, snapshots, many, games, why }
const [chosen] = process.argv.slice(2)
if (chosen) {
  try { await checks[chosen]() }
  finally { tidy() }
} else {
  // Replays block a process, so each check gets one of its own.
  await Promise.all(Object.keys(checks).map(name => exec(process.execPath, [fileURLToPath(import.meta.url), name], { maxBuffer: 1 << 26 }).then(
    ({ stdout }) => console.log(`ok ${name}${stdout.includes("took") ? ", " + stdout.trim().split("\n").at(-1) : ""}`),
    error => { console.error(`FAIL ${name}\n${error.stderr}`); process.exitCode = 1 })))
}

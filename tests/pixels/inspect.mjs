// node tests/pixels/inspect.mjs [CHECK]
// Checks ./rend inspect. Expected values come from raw words, forks and edits whose effect is known, never from the
// code that is being tested.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { readProject } from "../../tools/export/project.mjs"
import { fork, playtest } from "../../tools/pixels/agent.mjs"
import { condition, keyNames, plain, readFields, select, viewOf } from "../../tools/pixels/fields.mjs"
import { describe, inspect } from "../../tools/pixels/inspect.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { layouts } from "../../tools/pixels/world.mjs"
import { forget, moth, tidy } from "./moth.mjs"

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
  const read = path => { const [field] = select(fields, path); return plain(field.read(view), field.kind) }
  for (const [path, value] of [["tick", 4000000000], ["debt", -5], ["foes[1][2].x", -300], ["foes[1][2].kind", 200], ["foes[1][2].on", true], ["foes[0][0].on", false],
    ["wide", "18446744073709551615"], ["deep", -7], ["heat", 0.1], ["tiny[1]", -1], ["far", 2.5]]) assert.equal(read(path), value, path)
  assert.equal(fields.length, 2 + 6 * 3 + 2 + 1 + 4 + 1)

  const paths = pattern => select(fields, pattern).map(({ path }) => path)
  assert.deepEqual(paths("foes[1][0]"), ["foes[1][0].x", "foes[1][0].kind", "foes[1][0].on"])
  assert.deepEqual(paths("far, foes[*][2].x"), ["foes[0][2].x", "foes[1][2].x", "far"])
  assert.equal(paths("foes").length, 18)
  assert.deepEqual(paths("t*"), ["tick", "tiny[0]", "tiny[1]", "tiny[2]", "tiny[3]"])
  assert.throws(() => select(fields, "het"), /World has no field 'het'\. Did you mean heat\? It has tick, debt, foes, wide, deep, heat, tiny, far$/)
  assert.throws(() => select(fields, "foes[0][3].x"), /names run from foes\[0\]\[0\]\.x to foes\[1\]\[2\]\.x/)
  assert.throws(() => select(fields, "tick,"), /Name a field/)
  assert.deepEqual(Object.entries(readFields(type, 1).left), [["foes[0]", 2], ["foes", 1], ["tiny", 3]])

  const holds = (text, before = null) => condition(fields, text).holds(view, before)
  for (const text of ["debt < 0", "tick > 3999999999", "wide == 18446744073709551615", "wide > deep", "heat == 0.1", "far >= 2.5", "foes[1][2].on == true",
    "foes[1][2].on == 1", "debt==-5", "tick == 1 or debt < 0", "tick == 1 and debt < 0 or far == 2.5", "-6 < debt", "tiny[1] != tiny[0]"]) assert.ok(holds(text), text)
  for (const text of ["debt > 0", "wide == 18446744073709551614", "tick == 1 and far == 2.5", "far == 1 or tick == 1 and debt < 0", "tick changed"]) assert.ok(!holds(text), text)
  const old = Buffer.from(bytes)
  old[8 + 5 * 4 + 2] = 3
  const before = viewOf(new Uint8Array(old.buffer, old.byteOffset, 64))
  assert.deepEqual(["foes changed", "foes[1][2].kind changed", "foes[1][2].x changed", "tick changed"].map(text => holds(text, before)), [true, true, false, false])
  for (const [text, message] of [["debt = 3", /at '= 3'/], ["debt <", /Cannot read/], ["debt", /Cannot read/], ["1 < 2", /compares two numbers/], ["foes < 3", /18 numbers.*foes\[0\]\[0\]\.x/],
    ["", /Cannot read/], ["debt < 3 far > 1", /Cannot read/], ["process.exit() == 1", /Cannot read the condition at '\(\)/], ["debt < 1e3", /Cannot read/], ["5 changed", /Cannot read/], ["dept < 3", /Did you mean debt/]]) {
    assert.throws(() => condition(fields, text), message, text)
  }
}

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
  const text = describe(await inspect(project, bytes, { at: "200" }))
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
  assert.match(describe(never), /never holds at any of \d+ moments\.\n  passed runs from 0 to \d+/)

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
  assert.match(describe(same, {}), /The inputs are the same\.\nThe worlds never differ/)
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
  assert.match(describe(at), /trail has 7984 more entries\. See all with --fields 'trail' or one with --fields 'trail\[16\]'/)
  assert.ok(describe(at).length < 3000 && JSON.stringify(at).length < 4000)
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
  const { bytes, inputs } = playtest(await machine(project), { seed: 3, policy: 0 }), [name] = readdirSync(join(root, ".rend/pixels", project.name, "web"))
  const old = name.slice(0, 12), ask = question => inspect(project, bytes, question), expected = (await ask({ track: "passed,x" })).track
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
  assert.match(describe(moved), /Only B has fresh\.\n/)

  // Rules that trap still show where they part.
  writeFileSync(file, change("            w.passed += 1", "            w.passed = w.passed / (w.seed - 3)")(first))
  const trapped = await ask({ against: old })
  assert.deepEqual([trapped.worlds, trapped.sides[1].outcome, trapped.sides[1].inputs, trapped.sides[0].inputs], [null, "trapped", scored - 1, inputs])

  await assert.rejects(ask({ against: "0123456789ab" }), new RegExp(`No build of .* matches rules '0123456789ab'\\. These are left, newest first: .*${old}`))
  rmSync(join(root, ".rend/pixels", project.name, "web", name), { recursive: true })
  await assert.rejects(ask({ at: "5" }), /No build of .* left in .* reproduces it either\. Check out the rules that made it/)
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

const checks = { fields, moments, wide, edits, games, why }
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

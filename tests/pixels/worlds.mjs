// node tests/pixels/worlds.mjs [CHECK]
// Checks typed worlds. The game in docs/worlds.md is built from that page, then broken in the ways a game can
// break. The site's two games must play exactly as they do through their own player.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { createGame, INPUT_WORDS } from "../../platform/web/game.mjs"
import { readProject } from "../../tools/export/project.mjs"
import { fork, playtest, replay } from "../../tools/pixels/agent.mjs"
import { wasm } from "../../tools/pixels/build.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { pixelProject } from "../../tools/pixels/project.mjs"
import { playTrials } from "../../tools/pixels/worker.mjs"
import { layouts, locate, NOTES } from "../../tools/pixels/world.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), exec = promisify(execFile)
process.chdir(root)
mkdirSync(".rend/qa", { recursive: true })
const page = readFileSync("docs/worlds.md", "utf8"), made = []
const block = file => page.split(`\n\`${file}\`\n`)[1].match(/^\n```\w+\n([^]*?)\n```\n/)[1] + "\n"

/** The game on the page under its own name, after `edit` changed its rules. */
function moth(edit = text => text) {
  const home = mkdtempSync(join(root, ".rend/qa/world-")), name = `moth_${process.pid}_${made.length}`
  made.push(home, join(root, ".rend/workers", name), join(root, ".rend/pixels", name))
  mkdirSync(join(home, "src"))
  writeFileSync(join(home, "package.blood"), block("package.blood").replace("moth", name))
  writeFileSync(join(home, "src/moth.blood"), edit(block("src/moth.blood")).replace("namespace moth", "namespace " + name))
  const settings = JSON.parse(block("export.json"))
  return { name, home: relative(root, home), renderer: "draw", ...pixelProject(settings, "export.json", home) }
}
const change = (before, after) => text => {
  assert.equal(text.split(before).length, 2, `the page no longer has '${before}'`)
  return text.replace(before, after)
}
const facts = ({ outcome, inputs, metrics, hash }) => ({ outcome, inputs, metrics, hash })

/** One native batch must match a Wasm run of each seed. */
async function agrees(project, policy, count, ticks = 14400) {
  const [world, batch] = await Promise.all([machine(project), playTrials(project, { seed: 1, count, policy, ticks, rows: true })])
  const names = { running: "unfinished" }
  for (const row of batch.rows) {
    const { outcome, ...run } = facts(playtest(world, { seed: row.seed, policy: project.policies.indexOf(policy), limit: ticks }))
    assert.deepEqual(facts(row), { outcome: names[outcome] ?? outcome, ...run }, `${project.name} ${policy} seed ${row.seed}`)
  }
  assert.ok(new Set(batch.rows.map(row => row.hash)).size > 1, "different seeds should end in different worlds")
  return batch
}

async function example() {
  const project = moth(), world = await machine(project)
  const [still, dodger] = await Promise.all([agrees(project, "still", 60), agrees(project, "dodger", 60)])
  assert.ok(dodger.wins > still.wins + 10, "the page's bot should be worth copying")

  const { bytes, ...run } = playtest(world, { seed: 3, policy: 1 }), tape = world.codec.openTape(bytes), at = run.inputs >> 1
  assert.deepEqual(facts(replay(world, tape)), facts(run))
  const branch = fork(world, tape, { at, input: [1, 0, 0], policy: 1 }), child = world.codec.openTape(branch.bytes)
  assert.deepEqual(facts(replay(world, child)), facts(branch))
  // The same branch on a machine that never ran the parent's bot, so no note can have crossed over.
  assert.deepEqual(facts(fork(await machine(project), tape, { at, input: [1, 0, 0], policy: 1 })), facts(branch))

  // Another input under a correct checksum and the old final hash.
  const other = new world.codec.Tape(tape.seed, tape.profile)
  world.reset(tape.seed)
  for (let tick = 0; tick < tape.length; tick++) {
    const [keys] = tape.at(tick), used = tick === at ? keys ^ 1 : keys
    other.append(used, 0, 0)
    world.tick(used)
  }
  const wrong = world.codec.openTape(other.encode(world.s))
  assert.notEqual(wrong.finalHash, tape.finalHash)
  assert.throws(() => replay(world, { ...wrong, finalHash: tape.finalHash }), /diverged/)
  const torn = bytes.slice()
  torn[30] ^= 1
  assert.throws(() => world.codec.openTape(torn), /checksum/)

  // An edit to the rules must not replay an older recording.
  const heavier = await machine(moth(change("1 + rend.below(seed ^ 0x9a3d", "2 + rend.below(seed ^ 0x9a3d")))
  assert.throws(() => replay(heavier, tape), /diverged/)
}

/** The host's promise to a bot: it reads the world and changes only its notes. */
async function notes(project, policy) {
  const { instance: { exports: game } } = await WebAssembly.instantiate(readFileSync(await wasm(project, true)), {})
  game.__wasm_call_ctors()
  const words = game.rend_size() / 4, array = count => game.blood_alloc(count * 4, 16) >>> 0
  const [world, copy, output, plan] = [words, words, 16, NOTES].map(array)
  const view = (at, count) => new Uint32Array(game.memory.buffer, at, count)
  const step = (at, keys) => assert.equal(game.rend_advance(keys, 0, 0, 3, at, 1, at, 0, output, 16), 1)
  view(plan, NOTES).fill(0)
  assert.equal(game.rend_open(5, 0, 1, 0, world, 1, world, 0, output, 16), 1)
  const inputs = []
  let used = false
  for (let tick = 0; tick < 400; tick++) {
    const before = view(world, words).slice()
    inputs.push(game.rend_agent(world, 1, policy, plan, NOTES) >>> 0)
    assert.deepEqual(view(world, words), before, `${project.name}: the bot changed the world at tick ${tick}`)
    used ||= view(plan, NOTES).some(Boolean)
    step(world, inputs.at(-1))
  }
  assert.ok(used, `${project.name}: this policy should keep notes`)
  view(plan, NOTES).fill(0xffffffff)
  assert.equal(game.rend_open(5, 0, 1, 0, copy, 1, copy, 0, output, 16), 1)
  for (const keys of inputs) step(copy, keys)
  assert.deepEqual(view(copy, words), view(world, words), `${project.name}: a replay without the bot ended in another world`)
}

/** Every way a world can go wrong is named when the developer module is built. */
async function broken() {
  const refused = (message, ...edit) => assert.rejects(wasm(moth(change(...edit)), true), message)
  const reset = "w = World { seed }\n"
  await Promise.all([
    refused(/World has padding after lit, at byte 5\. .*u32/, "tick: u32 = 0,", "tick: u32 = 0, lit: bool = false,"),
    refused(/World has padding after lights\[0\]\.lit, at byte 29\./, "speed: i32 = 0, drop", "lit: bool = false, speed: i32 = 0, drop"),
    refused(/World\.outcome depends on what the memory held before the run\. reset must assign/, reset, "w = World { seed, outcome: w.outcome }\n"),
    refused(/Opening a run trapped in memory full of ones\. .*reads a field before it assigns it/, reset, "let next = w.passed * 1000\n        w = World { seed, passed: next - next }\n"),
    refused(/World\.passed depends on .* before the run/, reset, "let old = w.passed; w = World { seed, passed: old }\n"),
    // Blood itself keeps a bot out of the world.
    refused(/failed/, "notes[0] = 1 + safest(w).to_u32()", "w.passed = 1"),
  ])
}

/** A world larger than the first guess of the native worker, with fields of every size. */
async function large() {
  const project = moth(text => change("    x: i32 = 160,", "    x: i32 = 160, small: [u8; 4] = [7; 4], wide: u64 = 1, on: [bool; 4] = [true; 4], half: [u16; 2] = [3; 2], trail: [i32; 3000] = [0; 3000],")(
    change("        w.tick += 1\n", "        w.tick += 1\n        w.wide += w.tick.to_u64() << 30\n        w.small[2] = (w.tick & 255).to_u8()\n        w.on[1] = !w.on[1]\n        w.half[1] = 0xfffe\n        w.trail[w.tick.to_u64()] = 0 - w.x\n")(text)))
  await agrees(project, "dodger", 12)
}

function names() {
  const guard = (type, size, align) => `_Static_assert(sizeof(${type}) == ${size}, "");\n_Static_assert(_Alignof(${type}) == ${align}, "");\n`
  const header = "typedef uint8_t g_Kind;\ntypedef struct g_Foe {\n    int32_t x;\n    g_Kind kind;\n    bool on[2];\n} g_Foe;\n" + guard("g_Foe", 8, 4) +
    "typedef struct g_World {\n    uint32_t tick;\n    g_Foe foes[2][3];\n    double far;\n} g_World;\n" + guard("g_World", 64, 8)
  const world = layouts(header).get("g_World")
  for (const [byte, expected] of [[0, { field: "tick" }], [4, { field: "foes[0][0].x" }], [8, { field: "foes[0][0].kind" }],
    [10, { field: "foes[0][0].on[1]" }], [11, { after: "foes[0][0].on" }], [51, { after: "foes[1][2].on" }],
    [52, { after: "foes" }], [63, { field: "far" }]]) assert.deepEqual(locate(world, byte), expected, `byte ${byte}`)
  // A layout that disagrees with the compiler's own numbers is not used.
  assert.equal(layouts(header.replace("== 64", "== 72")).get("g_World"), undefined)
  assert.equal(layouts(header.replace("double far", "g_Odd far")).get("g_World"), undefined)
}

function projects() {
  const settings = JSON.parse(block("export.json"))
  const refused = (extra, message) => assert.throws(() => pixelProject({ ...settings, ...extra }, "export.json", root), message)
  refused({ words: 9 }, /unsupported setting 'words'/)
  refused({ audio: { rate: 8000 } }, /unsupported setting 'audio'/)
  refused({ tape: { magic: ["ONE1", "TWO2"] } }, /exactly one tape magic/)
}

/** The website's player and a typed session, one tick at a time under the same buttons. */
async function twin(name, policy) {
  const project = readProject(name), dir = mkdtempSync(join(root, ".rend/qa/twin-"))
  made.push(dir)
  await exec("./tools/build-wasm", [name + ".frame", join(dir, "site.wasm")])
  const [site, world] = await Promise.all([createGame(readFileSync(join(dir, "site.wasm")), { largeAtlas: true }), machine(project, true)])
  const input = new Uint32Array(INPUT_WORDS)
  const say = (op, ticks, arg, call = "step") => {
    input.set([2, ticks, op, arg, 0, 0, 0xffffffff, 0])
    const out = site[call](input).slice()
    input.set(out.subarray(0, 32), 8)
    return out
  }
  let random = 7, frames = 0
  for (const seed of [0, 1, 99]) for (const bot of [true, false]) {
    say(4, 0, seed)
    if (bot) say(13, 0, 1)
    else if (input[16]) say(13, 0, 0)
    world.reset(seed)
    for (let tick = 0; tick < 6000 && world.outcome() === "running"; tick++) {
      let keys
      if (bot) keys = world.agent(policy)
      else {
        if (tick % 8 === 0) random = Math.imul(random, 1664525) + 1013904223 >>> 0
        keys = random >>> 8 & project.keys
        say(14, 0, keys)
      }
      const drawn = tick % 50 === 0, theirs = say(0, 1, 0, drawn ? "frame" : "step")
      world.tick(keys)
      const { points, distance, hearts } = world.observe(), when = `${name} seed ${seed} tick ${tick}`
      assert.deepEqual([points, distance, hearts, world.outcome()],
        [theirs[2], theirs[5], theirs[4], ["running", "loss", "win"][theirs[3]]], when)
      assert.equal(theirs[29], keys, when)
      if (!drawn) continue
      const frame = world.draw()
      assert.deepEqual([frame[0], frame[1], frame[32], frame[36], frame[37]], [4, theirs[1], theirs[32], 960, 540], when)
      assert.ok(Buffer.from(frame.slice(40).buffer).equals(Buffer.from(theirs.slice(40, 40 + 12 * theirs[32]).buffer)), when + " drew another picture")
      frames++
    }
    assert.notEqual(world.outcome(), "running")
  }
  site.destroy()
  return frames
}

async function refusals() {
  const fails = (...args) => assert.rejects(exec("./rend", args), error => error.code === 1 &&
    /driftline has no player here yet\. Use \.\/rend playtest, replay, fork or test/.test(error.stderr), args.join(" "))
  await Promise.all([fails("run", "driftline"), fails("dev", "driftline", "--target", "web", "--no-open"),
    fails("export", "driftline", "--version", "1", "--targets", "web")])
}

const checks = {
  names, projects, example, broken, large, refusals,
  notes: async () => { await notes(moth(), 1); await notes(readProject("foxfire"), 2); await notes(readProject("driftline"), 4) },
  driftline: async () => { for (const policy of readProject("driftline").policies) await agrees(readProject("driftline"), policy, 12) },
  foxfire: async () => { for (const [policy, count] of [["idle", 12], ["survivor", 12], ["bot", 6]]) await agrees(readProject("foxfire"), policy, count) },
  twins: async () => { for (const [name, policy] of [["driftline", 2], ["foxfire", 2]]) assert.ok(await twin(name, policy) > 100) },
}
const [chosen] = process.argv.slice(2)
if (chosen) {
  try { await checks[chosen]() }
  finally { for (const dir of made) rmSync(dir, { recursive: true, force: true }) }
} else {
  // Playing blocks a process, so each check gets one of its own.
  const left = Object.keys(checks)
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let name; (name = left.shift());) {
      await exec(process.execPath, [fileURLToPath(import.meta.url), name], { maxBuffer: 1 << 26 }).then(() => console.log(`ok ${name}`),
        error => { console.error(`FAIL ${name}\n${error.stderr}`); process.exitCode = 1 })
    }
  }))
}

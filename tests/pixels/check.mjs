// node tests/pixels/check.mjs [PART]
// Breaks two small games in one way each and expects ./rend check to find that and nothing else. The typed one is the
// Moth of docs/worlds.md and the other one is lamp/lamp.blood, which draws its own pixels.
import { assess } from "./assess.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { fromModule, machine } from "../../tools/pixels/machine.mjs"
import { replay } from "../../tools/pixels/agent.mjs"
import { wasm } from "../../tools/pixels/build.mjs"
import { checkText as explain, range } from "./assessment-reference.mjs"
import { flashes } from "./flash-reference.mjs"
import { policyNumber } from "../../tools/pixels/press.mjs"
import { gameProject } from "../../tools/pixels/project.mjs"
import { forget, moth as example, tidy, unique } from "./moth.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
process.chdir(root)
const change = (...edits) => text => edits.reduce((text, [before, after]) => {
  assert.equal(text.split(before).length, 2, `the game no longer has '${before}'`)
  return text.replace(before, after)
}, text)

// Run successive edits in one private compiler cache per game. Each
// fixture still has its own source folder and each check runs afresh.
// No other process can reuse or remove this run's worker directories.
const mothName = unique("moth"), lampName = unique("lamp")
const moth = (edit, settings) => example(edit, settings, mothName)

function lamp(edit = text => text, settings = {}) {
  mkdirSync(join(root, ".rend/qa"), { recursive: true })
  const home = mkdtempSync(join(root, ".rend/qa/lamp-")), name = lampName
  forget(home, join(root, ".rend/workers", name), join(root, ".rend/pixels", name))
  mkdirSync(join(home, "src"))
  writeFileSync(join(home, "package.blood"), `Package { name: "${name}", caps: [], deps: [Dep { name: "rend" }] }\n`)
  writeFileSync(join(home, "src/lamp.blood"), edit(readFileSync(join(root, "tests/pixels/lamp/lamp.blood"), "utf8")).replace("namespace lamp", "namespace " + name))
  const raw = { renderer: "pixels", id: "org.example.lamp", title: "Lamp", display: "Lamp",
    description: "Catch the light in the middle with Space.", width: 160, height: 90, words: 6, keys: 8, bindings: { Space: 8 },
    policies: ["steady", "hasty"], metrics: { caught: "sum" }, ...settings }
  writeFileSync(join(home, "export.json"), JSON.stringify(raw))
  forget(join(root, ".rend/recorders", name))
  return { name, home: relative(root, home), renderer: "pixels", ...gameProject(raw, "export.json", home) }
}

/** Every finding must come from this check, and its recordings must replay unless they show a trap. */
async function expect(project, id, message, { stops = false, count = 1 } = {}) {
  // A replay must open a recording produced by this case.
  const output = join(root, ".rend/check", project.name)
  forget(output)
  rmSync(output, { recursive: true, force: true })
  const report = assess("check", project), text = explain(report)
  const broken = report.checks.filter(({ status }) => status === "broken").map(({ id }) => id)
  assert.deepEqual(broken, id ? [id] : [], text)
  assert.equal(report.passed, !id)
  assert.match(text, /does not mean it is good|BROKEN/)
  for (const { status, tried, unchecked, title } of report.checks) {
    if (status === "clear") assert.ok(tried.length, `${title} is clear without having tried anything`)
    if (status === "not checked") assert.ok(unchecked.length, `${title} does not say why it was not checked`)
  }
  if (!id) return report
  const { findings } = report.checks.find(check => check.id === id)
  assert.equal(findings.length, count, text)
  assert.match(findings[0].problem, message)
  assert.ok(findings.every(({ sure, commands }) => sure && commands.length), text)
  for (const command of findings.flatMap(({ commands }) => commands)) {
    const file = command.match(/^\.\/rend replay \S+ (\S+)/)?.[1]
    if (!file) { assert.match(command, /^\.\/rend playtest \S+ --policy \S+/); continue }
    const world = await machine(project), play = () => replay(world, world.codec.openTape(readFileSync(file)))
    if (stops) assert.throws(play)
    else play()
  }
  return report
}

const over = ["if w.outcome != 0 { return }\n", "if w.outcome != 0 { w.passed += 1; return }\n"]
const parts = {
  async healthy() {
    const [typed, pixels] = await Promise.all([expect(moth()), expect(lamp())])
    const status = ({ checks }) => Object.fromEntries(checks.map(({ id, status }) => [id, status]))
    for (const report of [typed, pixels]) assert.ok(Object.values(status(report)).every(status => status === "clear"))
    assert.match(typed.checks.find(({ id }) => id === "flash").tried.join(" "), /frames drawn.* Its quads were drawn on the CPU/)
  },
  async bare() {
    // Without policies nobody knows who won, but a run can still be repeated, drawn and mashed.
    const { checks } = await expect(lamp(undefined, { policies: [], metrics: {} }))
    assert.deepEqual(checks.filter(({ status }) => status === "clear").map(({ id }) => id), ["same", "flash", "trap"])
  },
  async ends() {
    await expect(moth(change(over)), "end", /still changes the world after the run is over\. World\.passed .*It kept changing/)
    // Lights stop falling until a key was pressed.
    const waits = change(["        w.tick += 1\n", "        if w.tick == 0 && input.keys == 0 { return }\n        w.tick += 1\n"], ["if policy == 1 { return 0 }", "if policy == 0 { return LEFT }"])
    await expect(moth(waits), "end", /100 of 100 runs never end when nobody presses anything/)
    const report = await expect(moth(waits, { waits: "The moth sleeps until you wake it." }))
    assert.ok(report.checks[0].notes.some(note => note.includes("sleeps until you wake it")))
    const stuck = await expect(moth(change(["w.outcome = 2\n", "w.passed = 0\n                w.lights[i].y = 0\n"], ["if w.tick == LONG { w.outcome = 1 }", ""]), { waits: "It never ends." }), "end", /No policy finishes any of/)
    assert.equal(stuck.checks[1].status, "not checked")
  },
  async winnable() {
    await expect(moth(change(["if w.tick == LONG { w.outcome = 1 }", "if w.tick == LONG { w.outcome = 2 }"])), "win", /Not shown to be winnable/)
  },
  async thoughtless() {
    // Only a moving moth is hit, and one that hardly moves wins too often as well.
    await expect(moth(change(["if apart(w.lights[i].x, w.x) < REACH {", "if input.keys != 0 && apart(w.lights[i].x, w.x) < REACH {"])), "idle", /Doing nothing wins 100 of 100 runs/, { count: 2 })
  },
  async same() {
    await expect(lamp(change(["    s[SPARE] = 0\n", ""], ["    s[TICK] += 1\n", "    s[TICK] += 1\n    s[SPARE] += 1\n"])), "same", /something of an earlier run is left/)
    await expect(lamp(change(["    s[SPARE] = 0\n", "    s[SPARE] = if std.os.target() is .Wasm { 1 } else { 0 }\n"])), "same", /differs between the native build/)
    await expect(moth(change(["w = World { seed }\n", "let old = w.passed; w = World { seed, passed: old }\n"])), "same", /World\.passed depends on what the memory held/)
  },
  async odds() {
    const easier = change(["w = World { seed }\n", "w = World { seed, ease: profile }\n"], ["outcome: u32 = 0,", "outcome: u32 = 0, ease: u32 = 0,"],
      ["w.lights[i].x, w.x) < REACH {", "w.lights[i].x, w.x) < REACH - 2 * w.ease.to_i32() {"], ["    fn outcome(w: Self)", "    fn profile(w: Self) -> u32 { w.ease }\n    fn outcome(w: Self)"])
    const tape = { magic: ["MOT1"], extension: "moth", profile: 3 }
    await expect(moth(easier, { tape }), "odds", /Profile \d changes the odds and export\.json does not say so/)
    const { checks } = await expect(moth(easier, { tape, odds: { 3: "Each step makes the moth smaller." } }))
    const { profiles } = checks.find(({ id }) => id === "odds")
    assert.ok(profiles.some(({ value, wins: [before, after] }) => value === 3 && after > before))
    // A full-width profile, like Riftfall's dungeon save, can use bit 31.
    // Both a single set bit and its comparison profile must stay unsigned.
    const top = text => change(["2 * w.ease.to_i32()", "6 * (w.ease >> 31).to_i32()"])(easier(text))
    const wide = await expect(moth(top, {
      tape: { ...tape, profile: 0xffffffff }, odds: { 2147483648: "The top bit shrinks the moth." },
    }))
    assert.ok(wide.checks.find(c => c.id === "odds").profiles.some(p => p.value === 0x80000000 && p.changed))
    // Half a description is not enough.
    await expect(moth(easier, { tape, odds: { 1: "A little smaller." } }), "odds", /Profile 2 changes the odds/)
    for (const odds of [{ 4: "Outside" }, { 0: "Nothing" }, { 1: "" }, ["x"]]) assert.throws(() => moth(undefined, { tape, odds }), /odds/)
  },
  async flashing() {
    const strobe = rate => change(["let back: u32 = 0x141832", `let back: u32 = if s[TICK] / ${rate} % 2 == 0 { 0x141832 } else { 0xd0d0d0 }`])
    await expect(lamp(strobe(6)), "flash", /more than three flashes in a second/)
    await expect(lamp(strobe(12))) // two and a half a second
  },
  async packets() {
    // The same for a game whose packets need a picture first.
    const blink = rate => change(["h: 180 }, 0x141832ff)", `h: 180 }, if w.tick / ${rate} % 2 == 0 { 0x141832ff } else { 0xd0d0d0ff })`])
    const report = await expect(moth(blink(6)), "flash", /more than three flashes in a second/)
    assert.match(report.checks.find(({ id }) => id === "flash").findings[0].commands[0], /--at \d+(,\d+){11} --sheet FILE\.png$/)
    await expect(moth(blink(12)))
  },
  async material() {
    const own = (text, settings = { renderer: "stage", presentation: { fragment: ["@engine/shaders/draw.frag", "own.frag"] } }) => {
      const project = moth(undefined, settings)
      writeFileSync(join(root, project.home, "own.frag"), text)
      return project
    }
    const pulse = rate => `void main() {\n    oColor = vec4(vec3(step(0.5, fract(uTime * ${rate}))), 1.0);\n}\n`
    await expect(own(pulse("5.0")), "flash", /more than three flashes in a second/)
    const calm = await expect(own(pulse("2.5")))
    assert.match(calm.checks.find(({ id }) => id === "flash").tried.join(" "), /Its shaders ran without a browser on the 20,736 pixels of 320 x 180/)
    // What cannot be drawn is not called clear, and the rest is still checked.
    const refused = await expect(own("void main() {\n    switch (vKind) { default: oColor = vColor; }\n}\n"))
    assert.deepEqual(refused.checks.filter(({ status }) => status !== "clear").map(({ id }) => id), ["flash"])
    assert.match(refused.checks.find(({ id }) => id === "flash").unchecked.join(" "), /own\.frag:2: Rend cannot draw switch/)
    // A game with quads can bring a material too. The CPU refuses this one, at least for its switch, so Chromium draws it.
    const covered = change(["0x141832ff)\n", "0x141832ff)\n        c.material(0, rend.area(0, 0, WIDTH, 180), 0)\n"])
    const water = body => {
      const project = moth(covered, { presentation: { fragment: ["own.frag"] } })
      writeFileSync(join(root, project.home, "own.frag"), `vec4 material(int which, vec2 uv, uint data, vec2 effects) {\n    ${body}\n}\n`)
      return project
    }
    const waves = rate => water(`float on = 0.0; switch (which) { default: on = step(0.5, fract(uTime * ${rate})); } return vec4(vec3(on), 1.0);`)
    const flash = ({ checks }) => checks.find(({ id }) => id === "flash")
    const unchecked = async (project, why) => {
      const report = await expect(project)
      assert.deepEqual(report.checks.filter(({ status }) => status !== "clear").map(({ id, status }) => [id, status]), [["flash", "not checked"]])
      assert.match(flash(report).unchecked.join(" "), why)
    }
    // Without the browser the flashing is listed as not checked, and the rest still runs.
    const before = process.env.PLAYWRIGHT_BROWSERS_PATH
    process.env.PLAYWRIGHT_BROWSERS_PATH = join(root, ".rend/qa/no-browsers")
    try { await unchecked(waves("5.0"), /Chromium could not draw own\.frag either\. \S/) } finally {
      if (before === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH
      else process.env.PLAYWRIGHT_BROWSERS_PATH = before
    }
    // The all-headless suite also runs on machines without Playwright.
    // Request material explicitly or use check-pixels --live to exercise WebGL.
    if (!only && !process.argv.includes("--browser")) return
    const drawn = /so Chromium \d\S* with WebGL on \S.* drew its quads\. The measurement read 20,736 pixels of each picture/
    const fast = await expect(waves("5.0"), "flash", /more than three flashes in a second/)
    assert.match(flash(fast).tried.join(" "), drawn)
    const still = await expect(waves("2.5"))
    assert.equal(flash(still).status, "clear", flash(still).unchecked.join(" "))
    assert.match(flash(still).tried.join(" "), drawn)
    assert.doesNotMatch(flash(still).tried.join(" "), /on the CPU/)
    await unchecked(water("switch (which) { default: return nothing; }"), /Chromium could not draw own\.frag either\. A shader does not compile\. .*line 2 of own\.frag.*nothing/)
  },
  async traps() {
    await expect(moth(change(["        w.tick += 1\n", "        w.tick += 1\n        if input.x == 319 && input.y == 179 { w.passed = w.passed - 100000 }\n"])), "trap", /trapped at seed/, { stops: true })
    // Refusing a key that the project allows.
    await expect(lamp(change(["(keys != 0 && keys != SPACE)", "(keys & ~(SPACE | 1)) != 0 || keys == SPACE | 1"]), { keys: 9, bindings: { Space: 8, KeyA: 1 } }), "trap", /refused its own input/, { stops: true })
  },
  meter() {
    const W = 320, H = 180
    // `paint` gives the color of a place in a frame. The answer is the first tick that fails.
    const run = (paint, frames = 180) => {
      const look = flashes({ width: W, height: H }), picture = new Uint8Array(W * H * 4)
      for (let tick = 0; tick < frames; tick++) {
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) picture.set(paint(x, y, tick), 4 * (y * W + x))
        const found = look(picture)
        if (found) return found
      }
    }
    const black = [0, 0, 0], white = [255, 255, 255], on = (tick, half) => Math.floor(tick / half) % 2
    assert.equal(run((x, y, t) => on(t, 5) ? white : black)?.kind, "general")
    assert.equal(run((x, y, t) => on(t, 10) ? white : black), undefined, "three flashes a second are allowed")
    assert.equal(run((x, y, t) => on(t, 1) ? white : black)?.kind, "general")
    // A tenth of the luminance is the limit, and only when the darker side is below 0.8.
    assert.equal(run((x, y, t) => on(t, 5) ? [80, 80, 80] : black), undefined)
    assert.equal(run((x, y, t) => on(t, 5) ? white : [232, 232, 232]), undefined)
    // A quarter of a 341 by 256 area is about 46 by 46 pixels here.
    assert.equal(run((x, y, t) => x < 40 && y < 40 && on(t, 5) ? white : black), undefined)
    assert.equal(run((x, y, t) => x >= 100 && x < 155 && y >= 60 && y < 115 && on(t, 5) ? white : black)?.kind, "general")
    // Red counts even when it is hardly brighter.
    assert.equal(run((x, y, t) => on(t, 5) ? [150, 0, 0] : [60, 60, 60])?.kind, "red")
    assert.equal(run((x, y, t) => on(t, 5) ? [60, 60, 90] : [60, 60, 60]), undefined)
    // It says where it looks, and nothing else matters. So a host may leave the other pixels out.
    const { xs, ys } = flashes({ width: W, height: H }).spots, read = (x, y) => xs.includes(x) && ys.includes(y)
    assert.ok(new Set(xs).size < W && new Set(ys).size < H)
    assert.equal(run((x, y, t) => !read(x, y) && on(t, 5) ? white : black), undefined)
    assert.deepEqual(run((x, y, t) => read(x, y) && on(t, 5) ? white : black), run((x, y, t) => on(t, 5) ? white : black))
    // A bright bar that sweeps past crosses each place once a second.
    assert.equal(run((x, y, t) => Math.abs(x - t * 5 % W) < 20 ? white : black), undefined)
  },
  async players() {
    const project = moth(), bytes = readFileSync(await wasm(project, "press"))
    const HOLD = 0x80000000, STUMBLE = 0x40000000, RANDOM = 0x20000000, SWEEP = 0x20000001
    const numbers = { wait: -1, glide: 0, "+hold0": HOLD, "+hold5": HOLD + 5, "+hold2147483648": -1, "+random": RANDOM, "+sweep": SWEEP, "+stumble-glide": STUMBLE, "+stumble-wait": -1 }
    for (const [name, number] of Object.entries(numbers)) assert.equal(policyNumber(["glide"], name), number, name)
    // Made by the JavaScript that once repeated press.blood. worker_tests.blood expects the same in machine code, so a
    // change to the players must change both on purpose.
    let hash = 2166136261, own = 0
    for (const [keys, width, height] of [[1, 1, 1], [0x25, 320, 180], [0x7fffffff, 3, 7], [0xffffffff, 4096, 4095]]) {
      const world = await fromModule({ ...project, keys, width, height }, bytes)
      for (const policy of [0, RANDOM - 1, RANDOM, SWEEP, STUMBLE, STUMBLE + 1, HOLD, HOLD + 5, 0xffffffff]) {
        for (const seed of [0, 1, 2, 3, 4, 5, 0x7fffffff, HOLD, 0xffffffff]) {
          for (const tick of [0, 1, 31, 32, 33, 63, 64, 4095, 216000, 0x7fffffff, HOLD, 0xffffffff]) {
            const input = world.press(policy, seed, tick)
            if (!input) own++
            for (const word of input ? [1, ...input] : [0, 0, 0, 0]) hash = Math.imul(hash ^ word, 16777619) >>> 0
          }
        }
      }
      if (keys !== 0x25) continue
      for (const [policy, seed, tick, expected] of [
        [RANDOM, 1, 0, [36, 319, 52]], [RANDOM, 1, 31, [0, 133, 0]], [RANDOM, 5, 31, [5, 0, 0]], [RANDOM, 5, 32, [0, 319, 179]], [RANDOM, 5, 4095, [33, 319, 47]],
        [SWEEP, 1, 0, [0, 319, 52]], [SWEEP, 1, 31, [37, 190, 87]], [SWEEP, 5, 32, [0, 0, 11]],
        [STUMBLE, 1, 0, [36, 319, 52]], [STUMBLE + 1, 1, 31, [0, 133, 0]], [STUMBLE, 1, 32], [STUMBLE, 5, 0], [0, 1, 0], [HOLD + 5, 1, 9, [5, 0, 0]],
      ]) {
        const input = world.press(policy, seed, tick)
        assert.deepEqual(input && [...input], expected, `player ${policy} on seed ${seed} at tick ${tick}`)
      }
      assert.equal(world.press(HOLD, 1, 0), world.press(SWEEP, 1, 1), "every press uses the same array")
    }
    assert.deepEqual([hash, own], [3680525754, 1496])
  },
  numbers() {
    const [low, high] = range(0, 200)
    assert.ok(low === 0 && high > 0.018 && high < 0.02)
    assert.ok(range(20, 200)[0] > 0.05 && range(12, 200)[0] < 0.05)
  },
  async order() {
    // A server says numbers that rise, and the game subtracts the last one from each. In every recording they come in their order.
    const hears = (rule, draws = "") => moth(text => text.replace("    fn step(mut w: Self", `    fn receive(mut w: Self, kind: u32, words: [u32]) {
        if kind != 16 || words.len() != 1 { return }
        ${rule}
        w.last = words[0]
    }
    fn step(mut w: Self`).replace(/pub struct World \{/, "pub struct World {\n    last: u32 = 0, grew: u32 = 0,").replace(/(fn draw\(.*\{\n)/, `$1${draws}`), { messages: { words: 4, queue: 4 } })
    const SUBTRACTS = "w.grew = words[0] - w.last", GUARDS = `if words[0] < w.last { return }\n        ${SUBTRACTS}`
    /** A recording of this many ticks with a message in every `each`. */
    async function record(game, { ticks = 400, each = 20, seed = 7 } = {}) {
      const world = await machine(game), tape = new world.codec.Tape(seed, 0)
      world.reset(seed)
      for (let i = 0; i < ticks; i++) { const input = [0, 0, 0, !each || i % each ? undefined : Uint32Array.of(16, 1, i + 5)]; tape.append(...input); world.tick(...input) }
      const bytes = tape.encode(world.s)
      replay(world, world.codec.openTape(bytes))
      const file = join(game.home, `run-${seed}`)
      writeFileSync(file, bytes)
      return file
    }
    const look = (game, files = []) => {
      forget(join(root, ".rend/check", game.name))
      const report = assess("check", game, files)
      return { text: explain(report), ...report.checks.find(({ id }) => id === "order") }
    }

    const good = hears(GUARDS), run = await record(good)
    assert.equal(look(good).unchecked.length, 1, "without a recording it says so")
    const clear = look(good, [run])
    assert.deepEqual([clear.status, clear.findings.length, clear.tried.length, clear.unchecked.length], ["clear", 0, 1, 0], clear.text)
    const silent = look(good, [await record(good, { ticks: 60, each: 0 })])
    assert.deepEqual([silent.status, silent.unchecked], ["not checked", ["run-7 has no message of the game's own."]])

    // Two recordings show the fault, and what is kept of each stops at the same place when it is played again.
    const bad = hears(SUBTRACTS), broken = look(bad, [await record(bad), await record(bad, { seed: 99 })])
    assert.deepEqual([broken.status, broken.findings.length], ["broken", 2], broken.text)
    for (const { problem, commands: [command] } of broken.findings) {
      const [, file] = command.match(/^\.\/rend replay \S+ (\S+)$/), again = await machine(bad), tape = again.codec.openTape(readFileSync(file))
      assert.equal(tape.seed, problem.includes("run-99") ? 99 : 7)
      assert.throws(() => replay(again, tape), WebAssembly.RuntimeError)
      assert.match(problem, new RegExp(`input ${tape.length - 1}\\.`))
    }
    // A picture that fails in a single tick of a kind is found as well, whether that is even or odd.
    for (const half of [0, 1]) {
      const blind = hears(GUARDS, `        if w.last == 25 && w.tick % 2 == ${half} && w.grew != 20 { c.page(99) }\n`)
      assert.equal(look(blind, [await record(blind)]).status, "broken", `ticks with ${half}`)
    }
  },
  command() {
    const run = (...args) => {
      try { return { code: 0, out: execFileSync("./rend", ["check", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) } }
      catch ({ status, stdout, stderr }) { return { code: status, out: stdout, err: stderr } }
    }
    const { code, out } = run("quiver", "--json"), report = JSON.parse(out)
    assert.equal(code, report.passed ? 0 : 1)
    assert.ok(report.passed, "Quiver should pass")
    assert.equal(report.format, 1)
    assert.ok(!("score" in report) && /does not mean the game is good/.test(report.meaning))
    for (const args of [[], ["quiver", "--trials", "3"], ["nothing"], ["quiver", "file"]]) assert.match(run(...args).err ?? "", /^rend: /)
  },
}

const [only] = process.argv.slice(2).filter(arg => arg !== "--browser")
if (only && !parts[only]) throw Error(`Choose ${Object.keys(parts).join(", ")}`)
try {
  for (const name of only ? [only] : Object.keys(parts)) {
    try { await parts[name](); console.log(`ok ${name}`) }
    catch (error) { console.error(`FAIL ${name}`, error); process.exitCode = 1 }
  }
} finally { tidy() }

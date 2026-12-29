// node tests/pixels/tune.mjs [PART...]
// Asks ./rend tune for goals whose answers are known. The odds of coin/coin.blood follow from its constants, so every
// answer can be judged without playing it. Without a name, three processes share the work.
import { assess } from "./assess.mjs"
import assert from "node:assert/strict"
import { execFile, execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { readGame } from "../../tools/export/project.mjs"
import { replay } from "../../tools/pixels/agent.mjs"
import { findKnobs, withPatch, withTables, withValues, writePatch } from "../pixels/knobs-reference.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { gameProject } from "../../tools/pixels/project.mjs"
import { sources } from "../../tools/pixels/sources.mjs"
import { estimate, tuneText as explain, readGoal, readPlan } from "./assessment-reference.mjs"
import { playTrials } from "../../tools/pixels/worker.mjs"
import { forget, moth, tidy, unique } from "./moth.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
process.chdir(root)

// Same package in a fresh source folder each time. Only this process
// uses its compiler cache. Each goal, patch and proof still runs anew.
const coinName = unique("coin")
function coin(extra = {}) {
  mkdirSync(join(root, ".rend/qa"), { recursive: true })
  const home = mkdtempSync(join(root, ".rend/qa/coin-")), name = coinName
  // Previous goals may have written patches. A goal already met must leave no output.
  rmSync(join(root, ".rend/tune", name), { recursive: true, force: true })
  forget(home, ...["workers", "pixels", "tune"].map(folder => join(root, ".rend", folder, name)))
  mkdirSync(join(home, "src"))
  writeFileSync(join(home, "package.blood"), `Package { name: "${name}", caps: [], deps: [Dep { name: "rend" }] }\n`)
  const files = { "coin.blood": readFileSync(join(root, "tests/pixels/coin/coin.blood"), "utf8"), ...extra }
  for (const [file, text] of Object.entries(files)) writeFileSync(join(home, "src", file), text.replace("namespace coin", "namespace " + name))
  const raw = { renderer: "pixels", id: "org.example.coin", title: "Coin", display: "Coin",
    description: "Press Space on the cue.", width: 32, height: 18, words: 5, keys: 8, bindings: { Space: 8 },
    policies: ["steady", "clumsy", "sleeper"], metrics: { ticks: "sum" } }
  writeFileSync(join(home, "export.json"), JSON.stringify(raw))
  forget(join(root, ".rend/recorders", name))
  return { name, home: relative(root, home), renderer: "pixels", ...gameProject(raw, "export.json", home) }
}

const source = project => readFileSync(join(root, project.home, "src/coin.blood"), "utf8")
/** Tunes a game, which must stay as it was, and requires the report to be readable. */
async function ask(project, goals, knobs) {
  const before = [...sources(project).files], report = assess("tune", project, [
    ...goals.flatMap(text => ["--goal", text]), ...knobs.flatMap(text => ["--knob", text]),
  ])
  assert.deepEqual([...sources(project).files], before, "tune edited the game")
  const text = explain(report)
  for (const answer of report.answers) assert.ok(text.includes(answer.commands.apply))
  for (const { values, runs, played } of report.tried ?? []) assert.ok(played === runs, `${values} counted ${played} runs of ${runs} seeds`)
  return { ...report, text }
}

const parts = {
  parsing() {
    const project = coin(), knob = (...texts) => findKnobs(project, texts)
    assert.deepEqual(knob("HARD:0..500", "LUCK:100..200/50", "TINT:1..90").map(({ now, step, line }) => [now, step, line]), [[100, 5, 7], [800, 50, 8], [0x141832, 1, 14]])
    for (const [text, message] of [["MISSING:1..2", /has no constant 'MISSING'\. It has EASY, HARD, LUCK/], ["ARD:1..2", /It has HARD$/], ["NAME:1..2", /is str\. Only whole-number/],
      ["EASY", /is no knob/], ["EASY:5..5", /must go up/], ["EASY:-5..5", /does not fit u32/]]) assert.throws(() => knob(text), message)
    assert.throws(() => knob("EASY:1..2", "EASY:1..3"), /once/)
    assert.throws(() => knob(), /at least one constant/)
    const twice = coin({ "other.blood": "namespace coin.other\n\npriv const EASY: u32 = 3\n" })
    assert.throws(() => findKnobs(twice, ["EASY:1..2"]), /'EASY' is declared twice, in .*coin\.blood:6 and .*other\.blood:3/)
    // A constant made from a knob follows it. Names in comments and texts do not.
    const text = withTables(project, knob("EASY:1..2")).edits.get(join(project.home, "src/coin.blood"))
    assert.match(text, /fn LUCK\(\) -> u32 \{ EASY\(\) - HARD \}/)
    assert.match(text, /else \{ LUCK\(\) \}/)
    assert.match(text, /\/\/ EASY in a comment is no second constant, nor is "const EASY: u32"/)

    const good = readGoal(project, "steady wins 40..60%")
    assert.deepEqual([good.policy, good.from, good.to], ["steady", 0.4, 0.6])
    assert.deepEqual([readGoal(project, "steady ticks ..20").to, readGoal(project, "steady lasts 3s 80%..").from], [20, 0.8])
    for (const [text, message] of [["steady wins", /needs a policy/], ["nobody wins 1..2%", /names no policy/], ["steady glory 1..2%", /nothing called 'glory'/],
      ["steady wins 1..2", /in percent/], ["steady ticks 1..2%", /without percent/], ["steady wins 60..40%", /cannot be met/], ["steady wins ..", /needs a policy/], ["steady lasts 999s 1..2%", /goes past/]]) {
      assert.throws(() => readGoal(project, text), message)
    }
    assert.deepEqual(readPlan('{"goals":{"steady reaches ticks":{"50":"70..80%","90":"..9%"},"clumsy wins":"1..2%"},"knobs":{"EASY":"1..2"}}', "p"),
      { goals: ["steady reaches ticks 50 70..80%", "steady reaches ticks 90 ..9%", "clumsy wins 1..2%"], knobs: ["EASY:1..2"] })
    for (const text of ["{", "[]", '{"goal":{}}', '{"goals":[]}']) assert.throws(() => readPlan(text, "p"), /^Error: p /)
    const { value, range } = estimate([1, 2, 3, 4])
    assert.ok(value === 2.5 && Math.abs(range[1] - 2.5 - 1.96 * Math.sqrt(5 / 3 / 4)) < 1e-9)
  },
  patches() {
    // The patch must mean the same to git and to --patch, also without a last line break.
    const project = coin({ "end.blood": "namespace coin\n\nconst LAST: i32 = 0 - 5" }), knobs = findKnobs(project, ["EASY:1..999", "TINT:0..9", "LAST:-9..9"])
    const changed = withValues(project, knobs, [700, 0x141832, -7]), patch = writePatch(changed)
    assert.deepEqual([...withPatch(project, patch).edits], [...changed.edits])
    assert.ok(!/^[-+]const TINT/m.test(patch), "a knob that stays was rewritten")
    // Outside the repository, git reads the patch by itself.
    const copy = mkdtempSync("/tmp/rend-tune-"), file = join(copy, "p.patch")
    forget(copy)
    for (const path of changed.edits.keys()) {
      mkdirSync(join(copy, project.home, "src"), { recursive: true })
      writeFileSync(join(copy, path), readFileSync(join(root, path)))
    }
    writeFileSync(file, patch)
    execFileSync("git", ["apply", file], { cwd: copy })
    for (const [path, text] of changed.edits) assert.equal(readFileSync(join(copy, path), "utf8"), text)
    assert.throws(() => withPatch(project, patch.replace("-const EASY: u32 = 900", "-const EASY: u32 = 901")), /does not fit .*coin\.blood:6/)
    assert.throws(() => withPatch(project, patch.replaceAll(project.home, "elsewhere")), /is not built from/)
    assert.throws(() => withPatch(project, "nonsense"), /changes nothing/)
  },
  async tradeoff() {
    // Two knobs that pull against each other. LUCK, which the rules read, is made from both.
    const project = coin(), report = await ask(project, ["steady wins 40..60%"], ["EASY:500..900", "HARD:100..500"])
    assert.equal(report.status, "found", report.text)
    assert.ok(report.answers.length >= 2, "there are many different answers")
    for (const { values: { EASY, HARD }, results: [{ value, range }], moved, already, problems, patch, rules, recording } of report.answers) {
      const real = (EASY - HARD) / 1000
      assert.ok(real > 0.37 && real < 0.63, `EASY ${EASY} and HARD ${HARD} really win ${real}`)
      assert.ok(value >= 0.4 && value <= 0.6 && Math.abs(value - real) < 0.06 && range[0] < value && range[1] > value)
      assert.ok(moved.steady.wins.sure && moved.clumsy.wins.after < moved.steady.wins.after && !moved.sleeper.wins.sure)
      assert.deepEqual([problems, already ?? []], [[], []], report.text)
      // The patch holds the same rules that were measured, and the recording is a loss under them.
      const patched = withPatch(project, readFileSync(patch, "utf8")), played = await playTrials(patched, { seed: report.fresh.seed, count: report.fresh.runs })
      assert.deepEqual([played.rules, played.wins / played.runs], [rules, value])
      assert.equal(recording.outcome, "loss")
      const world = await machine(patched)
      assert.equal(replay(world, world.codec.openTape(readFileSync(recording.file))).outcome, "loss")
    }
  },
  async least() {
    // Two fifths of the first range is the least that comes down to 60%. Everything beyond it would do as well.
    const report = await ask(coin(), ["steady wins ..60%"], ["EASY:497..997/10", "HARD:93..493/10"]), [{ values: { EASY, HARD } }] = report.answers
    // 900 and 100 are not on these grids. A knob that hardly moves must stay instead of taking the next step.
    for (const { values: [easy, hard] } of report.tried) assert.ok((easy === 900 || Math.abs(easy - 900) >= 10) && (hard === 100 || Math.abs(hard - 100) >= 10), `${easy} ${hard}`)
    const change = Math.abs(900 - EASY) / 500 + Math.abs(HARD - 100) / 400
    assert.ok(change > 0.38 && change < 0.65, `a change of ${change} of the ranges is not the smallest`)
  },
  async impossible() {
    const report = await ask(coin(), ["steady wins 90..95%"], ["EASY:500..900", "HARD:100..500"])
    assert.deepEqual([report.status, report.answers.length, report.closest.values], ["unmet", 0, { EASY: 900, HARD: 100 }], report.text)
    assert.deepEqual(report.closest.limits.map(({ name, limit, side }) => [name, limit, side]), [["EASY", 900, "highest"], ["HARD", 100, "lowest"]])
    assert.ok(Math.abs(report.closest.results[0].value - 0.8) < 0.05)
    assert.match(report.text, /nothing in these ranges meets the goal[^]*pushes against EASY 900, the highest you allowed, and HARD 100/)
  },
  async conflict() {
    // clumsy always wins half as often as steady, whatever the limits.
    const report = await ask(coin(), ["steady wins 70..75%", "clumsy wins 10..15%"], ["EASY:300..900"])
    assert.deepEqual([report.status, report.closest.limits], ["unmet", []], report.text)
    assert.match(report.text, /No limit is in the way/)
  },
  async met() {
    const project = coin(), report = await ask(project, ["steady wins 75..85%"], ["EASY:500..900"])
    assert.deepEqual([report.status, report.answers.length], ["met", 0])
    assert.match(report.text, /already meets the goal[^]*Nothing was changed/)
    assert.ok(!existsSync(join(root, ".rend/tune", project.name)), "a goal already met left files")
  },
  async fooled() {
    // On the seeds of the search TRICK looks perfect. Only fresh seeds show that nothing changed.
    const report = await ask(coin(), ["steady wins 45..55%"], ["TRICK:0..9"])
    assert.equal(report.status, "unmet", report.text)
    assert.ok(Math.abs(report.closest.results[0].value - 0.8) < 0.05, report.text)
    assert.ok(report.notes.some(note => /missed it on fresh ones/.test(note)), report.text)
  },
  async curve() {
    // Runs end evenly between 12 and 12 + REACH, so both points ask for a REACH of about 200.
    const { goals, knobs } = readPlan('{"goals":{"steady reaches ticks":{"62":"70..80%","162":"20..30%"}},"knobs":{"REACH":"40..400"}}', "curve")
    const report = await ask(coin(), goals, knobs)
    assert.equal(report.status, "found", report.text)
    for (const { values: { REACH } } of report.answers) assert.ok(REACH > 160 && REACH < 235, `REACH ${REACH}`)
  },
  async problems() {
    // Nobody who sleeps should win. An answer that needs it says so.
    const report = await ask(coin(), ["sleeper wins 30..50%"], ["MERCY:0..1000"])
    assert.equal(report.status, "found", report.text)
    for (const { values: { MERCY }, problems } of report.answers) {
      assert.ok(MERCY > 270 && MERCY < 530)
      assert.ok(problems.some(({ id, problem }) => id === "idle" && /Doing nothing wins/.test(problem)), report.text)
    }
    assert.match(report.text, /\.\/rend check would now fail "Play without thought does not win"/)
  },
  async refusals() {
    const project = coin()
    await assert.rejects(ask(project, ["steady wins 1..2%"], ["ASLEEP:1..9"]), /ASLEEP cannot be tuned\. Blood needs a fixed number/)
    await assert.rejects(ask(project, ["steady wins 1..2%"], ["TINT:1..9"]), /No rule reads TINT/)
    assert.equal(source(project), source(coin()).replace(/namespace \w+/, "namespace " + project.name))
  },
  async typed() {
    // A typed world with a signed knob. The answers are built from source and must repeat the search exactly.
    const report = await ask(moth(), ["still lasts 8s 60..80%"], ["REACH:2..20"])
    assert.equal(report.status, "found", report.text)
    assert.ok(report.answers.every(({ values: { REACH } }) => REACH < 9), "a smaller moth lives longer")
  },
  async command() {
    const run = (...args) => promisify(execFile)("./rend", args, { maxBuffer: 1 << 24 }).then(({ stdout }) => ({ code: 0, out: stdout }), ({ code, stdout, stderr }) => ({ code, out: stdout, err: stderr }))
    const folder = mkdtempSync(join(root, ".rend/qa/tune-")), file = join(folder, "easy.patch"), quiver = readGame("quiver")
    forget(folder)
    writeFileSync(file, writePatch(withValues(quiver, findKnobs(quiver, ["GOAL:1..3"]), [1])))
    const batch = ["playtest", "quiver", "--policy", "snap", "--trials", "60"], before = JSON.parse((await run(...batch)).out)
    const after = JSON.parse((await run(...batch, "--patch", file, "--against", before.rules)).out)
    assert.ok(after.wins[0] === before.wins && after.wins[1] > before.wins, "a patch should change the rules")
    assert.equal(JSON.parse((await run(...batch)).out).rules, before.rules, "a patch stayed")
    const met = await run("tune", "quiver", "--goal", "lead wins 50%..", "--knob", "GOAL:1..5", "--json")
    assert.deepEqual([met.code, JSON.parse(met.out).status], [0, "met"])
    for (const [message, ...args] of [[/Say how hard/, "--knob", "GOAL:1..5"], [/at least one constant/, "--goal", "lead wins 50%.."], [/no constant 'GOALS'\. It has GOAL$/m, "--goal", "lead wins 1..2%", "--knob", "GOALS:1..5"], [/tune has no --policy/, "--policy", "lead"]]) {
      const { code, err } = await run("tune", "quiver", ...args)
      assert.equal(code, 1)
      assert.match(err, message)
    }
    assert.match((await run(...batch, "--watch", "--patch", file)).err, /Apply the patch first/)
  },
}

const chosen = process.argv.slice(2), unknown = chosen.find(name => !parts[name])
if (unknown) throw Error(`Choose ${Object.keys(parts).join(", ")}`)
if (!chosen.length) {
  const groups = [[], [], []]
  Object.keys(parts).forEach((name, i) => groups[i % groups.length].push(name))
  await Promise.all(groups.filter(group => group.length).map(group => new Promise((done, fail) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...group], { stdio: "inherit" })
    child.once("error", fail)
    child.once("exit", code => {
      if (code !== 0) process.exitCode = 1
      done()
    })
  })))
}
try {
  for (const name of chosen) {
    try { await parts[name](); console.log(`ok ${name}`) }
    catch (error) { console.error(`FAIL ${name}\n${error.stack}`); process.exitCode = 1 }
  }
} finally { tidy() }

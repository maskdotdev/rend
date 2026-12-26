// node tests/pixels/compare.mjs
// Edits a private game while its campaigns run. A build that reuses the last folder must match one from an
// empty folder, a comparison must follow from the rows, and every save must be noticed.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { compare, describe, follow } from "../../tools/pixels/compare.mjs"
import { playTrials, trials } from "../../tools/pixels/worker.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
mkdirSync(join(root, ".rend/qa"), { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/compare-")), name = "grove_" + process.pid, workers = join(root, ".rend/workers", name)
const metrics = { basket: "sum", best: "max", spoiled: "sum", seen: "last" }
const project = { name, home: relative(root, dir), words: 40, observations: 3, policies: ["patient", "greedy"], metrics }
const settings = { seed: 7, count: 300, policy: "patient", ticks: 14400, jobs: 4 }
const rules = "src/grove.blood"

cpSync(join(root, "tests/worker/orchard"), dir, { recursive: true })
renameSync(join(dir, "src/orchard.blood"), join(dir, rules))
for (const file of ["package.blood", rules]) {
  writeFileSync(join(dir, file), readFileSync(join(dir, file), "utf8").replaceAll("orchard", name))
}
const original = readFileSync(join(dir, rules), "utf8")
// Replaces the file, as many editors do, instead of writing into it.
function save(file, text) {
  writeFileSync(join(dir, "draft"), text)
  renameSync(join(dir, "draft"), join(dir, file))
}
const goal = value => {
  assert.equal(original.split("world[BASKET] >= 90").length, 2)
  return original.replace("world[BASKET] >= 90", `world[BASKET] >= ${value}`)
}
const facts = ({ wallNs, cpuNs, ...rest }) => rest
const play = options => playTrials(project, { ...settings, rows: true, ...options })
const folders = prefix => readdirSync(workers).filter(entry => entry.startsWith(prefix))

async function builds() {
  const before = await play()
  assert.deepEqual([folders(".kept-").length, folders(".build-").length], [1, 0])
  save(rules, goal(60))
  const reused = await play()
  assert.ok(reused.wins > before.wins, "an easier goal should win more often")
  assert.deepEqual(facts(await play({ rules: before.rules })), facts(before), "the earlier rules changed")

  for (const entry of readdirSync(workers)) if (!entry.startsWith(before.rules)) rmSync(join(workers, entry), { recursive: true })
  assert.deepEqual(facts(await play()), facts(reused), "a reused folder built other rules")

  // The compiler must not find a file that the game no longer has.
  save(rules, goal("target()"))
  save("src/extra.blood", `namespace ${name}\n\nfn target() -> u32 { 60 }\n`)
  assert.deepEqual((await play()).rows, reused.rows)
  rmSync(join(dir, "src/extra.blood"))
  await assert.rejects(play(), /Blood build failed[^]*target/)
  assert.deepEqual([folders(".kept-").length, folders(".build-").length], [1, 0], "a compiler error should keep the folder")

  // Two builds at once. Only one can have the folder.
  save(rules, goal(61))
  const both = [project, { ...project, text: { row: ["seed"], summary: ["runs"] } }]
  const [plain, columns] = await Promise.all(both.map(trials))
  assert.ok(plain !== columns && existsSync(plain) && existsSync(columns))
  assert.deepEqual([folders(".kept-").length, folders(".build-").length], [1, 0])

  for (const wrong of ["ffffffffffff", "../orchard", "", "0"]) await assert.rejects(play({ rules: wrong }), /match rules/)
  save(rules, original)
}

function comparisons() {
  const batch = (rules, outcomes, extra = {}) => {
    const rows = outcomes.map((outcome, i) => ({ seed: 5 + i, outcome, inputs: 10, hash: i, ...extra[i] }))
    const wins = outcomes.filter(o => o === "win").length, losses = outcomes.filter(o => o === "loss").length
    return { rules, seed: 5, ticks: 99, runs: rows.length, wins, losses, unfinished: rows.length - wins - losses,
      metrics: { fruit: 10 * rows.length, top: 9 }, rows }
  }
  const before = batch("a", ["win", "loss", "loss", "unfinished"])
  const after = batch("b", ["loss", "win", "loss", "win"], { 2: { hash: 77 } })
  after.metrics.fruit = 50
  assert.deepEqual(compare(before, after, { fruit: "sum", top: "max", added: "sum" }), {
    against: "a", rules: "b", seed: 5, ticks: 99, runs: 4, wins: [1, 2], losses: [2, 2], unfinished: [1, 0], winRate: [25, 50],
    change: 25, margin: 81.26, gained: 2, dropped: 1, firstGained: 6, firstDropped: 5, identical: 0, averages: { fruit: [10, 12.5] },
  })
  const still = compare(before, { ...before, rules: "c" })
  assert.deepEqual([still.identical, still.change, still.margin, still.firstGained], [4, 0, undefined, undefined])
  assert.throws(() => compare(before, { ...after, seed: 6 }), /same seeds/)
  assert.throws(() => compare(before, { ...after, ticks: 98 }), /same seeds/)
  assert.throws(() => compare(before, batch("b", ["win"])), /same seeds/)

  assert.match(describe({ batch: after, ...compare(before, after), start: 1, ms: 950 }, "play"),
    /^2 wins in 4 runs \(50%\), \+25 points ± 81\.26, 0\.95 s\n {2}2 seeds now won, 1 no longer won, 0 unchanged\. Started at 1 win\.\n.*play --seed 5 --save/)
  assert.match(describe({ batch: before, ...still, start: 1, ms: 10 }, "play"), /exactly as before/)
  assert.match(describe({ error: "broken\n", ms: 10 }, "play"), /^broken\nStill comparing/)
}

async function saves() {
  let readable = true
  const read = () => {
    if (!readable) throw Error("export.json is not finished")
    return project
  }
  const stop = new AbortController(), results = follow(read, settings, stop.signal)
  const next = async edit => {
    edit?.()
    const { value, done } = await Promise.race([results.next(), sleep(40000, { done: true }, { ref: false })])
    assert.ok(!done, "a save went unnoticed")
    return value
  }
  const first = await next()
  assert.deepEqual([first.rules, first.batch.runs], [undefined, settings.count])

  const easier = await next(() => save(rules, goal(75)))
  assert.deepEqual([easier.against, easier.rules, easier.start], [first.batch.rules, easier.batch.rules, first.batch.wins])
  const won = ({ rows }) => new Set(rows.filter(row => row.outcome === "win").map(row => row.seed))
  const then = won(first.batch), now = won(easier.batch)
  assert.deepEqual([easier.gained, easier.dropped], [[...now].filter(s => !then.has(s)).length, [...then].filter(s => !now.has(s)).length])
  assert.ok(easier.gained > 0)

  assert.match((await next(() => save(rules, goal("75 +")))).error, /Blood build failed/)
  const fixed = await next(() => save(rules, goal(60)))
  assert.equal(fixed.against, easier.rules, "a broken save replaced the rules to compare with")
  const noted = await next(() => save(rules, goal(60) + "\n// The same rules.\n"))
  assert.deepEqual([noted.identical, noted.change], [settings.count, 0])

  // No build starts while the project cannot be read, so the same watcher has to see the repair.
  const unfinished = await next(() => { readable = false; save(rules, goal(61)) })
  assert.equal(unfinished.error, "export.json is not finished")
  const repaired = await next(() => { readable = true; save(rules, goal(75)) })
  assert.equal(repaired.rules, easier.rules)

  // A folder added later is followed too.
  await next(() => {
    mkdirSync(join(dir, "src/deep"))
    writeFileSync(join(dir, "src/deep/extra.blood"), `namespace ${name}\n\nfn target() -> u32 { 60 }\n`)
    save(rules, goal("target()"))
  })
  const deep = await next(() => save("src/deep/extra.blood", `namespace ${name}\n\nfn target() -> u32 { 90 }\n`))
  assert.deepEqual([deep.batch.wins, deep.start], [first.batch.wins, first.batch.wins])

  const last = results.next()
  stop.abort()
  assert.deepEqual(await last, { value: undefined, done: true })
}

async function commands() {
  const rend = (...args) => promisify(execFile)("./rend", ["playtest", "quiver", ...args.map(String)], { cwd: root })
  const batch = ["--policy", "snap", "--trials", 40]
  const { rules, wins } = JSON.parse((await rend(...batch)).stdout)
  const same = JSON.parse((await rend(...batch, "--against", rules)).stdout)
  assert.deepEqual([same.game, same.policy, same.against, same.rules, same.identical, same.wins], ["quiver", "snap", rules, rules, 40, [wins, wins]])
  await Promise.all([
    [/--against needs --trials/, "--policy", "snap", "--against", rules],
    [/--watch needs --trials/, "--policy", "snap", "--watch"],
    [/--json goes with --watch/, ...batch, "--json"],
    [/--against or --watch/, ...batch, "--watch", "--against", rules],
    [/No build of quiver/, ...batch, "--against", "ffffffffffff"],
  ].map(([message, ...args]) => assert.rejects(rend(...args), error => error.code === 1 && message.test(error.stderr))))
}

try {
  comparisons()
  await builds()
  await saves()
  await commands()
  console.log("Comparisons passed")
} finally {
  rmSync(dir, { recursive: true, force: true })
  rmSync(workers, { recursive: true, force: true })
}

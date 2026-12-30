// node tests/pixels/compare.mjs
// Edits a private game while its campaigns run. A build that reuses the last folder must match one from an
// empty folder, a comparison must follow from the rows, and every save must be noticed.
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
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

// Exact rounding, text reports and invalid rows are tested in reports_tests.blood.
// Here the public watcher has to agree with the independent per-seed worker rows.
async function saves() {
  const manifest = JSON.stringify({ renderer: "pixels", id: "org.example.grove", title: "Grove", display: "Grove",
    description: "Pick fruit.", width: 32, height: 18, keys: 1, bindings: { Space: 1 },
    words: project.words, observations: project.observations, policies: project.policies, metrics })
  save("export.json", manifest)
  const child = spawn("./rend", ["playtest", dir, "--policy", settings.policy, "--seed", String(settings.seed),
    "--trials", String(settings.count), "--ticks", String(settings.ticks), "--jobs", String(settings.jobs), "--watch", "--json"],
    { cwd: root, stdio: ["ignore", "pipe", "inherit"] })
  const closed = once(child, "close")
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const next = async edit => {
    edit?.()
    const timer = setTimeout(() => child.kill(), 40000)
    try {
      const line = await lines.next()
      assert.ok(!line.done, "the watcher stopped or missed a save")
      return JSON.parse(line.value)
    } finally { clearTimeout(timer) }
  }
  try {
    const first = await next()
    assert.deepEqual([first.against, first.runs], [undefined, settings.count])
    const won = ({ rows }) => new Set(rows.filter(row => row.outcome === "win").map(row => row.seed))
    const then = won(await play())
    const easier = await next(() => save(rules, goal(75)))
    assert.deepEqual([easier.against, easier.start], [first.rules, first.wins])
    const now = won(await play())
    assert.deepEqual([easier.gained, easier.dropped], [[...now].filter(s => !then.has(s)).length, [...then].filter(s => !now.has(s)).length])
    assert.ok(easier.gained > 0)

    assert.match((await next(() => save(rules, goal("75 +")))).error, /Blood build failed/)
    const fixed = await next(() => save(rules, goal(60)))
    assert.equal(fixed.against, easier.rules, "a broken save replaced the rules to compare with")
    const noted = await next(() => save(rules, goal(60) + "\n// The same rules.\n"))
    assert.deepEqual([noted.identical, noted.change], [settings.count, 0])

    const unfinished = await next(() => save("export.json", "{"))
    assert.match(unfinished.error, /export.json/)
    assert.match(unfinished.next, /^Correct .*export\.json:1 and save it$/)
    assert.deepEqual([unfinished.file.endsWith("export.json"), unfinished.line], [true, 1])
    const repaired = await next(() => save("export.json", manifest))
    assert.deepEqual([repaired.against, repaired.rules], [noted.rules, noted.rules])

    // A folder added later is followed too.
    await next(() => {
      mkdirSync(join(dir, "src/deep"))
      writeFileSync(join(dir, "src/deep/extra.blood"), `namespace ${name}\n\nfn target() -> u32 { 60 }\n`)
      save(rules, goal("target()"))
    })
    const deep = await next(() => save("src/deep/extra.blood", `namespace ${name}\n\nfn target() -> u32 { 90 }\n`))
    assert.deepEqual([deep.wins[1], deep.start], [first.wins, first.wins])
  } finally {
    child.kill()
    await closed
  }
}

async function commands() {
  const rend = (...args) => promisify(execFile)("./rend", ["playtest", "foxfire", ...args.map(String)], { cwd: root })
  const batch = ["--policy", "survivor", "--trials", 40]
  const { rules, wins } = JSON.parse((await rend(...batch)).stdout)
  const same = JSON.parse((await rend(...batch, "--against", rules)).stdout)
  assert.deepEqual([same.game, same.policy, same.against, same.rules, same.identical, same.wins], ["foxfire", "survivor", rules, rules, 40, [wins, wins]])
  // The one report is JSON already, so asking for it changes nothing.
  assert.deepEqual(JSON.parse((await rend(...batch, "--json")).stdout).wins, wins)
  await Promise.all([
    [/--against needs --trials/, "--policy", "survivor", "--against", rules],
    [/--watch needs --trials/, "--policy", "survivor", "--watch"],
    [/--against or --watch/, ...batch, "--watch", "--against", rules],
    [/No build of foxfire/, ...batch, "--against", "ffffffffffff"],
  ].map(([message, ...args]) => assert.rejects(rend(...args), error => error.code === 1 && message.test(error.stderr))))
}

try {
  await builds()
  await saves()
  await commands()
  console.log("Comparisons passed")
} finally {
  rmSync(dir, { recursive: true, force: true })
  rmSync(workers, { recursive: true, force: true })
}

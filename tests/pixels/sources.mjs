// node tests/pixels/sources.mjs
// Adds a game to a private copy of the tools without listing it in workspace.blood, then tests, plays,
// replays and exports it. Checks which edits start a new build. The compiler runs one job at a time.
import assert from "node:assert/strict"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { execFile, execFileSync, spawn } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

const root = fileURLToPath(new URL("../../", import.meta.url))
mkdirSync(join(root, ".rend/qa"), { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/sources-"))
const linker = join(root, ".rend/llvm/bin/wasm-ld")
process.env.BLOOD = execFileSync(join(root, "rend"), ["blood-path"], { encoding: "utf8" }).trim()
if (!process.env.BLOOD_WASM_LD && existsSync(linker)) process.env.BLOOD_WASM_LD = linker

const put = (file, text) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true })
  writeFileSync(join(dir, file), text)
}
const manifest = (name, deps = "", extra = "") => `Package { name: "${name}", caps: [], deps: [${deps}]${extra} }\n`
const load = file => import(pathToFileURL(join(dir, file)).href)
const rend = async (...args) => (await promisify(execFile)("./rend", args.map(String), { cwd: dir })).stdout
const report = async (...args) => JSON.parse(await rend(...args))

const game = "examples/comet/package.blood", dust = "libs/dust/src/dust.blood"
const listed = `Workspace { members: ["engine", "examples/broken", "libs/orbit"] }\n`
const comet = manifest("comet", `
    // Dep { name: "absent" }
    Dep { name: "rend" }, Dep { name: "orbit" }`, `, test_deps: [Dep { name: "verify", source: .Blood }]`)

function fixture() {
  for (const path of ["rend", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/lib", "tools/shade", "tools/art/pack.mjs", "platform/web"]) {
    cpSync(join(root, path), join(dir, path), { recursive: true })
  }
  put("workspace.blood", listed)
  put("examples/broken/package.blood", "Package { nothing useful")
  // Only orbit is listed. It names the folder of dust itself.
  put("libs/orbit/package.blood", manifest("orbit", `Dep { name: "dust", source: .Path { path: "../dust" } }`))
  put("libs/orbit/src/orbit.blood", "namespace orbit\n\npub fn turn(n: u32) -> u32 { dust.speed() + n }\n")
  put("libs/dust/package.blood", manifest("dust"))
  put(dust, "namespace dust\n\npub fn speed() -> u32 { 2 }\n")
  put(game, comet)
  put("examples/comet/export.json", JSON.stringify({ renderer: "pixels", id: "org.example.comet", title: "Comet",
    display: "Comet", description: "Wait for the comet.", width: 32, height: 18, words: 2, keys: 8,
    bindings: { Space: 8 }, policies: ["wait"], metrics: { distance: "sum" } }))
  put("examples/comet/src/game.blood", `namespace comet

pub fn reset(seed: u32, profile: u32, mut s: [u32]) -> u32 {
    s[0] = seed % 7
    s[1] = 0
    1
}
pub fn tick(keys: u32, x: u32, y: u32, mut s: [u32]) -> u32 {
    if s[1] < 100 { s[1] = orbit.turn(s[1]) }
    1
}
pub fn paint(s: [u32], prev: [u32], alpha: u32, mut pixels: [u32]) -> u32 {
    for i in 0..pixels.len() { pixels[i] = rend.pixels.opaque(s[1]) }
    1
}
pub fn agent(s: [u32], policy: u32) -> u32 { 0 }
pub fn start_profile(policy: u32) -> u32 { 0 }
pub fn outcome(s: [u32]) -> u32 { if s[1] >= 100 { 1 } else { 0 } }
pub fn observe(version: u32, s: [u32], mut fields: [u32]) -> u32 {
    fields[0] = s[1]
    1
}
`)
  // Neither of these compiles.
  put("examples/comet/src/game_tests.blood", "namespace comet\ntest one")
  put("examples/comet/src/exports.blood", "namespace comet\nexport one")
}

function discovery({ sources }) {
  const project = { name: "comet", home: "examples/comet" }
  const { packages, files } = sources(project)
  assert.deepEqual(packages.map(({ home }) => home), ["examples/comet", "engine", "libs/orbit", "libs/dust"])
  const outside = [...files.keys()].filter(path => !path.startsWith("engine/"))
  assert.deepEqual(outside, [game, "examples/comet/src/game.blood", "libs/orbit/package.blood", "libs/orbit/src/orbit.blood",
    "libs/dust/package.blood", dust])
  assert.ok(![...files.keys()].some(path => path.endsWith("_tests.blood")))

  // A game without detail compiles the engine as if there were none. Any text more would move bytes in every other game.
  const play = "engine/src/play.blood", own = readFileSync(join(dir, play), "utf8").split("\n")
  const detailed = sources({ ...project, presentation: { detail: true } }).files
  assert.equal(detailed.get("engine/src/detail.blood"), readFileSync(join(dir, "engine/src/detail.blood"), "utf8"))
  assert.equal(detailed.get(play), own.join("\n"))
  assert.ok(!files.has("engine/src/detail.blood"))
  const marked = own.filter(line => line.endsWith(" // with detail"))
  assert.equal(marked.length, 4)
  assert.equal(files.get(play), own.filter(line => !marked.includes(line)).join("\n"))
  assert.doesNotMatch([...files.values()].join("\n"), /\bviewed\(|\bDetail\b/)

  const refused = (file, text, message) => {
    const before = readFileSync(join(dir, file), "utf8")
    put(file, text)
    try { assert.throws(() => sources(project), message) } finally { put(file, before) }
  }
  const needs = dep => manifest("comet", dep)
  for (const [text, message] of [
    [manifest("Comet"), /comet\/package\.blood must name its package 'comet', not 'Comet'/],
    [comet.slice(0, -3), /comet\/package\.blood is not a valid Package/],
    [comet + comet, /not a valid Package/],
    [needs(`Dep { name: "absent" }`), /comet\/package\.blood depends on 'absent', which is not in workspace\.blood/],
    [needs(`Dep { name: "comet" }`), /depends on itself/],
    [needs(`Dep { name: "csv", source: .Blood }`), /'csv', which is not in this repository/],
    [needs(`Dep { name: "far", source: .Git { url: "https://example.org/far", path: "far" } }`), /'far', which is not in this repository/],
    [needs(`Dep { name: "far", source: .Path { path: "../../../far" } }`), /There is no \.\.\/far\/package\.blood/],
    [needs(`Dep { name: "dust", source: .Path { path: "../../libs/link" } }`), /libs\/link\/package\.blood must be in this repository or the game's folder, without links/],
    [needs(`Dep { name: "orbit", source: .Path { path: "../../libs/dust" } }`), /must name its package 'orbit', not 'dust'/],
    [needs(`Dep { name: "orbit", caps: [.Fs] }`), /must not grant 'orbit' capabilities/],
    [needs(`Dep { name: "orbit", allow_ffi: true }`), /must not grant 'orbit' capabilities or native code/],
    [manifest("comet", "", ", ffi: Ffi {}"), /sets 'ffi'/],
    [comet.replace("caps: []", "caps: [.Clock]"), /must set caps: \[\]/],
    [comet.replace("caps: [], ", ""), /must set caps: \[\]/],
  ]) refused(game, text, message)
  refused("libs/dust/package.blood", manifest("dust", "", ", ffi: Ffi {}"), /libs\/dust\/package\.blood sets 'ffi'/)
  assert.throws(() => sources({ name: "missing", home: "examples/missing" }), /There is no examples\/missing\/package\.blood/)
  // A real package beside the repository is still out of reach for a game inside it.
  const beside = `${dir}-beside`
  mkdirSync(beside)
  try {
    writeFileSync(join(beside, "package.blood"), manifest("inner"))
    refused(game, needs(`Dep { name: "inner", source: .Path { path: "../../../${dir.split("/").at(-1)}-beside" } }`), /must be in this repository or the game's folder/)
  } finally { rmSync(beside, { recursive: true }) }
}

/** A game's folder can hold this repository, for example as a submodule. Its own packages are welcome and others are not. */
async function around() {
  const home = join(dir, "around"), inner = join(home, "vendor/rend")
  for (const path of ["rend", "engine", "tools/pixels", "tools/export", "tools/lib", "tools/art/pack.mjs", "platform/web"]) cpSync(join(root, path), join(inner, path), { recursive: true })
  put("around/vendor/rend/workspace.blood", 'Workspace { members: ["engine"] }\n')
  for (const [folder, name] of [["around/vendor/luck", "luck"], ["far", "far"]]) {
    put(folder + "/package.blood", manifest(name))
    put(`${folder}/src/${name}.blood`, `namespace ${name}\n`)
  }
  const { sources } = await import(pathToFileURL(join(inner, "tools/pixels/sources.mjs")).href), game = { name: "around", home: "../.." }
  const needs = (name, path) => put("around/package.blood", manifest("around", `Dep { name: "rend" }, Dep { name: "${name}", source: .Path { path: "${path}" } }`))
  put("around/src/around.blood", "namespace around\n")
  needs("luck", "vendor/luck")
  const { packages, files } = sources(game)
  assert.deepEqual(packages.map(({ at }) => at), ["games/around", "engine", "games/around/vendor/luck"])
  assert.ok(["engine/src/play.blood", "games/around/src/around.blood", "games/around/vendor/luck/src/luck.blood"].every(file => files.has(file)))
  needs("far", "../far")
  assert.throws(() => sources(game), /must be in this repository or the game's folder/)
}

/** Runs the game's own Blood tests. */
async function gameTests() {
  const tests = "examples/comet/src/game_tests.blood", unbuildable = readFileSync(join(dir, tests), "utf8")
  const run = async (...args) => {
    try { return { code: 0, text: await rend("test", "comet", "--format=compact", ...args) } }
    catch (error) { return { code: error.code, text: error.stdout + error.stderr } }
  }
  const check = async (args, code, ...lines) => {
    const result = await run(...args)
    assert.equal(result.code, code, result.text)
    for (const line of lines) assert.match(result.text, line)
  }
  const stage = join(dir, ".rend/tests/comet")
  mkdirSync(dirname(stage), { recursive: true })
  put("other/keep", "unrelated")
  symlinkSync(join(dir, "other"), stage)
  await check([], 1, /test workspace/)
  assert.equal(readFileSync(join(dir, "other/keep"), "utf8"), "unrelated")
  unlinkSync(stage) // Some versions of Node refuse to remove a link to a folder with rmSync.
  cpSync(join(root, "package.lock"), join(dir, "package.lock"))
  const passing = `namespace comet

test "orbits" { assert orbit.turn(1) == 3 }
@tag("slow")
test "seeded" (seed: u64) { assert seed < 100 }
test "verified" { verify.property(seed: 1, trials: 20) { mut t => t.draw<u32>() >= 0 } }
`
  await check([], 2, /game_tests\.blood:2:6/, /refused=1/)
  put(tests, passing)
  await check([], 0, /executed=3 passed=3 failed=0 skipped=0 refused=0/)
  await check(["--tag", "slow", "--seeds", "2"], 0, /picked=1 .*passed=1/)
  await check(["--engine", "vm", "-k", "orbits"], 0, /picked=1 .*passed=1/)
  await check(["--update"], 1, /--update would only change a private copy/)

  put("examples/comet/src/late_tests.blood", `namespace comet\n\ntest "late" { assert orbit.turn(1) == 4 }\n`)
  await check([], 1, /late/, /examples\/comet\/src\/late_tests\.blood:3/, /passed=3 failed=1/)
  await check(["--failed"], 1, /picked=1 .*failed=1/)
  await check(["--replay", "bt1_12_comet.seeded_5"], 0, /picked=1 .*passed=1/)
  rmSync(join(dir, "examples/comet/src/late_tests.blood"))
  await check([], 0, /picked=3 .*passed=3 failed=0/)

  // Tests get only the powers their game declares.
  put(tests, `namespace comet\n\ntest "writes" { std.sys.Fs.create_dir("made")? }\n`)
  await check([], 2, /Fs/, /refused=1/)
  for (const file of [tests, "examples/comet/package.blood"]) assert.ok(existsSync(join(dir, file)))
  assert.equal(readFileSync(join(dir, game), "utf8"), comet)
  assert.ok(!existsSync(join(dir, "examples/comet/.blood")))
  put(tests, unbuildable)
  rmSync(join(dir, "package.lock"))
}

// A failed edit must never become the reference for the next comparison. Replace a
// dependency by rename, as an editor would, and restore the exact original rules.
async function watch(rules) {
  const original = readFileSync(join(dir, dust), "utf8")
  const child = spawn("./rend", ["playtest", "comet", "--trials", "3", "--jobs", "1", "--watch", "--json"],
    { cwd: dir, stdio: ["ignore", "pipe", "inherit"] })
  const closed = once(child, "close")
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const timer = setTimeout(() => child.kill(), 120000)
  const next = async edit => {
    if (edit) {
      put(dust + ".new", edit)
      renameSync(join(dir, dust + ".new"), join(dir, dust))
    }
    const line = await lines.next()
    assert.ok(!line.done, "watch stopped before reporting an edit")
    return JSON.parse(line.value)
  }
  try {
    const initial = await next()
    assert.deepEqual([initial.rules, initial.wins, initial.runs], [rules, 3, 3])
    assert.ok(!("rows" in initial || "wallNs" in initial || "cpuNs" in initial))
    const broken = await next(original + "\ninvalid syntax\n")
    assert.match(broken.error, /Blood build failed/)
    const changed = await next(original.replace("{ 2 }", "{ 0 }"))
    assert.deepEqual([changed.against, changed.start, changed.dropped, changed.identical], [rules, 3, 3, 0])
    const restored = await next(original)
    assert.deepEqual([restored.against, restored.rules, restored.gained], [changed.rules, rules, 3])
  } finally {
    clearTimeout(timer)
    child.kill()
    await closed
    put(dust, original)
  }
}

async function commands({ wasm, headless }, { trials, workerFiles }) {
  const { readProject } = await load("tools/export/project.mjs"), project = readProject("comet")
  const tape = join(dir, "run.tape")
  const played = await report("playtest", "comet", "--save", tape)
  assert.deepEqual([played.outcome, played.inputs, played.metrics], ["win", 50, { distance: 100 }])
  assert.ok(!existsSync(join(dir, ".rend/pixels/comet/web")))
  assert.equal((await report("replay", "comet", tape)).hash, played.hash)
  // Only replay builds a WebAssembly module. The recorder never needs one.
  const local = await headless(project)
  const web = join(dir, ".rend/pixels/comet/web")
  assert.deepEqual(readdirSync(web), [basename(dirname(local))])
  const batch = await report("playtest", "comet", "--trials", 3, "--jobs", 1)
  assert.deepEqual([batch.wins, batch.metrics], [3, { distance: 300 }])
  assert.equal(batch.rules, basename(dirname(await trials(project))).slice(0, 12))
  await watch(batch.rules)
  await rend("export", "comet", "--version", 1, "--targets", "web")
  await rend("export", "check", "comet", "--version", 1, "--runs", 10)

  const config = "examples/comet/export.json", source = readFileSync(join(dir, config), "utf8")
  assert.equal(project.downloadLimit, 1_000_000)
  try {
    put(config, JSON.stringify({ ...JSON.parse(source), downloadLimit: -1 }))
    assert.throws(() => readProject("comet"), /download limit/)
    put(config, JSON.stringify({ ...JSON.parse(source), downloadLimit: 100 }))
    await assert.rejects(rend("export", "check", "comet", "--version", 1, "--runs", 1), /under 100/)
  } finally { put(config, source) }

  // None of these is part of the game, so both builds keep their names.
  const builds = async () => [await wasm(project, true), await trials(project)]
  const count = () => readdirSync(join(dir, ".rend/pixels/comet/web")).length
  const [module, worker] = await builds(), before = count()
  put("examples/comet/src/game_tests.blood", "namespace comet\ntest two")
  put("examples/comet/src/exports.blood", "namespace comet\nexport two")
  put("examples/another/package.blood", manifest("another"))
  put("examples/another/src/another.blood", "namespace another\n")
  put("workspace.blood", listed.replace("]", `, "examples/another"]`))
  put("package.lock", "Lock { deps: [] }\n")
  put(game, comet.replace("absent", "still absent"))
  assert.deepEqual(await builds(), [module, worker])
  assert.equal(count(), before)

  // An edit two packages away changes the rules, so the old recording no longer replays.
  const text = workerFiles(project).get(dust)
  put(dust, text.replace("{ 2 }", "{ 3 }"))
  assert.notEqual(workerFiles(project).get(dust), text)
  assert.notEqual(await wasm(project, true), module)
  assert.equal(count(), before + 1)
  await assert.rejects(rend("replay", "comet", tape), /diverged/)
  put(dust, text)
  assert.deepEqual(await builds(), [module, worker])

  // The local tools share the players. The site and the exported game both leave them out.
  const players = "tools/pixels/worker/src/press.blood", original = readFileSync(join(dir, players), "utf8")
  const presses = file => WebAssembly.Module.exports(new WebAssembly.Module(readFileSync(file))).some(({ name }) => name === "rend_press")
  const plain = await wasm(project), pressing = await headless(project)
  assert.deepEqual([plain, module, pressing].map(presses), [false, false, true])
  put(players, original.replace("0x9013", "0x9014"))
  const edited = await headless(project)
  assert.notEqual(edited, pressing)
  assert.notDeepEqual(readFileSync(edited), readFileSync(pressing))
  assert.deepEqual([await wasm(project), await wasm(project, true)], [plain, module])
  put(players, original)
  assert.equal(await headless(project), pressing)
}

try {
  fixture()
  symlinkSync(join(dir, "libs/dust"), join(dir, "libs/link"))
  discovery(await load("tools/pixels/sources.mjs"))
  await around()
  await gameTests()
  await commands(await load("tools/pixels/build.mjs"), await load("tools/pixels/worker.mjs"))
  console.log("An unlisted pixel game passed its tests, played, replayed and exported")
} finally { rmSync(dir, { recursive: true, force: true }) }

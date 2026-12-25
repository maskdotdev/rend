import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { gzipSync } from "node:zlib"
import { build, demoPage, paths, replayPage, run, seedPage } from "../../tools/siege/build.mjs"
import { recording } from "../../tools/siege/search.mjs"
import { browserProof, macFrames } from "./clients.mjs"
import { interactive } from "./interactive.mjs"
import { checkSweeps } from "./sweep.mjs"
import { checkTactics } from "./tactics.mjs"
import { checkDrill } from "./drill.mjs"
import { checkShowcase } from "./showcase.mjs"
import { checkSite } from "./site.mjs"
import { checkEmberfall } from "./emberfall.mjs"
import { checkCodec, checkField } from "./art.mjs"
import { roster } from "../../tools/siege/rosters.mjs"
import { checkBands, checkGrand, requireCadence } from "./grand.mjs"

const { values } = parseArgs({ options: {
  grand: { type: "boolean" }, performance: { type: "boolean" },
  legion: { type: "boolean" }, live: { type: "boolean" }, full: { type: "boolean" }, evidence: { type: "string" }, trials: { type: "string", default: "100" },
  jobs: { type: "string", default: "6" }, help: { type: "boolean" },
} })
if (values.help) {
  console.log("Usage: ./tools/check-siege [--legion | --grand] [--live [--full [--performance]]] [--evidence DIR] [--trials N] [--jobs N]")
  process.exit(0)
}
if (values.full && !values.live) throw new Error("Use --live --full to test the full minute in both players.")
if (values.grand && values.legion) throw new Error("Choose one siege size.")
if (values.performance && !(values.grand && values.full)) throw new Error("Use --grand --live --full --performance with a 120 Hz display.")
const legion = values.grand ? "grand" : !!values.legion
const layout = roster(legion)
const { out } = paths(legion)
const base = resolve(values.evidence ?? ".rend/qa/milestone-9")
mkdirSync(base, { recursive: true })
const folder = mkdtempSync(join(base, (layout.folder || "siege") + "-"))
console.log("Receipts in " + folder)
const record = (name, data) => writeFileSync(join(folder, name + ".json"), JSON.stringify(data, null, 2) + "\n")
const cli = (...args) => JSON.parse(execFileSync("./rend", ["siege", ...(legion ? ["--" + layout.folder] : []), ...args], { encoding: "utf8" }))
let art, codec
const files = await build(values.live && legion ? "both" : "session", {
  viewer: true,
  proof: values.live, legion,
  inspect(sheet, packed) {
    art = checkField(sheet, packed, legion, (field, reference) => { codec = { field, reference } })
  },
})
const wasm = files.wasm ?? join(out, "siege.wasm")
if (!values.live || values.full) {
  run("./rend", ["blood", "test", "examples/siege", "--release", "--guard", "--format=compact"])
  run(process.execPath, ["tests/siege/pack.mjs"])
  run(process.execPath, ["tests/siege/aim.mjs"])
  run(process.execPath, ["tests/siege/web-host.mjs", wasm])
  if (legion === true) run(process.execPath, ["tests/siege/stream.mjs"])
  checkSweeps(cli, folder, files.agent, legion)
  if (values.full) run("python3", ["-B", "tests/siege/batch.py", String(layout.count), files.agent])
  if (!legion) {
    run(process.execPath, ["tests/siege-agent.mjs", files.agent])
    run(process.execPath, ["--test", "tests/siege/recording.mjs"])
    run(process.execPath, ["tests/siege/session.mjs", (await build("session")).wasm, files.agent])
  }
}

const agentCase = join(folder, "agent.json")
const agent = cli("playtest", "--agent", "--save", agentCase)
assert.equal(agent.verdict, "held")
assert.equal(cli("replay", agentCase).digest, agent.digest)
if (values.grand) assert.deepEqual(readFileSync(agentCase), readFileSync("examples/siege/cases/grand.json"))
const idle = cli("playtest")
assert.equal(idle.verdict, "breached")

// Independent Wasm execution. Feed the native agent's case back to the browser game, and compare
// the actual log of the in-browser agent as well as every word of the two battle states.
const { instance: { exports: game } } = await WebAssembly.instantiate(readFileSync(wasm))
game.__wasm_call_ctors()
if (codec) checkCodec(game, codec.field, codec.reference)
if (codec && values.grand) checkBands(game, codec.field)
function world() {
  const length = layout.words
  const address = game.blood_alloc(4 * length, 16)
  assert.ok(address)
  assert.equal(game.siege_reset(agent.seed, address, length), 1)
  return {
    words: () => new Uint32Array(game.memory.buffer, address, length),
    step: (ticks, spell = 0, x = 0, y = 0) => assert.equal(game.siege_play(ticks, spell, x, y, address, length), 1),
    key: kind => assert.equal(game.siege_input(kind, 0, 0, address, length), 1),
    watch(tape, accepted) {
      const at = game.blood_alloc(tape.length, 16)
      assert.ok(at)
      new Uint8Array(game.memory.buffer, at, tape.length).set(tape)
      assert.equal(game.siege_watch(at, tape.length / 4, address, length), Number(accepted))
      game.blood_free(at, tape.length)
    },
    free: () => game.blood_free(address, 4 * length),
  }
}
const auto = world(), script = world()
auto.key(8)
for (let i = 0; i < 3600; i += 5) auto.step(5)
for (const cast of agent.casts) {
  const action = ["", "rally", "fire", "frost"].indexOf(cast.action)
  script.step(cast.tick - script.words()[2])
  script.step(0, action, cast.x, cast.y)
}
script.step(agent.ticks - script.words()[2])
const words = auto.words().slice()
const agentHash = createHash("sha256").update(words).digest("hex")
assert.deepEqual(Array.from(words.slice(2, 7)), [3600, 1, agent.gate, agent.kills, agent.losses])
assert.equal(words[22], 1)
assert.equal(words[23], agent.casts.length)
words[22] = 0 // the one difference between an agent and a human entering its exact decisions
assert.deepEqual(words, script.words())
auto.key(9)
assert.deepEqual([auto.words()[2], auto.words()[20], auto.words()[22]], [3300, 2, 0])
auto.free()
script.free()
console.log("Native orders and independent Wasm agent held the gate with " + agent.gate + " HP.")
const branchFile = join(folder, "session.json")
const session = await interactive(branchFile, legion)
assert.equal(cli("replay", branchFile).digest, session.digest)
console.log("200 interactive forks, restore p95 " + session.restore.p95_ms + " ms including JSON and pipes.")

// Time the real search after the single-player trials. Result.timing covers worker threads, not
// process startup, script generation, ranking, saving or replaying the winning case from the seed.
const caseFile = join(folder, "winner.json")
const started = performance.now()
const search = cli("search", "--at", 600, "--ticks", 300, "--trials", values.trials, "--jobs", values.jobs, "--save", caseFile)
const elapsed = performance.now() - started
assert.equal(search.trials.ran, Number(values.trials))
assert.equal(cli("replay", caseFile).digest, search.digest)
record("search", { ...search, command_ms: elapsed })
console.log(search.trials.ran + " forks, " + search.timing.ms + " ms in workers, " + elapsed.toFixed(1) + " ms total.")

const sha = path => createHash("sha256").update(readFileSync(path)).digest("hex")
const summary = {
  fighters: layout.count,
  commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  wasm: { bytes: statSync(wasm).size, sha256: sha(wasm) },
  helper: { bytes: statSync(files.agent).size, sha256: sha(files.agent) },
  idle, agent, session, timing: search.timing, trials: search.trials,
}
if (legion === true && (!values.live || values.full)) {
  // Play both externally chosen defenses through the browser's tape reader.
  function checkDefense(name, seed, kills, losses) {
    const file = "examples/siege/cases/" + name + ".json"
    const defense = cli("replay", file)
    assert.deepEqual([defense.seed, defense.tick, defense.gate, defense.kills, defense.losses, defense.casts.length],
      [seed, 3600, 1000, kills, losses, 26])
    const tape = recording(files.agent, file, true)
    const prior = Buffer.from(tape)
    prior.writeUInt32LE(1)
    const viewer = world()
    const initial = viewer.words().slice()
    viewer.watch(prior, false)
    assert.deepEqual(viewer.words(), initial)
    viewer.watch(tape, true)
    for (let i = 0; i < 3600; i += 37) viewer.step(Math.min(3600 - i, 37))
    assert.deepEqual([...viewer.words().slice(1, 7)], [seed, 3600, 1, defense.gate, defense.kills, defense.losses])
    assert.equal(viewer.words()[23], defense.casts.length)
    viewer.free()
    return { seed, gate: defense.gate, kills, losses, casts: defense.casts.length, digest: defense.digest }
  }
  summary.coach = checkDefense("legions", 1234, 20675, 7858)
  summary.rescue = checkDefense("rescue", 2545, 20037, 7547)
  const rival = cli("playtest", "--seed", summary.rescue.seed, "--agent")
  const replay = cli("replay", "examples/siege/cases/commander.json")
  assert.deepEqual(replay.casts, rival.casts)
  assert.equal(replay.digest, rival.digest)
  assert.equal(rival.gate, 304)
  assert.equal(rival.casts.length, summary.rescue.casts)
  assert.ok(summary.rescue.kills > rival.kills && summary.rescue.losses < rival.losses)

  // Stop the actual recording one tick before the gate falls. The two
  // futures start from the same bytes. Only the second gets an order.
  const source = "examples/siege/cases/last-stand.json"
  const rescue = cli("replay", "examples/siege/cases/one-hp.json")
  const fork = world()
  fork.watch(recording(files.agent, source, true), true)
  fork.key(4)
  fork.step(3571)
  assert.deepEqual(Array.from(fork.words().slice(1, 5)), [5885, 3571, 0, 1])
  assert.equal(fork.words()[20], 2)
  fork.key(4)
  const decision = fork.words().slice()
  fork.step(29)
  assert.deepEqual(Array.from(fork.words().slice(2, 5)), [3572, 2, 0])
  fork.words().set(decision)
  fork.step(29, 3, 199, 435)
  assert.deepEqual(Array.from(fork.words().slice(1, 7)), [5885, 3600, 1, 1, rescue.kills, rescue.losses])
  assert.deepEqual(rescue.casts, [{ tick: 3571, action: "frost", x: 199, y: 435 }])
  fork.free()
  summary.lastStand = { seed: rescue.seed, at: 3571, breach: 3572, held: rescue.gate, digest: rescue.digest }
}
if (!legion && (!values.live || values.full)) {
  const file = join(folder, "coach.json")
  const original = JSON.parse(readFileSync("examples/siege/cases/hold.json"))
  run("python3", ["examples/siege/coach.py", file])
  const defense = cli("replay", file)
  assert.equal(defense.seed, original.seed)
  assert.deepEqual([defense.tick, defense.verdict, defense.gate], [3600, "held", 1000])
  assert.equal(defense.casts.length, original.casts.length)
  assert.deepEqual(defense.casts.filter(c => !original.casts.some(o =>
    c.tick === o.tick && c.action === o.action && c.x === o.x && c.y === o.y
  )).map(c => c.action), ["frost", "rally", "frost", "frost"])
  summary.coach = { gate: defense.gate, kills: defense.kills, losses: defense.losses, digest: defense.digest }
}
// The surface allocation and checkpoint capacity describe what the
// renderer owns. The OS footprint is an independent, measured high-water mark.
function checkMac(mac) {
  assert.equal(mac.frames_committed + mac.busy_retries, mac.refreshes)
  assert.ok(mac.surfaces >= 2 && mac.surfaces <= 5)
  assert.ok(mac.surface_bytes >= mac.surfaces * 1536 * 864 * 4)
  assert.equal(mac.frames_by_pool_size.length, 5)
  assert.equal(mac.frames_by_pool_size[0], 1, "the front surface must never be overwritten")
  assert.equal(mac.frames_by_pool_size.reduce((n, x) => n + x, 0), mac.frames_committed)
  assert.ok(mac.surface_allocations >= mac.surfaces &&
    mac.surface_allocations <= mac.surfaces + Math.floor(mac.ticks / 120), "excess surface churn")
  assert.equal(mac.active_samples, mac.ticks / 60)
  assert.ok(mac.mean_active_footprint_bytes > 0 && mac.mean_active_footprint_bytes <= mac.peak_physical_footprint_bytes)
  assert.equal(mac.state_bytes, legion ? 131072 : 65536)
  assert.equal(mac.history_capacity_bytes, 11 * mac.state_bytes)
  assert.ok(mac.early_reuse >= 0 && mac.early_reuse < mac.frames_committed)
  assert.ok(mac.peak_physical_footprint_bytes > 0 && mac.peak_physical_footprint_bytes < 48 * 1024 ** 2,
    "Mac process exceeded the 48 MiB peak budget")
  if (mac.ticks === 3600) {
    assert.equal(mac.idle_surface_bytes * mac.surfaces, mac.surface_bytes, "keep only the visible surface at rest")
    assert.ok(mac.idle_physical_footprint_bytes >= mac.idle_surface_bytes &&
      mac.idle_physical_footprint_bytes < 24 * 1024 ** 2, "Mac result screen exceeded the 24 MiB idle budget")
  }
  for (const name of ["play", "draw", "commit"]) {
    const t = mac.steps[name]
    assert.equal(t.samples, name === "play" ? mac.ticks : mac.frames_committed)
    assert.ok(t.total_ms >= t.max_ms && t.max_ms >= t.p99_ms && t.p99_ms >= t.p95_ms &&
      t.p95_ms >= t.p50_ms && t.p50_ms >= 0)
  }
}

function macRunner() {
  // A direct executable launch skips the environment that Finder and 'open' apply to the signed app.
  const launch = app => JSON.parse(execFileSync("plutil", ["-extract", "LSEnvironment", "json", "-o", "-",
    join(app, "Contents/Info.plist")], { encoding: "utf8" }))
  const environment = launch(files.native)
  assert.deepEqual(environment, { MallocSpaceEfficient: "1", MallocMaxMagazines: "1" })
  assert.deepEqual(launch(files.proof), environment)
  return (...args) => execFileSync(join(files.proof, "Contents/MacOS/FractaraSiege"), args,
    { env: { ...process.env, ...environment }, stdio: ["ignore", 2, 2] })
}

if (!legion) {
  summary.emberfall = await checkEmberfall({ full: values.full, live: values.live, folder, agent, idle })
} else if (values.live && values.grand) {
  await checkGrand({ values, files, folder, summary, art, cli, prove: macRunner() })
  if (values.full) {
    summary.tactics = await checkTactics(folder)
    assert.equal(summary.tactics.positions, 2268)
    console.log("All 2,268 native placements matched Wasm. Both browsers checked all spells, waiting and touch.")
  }
} else if (values.live) {
  const prove = macRunner()
  const dir = join(folder, "native")
  mkdirSync(dir)
  prove("--proof", dir)
  const mac = JSON.parse(readFileSync(join(dir, "proof.json")))
  assert.equal(mac.ticks, 300)
  assert.equal(mac.frames_committed, 301)
  assert.deepEqual(mac.captured_ticks, [0, 60, 120, 240, 300])
  const frames = macFrames(dir, mac.captured_ticks)
  const exe = join(files.native, "Contents/MacOS/FractaraSiege")
  const field = join(files.native, "Contents/Resources/field.rpk")
  const shell = statSync(exe).size, content = statSync(field).size
  // Include the icon, Info.plist and ad hoc signature. Count uncompressed
  // file lengths, independent of the filesystem's allocation unit.
  const bundle = readdirSync(files.native, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .reduce((size, entry) => size + statSync(join(entry.parentPath, entry.name)).size, 0)
  const budget = 1.5 * 1024 ** 2
  assert.ok(bundle < budget, `Mac bundle is ${bundle} bytes, budget ${budget}`)
  assert.equal(sha(field), sha(join(out, "field.rpk")))
  checkMac(mac)
  assert.ok(shell < 512 * 1024, "Mac executable exceeded 512 KiB")
  assert.ok(content < 1.5 * 1024 ** 2, "packed field exceeded 1.5 MiB")
  assert.equal(art.stored_bytes, content)
  assert.equal(art.resident_bytes, mac.art_bytes)
  assert.ok(mac.art_bytes <= 2 * 1024 ** 2, "art in memory exceeded 2 MiB")
  if (legion) {
    assert.ok(mac.art_bytes <= 1.5 * 1024 ** 2, "Legion art exceeded 1.5 MiB in memory")
    assert.ok(content < 1024 ** 2, "Legion field exceeded 1 MiB on disk")
  }
  summary.art = art
  const short = join(folder, "first-five-seconds.json")
  const five = cli("playtest", "--agent", "--ticks", 300, "--save", short)
  const tape = recording(files.agent, short, legion)
  const nativeReplay = join(dir, "replay")
  mkdirSync(nativeReplay)
  prove("--proof", nativeReplay, "--smooth", "--watch", tape.toString("base64"))
  const playback = { file: replayPage(tape, legion), frames: macFrames(nativeReplay, [0, 60, 60.5, 300]) }
  assert.equal(playback.frames.at(-1).kills, five.kills)
  const replayStats = JSON.parse(readFileSync(join(nativeReplay, "proof.json")))
  assert.equal(replayStats.frames_committed, 601)
  assert.deepEqual(replayStats.captured_ticks, [0, 60, 60.5, 300])
  checkMac(replayStats)
  summary.mac = { ...mac, frames, smooth: replayStats, replay: playback.frames, bundle_bytes: bundle,
    bytes: shell, sha256: sha(exe), field_bytes: content, field_sha256: sha(field) }
  if (values.full) {
    console.log("Playing all 3,600 ticks through the Mac display link.")
    const end = join(dir, "agent")
    mkdirSync(end)
    prove("--proof-agent", end)
    const report = JSON.parse(readFileSync(join(end, "proof.json")))
    assert.equal(report.ticks, 3600)
    assert.equal(report.frames_committed, 3601)
    assert.deepEqual(report.captured_ticks, [0, 600, 1800, 3600])
    checkMac(report)
    const frames = macFrames(end, [0, 600, 1800, 3600])
    assert.equal(frames[3].gate, agent.gate)
    assert.equal(frames[3].kills, agent.kills)
    assert.equal(frames[3].state, agentHash, "full native defense must end in the headless agent's exact state")
    summary.mac.campaign = { ...report, frames }
  }
  let seeded
  if (values.full) {
    // Open the same fresh battle a sweep found. There is no tape to supply the seed.
    const seed = 2545
    const path = join(dir, "seed")
    mkdirSync(path)
    prove("--seed", String(seed), "--proof", path)
    const report = JSON.parse(readFileSync(join(path, "proof.json")))
    assert.equal(report.seed, seed)
    checkMac(report)
    const [ready] = macFrames(path, [0])
    assert.notEqual(ready.state, frames[0].state)
    seeded = { seed, file: seedPage(seed, legion), ready }
    summary.mac.seeded = { ...report, ready, page_sha256: sha(seeded.file) }
  }
  let demo
  if (legion) {
    const path = join(dir, "demo")
    mkdirSync(path)
    if (values.full) {
      console.log("Following the camera through sunset with 7,201 submitted frames.")
      prove("--demo", "--smooth", "--proof-agent", path)
    } else prove("--demo", "--proof", path)
    const report = JSON.parse(readFileSync(join(path, "proof.json")))
    assert.equal(report.frames_committed, values.full ? 7201 : 901)
    assert.equal(report.ticks, values.full ? 3600 : 900)
    assert.deepEqual(report.captured_ticks, values.full
      ? [0, 145, 160, 300, 600, 748, 748.5, 900, 1650, 1950, 2540, 3100, 3159, 3159.5, 3445, 3600]
      : [0, 145, 160, 300, 600, 748, 900])
    checkMac(report)
    demo = { file: demoPage(), frames: macFrames(path, report.captured_ticks) }
    if (values.full) {
      assert.deepEqual(demo.frames.at(-1), summary.mac.campaign.frames.at(-1), "the camera must leave the outcome alone")
      for (const [i, frame] of demo.frames.entries()) if (!Number.isInteger(frame.tick)) {
        assert.equal(frame.state, demo.frames[i - 1].state)
        assert.notEqual(frame.pixels, demo.frames[i - 1].pixels)
      }
    }
    summary.mac.demo = { ...report, frames: demo.frames, page_sha256: sha(demo.file) }
  }
  const transfer = gzipSync(readFileSync(files.web), { level: 9 }).length
  summary.web = { bytes: statSync(files.web).size, gzip_bytes: transfer, sha256: sha(files.web), browsers: [] }
  if (legion) assert.ok(transfer < 1024 ** 2, `Legions page is ${transfer} bytes with gzip, over 1 MiB`)
  assert.ok(summary.web.bytes < budget, `Offline page is ${summary.web.bytes} bytes, budget ${budget}`)
  console.log(`Whole Mac app ${bundle} bytes, offline web page ${summary.web.bytes} bytes. Both below ${budget}.`)
  for (const name of ["chromium", "webkit"]) {
    const result = await browserProof(name, files.web, join(folder, name), frames, playback, summary.mac.campaign?.frames, demo, seeded)
    summary.web.browsers.push(result)
    console.log(name + " matched native state and pixels in both battles and branched from the agent.")
  }
  const [chrome, safari] = summary.web.browsers
  assert.deepEqual(chrome.agent, safari.agent)
  if (values.full && legion) {
    summary.web.drill = await checkDrill(folder, cli)
    const page = join(folder, "Emberfall.html")
    assert.deepEqual(cli("showcase", "--save", page), { ok: true, file: page })
    summary.web.showcase = await checkShowcase(page, summary)
    console.log("The offline showcase matched the tour, three replays, touch controls and one-spell fork in both browsers.")
    summary.web.site = await checkSite(folder, summary, cli)
    console.log("Served " + summary.web.site.brotli_bytes + " bytes over local HTTPS. Both browsers matched the offline game and rejected damaged art.")
  }
}
record("summary", summary)
if (values.performance) requireCadence(summary.realtime)
console.log("Siege passed. " + join(folder, "summary.json"))

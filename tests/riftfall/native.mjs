// Live checks use a signed test app with the release clock, drawing and recording
// paths. On replay, rebuild every state and sampled surface in WebAssembly.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { native, project } from "../../tools/riftfall/build.mjs"
import { openTape } from "../../tools/riftfall/world.mjs"
import { verifyNative } from "./evidence.mjs"

const MiB = 1 << 20

function checkInputs(dir) {
  const tape = openTape(readFileSync(join(dir, "native.rfr")))
  const at = n => tape.at(n)
  assert.deepEqual(at(10), [4096 | 131072, 165, 390], "Guide click")
  assert.deepEqual(at(32), [4096 | 131072, 162, 295], "Begin click")
  for (const [tick, mask] of [[17, 256], [24, 8192], [36, 2], [48, 34], [62, 16], [73, 80],
    [84, 65536], [89, 256], [98, 256]]) {
    assert.equal(at(tick)[0] & mask, mask, "AppKit key at tick " + tick)
  }
}

export async function macSessions(base, { record, full, performance }) {
  const sessions = {}
  const fixture = name => fileURLToPath(new URL("./cases/" + name + ".rfr", import.meta.url))
  const uuid = randomUUID()
  const exe = record && join(await native({ qa: true }), "Contents/MacOS/Riftfall")

  async function session(name, { policy = 1, profile = 0, seed = 1, limit = 16000, mode, controls, replay, demo, shots = 1 }) {
    const dir = join(base, name)
    const movie = replay && openTape(readFileSync(replay))
    if (movie) ({ seed, profile } = movie)
    if (record) {
      mkdirSync(dir, { recursive: true })
      const env = { ...process.env }
      for (const key of Object.keys(env)) if (key.startsWith("RIFT_")) delete env[key]
      Object.assign(env, { MallocSpaceEfficient: "1", MallocMaxMagazines: "1",
        RIFT_PROOF: dir, RIFT_POLICY: String(policy), RIFT_STOP: String(limit) })
      if (shots) env.RIFT_CAPTURE = "1"
      if (controls) Object.assign(env, { RIFT_CONTROLS: "1", RIFT_SUITE: uuid })
      if (controls === "read") env.RIFT_RESTORE = "1"
      if (name === "turn") env.RIFT_TURN = "1"
      const args = replay ? [controls === "practice" ? "--rematch" : "--replay", replay] : [demo ? "--demo" : "--fresh", "--seed", "1"]
      console.log("Mac", name, "· keep the window visible")
      execFileSync(exe, args, { env, stdio: "inherit", timeout: 240000, killSignal: "SIGKILL" })
    }
    const r = await verifyNative(dir, seed, profile, record, movie)
    assert.equal(r.mode, mode, name)
    assert.ok(r.shots.length >= shots, name + " is missing capture evidence")
    if (record) console.log(" ", r.mode, r.kills, "kills,", r.shots.length, "matching frames,",
      r.submissionsPerSecond, "submissions/s,", r.workMs.p95, "ms p95,",
      (r.peakPhysicalBytes / MiB).toFixed(2), "MiB peak")
    sessions[name] = r
    return r
  }

  const first = await session("controls", { controls: "write", limit: 115, mode: "pause", shots: 5 })
  checkInputs(join(base, "controls"))
  await session("restore", { controls: "read", limit: 50, mode: "play", profile: 1 << 23, shots: 2 })
  const replay = join(base, "controls/native.rfr")
  const copied = await session("playback", { replay, mode: "pause", shots: 4 })
  assert.equal(copied.hash, first.hash)
  assert.ok(readFileSync(replay).equals(readFileSync(join(base, "playback/native.rfr"))))
  await session("defeat", { policy: 0, mode: "loss", shots: 3 })
  const rematch = await session("last-light", { controls: "practice", mode: "play", shots: 7,
    replay: fixture("46-loss") })
  const lost = readFileSync(join(base, "last-light/fall.rfr"))
  assert.ok(lost.equals(readFileSync(join(base, "last-light/during-victory.rfr"))))
  assert.equal(openTape(lost).length, 4993 + 25)
  assert.equal(rematch.bank, 219)
  assert.ok(rematch.frozenFrames > 0, "Missing the held Last Light pose")
  assert.ok(rematch.shots.some(f => f.mode === 5), "No practice victory on screen")
  const turn = await session("turn", { controls: "practice", mode: "play", shots: 5, replay: fixture("all-three") })
  const echoLoss = readFileSync(join(base, "turn/fall.rfr"))
  assert.ok(echoLoss.equals(readFileSync(join(base, "turn/during-turn.rfr"))))
  assert.deepEqual([turn.bank, turn.challenge], [6, "eclipse"])
  for (const name of ["left-before", "left-after"]) {
    const source = fixture(name)
    await session(name, { replay: source, mode: "play", shots: 2 })
    assert.ok(readFileSync(source).equals(readFileSync(join(base, name, "native.rfr"))))
  }
  const swarm = await session("breach", { policy: 4, mode: "win", shots: 3 })
  assert.deepEqual([swarm.kills, swarm.peakEnemies, swarm.challenge], [1000, 1000, "breach"])
  const shadow = await session("eclipse", { policy: 5, profile: 1 << 22, limit: full ? 16000 : 420,
    mode: full ? "win" : "play", shots: 3 })
  assert.equal(shadow.challenge, "eclipse")
  const campaign = await session("campaign", { demo: true, mode: full ? "win" : "play", limit: full ? 16000 : 420,
    shots: full ? 16 : 3 })
  assert.ok(campaign.perfectDodges >= (full ? 10 : 1), "No duelist counters")
  if (full) {
    for (const r of [campaign, shadow]) {
      assert.deepEqual(r.rooms.toSorted(), [1, 2, 3, 4, 5])
      assert.equal(r.boons.length, 4)
      assert.ok(r.kills >= 180)
      assert.deepEqual([...new Set(r.shots.filter(f => f.mode === 2).map(f => f.room))], [1, 2, 3, 4])
    }
  }
  const garden = join(base, "../agent/conservatory.rfr")
  if (full && (record || existsSync(join(base, "garden")))) {
    const bloom = await session("garden", { replay: garden, mode: "win", shots: 9 })
    assert.deepEqual([bloom.challenge, bloom.room, bloom.boons.length], ["bloom-conservatory", 8, 7])
    assert.deepEqual([...new Set(bloom.shots.filter(f => f.mode === 1).map(f => f.room))], [1, 2, 3, 4, 5, 6, 7, 8])
    assert.ok(readFileSync(garden).equals(readFileSync(join(base, "garden/native.rfr"))))
  }
  if (performance) {
    // Capture-free pass: no synchronous screenshots on a frame boundary.
    const pace = await session("pace", { demo: true, mode: "win", shots: 0 })
    assert.equal(pace.shots.length, 0)
    assert.equal(pace.ticks, campaign.ticks)
    const interruption = join(base, "pace", "hidden.txt")
    if (existsSync(interruption)) assert.fail(readFileSync(interruption, "utf8") + ". Repeat with the window visible.")
    assert.ok(pace.submissionsPerSecond >= 115,
      `Expected 115 submissions/s on a 120 Hz display. Measured ${pace.submissionsPerSecond}, longest gap ${pace.maxGapMs} ms.`)
    assert.ok(pace.workMs.p95 <= 1000 / 120, "p95 work exceeded one 120 Hz interval")
    assert.ok(pace.combatSeconds < pace.ticks / 60 + 2, "Timing trace stalled")
  }
  for (const r of Object.values(sessions)) {
    if (project.renderer === "pixels") assert.ok(r.peakPhysicalBytes < 24 * MiB, "24 MiB Mac physical footprint budget")
    else {
      // Captures retain a second 960×540 render target and a CPU copy. The timing run has neither.
      const budget = r.shots.length ? 140 : 136
      assert.ok(r.peakPhysicalBytes < budget * MiB, budget + " MiB Metal process budget")
      assert.ok(r.wasmBytes <= 3 * MiB, "3 MiB Quads Wasm linear memory budget")
    }
    assert.ok(r.wasmBytes <= 7 * MiB, "7 MiB Wasm linear memory budget")
  }
  return sessions
}

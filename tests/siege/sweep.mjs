// Cross-check a threaded sweep against the public single-seed commands.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { roster } from "../../tools/siege/rosters.mjs"

export function checkSweeps(cli, folder, helper, legion) {
  const path = join(folder, "hardest.json")
  const seeds = [1234, 1235, 1236, 1237]
  const ticks = 161
  const args = ["sweep", "--seed", seeds[0], "--trials", seeds.length, "--ticks", ticks, "--agent"]
  const { timing, saved, ...many } = cli(...args, "--jobs", 8, "--save", path)
  const { timing: serial, ...one } = cli(...args, "--jobs", 1, "--json")
  assert.deepEqual(many, one)
  assert.equal(timing.ticks, seeds.length * ticks)
  assert.ok(timing.jobs >= 1 && timing.jobs <= seeds.length)
  assert.equal(serial.jobs, 1)
  for (const sample of [serial, timing]) {
    assert.ok(sample.cpuMs > 0, "collect CPU time across all workers")
    assert.ok(Math.abs(sample.realtime * 60 - sample.ticksPerSecond) <= 4)
  }
  assert.equal(saved, path)
  assert.equal(many.lastSeed, seeds.at(-1))
  assert.deepEqual(many.outcomes, { held: 0, fighting: seeds.length, breached: 0 })
  assert.match(many.checksum, /^[0-9a-f]{64}$/)

  const games = seeds.map(seed => cli("playtest", "--agent", "--seed", seed, "--ticks", ticks))
  const gates = games.map(g => g.gate).sort((a, b) => a - b)
  assert.deepEqual(many.gate, { min: gates[0], median: (gates[1] + gates[2]) / 2, max: gates[3] })
  games.sort((a, b) => a.gate - b.gate || b.losses - a.losses || a.kills - b.kills || a.seed - b.seed)
  const worst = games[0]
  for (const [key, value] of Object.entries(many.worst)) assert.equal(value, worst[key])
  const replay = cli("replay", path)
  assert.equal(replay.digest, worst.digest)
  assert.ok(replay.casts.length)
  assert.deepEqual(replay.casts, worst.casts)

  const last = cli("sweep", "--seed", 0xffffffff, "--trials", 1, "--ticks", 2)
  assert.equal(last.worst.digest, cli("playtest", "--seed", 0xffffffff, "--ticks", 2).digest)
  assert.equal(last.agent, false)
  const same = cli("sweep", "--seed", seeds[0], "--trials", seeds.length, "--ticks", ticks)
  assert.notEqual(same.checksum, one.checksum)
  const before = readFileSync(path)
  for (const invalid of [["--jobs", 0], ["--trials", 100001], ["--ticks", 0], ["--seed", 0xffffffff, "--trials", 2],
    ["--cast", "0:fire:500:400"], ["--save", path]]) {
    const child = spawnSync("./rend", ["siege", ...(legion ? ["--" + roster(legion).folder] : []), "sweep", ...invalid], { encoding: "utf8" })
    assert.equal(child.status, 2, invalid.join(" "))
    assert.equal(JSON.parse(child.stdout).ok, false)
  }
  assert.deepEqual(readFileSync(path), before)
  for (const bad of [[0xffffffff, 2, 1, 1, 0], [0, 0, 1, 1, 0], [0, 1, 1, 1, 2], [0, 1, 1, 1025, 0]]) {
    const child = spawnSync(helper, ["sweep", ...bad])
    assert.equal(child.status, 2)
    assert.equal(child.stdout.length, 0)
  }
  console.log("Single-seed play, serial sweeps and parallel sweeps agree. Replayed the toughest seed.")
}

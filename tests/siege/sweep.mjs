// Cross-check a threaded sweep against the public single-seed commands.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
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
  assert.ok(!("orders" in many))

  const games = seeds.map(seed => cli("playtest", "--agent", "--seed", seed, "--ticks", ticks))
  const gates = games.map(g => g.gate).sort((a, b) => a - b)
  assert.deepEqual(many.gate, { min: gates[0], median: (gates[1] + gates[2]) / 2, max: gates[3] })
  const toughest = list => list.sort((a, b) => a.gate - b.gate || b.losses - a.losses || a.kills - b.kills || a.seed - b.seed)[0]
  const worst = toughest(games)
  for (const [key, value] of Object.entries(many.worst)) assert.equal(value, worst[key])
  const replay = cli("replay", path)
  assert.equal(replay.digest, worst.digest)
  assert.ok(replay.casts.length)
  assert.deepEqual(replay.casts, worst.casts)

  // Freeze a recording from another seed. Only its orders due by --ticks transfer, the last tick included.
  const first = join(folder, "first-orders.json")
  const orders = [[30, "rally"], [60, "fire"], [90, "frost"]].map(([tick, action]) => ({ tick, action, x: 768, y: 432 }))
  const flags = casts => casts.flatMap(c => ["--cast", `${c.tick}:${c.action}:${c.x}:${c.y}`])
  const untimed = ({ timing, saved, ...rest }) => rest
  const source = cli("playtest", "--seed", 99, "--ticks", 90, ...flags(orders), "--save", first)
  const frozen = ["sweep", "--orders", first, "--seed", seeds[0], "--trials", seeds.length]
  for (const limit of [60, ticks]) {
    const due = orders.filter(c => c.tick <= limit)
    const file = join(folder, `frozen-${limit}.json`)
    const wide = untimed(cli(...frozen, "--ticks", limit, "--jobs", 8, "--save", file))
    assert.deepEqual(wide, untimed(cli(...frozen, "--ticks", limit, "--jobs", 1)))
    assert.deepEqual(wide.orders, { file: first, seed: 99, digest: source.digest, casts: due.length })
    const hardest = toughest(seeds.map(seed => cli("playtest", "--seed", seed, "--ticks", limit, ...flags(due))))
    for (const [key, value] of Object.entries(wide.worst)) assert.equal(value, hardest[key])
    const kept = cli("replay", file)
    assert.deepEqual(kept.casts, due)
    assert.equal(kept.digest, hardest.digest)
  }

  if (!legion) {
    // Seed 1236 falls on tick 3102. The same three orders keep 1234
    // alive long enough for another cast. Only the prefix belongs in a loss.
    const fall = cli("playtest", "--seed", 1236, "--ticks", 3600, ...flags(orders))
    assert.equal(fall.verdict, "breached")
    const late = join(folder, "late-orders.json")
    const lost = join(folder, "lost.json")
    cli("playtest", "--seed", 1234, "--ticks", fall.tick,
      ...flags([...orders, { ...orders[0], tick: fall.tick }]), "--save", late)
    const loss = cli("sweep", "--orders", late, "--seed", fall.seed, "--trials", 1, "--save", lost)
    assert.deepEqual(loss.outcomes, { held: 0, fighting: 0, breached: 1 })
    assert.equal(loss.orders.casts, orders.length + 1)
    assert.equal(loss.worst.digest, fall.digest)
    assert.equal(loss.timing.ticks, fall.tick)
    assert.deepEqual(cli("replay", lost).casts, orders)
  }

  const last = cli("sweep", "--seed", 0xffffffff, "--trials", 1, "--ticks", 2)
  assert.equal(last.worst.digest, cli("playtest", "--seed", 0xffffffff, "--ticks", 2).digest)
  assert.equal(last.agent, false)
  const same = cli("sweep", "--seed", seeds[0], "--trials", seeds.length, "--ticks", ticks)
  assert.notEqual(same.checksum, one.checksum)
  const damaged = join(folder, "changed-orders.json")
  const edited = JSON.parse(readFileSync(first))
  edited.casts[0].x++
  writeFileSync(damaged, JSON.stringify(edited))
  const before = readFileSync(path)
  for (const invalid of [["--jobs", 0], ["--trials", 100001], ["--ticks", 0], ["--seed", 0xffffffff, "--trials", 2],
    ["--cast", "0:fire:500:400"], ["--save", path], ["--orders", first, "--agent"], ["--orders", damaged],
    ["--orders", first, "--cast", "0:fire:500:400"], ["--orders", join(folder, "missing.json")]]) {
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
  for (const [input, ...bad] of [["0", 0, 0, 1, 1], ["0", 0, 1, 1, 1025], ["0", 0, 1, 1, 1, 0],
    ["1 0 1 768", 0, 1, 1, 1], ["1 2 1 768 432", 0, 1, 1, 1], ["2 1 1 768 432 0 2 768 432", 0, 1, 1, 1],
    ["1 1 1 1536 432", 0, 1, 1, 1], ["1 1 2 10 864", 0, 1, 1, 1],
    ["2 1 1 768 432 1 1 768 432", 0, 128, 1, 8],
    ["2 3500 1 100 200 3599 0 100 200", 1234, 2, 3600, 2]]) {
    const child = spawnSync(helper, ["orders", ...bad], { input })
    assert.equal(child.status, 2, `orders ${bad.join(" ")} < ${input}`)
    assert.equal(child.stdout.length, 0)
    assert.equal(child.stderr.toString().trim().split("\n").length, 1)
  }
  console.log("Single-seed play, serial sweeps and parallel sweeps agree. Replayed the toughest seed.")
}

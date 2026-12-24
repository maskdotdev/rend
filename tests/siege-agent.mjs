// Usage: node tests/siege-agent.mjs /absolute/path/to/siege-play
// Plays the siege as an agent would, through runAgent and the helper built from tools/siege/play.c.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"

const helper = process.argv[2]
if (!helper || !isAbsolute(helper)) {
  console.error("Usage: node tests/siege-agent.mjs /absolute/path/to/siege-play")
  process.exit(2)
}

const home = mkdtempSync(join(tmpdir(), "rend-siege-"))
after(() => rmSync(home, { recursive: true, force: true }))
let files = 0
const fresh = () => join(home, `case-${++files}.json`)

const launcher = `import { runAgent } from ${JSON.stringify(new URL("../tools/siege/search.mjs", import.meta.url).href)}
process.exitCode = await runAgent(process.argv[1], process.argv.slice(2))`

function agentWith(exe, args) {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", launcher, "--", exe, ...args.map(String)],
    { encoding: "utf8", maxBuffer: 2 ** 26 })
  assert.equal(child.stderr, "")
  assert.match(child.stdout, /^[^\n]+\n$/, "exactly one line")
  return { status: child.status, ...JSON.parse(child.stdout) }
}

function agent(...args) {
  const result = agentWith(helper, args)
  assert.equal(result.status, 0, result.message)
  assert.equal(result.ok, true)
  return result
}

function refused(status, reason, ...args) {
  const result = agentWith(helper, args)
  assert.equal(result.ok, false, `${args.join(" ")} should fail`)
  assert.match(result.message, reason)
  assert.equal(result.status, status, result.message)
}

const playtest = (ticks, ...casts) => agent("playtest", "--ticks", ticks, ...casts.flatMap((cast) => ["--cast", cast]))
const read = (path) => JSON.parse(readFileSync(path, "utf8"))

test("a new siege has a whole gate, no dead and no time on the clock", () => {
  const { seed, ticks, casts, verdict, tick, gate, kills, losses } = playtest(0)
  assert.deepEqual({ seed, ticks, casts, verdict, tick, gate, kills, losses },
    { seed: 1234, ticks: 0, casts: [], verdict: "fighting", tick: 0, gate: 1000, kills: 0, losses: 0 })
})

test("a request repeats exactly, and --json changes nothing", () => {
  const first = playtest(900, "60:fire:790:420", "360:frost:600:390")
  assert.deepEqual(playtest(900, "60:fire:790:420", "360:frost:600:390"), first)
  assert.deepEqual(agent("playtest", "--json", "--ticks", 900, "--cast", "60:fire:790:420", "--cast", "360:frost:600:390"), first)
  assert.notEqual(agent("playtest", "--ticks", 900, "--seed", 1235).digest, playtest(900).digest)
})

test("fire kills beasts where it lands, at once", () => {
  assert.ok(playtest(0, "0:fire:900:420").kills > 0)
  const wide = playtest(0, "0:fire:20:840")
  assert.equal(wide.kills, 0)
  assert.equal(wide.losses, 0)
  assert.equal(playtest(0, "0:fire:400:420").losses, 0, "fire spares guards")
})

test("frost holds beasts back from the line", () => {
  assert.equal(playtest(0, "0:frost:860:420").kills, 0)
  assert.ok(playtest(480, "300:frost:760:420").losses < playtest(480).losses)
})

test("frozen beasts burn twice as fast", () => {
  const both = playtest(90, "0:frost:930:420", "0:fire:930:420")
  assert.ok(both.kills > playtest(90, "0:fire:930:420").kills)
  assert.ok(both.kills > playtest(90, "0:frost:930:420").kills)
})

test("rally touches guards and not beasts", () => {
  const idle = playtest(600)
  assert.notEqual(playtest(600, "300:rally:700:420").digest, idle.digest)
  // Nobody stands under the HUD, so only the spell's own words change.
  const { gate, kills, losses } = playtest(600, "300:rally:20:840")
  assert.deepEqual({ gate, kills, losses }, { gate: idle.gate, kills: idle.kills, losses: idle.losses })
})

test("a cooldown ends on its exact tick", () => {
  for (const [spell, wait] of [["rally", 480], ["fire", 300], ["frost", 600]]) {
    refused(2, /cast 2 .*cooldown/, "playtest", "--ticks", 700, "--cast", `9:${spell}:700:400`, "--cast", `${8 + wait}:${spell}:700:400`)
    playtest(700, `9:${spell}:700:400`, `${9 + wait}:${spell}:700:400`)
  }
})

test("a cast after the end is refused", () => {
  const { tick, verdict } = playtest(3600)
  assert.notEqual(verdict, "fighting")
  refused(2, new RegExp(`ended at tick ${tick}`), "playtest", "--cast", "3600:fire:700:400")
})

test("impossible requests are refused with a reason", () => {
  for (const [reason, ...args] of [
    [/playtest, search, sweep or replay/],
    [/playtest, search, sweep or replay/, "toString"],
    [/--ticks/, "playtest", "--ticks", "3601"],
    [/--ticks/, "playtest", "--ticks=-1"],
    [/--ticks/, "playtest", "--ticks", "1e3"],
    [/--seed/, "playtest", "--seed", "4294967296"],
    [/--turbo/, "playtest", "--turbo"],
    [/--cast must look like/, "playtest", "--cast", "60:fire:790"],
    [/rally, fire or frost/, "playtest", "--cast", "60:storm:790:420"],
    [/cast 1: x/, "playtest", "--cast", "60:fire:1536:420"],
    [/cast 1: y/, "playtest", "--cast", "60:fire:790:864"],
    [/cast 1: tick/, "playtest", "--ticks", "59", "--cast", "60:fire:790:420"],
    [/cast 2: .*order/, "playtest", "--cast", "60:fire:790:420", "--cast", "59:frost:790:420"],
    [/--ticks/, "search", "--at", "3500", "--ticks", "101"],
    [/--trials/, "search", "--trials", "0"],
    [/--jobs/, "search", "--jobs", "0"],
    [/cast 1: tick/, "search", "--at", "600", "--cast", "600:fire:790:420"],
    [/before tick 0/, "search", "--at", "0", "--cast", "0:fire:790:420"],
    [/one case file/, "replay"],
    [/cannot be read/, "replay", join(home, "missing.json")],
  ]) refused(2, reason, ...args)
})

test("a missing helper is an error, not an empty result", () => {
  const result = agentWith(join(home, "nothing"), ["playtest"])
  assert.equal(result.status, 2)
  assert.match(result.message, /ENOENT/)
})

test("a saved playtest replays and is never replaced", () => {
  const file = fresh()
  const args = ["playtest", "--ticks", 900, "--cast", "60:fire:790:420", "--cast", "360:frost:600:390", "--save", file]
  const { digest, gate, kills, losses } = agent(...args)
  const text = readFileSync(file, "utf8")
  const saved = JSON.parse(text)
  assert.deepEqual([saved.version, saved.seed, saved.ticks, saved.digest], [1, 1234, 900, digest])
  assert.deepEqual(saved.casts, [{ tick: 60, action: "fire", x: 790, y: 420 }, { tick: 360, action: "frost", x: 600, y: 390 }])
  assert.deepEqual(saved.expect, { verdict: "fighting", tick: 900, gate, kills, losses })
  assert.equal(agent("replay", file).digest, digest)
  refused(2, /already exists/, ...args)
  assert.equal(readFileSync(file, "utf8"), text)
})

test("the visual agent holds the gate and its exact orders replay without the agent", () => {
  const idle = playtest(3600)
  assert.equal(idle.verdict, "breached")
  const file = fresh()
  const auto = agent("playtest", "--agent", "--save", file)
  assert.equal(auto.verdict, "held")
  assert.equal(auto.tick, 3600)
  assert.deepEqual(new Set(auto.casts.map(c => c.action)), new Set(["rally", "fire", "frost"]))
  assert.equal(agent("replay", file).digest, auto.digest)
  refused(2, /--agent/, "playtest", "--agent", "--cast", "0:fire:768:420")
})

test("the original defenses and the external agent's perfect defense still replay", () => {
  const play = name => agent("replay", fileURLToPath(new URL(`../examples/siege/cases/${name}.json`, import.meta.url)))
  const hold = play("hold"), breach = play("breach")
  assert.equal(hold.seed, breach.seed)
  assert.deepEqual([hold.verdict, hold.gate, hold.tick], ["held", 936, 3600])
  assert.deepEqual([breach.verdict, breach.gate, breach.tick], ["breached", 0, 3107])
  const perfect = play("perfect")
  assert.equal(perfect.seed, hold.seed)
  assert.deepEqual([perfect.verdict, perfect.gate, perfect.tick], ["held", 1000, 3600])
  assert.equal(perfect.casts.length, hold.casts.length)
  // Delaying an order can move it past several unchanged casts.
  const order = ({ tick, action, x, y }) => [tick, action, x, y].join(":")
  const original = new Set(hold.casts.map(order))
  assert.equal(perfect.casts.filter(cast => !original.has(order(cast))).length, 4)
})

test("damaged, stale and impossible recordings are refused", () => {
  const file = fresh()
  agent("playtest", "--ticks", 400, "--cast", "60:fire:790:420", "--save", file)
  const attempt = (status, reason, text) => {
    const path = fresh()
    writeFileSync(path, text)
    refused(status, reason, "replay", path)
  }
  // Someone who edits a recording can also fix its checksum.
  const reseal = ({ checksum, ...body }) => ({ ...body, checksum: createHash("sha256").update(JSON.stringify(body)).digest("hex") })
  const edit = (change) => { const value = read(file); change(value); return value }

  attempt(2, /cannot be read/, "")
  attempt(2, /cannot be read/, readFileSync(file, "utf8").slice(0, -20))
  for (const text of ["null", "[]", "7", "{}"]) attempt(2, /version/, text)
  for (const version of [0, 2, "1"]) attempt(2, /version/, JSON.stringify(reseal(edit((c) => { c.version = version }))))
  for (const [reason, change] of [
    [/ticks/, (c) => { c.ticks = 3601 }],
    [/must be numbers/, (c) => { c.seed = "1234" }],
    [/must be numbers/, (c) => { delete c.ticks }],
    [/seed/, (c) => { c.seed = 0.5 }],
    [/list of casts/, (c) => { delete c.casts }],
    [/numbers/, (c) => { c.casts = [null] }],
    [/rally, fire or frost/, (c) => { c.casts[0].action = 2 }],
    [/cast 1: tick/, (c) => { c.casts[0].tick = 401 }],
    [/checksum/, (c) => { c.note = "extra" }],
    [/checksum/, (c) => { c.casts[0].power = 9 }],
    [/checksum/, (c) => { delete c.expect }],
    [/cooldown/, (c) => { c.casts.push({ ...c.casts[0], tick: 61 }) }],
  ]) attempt(2, reason, JSON.stringify(reseal(edit(change))))

  for (const [field, change] of [
    ["digest", (c) => { c.seed += 1 }],
    ["digest", (c) => { c.casts[0].x += 1 }],
    ["tick", (c) => { c.ticks -= 1 }],
    ["gate", (c) => { c.expect.gate -= 1 }],
    ["kills", (c) => { c.expect.kills += 1 }],
    ["verdict", (c) => { c.expect.verdict = "held" }],
    ["digest", (c) => { c.digest = "0".repeat(16) }],
  ]) {
    attempt(2, /checksum/, JSON.stringify(edit(change)))
    attempt(1, new RegExp(`${field} was`), JSON.stringify(reseal(edit(change))))
  }
})

test("threads change the time a search takes and nothing else", () => {
  const args = ["search", "--at", 600, "--ticks", 120, "--trials", 120]
  const { timing: one, ...alone } = agent(...args, "--jobs", 1)
  const { timing: six, ...together } = agent(...args, "--jobs", 6)
  assert.deepEqual(together, alone)
  assert.equal(one.jobs, 1)
  assert.ok(six.jobs >= 1 && six.jobs <= 6)
  // One thread waits through the window once. More threads each repeat some of that wait.
  assert.ok(one.ticks > 120 && one.ticks < 121 * 120)
  assert.ok(six.ticks >= one.ticks && six.ticks <= one.ticks + 5 * 120)
  for (const timing of [one, six]) {
    assert.ok(timing.ms > 0 && timing.cpuMs > 0 && timing.trialsPerSecond > 0)
    assert.ok(Math.abs(timing.realtime * 60 - timing.ticksPerSecond) <= 4)
  }
})

test("a search ranks real branches against doing nothing, and its best replays", () => {
  const file = fresh()
  const found = agent("search", "--at", 600, "--ticks", 300, "--trials", 200, "--cast", "60:fire:790:420", "--save", file)
  const { trials, baseline, best, top } = found
  assert.deepEqual([trials.requested, trials.ran], [200, 200])
  assert.ok(trials.distinctOutcomes > 100 && trials.distinctOutcomes <= 200)
  const score = ({ verdict, tick, gate, kills, losses }) => ({ verdict, tick, gate, kills, losses })
  assert.deepEqual(baseline, score(playtest(900, "60:fire:790:420")))
  assert.deepEqual(best, top[0])
  for (const [i, { trial, gate, kills, losses, gain, casts }] of top.entries()) {
    assert.deepEqual(gain, { gate: gate - baseline.gate, kills: kills - baseline.kills, losses: losses - baseline.losses })
    for (const { tick } of casts) assert.ok(tick >= 600 && tick < 900)
    if (i === 0) continue
    const above = top[i - 1]
    const order = [above.gate - gate, above.kills - kills, losses - above.losses, trial - above.trial]
    assert.ok(order.find((n) => n !== 0) > 0, "best first, earliest breaks a tie")
  }
  const saved = read(file)
  assert.equal(saved.ticks, 900)
  assert.deepEqual(saved.casts, [{ tick: 60, action: "fire", x: 790, y: 420 }, ...best.casts])
  const replayed = agent("replay", file)
  assert.deepEqual(score(replayed), score(best))
  assert.equal(replayed.digest, found.digest)
})

test("a search waits for cooldowns the player already started", () => {
  const all = ["--cast", "0:rally:600:400", "--cast", "0:fire:900:400", "--cast", "0:frost:900:400"]
  const stuck = agent("search", "--at", 1, "--ticks", 100, "--trials", 50, ...all)
  assert.deepEqual([stuck.trials.ran, stuck.best.trial, stuck.best.casts], [0, 0, []])
  const waiting = agent("search", "--at", 1, "--ticks", 400, "--trials", 50, ...all)
  assert.ok(waiting.trials.ran > 0)
  for (const { casts } of waiting.top) for (const { action, tick } of casts) assert.ok(action === "fire" && tick >= 300)
})

test("when every branch loses, holding longer beats extra kills", () => {
  // Seed 1234, trial 2 gets 872 kills at tick 3107. Trial 9 gets 869, but holds until 3109.
  const { top, best } = agent("search", "--at", 3000, "--ticks", 500, "--trials", 40)
  assert.equal(best.verdict, "breached")
  assert.ok(best.tick >= 3109)
  for (let i = 1; i < top.length; i++) assert.ok(top[i - 1].tick >= top[i].tick)
})

test("a long search only reports casts that happened", () => {
  const file = fresh()
  const late = agent("search", "--at", 2100, "--ticks", 1500, "--trials", 12, "--save", file)
  assert.notEqual(late.baseline.verdict, "fighting")
  // A breach can end a late branch before its cooldowns expire. Test recasting while both armies
  // are still fighting, and independently verify truncation in the terminal window.
  const early = agent("search", "--at", 60, "--ticks", 1500, "--trials", 16)
  assert.ok(early.top.some(({ casts }) => new Set(casts.map((cast) => cast.action)).size < casts.length),
    "a long window has room to cast a spell again")
  for (const { casts, tick } of late.top) for (const cast of casts) assert.ok(cast.tick < tick)
  agent("replay", file)
})

test("the helper refuses input it cannot use, with no partial result", () => {
  for (const [args, input] of [
    [[], ""],
    [["play", "1234"], "0"],
    [["play", "1234", "3601"], "0"],
    [["play", "-1", "0"], "0"],
    [["play", "1234", "10"], ""],
    [["play", "1234", "10"], "1 5 2 700"],
    [["play", "1234", "10"], "1 5 0 700 400"],
    [["play", "1234", "10"], "1 5 4 700 400"],
    [["play", "1234", "10"], "1 5 2 1536 400"],
    [["play", "1234", "10"], "1 11 2 700 400"],
    [["play", "1234", "10"], "2 5 2 700 400 4 3 700 400"],
    [["search", "1234", "10", "10", "2"], "0 2 0"],
    [["search", "1234", "10", "10", "2"], "0 1 1 9 2 700 400"],
    [["search", "1234", "10", "10", "2"], "0 2 1 15 1 600 400 1 14 2 700 400"],
    [["search", "1234", "3600", "0", "2"], "0 1 0"],
    [["search", "1234", "3000", "601", "2"], "0 1 0"],
  ]) {
    const child = spawnSync(helper, args, { input, encoding: "utf8" })
    assert.deepEqual([child.status, child.stdout], [2, ""], `${args.join(" ")} < ${input}`)
    assert.match(child.stderr, /\S/)
  }
  assert.equal(existsSync(join(home, "nothing")), false)
})

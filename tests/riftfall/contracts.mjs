import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"
import { journey } from "./dungeons.mjs"
import { trials, wasm } from "../../tools/riftfall/build.mjs"
import { Tape, machine, names, openTape, play, policies, summary, worldHash } from "../../tools/riftfall/world.mjs"

const root = fileURLToPath(new URL("../..", import.meta.url))
const pipes = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
const maxSeed = 0xffffffff
const worldWords = 16384
const maxTicks = 216000

// Word offsets from examples/riftfall/src/state.blood.
const MODE = 0, SEED = 1, TIME = 3, AGE = 4, ROOM = 5, BANK = 6, WON = 8, HELD = 11, LIMIT = 15,
  HP = 18, MAX_HP = 19, FOCUS = 20, KILLS = 32, SHARDS = 33, ALIVE = 34, CHOICES = 48, UP = 52, PICKED = 73
const HOME = 0, PLAY = 1, DRAFT = 2, LOSS = 4, WIN = 5
const boonCount = 12

// The seed ranges touch both ends of u32. Breach is slow, so it runs once and briefly.
const batches = [
  { policy: "scout", seed: 0, count: 16, ticks: 14400 },
  { policy: "kite", seed: 0x7ffffff0, count: 32, ticks: 3600 },
  { policy: "rush", seed: maxSeed - 15, count: 16, ticks: 3600 },
  { policy: "idle", seed: 12345, count: 4, ticks: 1200 },
  { policy: "eclipse", seed: 111, count: 4, ticks: 14400 },
  { policy: "duelist", seed: 1, count: 8, ticks: 14400 },
  { policy: "breach", seed: 7, count: 1, ticks: 600 },
  ...policies.slice(7).map(policy => ({ policy, seed: 1, count: 4, ticks: 14400 })),
]

function checker() {
  let count = 0
  function ok(value, message) {
    count++
    assert.ok(value, message)
  }
  return {
    ok,
    same(actual, expected, message) {
      count++
      assert.deepStrictEqual(actual, expected, message)
    },
    // Compares without printing either file on failure.
    sameBytes(actual, expected, message) {
      ok(Buffer.compare(actual, expected) === 0, message + ": the bytes differ")
    },
    fails(action, text) {
      let message
      try { action() } catch (error) { message = error.message }
      ok(message?.includes(text), `Expected an error with "${text}", got ${JSON.stringify(message)}`)
    },
    count: () => count,
  }
}

function cli(...args) {
  return JSON.parse(execFileSync("./rend", ["riftfall", ...args.map(String)], { cwd: root, ...pipes }))
}

function refused(check, args, text) {
  let error
  try { cli(...args) } catch (caught) { error = caught }
  check.ok(error, `The CLI accepted ${args[0]}, expected "${text}"`)
  check.ok(error.status > 0 && error.stdout === "" && error.stderr.includes("riftfall: ") && error.stderr.includes(text),
    `Expected "${text}" from ${args[0]}, got: ${String(error.stderr ?? error.message).slice(0, 300)}`)
}

function nativeRows(check, exe, { seed, count, policy, ticks }, jobs) {
  const args = [seed, count, jobs, policies.indexOf(policy), ticks].map(String)
  const lines = execFileSync(exe, args, pipes).trimEnd().split("\n")
  const [tag, threads, inputs] = lines.pop().split(" ")
  check.same([tag, Number(threads), lines.length], ["time", jobs, count], policy + " batch shape")
  const total = lines.reduce((sum, line) => sum + parseRow(line).inputs, 0)
  check.same(Number(inputs), total, policy + " batch input total")
  return lines
}

function parseRow(line) {
  const [seed, mode, room, inputs, ticks, health, kills, shards, peakEnemies, picked, perfectDodges, hash] = line.split(" ").map(Number)
  return { seed, mode, room, inputs, ticks, health, kills, shards, peakEnemies, picked, perfectDodges, hash }
}

// Edits the words of a tape and signs the result with a valid checksum.
function forge(bytes, edit) {
  const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const words = Uint32Array.from({ length: bytes.byteLength / 4 }, (_, i) => source.getUint32(i * 4, true))
  edit(words)
  words[5] = 0
  words[5] = worldHash(words)
  const target = new DataView(new ArrayBuffer(bytes.byteLength))
  words.forEach((word, i) => target.setUint32(i * 4, word, true))
  return new Uint8Array(target.buffer)
}

function firstDifference(left, right) {
  const length = Math.min(left.length, right.length)
  for (let i = 0; i < length; i++) {
    const a = left.at(i), b = right.at(i)
    if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]) return i
  }
  return length
}

function testCodec(check) {
  const blank = new Uint32Array(worldWords)
  const tape = new Tape(maxSeed, 0xf2ffffff)
  check.fails(() => tape.encode(blank), "has no ticks to encode")

  const extreme = [0x3ffff, 959, 539]
  for (let i = 0; i < 4096; i++) tape.append(...extreme)
  check.same(tape.encode(blank).length, 32, "4096 equal ticks fit in one run")
  tape.append(...extreme)
  check.same(tape.encode(blank).length, 40, "tick 4097 opens a second run")
  const tail = [[0, 0, 0], [0, 1, 0], [0, 0, 1]]
  for (const input of tail) tape.append(...input)
  const bytes = tape.encode(blank)
  check.same(bytes.length, 64, "a change of keys, x or y opens a run")
  check.sameBytes(tape.encode(blank), bytes, "Encoding twice")

  // Unaligned input is legal, and the reader keeps its own copy.
  const shifted = new Uint8Array(bytes.length + 1)
  shifted.set(bytes, 1)
  const opened = openTape(shifted.subarray(1))
  check.same(opened.version, 3, "a new run uses current rules")
  check.fails(() => new Tape(1, 0, 4), "unsupported rules")
  shifted.fill(0)
  check.same([opened.seed, opened.profile, opened.length, opened.finalHash],
    [maxSeed, 0xf2ffffff, 4100, worldHash(blank)], "tape header")
  const expected = new Map([[4099, tail[2]], [0, extreme], [4096, extreme], [4095, extreme], [4098, tail[1]], [4097, tail[0]]])
  for (const [tick, input] of expected) check.same(opened.at(tick), input, "random access at tick " + tick)
  check.fails(() => opened.at(4100), "tick must be an integer")
  check.fails(() => opened.at(-1), "tick must be an integer")

  check.fails(() => new Tape(maxSeed + 1, 0), "seed must be an integer")
  check.fails(() => new Tape(0, 0x100000000), "profile must be an integer")
  check.fails(() => tape.append(0x40000, 0, 0), "keys must be an integer")
  check.fails(() => tape.append(0, 960, 0), "x must be an integer")
  check.fails(() => tape.append(0, 0, 540), "y must be an integer")
  check.fails(() => tape.append(0.5, 0, 0), "keys must be an integer")
  check.same(tape.length, 4100, "rejected input records nothing")
  check.fails(() => tape.encode(new Uint32Array(4)), "world must have")

  const full = new Tape(0, 0)
  let accepted = 0
  while (accepted <= maxTicks && full.append(0, 0, 0)) accepted++
  check.same([accepted, full.length], [maxTicks, maxTicks], "a tape stops at one hour")
  const longest = full.encode(blank)
  check.same(longest.length, 24 + Math.ceil(maxTicks / 4096) * 8, "an idle hour stays compact")
  check.same(openTape(longest).at(maxTicks - 1), [0, 0, 0], "last tick of a full tape")
  return bytes
}

function testMalformed(check, bytes) {
  const checksummed = [
    [w => { w[0] ^= 1 }, "not in RFR1 or RFR2 or RFR3 format"],
    [w => { w[0] = 0x34524652 }, "not in RFR1 or RFR2 or RFR3 format"],
    [w => { w[3] = 0 }, "tick count is out of range"],
    [w => { w[3] = maxTicks + 1 }, "tick count is out of range"],
    [w => { w[3]++ }, "runs do not fill the tick count"],
    [w => { w[3]-- }, "runs exceed the tick count"],
    [w => { w[6] = 0x40000 }, "reserved key bits"],
    [w => { w[7] = (w[7] & ~0x3ff) | 960 }, "x out of range"],
    [w => { w[7] = (w[7] & ~0xffc00) | (540 << 10) }, "y out of range"],
  ]
  for (const [edit, text] of checksummed) check.fails(() => openTape(forge(bytes, edit)), text)

  const corrupt = Uint8Array.from(bytes)
  corrupt[corrupt.length - 1] ^= 1
  check.fails(() => openTape(corrupt), "checksum does not match")
  check.fails(() => openTape(bytes.subarray(0, 24)), "file is too short")
  check.fails(() => openTape(bytes.subarray(0, bytes.length - 1)), "incomplete run")
  check.fails(() => openTape(new Uint8Array(24 + maxTicks * 8 + 8)), "file is too long")
  check.fails(() => openTape(Array.from(bytes)), "must be a Uint8Array")
}

// Steps one run by hand and returns the first broken rule, if any.
function brokenRule(world, seed, policy, limit) {
  const { s } = world
  world.reset(seed)
  for (let i = 0; i < limit && s[MODE] !== WIN && s[MODE] !== LOSS; i++) {
    const mode = s[MODE], time = s[TIME], kills = s[KILLS]
    const keys = world.agent(policy)
    world.tick(keys)
    const launched = mode === HOME && s[MODE] === PLAY
    const rules = {
      "mode and room in range": s[MODE] < names.length && s[ROOM] <= 4,
      "seed is stable": s[SEED] === seed,
      "held keys are recorded": s[HELD] === keys,
      "health and focus are capped": s[HP] <= s[MAX_HP] && s[FOCUS] <= 100,
      "living enemies fit in their slots": s[ALIVE] <= s[LIMIT] && s[LIMIT] <= 1000,
      "combat time advances by at most one": launched || s[TIME] === time || s[TIME] === time + 1,
      "kills never drop": launched || s[KILLS] >= kills,
      "a loss means no health": s[MODE] !== LOSS || s[HP] === 0,
      "a win means some health": s[MODE] !== WIN || s[HP] > 0,
    }
    if (s[MODE] === DRAFT && s[AGE] === 0) {
      const cards = Array.from(s.slice(CHOICES, CHOICES + 3))
      rules["a draft offers three different open boons"] = new Set(cards).size === 3 &&
        cards.every(card => card < boonCount && s[UP + card] < 3)
      const stacks = s.slice(UP, UP + boonCount).reduce((sum, n) => sum + n, 0)
      rules["every pick adds one stack"] = stacks === summary(world).boons.length
    }
    for (const [name, holds] of Object.entries(rules)) if (!holds) return `${name} (tick ${i})`
  }
  return null
}

function testState(check, world) {
  const { s } = world
  check.same(brokenRule(world, 1, policies.indexOf("scout"), 14400), null, "scout state rules")
  check.same(names[s[MODE]], "win", "scout wins seed 1")
  check.same([s[BANK], s[WON]], [Math.min(s[SHARDS], 999999), 1], "a win pays its shards once")
  check.same(world.profile(), (s[BANK] | (1 << 22)) >>> 0, "a win is packed in the profile")
  check.same(brokenRule(world, maxSeed, policies.indexOf("rush"), 3600), null, "rush state rules")

  const profiles = [
    [0, 0, "new profile"],
    [60 | (1 << 20) | (1 << 22) | (1 << 23), 60 | (1 << 20) | (1 << 22) | (1 << 23), "paid kit"],
    [59 | (1 << 20), 59, "unpaid kit"],
    [500 | (3 << 20), 500, "unknown kit"],
    [0xfffff, 999999, "bank cap"],
    [0xf2e000ff, 0xf2e000ff, "full dungeon route and original profile"],
    [0xffc000ff, 0x00c000ff, "reserved route code"],
  ]
  for (const [input, output, name] of profiles) {
    world.reset(0, input)
    check.same(world.profile(), output, name)
  }

  world.reset(3)
  const before = worldHash(s)
  for (const input of [[0x40000, 0, 0], [0, 960, 0], [0, 0, 540]]) {
    check.fails(() => world.tick(...input), "Wasm refused rend_advance")
    check.same(worldHash(s), before, "a refused tick changes nothing")
  }
}

// Native rows match for one and several threads, then sampled seeds match two
// independent Wasm machines and a replay of the encoded inputs.
function testBatch(check, exe, world, other, batch) {
  const lines = nativeRows(check, exe, batch, 1)
  check.same(nativeRows(check, exe, batch, Math.min(4, batch.count)), lines, batch.policy + " rows depend on jobs")
  const rows = lines.map(parseRow)
  check.same(rows.map(row => row.seed), rows.map((_, i) => batch.seed + i), batch.policy + " seed order")

  const policy = policies.indexOf(batch.policy)
  for (const index of new Set([0, 1, batch.count >> 1, batch.count - 1])) {
    const row = rows[index]
    if (!row) continue
    const label = `${batch.policy} seed ${row.seed}`
    const options = { seed: row.seed, policy, limit: batch.ticks }
    const { bytes, ...run } = play(world, options)
    if (batch.policy === "eclipse") check.same(run.challenge, "eclipse", "test profile unlocked the shadow")
    check.same({ seed: run.seed, mode: names.indexOf(run.mode), room: run.room - 1, inputs: run.inputs,
      ticks: run.ticks, health: run.health, kills: run.kills, shards: run.shards,
      peakEnemies: run.peakEnemies, picked: world.s[PICKED], perfectDodges: run.perfectDodges,
      hash: run.hash }, row, label + " in native Blood and Wasm")

    const { bytes: repeated, ...again } = play(other, options)
    check.same(again, run, label + " repeated")
    check.sameBytes(repeated, bytes, label + " repeated")

    const replay = openTape(bytes)
    check.same([replay.seed, replay.length, replay.finalHash], [row.seed, run.inputs, run.hash], label + " header")
    const { bytes: replayed, ...verified } = play(other, { replay })
    check.same(verified, run, label + " replayed")
    check.sameBytes(replayed, bytes, label + " replayed")
  }
  return rows
}

// Check the compact CLI report against every seeded result, including the
// first winner and loser in seed order regardless of worker scheduling.
function testTotals(check, { seed, count, ticks, policy }, rows) {
  const jobs = Math.min(count, 4)
  const { wallMs, cpuMs, inputsPerSecond, ...actual } = cli("playtest", "--seed", seed,
    "--trials", count, "--jobs", jobs, "--policy", policy, "--ticks", ticks)
  const wins = rows.filter(row => row.mode === WIN), losses = rows.filter(row => row.mode === LOSS)
  const expected = {
    seed, policy, runs: count, jobs, wins: wins.length, losses: losses.length,
    unfinished: count - wins.length - losses.length,
    kills: rows.reduce((sum, row) => sum + row.kills, 0),
    perfectDodges: rows.reduce((sum, row) => sum + row.perfectDodges, 0),
    peakEnemies: Math.max(...rows.map(row => row.peakEnemies)),
    longest: Math.max(...rows.map(row => row.inputs)),
    inputs: rows.reduce((sum, row) => sum + row.inputs, 0),
  }
  if (wins.length) expected.firstWin = wins[0].seed
  if (losses.length) expected.firstLoss = losses[0].seed
  if (count === 1) expected.hash = rows[0].hash
  check.same(actual, expected, policy + " batch totals")
  check.ok(wallMs > 0 && cpuMs >= 0 && inputsPerSecond > 0, policy + " timing")
}

function testNativeArguments(check, exe) {
  // Even the largest sweep must fit in a small pipe. One input is enough
  // to start each run, and too few to finish any of them.
  const short = execFileSync(exe, ["0", "100000", "8", "1", "1", "--summary"], { ...pipes, maxBuffer: 256 })
  const [summary, timing] = short.trimEnd().split("\n")
  check.same(summary.split(" ").slice(0, 4), ["summary", "100000", "0", "0"], "100k unfinished games")
  check.same(timing.split(" ").slice(0, 3), ["time", "8", "100000"], "100k inputs")
  for (const args of [[maxSeed, 2, 1, 1, 60], [1, 2, 3, 1, 60], [1, 1, 1, policies.length, 60], [1, 1, 1, 1, 0],
    [1, 1, 1, 1, 60, "--unknown"], [1, 1, 1, 1, 60, "--summary", "extra"]]) {
    let error
    try { execFileSync(exe, args.map(String), pipes) } catch (caught) { error = caught }
    check.ok(error?.status === 2 && error.stderr.startsWith("usage: trials"), "trials accepted " + args.join(" "))
  }
}

function testForks(check, world, other, parent, drafts) {
  const [first, second] = drafts
  for (const card of [1, 2, 3]) {
    const options = { replay: parent, fork: 2, card, limit: second.tick + 120 }
    const { bytes, ...branch } = play(world, options)
    check.same(branch.boons[1], second.cards[card - 1], "card " + card + " is taken")
    check.same(branch.drafts.slice(0, 2), drafts.slice(0, 2), "card " + card + " keeps the earlier drafts")
    check.same(play(other, { replay: openTape(bytes) }).hash, branch.hash, "card " + card + " branch replays")
  }
  // A draft opens before the input at its own tick, so this limit stops just short of it.
  check.fails(() => play(world, { replay: parent, fork: 1, card: 1, limit: first.tick }), "did not reach draft 1")
}

export async function contracts(dir) {
  assert.ok(isAbsolute(dir), "contracts needs an absolute directory")
  assert.deepStrictEqual(readdirSync(dir), [], "contracts needs an empty directory")
  const exe = await trials()
  await wasm()
  const world = await machine(), other = await machine()
  const check = checker()
  const scenarios = []
  const scenario = name => scenarios.push(name)
  const file = name => join(dir, name)

  scenario("tape codec edges")
  const synthetic = testCodec(check)
  scenario("malformed tapes")
  testMalformed(check, synthetic)
  scenario("state rules, profiles and refused input")
  testState(check, world)

  const results = new Map()
  for (const batch of batches) {
    scenario(`${batch.policy} in native Blood and Wasm`)
    results.set(batch.policy, testBatch(check, exe, world, other, batch))
  }
  check.same(results.get("breach")[0].peakEnemies, 1000, "Breach deploys 1,000 enemies")
  check.ok(results.get("duelist").every(row => row.mode === WIN && row.perfectDodges >= 10),
    "the showcase agent uses real perfect dodges")
  scenario("all 64 chambers on one profile, then all ten Eclipse rematches")
  journey(check, world, other)
  scenario("native argument limits")
  testNativeArguments(check, exe)

  scenario("CLI saves a scout win")
  const tape = "scout-1.rfr"
  const saved = cli("playtest", "--seed", 1, "--policy", "scout", "--save", file(tape))
  const original = readFileSync(file(tape))
  const { bytes: localBytes, ...local } = play(world, { seed: 1, policy: policies.indexOf("scout") })
  check.same([saved.seed, saved.policy, saved.runs, saved.wins, saved.losses, saved.firstWin, saved.saved],
    [1, "scout", 1, 1, 0, 1, file(tape)], "scout report")
  check.same([saved.hash, saved.longest, saved.drafts], [local.hash, local.inputs, local.drafts], "scout run")
  check.same(saved.drafts.map(draft => draft.room), [1, 2, 3, 4], "a win passes four drafts")
  check.sameBytes(original, localBytes, "Saved tape")

  scenario("CLI batch totals")
  for (const batch of batches) testTotals(check, batch, results.get(batch.policy))
  const edge = { policy: "idle", seed: maxSeed, count: 1, ticks: 14400 }
  testTotals(check, edge, nativeRows(check, exe, edge, 1).map(parseRow))

  scenario("CLI replay")
  const verified = cli("replay", file(tape))
  check.same(verified, { ...local, verified: true }, "replay report")

  scenario("CLI fork takes another boon")
  const parent = openTape(original)
  const [draft] = verified.drafts
  const taken = draft.cards.indexOf(verified.boons[0])
  check.ok(taken >= 0, "The first boon was not on the first draft")
  const alternate = (taken + 1) % 3
  const card = alternate + 1
  const branchName = "branch.rfr"
  const branch = cli("fork", file(tape), "--draft", 1, "--card", card, "--policy", "kite", "--save", file(branchName))
  check.same([branch.parent, branch.card, branch.saved], [verified.hash, card, file(branchName)], "fork report")
  check.same([branch.prefix, branch.drafts[0]], [draft, draft], "fork keeps the first draft")
  check.same(branch.boons[0], draft.cards[alternate], "fork takes the other card")
  check.ok(branch.hash !== verified.hash, "The fork did not change the run")

  const branchBytes = readFileSync(file(branchName))
  const child = openTape(branchBytes)
  const split = firstDifference(parent, child)
  check.ok(split === draft.tick || split === draft.tick + 1, `The tapes split at tick ${split}, not at draft tick ${draft.tick}`)
  check.same([child.at(draft.tick), child.at(draft.tick + 1)], [[0, 0, 0], [512 << alternate, 0, 0]], "fork inputs")
  check.sameBytes(branchBytes, play(world, { replay: parent, fork: 1, card, policy: policies.indexOf("kite") }).bytes, "Fork tape")
  const reopened = cli("replay", file(branchName))
  check.same([reopened.verified, reopened.hash, reopened.inputs, reopened.boons],
    [true, branch.hash, branch.inputs, branch.boons], "fork replays")

  scenario("fork every card")
  testForks(check, world, other, parent, verified.drafts)

  scenario("explore the first and last drafts")
  const bestName = "best.rfr"
  const search = cli("explore", file(tape), "--save", file(bestName))
  const { paths, simulated, full, saved: avoided } = search.stats
  check.same([search.origin.tick, search.origin.hash, search.parent], [draft.tick, draft.hash, local.hash],
    "search starts from the recorded prefix")
  check.same(paths, 81, "three choices at each of four drafts")
  check.ok(avoided > 0 && simulated + avoided === full, "search shares the common prefixes")
  check.same(search.options.map(o => o.boon), draft.cards, "search shows real choices")
  check.same(search.options.map(o => o.wins + o.losses + o.timeouts), [27, 27, 27], "three subtrees")
  check.same(search.best.inputs, Math.min(...search.options.map(o => o.fastest ?? Infinity)), "fastest clear")
  const fastest = cli("replay", file(bestName))
  check.same([fastest.hash, fastest.mode, fastest.inputs], [search.best.hash, "win", search.best.inputs],
    "the fastest clear replays independently")
  check.same(search.best.picks, fastest.drafts.map((d, i) => (
    { card: d.cards.indexOf(fastest.boons[i]) + 1, boon: fastest.boons[i] })), "each reported key took that boon")
  const last = cli("explore", file(tape), "--draft", 4)
  check.same([last.stats.paths, last.best.picks.length, last.origin.hash], [3, 1, local.drafts[3].hash],
    "a search at the fourth draft only changes the last card")
  for (const command of ["fork", "explore"]) {
    const args = command === "fork" ? ["--card", 2] : []
    refused(check, [command, file(tape), "--draft", 1, "--ticks", draft.tick + 1, ...args],
      command === "fork" ? "Too few ticks" : "too small to branch")
  }

  scenario("branch at the seventh decision in the Bloom Conservatory")
  const garden = file("conservatory.rfr")
  cli("playtest", "--seed", 41, "--policy", "bloom", "--save", garden)
  const route = cli("replay", garden)
  check.same([route.challenge, route.room, route.drafts.length], ["bloom-conservatory", 8, 7], "all seven drafts")
  const final = cli("explore", garden, "--draft", 7)
  check.same([final.stats.paths, final.best.picks.length, final.origin.hash], [3, 1, route.drafts[6].hash],
    "a search at the seventh draft only changes the last card")
  const bloomBranch = file("last-card.rfr")
  const newCard = (route.drafts[6].cards.indexOf(route.boons[6]) + 1) % 3 + 1
  const changed = cli("fork", garden, "--draft", 7, "--card", newCard, "--save", bloomBranch)
  const originalGarden = openTape(readFileSync(garden)), otherGarden = openTape(readFileSync(bloomBranch))
  check.same([changed.prefix.hash, changed.boons[6]], [route.drafts[6].hash, route.drafts[6].cards[newCard - 1]],
    "the new path starts at the last decision and takes the requested boon")
  check.ok(firstDifference(originalGarden, otherGarden) >= route.drafts[6].tick, "saved prefix is intact")
  check.same(play(other, { replay: otherGarden }).hash, changed.hash, "the alternate path replays")

  scenario("rescue a real boss loss and turn an Eclipse mark")
  const loss = join(root, "tests/riftfall/cases/46-loss.rfr")
  const source = readFileSync(loss)
  const rescued = cli("rescue", loss)
  const lastDodge = rescued.leads.find(r => r.lead === 6)
  check.same([rescued.hash, rescued.stats.attempts, rescued.stats.watched, rescued.counts.win],
    [openTape(source).finalHash, 72, 180, 9], "eight takeover ticks with nine inputs each")
  check.same([lastDodge.wins, lastDodge.perfect, rescued.best.lead, rescued.best.move,
    rescued.best.health], [["NE"], 8, 6, "NE", 13], "practice win the player can repeat")
  check.ok(rescued.hint.includes("W+D+X"), "search gives player-facing keys")
  check.sameBytes(readFileSync(loss), source, "rescue preserves the original loss")
  const eclipse = cli("rescue", join(root, "tests/riftfall/cases/all-three.rfr"), "--ticks", 60)
  const west = eclipse.rows.find(r => r.lead === 6 && r.move === "W")
  check.same([west.stance, west.dodge, west.echoTurned, west.kills, west.outcome],
    ["queued", { tick: 5, move: "W" }, true, 2, "play"], "distinguish the short reprieve from a win")
  refused(check, ["rescue", file(tape)], "Rescue needs a recording that ends in defeat")

  scenario("CLI refuses bad recordings")
  const badLength = "bad-length.rfr", divergent = "divergent.rfr", short = "short.rfr"
  writeFileSync(file(badLength), original.subarray(0, original.length - 4), { flag: "wx" })
  const wrongHash = forge(original, words => { words[4] ^= 1 })
  check.same(openTape(wrongHash).length, parent.length, "a checksummed wrong hash still parses")
  writeFileSync(file(divergent), wrongHash, { flag: "wx" })
  writeFileSync(file(short), play(world, { seed: 0, policy: policies.indexOf("idle"), limit: 60 }).bytes, { flag: "wx" })
  const wrongSeed = openTape(forge(original, words => { words[1] ^= 1 }))
  check.fails(() => play(world, { replay: wrongSeed }), "Replay diverged from the recorded state")
  refused(check, ["replay", file(badLength)], "Replay file ends with an incomplete run")
  refused(check, ["replay", file(divergent)], "Replay diverged from the recorded state")
  refused(check, ["rescue", file(divergent)], "Replay diverged from the recorded state")
  refused(check, ["rescue", file(badLength)], "Replay file ends with an incomplete run")
  refused(check, ["fork", file(short), "--draft", 1, "--card", 1], "The run did not reach draft 1")

  scenario("CLI never overwrites a file")
  refused(check, ["playtest", "--ticks", 60, "--save", file(tape)], "EEXIST")
  refused(check, ["fork", file(tape), "--draft", 1, "--card", card, "--save", file(tape)], "EEXIST")
  check.sameBytes(readFileSync(file(tape)), original, "Protected tape")

  scenario("CLI refuses invalid options")
  const invalid = [
    [["playtest", "--seed", maxSeed + 1], "--seed must be a whole number from 0 to 4294967295"],
    [["playtest", "--trials", 2, "--jobs", 3], "--jobs must be a whole number from 1 to 2"],
    [["playtest", "--policy", "berserk"], "Unknown policy"],
    [["playtest", "--trials", 2, "--save", file("never.rfr")], "Save a single run by seed."],
    [["playtest", "--seed", maxSeed, "--trials", 2], "Seed range overflows u32."],
    [["playtest", "--draft", 1], "Unexpected --draft"],
    [["fork", file(short), "--card", 1], "--draft must be a whole number from 1 to 7"],
    [["wander"], "Unknown command"],
  ]
  for (const [args, text] of invalid) refused(check, args, text)
  check.same(readdirSync(dir).sort(), [badLength, branchName, divergent, tape, short, bestName, "conservatory.rfr", "last-card.rfr"].sort(), "only expected files are written")

  return {
    checks: check.count(),
    scenarios,
    tape,
    sample: { seed: local.seed, policy: "scout", mode: local.mode, inputs: local.inputs, ticks: local.ticks,
      health: local.health, kills: local.kills, boons: local.boons, hash: local.hash, bytes: original.length },
    search: { tape: bestName, paths, simulated, full, avoided, best: search.best },
    branch: { tape: branchName, draft: 1, card, splitTick: split, mode: branch.mode, inputs: branch.inputs,
      boons: branch.boons, hash: branch.hash },
    batches: batches.map(item => {
      const modes = results.get(item.policy).map(row => row.mode)
      return { ...item, wins: modes.filter(mode => mode === WIN).length, losses: modes.filter(mode => mode === LOSS).length }
    }),
  }
}

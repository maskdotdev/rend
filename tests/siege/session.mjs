// Usage: node tests/siege/session.mjs path/to/siege.wasm path/to/native/play
// Plays through serve() as an agent would, with JSON lines on stdin and stdout only.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { after, test } from "node:test"
import { saveSession } from "../../tools/siege/search.mjs"

if (process.argv.length !== 4) {
  console.error("Usage: node tests/siege/session.mjs path/to/siege.wasm path/to/native/play")
  process.exit(2)
}
const [wasm, native] = process.argv.slice(2).map((path) => resolve(path))
const home = mkdtempSync(join(tmpdir(), "rend-session-"))
after(() => rmSync(home, { recursive: true, force: true }))

const tool = (name) => JSON.stringify(new URL(`../../tools/siege/${name}.mjs`, import.meta.url).href)
const script = (code, ...args) => ["--input-type=module", "-e", code, "--", ...args]
const session = script(`import { serve } from ${tool("session")}\nawait serve(...process.argv.slice(1))`, wasm, native)
const encode = (line) => (typeof line === "string" ? line : JSON.stringify(line))

// Pipes every line in at once and returns one reply for each.
function talk(...lines) {
  const child = spawnSync(process.execPath, session, { input: lines.map((line) => encode(line) + "\n").join(""), encoding: "utf8", maxBuffer: 2 ** 28 })
  assert.equal(child.stderr, "")
  assert.equal(child.status, 0)
  const replies = child.stdout.trimEnd().split("\n").map((line) => JSON.parse(line))
  assert.equal(replies.length, lines.length, "one reply for each line")
  return replies
}

// The same, when every request should work.
function works(...lines) {
  const replies = talk(...lines)
  replies.forEach((reply, i) => assert.equal(reply.ok, true, `${encode(lines[i])}: ${reply.message}`))
  return replies
}

const observe = { op: "observe" }, everyone = { op: "observe", fighters: true }
const advance = (ticks) => ({ op: "advance", ticks })
const cast = (action, x, y) => ({ op: "cast", action, x, y })
const mark = (name) => ({ op: "mark", name })
const restore = (name) => ({ op: "restore", name })
const save = (path) => ({ op: "save", path })
const cheap = (request) => ({ ...request, survey: false })
const bare = ({ living, crowds, ...rest }) => rest
const siege = ({ ok, op, advanced, marks, saved, digest, fighters, ...rest }) => rest
const within = (fighters, team, [x, y], radius) =>
  fighters.filter((f) => f[1] === team && f[5] > 0 && (f[3] - x) ** 2 + (f[4] - y) ** 2 <= radius ** 2)

test("a session opens on a whole gate and two full armies", () => {
  const [{ crowds, ...rest }] = works(observe)
  assert.deepEqual(rest, {
    ok: true, op: "observe", seed: 1234, verdict: "fighting", tick: 0, gate: 1000, kills: 0, losses: 0, casts: 0,
    cooldowns: { rally: 0, fire: 0, frost: 0 }, living: { guards: 400, beasts: 600 },
  })
  assert.ok(crowds.guards.length && crowds.beasts.length)
})

test("fighters are the real field, and totals and crowds agree with them", () => {
  const [, , , { fighters, living, crowds }] = works(advance(300), cast("fire", 790, 420), advance(600), everyone)
  assert.deepEqual(fighters.map((f) => f[0]), Array.from({ length: 1000 }, (_, id) => id))
  for (const [id, team, kind, x, y, hp] of fighters) {
    assert.equal(team, id < 400 ? "guard" : "beast")
    assert.ok((team === "guard" ? ["sword", "archer", "mage"] : ["skitterer", "archer", "brute"]).includes(kind))
    assert.ok(x >= 180 && x <= 1510 && y >= 144 && y <= 714 && hp >= 0 && hp <= 95, `fighter ${id}`)
  }
  for (const [team, radius] of [["guard", 150], ["beast", 105]]) {
    assert.equal(living[team + "s"], fighters.filter((f) => f[1] === team && f[5] > 0).length)
    for (const crowd of crowds[team + "s"]) assert.equal(within(fighters, team, crowd, radius).length, crowd[2])
  }
})

test("fire at a crowd hurts exactly as many beasts as it counted", () => {
  const { crowds } = works(advance(600), observe)[1]
  assert.ok(crowds.beasts.length)
  const forks = crowds.beasts.flatMap(([x, y]) => [restore("a"), cast("fire", x, y), everyone])
  const replies = works(advance(600), everyone, mark("a"), ...forks)
  const before = replies[1].fighters
  crowds.beasts.forEach(([, , count], i) => {
    const burnt = replies[3 + i * 3 + 2].fighters.filter((f, id) => f[5] < before[id][5])
    assert.equal(burnt.length, count)
    assert.ok(burnt.every((f) => f[1] === "beast"))
  })
})

test("fast aiming agrees with testing every circle against every fighter", () => {
  function reference(fighters, team, radius) {
    const alive = fighters.filter(f => f[1] === team && f[5] > 0)
    const best = [[], [], []]
    for (let y = 160; y < 714; y += 32) {
      for (let x = 196; x < 1510; x += 32) {
        let score = 0
        for (const f of alive) {
          const gap = ((f[3] - x) ** 2 + (f[4] - y) ** 2) / radius ** 2
          if (gap <= 1) score += 1 + (1 - gap) / 1000
        }
        const part = x < 420 ? 0 : x < 960 ? 1 : 2
        if (score > (best[part][2] || 0)) best[part] = [x, y, score]
      }
    }
    return best.filter(place => place.length).map(([x, y, w]) => [x, y, Math.floor(w)])
  }
  const game = works(everyone, advance(437), everyone, cast("fire", 730, 420), everyone, advance(1760), everyone)
  for (const { fighters, crowds } of game.filter(turn => turn.fighters)) {
    assert.deepEqual(crowds.guards, reference(fighters, "guard", 150))
    assert.deepEqual(crowds.beasts, reference(fighters, "beast", 105))
  }
})

test("one changed fighter position blocks saving even with an identical score", () => {
  const file = join(home, "changed.json")
  const raw = spawnSync(native, ["snapshot", "1234", "60"], { input: "0" })
  assert.equal(raw.status, 0)
  const words = new Uint32Array(Uint8Array.from(raw.stdout.subarray(raw.stdout.indexOf(10) + 1)).buffer)
  assert.equal(words.length, 16384)
  words[128]++
  assert.throws(() => saveSession(native, file, 1234, 60, [], words), /disagree/)
  assert.equal(existsSync(file), false)
})

test("a fork repeats exactly and never leaks into its mark or another fork", () => {
  const branch = [cast("frost", 700, 420), advance(240), everyone]
  const straight = works(advance(420), everyone, ...branch)
  const forked = works(advance(420), mark("a"), ...branch, restore("a"), everyone, advance(240), everyone, restore("a"), ...branch)
  assert.deepEqual(forked[4], straight[4])
  assert.deepEqual(forked[6], straight[1])
  assert.notDeepEqual(forked[8].fighters, straight[4].fighters, "the other fork cast nothing")
  assert.deepEqual(forked[12], straight[4])
})

test("survey:false leaves out only living and crowds, and later surveys are never stale", () => {
  const lines = [
    observe, advance(300), mark("a"), everyone, cast("fire", 790, 420), advance(60), observe,
    cast("fire", 790, 420), observe, restore("nothing"), observe, // both refused
    restore("a"), observe, observe, cast("frost", 700, 420), restore("a"), everyone,
    { op: "reset", seed: 7 }, observe, restore("a"), observe,
  ]
  const text = JSON.stringify // also compares the key order
  const full = talk(...lines)
  assert.equal(full.filter((reply) => !reply.ok).length, 2)
  assert.ok(full.every((reply) => !reply.ok || (reply.living && reply.crowds)))
  assert.equal(text(talk(...lines.map((line) => ({ ...line, survey: true })))), text(full))
  assert.equal(text(talk(...lines.map(cheap))), text(full.map(bare)))

  // Ordinary observes between cheap requests still get the full, current survey.
  const ordinary = (i) => lines[i].op === "observe"
  const mixed = talk(...lines.map((line, i) => (ordinary(i) ? line : cheap(line))))
  assert.equal(text(mixed), text(full.map((reply, i) => (ordinary(i) ? reply : bare(reply)))))
})

test("a save without a survey still saves, and the next observe is full", () => {
  const file = join(home, "cheap.json")
  const [, saved, after] = works(cheap(advance(60)), cheap(save(file)), observe)
  const [, expected] = works(advance(60), observe)
  assert.equal(saved.saved, file)
  assert.ok(existsSync(file))
  assert.deepEqual(siege(saved), siege(bare(expected)))
  assert.deepEqual(after, expected)
})

test("a mark survives a reset and brings back its own seed", () => {
  const [, marked, reset, moved, back] = works(advance(60), mark("a"), { op: "reset", seed: 4294967295 }, advance(5), restore("a"))
  assert.deepEqual([reset.seed, reset.tick, reset.casts], [4294967295, 0, 0])
  assert.deepEqual([moved.tick, moved.advanced], [5, 5])
  assert.deepEqual(siege(back), siege(marked))
})

test("marks are bounded, and a name can be reused", () => {
  const names = Array.from({ length: 32 }, (_, i) => "m" + i)
  const replies = talk(...names.map(mark), mark("extra"), restore("extra"), advance(7), mark("m0"), observe, restore("m1"), restore("m0"))
  assert.deepEqual(replies[31].marks, names)
  assert.deepEqual(replies.slice(32).map((r) => r.ok), [false, false, true, true, true, true, true])
  assert.match(replies[32].message, /32 marks/)
  assert.deepEqual(replies.slice(-2).map((r) => r.tick), [0, 7])
})

test("every bad line gets its reason and changes nothing", () => {
  const bad = [
    ["", /JSON/], ["{", /JSON/], ["null", /object/], ["[]", /object/], ["7", /object/],
    ["{}", /op must/], [{ op: "toString" }, /op must/], [{ op: ["observe"] }, /op must/], [{ op: "quit" }, /op must/],
    ['{"op":"observe","__proto__":1}', /does not take/], [{ op: "observe", fighter: true }, /does not take/],
    [{ op: "observe", fighters: 1 }, /fighters must/], [{ ...advance(1), fighters: true }, /does not take/],
    [{ op: "reset" }, /seed must/], [{ op: "reset", seed: -1 }, /seed must/], [{ op: "reset", seed: 4294967296 }, /seed must/],
    [{ op: "advance" }, /ticks must/], [advance(0), /ticks must/], [advance(1.5), /ticks must/], [advance("60"), /ticks must/],
    [advance(3601), /ticks must/], [cast("storm", 1, 1), /action must/], [cast(["fire"], 1, 1), /action must/],
    [cast("rally", 1536, 1), /x must/], [cast("rally", 1, 864), /y must/], [cast("rally", null, 1), /x must/],
    [cast("fire", 790, 420), /fire is ready in 270 ticks/], [restore("nothing"), /no mark/],
    [mark(""), /name must/], [mark("a b"), /name must/], [mark("m".repeat(33)), /name must/], [mark(7), /name must/],
    [save(""), /path must/], [save("a\0b"), /path must/], [save(join(home, "missing", "a.json")), /./],
    [{ ...observe, survey: null }, /survey must/], [{ ...advance(1), survey: 0 }, /survey must/],
    [{ ...cast("frost", 790, 420), survey: "false" }, /survey must/], [{ op: "reset", seed: 1, survey: [] }, /survey must/],
    [{ ...mark("bad"), survey: 1 }, /survey must/], [restore("bad"), /no mark/],
    [{ ...restore("bad"), survey: {} }, /survey must/], [{ ...save(join(home, "bad.json")), survey: "" }, /survey must/],
    [JSON.stringify(observe) + " ".repeat(5000), /at most/],
  ]
  const replies = talk(cast("fire", 790, 420), advance(30), everyone, ...bad.flatMap(([line]) => [line, everyone]))
  const before = replies[2]
  assert.equal(before.casts, 1)
  bad.forEach(([line, reason], i) => {
    const refusal = replies[3 + i * 2]
    assert.deepEqual(Object.keys(refusal), ["ok", "message"], encode(line))
    assert.equal(refusal.ok, false)
    assert.match(refusal.message, reason)
    assert.deepEqual(replies[4 + i * 2], before, encode(line))
  })
  assert.equal(existsSync(join(home, "bad.json")), false)
})

test("a siege stops when the gate falls, and a mark takes it back", () => {
  const [, , end, more, late, back, on] = talk(advance(60), mark("a"), advance(3600), advance(1), cast("fire", 790, 420), restore("a"), advance(1))
  assert.deepEqual([end.verdict, end.gate, end.advanced], ["breached", 0, end.tick - 60])
  assert.ok(end.tick < 3600)
  for (const refusal of [more, late]) assert.match(refusal.message, new RegExp(`ended at tick ${end.tick}`))
  assert.deepEqual([back.verdict, on.tick], ["fighting", 61])
})

test("a saved fork replays natively with only its own casts, and is never replaced", () => {
  const file = join(home, "fork.json")
  const replies = talk(
    cast("fire", 900, 420), advance(200), mark("a"), cast("rally", 600, 400), advance(90), restore("a"),
    cast("frost", 800, 400), advance(90), cast("fire", 800, 400), advance(110), cast("fire", 800, 400), save(file), save(file), advance(1),
  )
  assert.deepEqual(replies.map((r) => r.ok), [true, true, true, true, true, true, true, true, false, true, true, true, false, true])
  const { saved, digest, verdict, tick, gate, kills, losses } = replies[11]
  assert.deepEqual([saved, tick, replies[13].tick], [file, 400, 401])
  assert.match(replies[12].message, /exists/)

  const casts = [[0, "fire", 900, 420], [200, "frost", 800, 400], [400, "fire", 800, 400]]
  const written = JSON.parse(readFileSync(file, "utf8"))
  assert.deepEqual([written.seed, written.ticks, written.digest], [1234, 400, digest])
  assert.deepEqual(written.casts, casts.map(([tick, action, x, y]) => ({ tick, action, x, y })))
  assert.deepEqual(written.expect, { verdict, tick, gate, kills, losses })

  // Ask the native game directly, then the public replay command.
  const orders = casts.map(([tick, action, x, y]) => [tick, ["rally", "fire", "frost"].indexOf(action) + 1, x, y].join(" "))
  const direct = spawnSync(native, ["play", "1234", "400"], { input: [casts.length, ...orders].join("\n"), encoding: "utf8" })
  const words = direct.stdout.trim().split(" ")
  assert.deepEqual(words.slice(0, 6).map(Number), [3, 400, 0, gate, kills, losses], direct.stderr)
  assert.equal(words[10], digest)
  const code = `import { runAgent } from ${tool("search")}\nprocess.exitCode = await runAgent(process.argv[1], process.argv.slice(2))`
  const replay = spawnSync(process.execPath, script(code, native, "replay", file), { encoding: "utf8" })
  assert.equal(replay.status, 0, replay.stdout + replay.stderr)
  assert.equal(JSON.parse(replay.stdout).digest, digest)
})

test("a finished siege can be saved", () => {
  const file = join(home, "end.json")
  const [end, saved] = works(advance(3600), save(file))
  assert.deepEqual(siege(saved), siege(end))
  assert.ok(existsSync(file))
})

test("replies arrive while the session stays open, even for a line in pieces", { timeout: 20_000 }, async () => {
  const child = spawn(process.execPath, session, { stdio: ["pipe", "pipe", "inherit"] })
  const closed = new Promise((done) => child.on("close", done))
  try {
    const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const next = async () => JSON.parse((await replies.next()).value)
    child.stdin.write('{"op":"adv')
    await new Promise((done) => setTimeout(done, 50))
    child.stdin.write('ance","ticks":60}\n')
    assert.equal((await next()).tick, 60)
    child.stdin.write("nonsense\n")
    assert.equal((await next()).ok, false)
    child.stdin.end(JSON.stringify(advance(5))) // the last line needs no newline
    assert.equal((await next()).tick, 65)
    assert.equal(await closed, 0)
  } finally {
    child.kill()
  }
})

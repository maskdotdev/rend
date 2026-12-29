// node tests/games/saves.mjs [store] [damage] [crash] [game]
// Tries the experimental saves of docs/save-trial.md. The parts share nothing and can run side by side. Every file is
// disposable. `crash` kills a real process before, during and after each write and `game` plays two releases of Satchel.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fsp from "node:fs/promises"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, truncateSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { openFiles } from "../../platform/updates/files.mjs"
import { SaveRefused, StaleSave, openSaves, saved, starting, upgrade } from "../../platform/updates/saves.mjs"

const GAME = "games.test.satchel", SLOT = "one", self = fileURLToPath(import.meta.url)
const FIRST = Uint32Array.of(1, 9, 2, 1, 3) // gold, arrows, vials and room, as the first release wrote them
// The upgrade worked out by hand: a heart for three rooms, then two arrows and one potion as items.
const SECOND = Uint32Array.of(2, 4, 9, 3, 1, 2, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0)
const open = async dir => openSaves(await openFiles(dir), GAME)
const files = dir => readdirSync(dir).sort()
const contents = dir => files(dir).filter(name => name !== "lock").map(name => [name, readFileSync(join(dir, name)).toString("hex")])

async function using(dir, work, game = GAME) {
  const saves = openSaves(await openFiles(dir), game)
  try { return await work(saves) } finally { await saves.close() }
}

async function store(home) {
  const dir = join(home, "saves"), state = join(dir, "state.json")
  await using(dir, async saves => {
    assert.equal(await saves.load(SLOT), null)
    for (const bad of [[], new Uint32Array(), new Uint32Array(1024)]) assert.throws(() => saves.commit(SLOT, 0, bad), RangeError)
    assert.throws(() => saves.commit("../out", 0, FIRST), TypeError)
    const words = FIRST.slice(), first = saves.commit(SLOT, 0, words)
    words.fill(7) // the caller may reuse its array at once
    assert.equal(await first, 1)
    // Two windows that loaded the same generation. Only one of them can add the next.
    const race = await Promise.allSettled([saves.commit(SLOT, 1, SECOND), saves.commit(SLOT, 1, FIRST)])
    assert.deepEqual(race.map(({ status }) => status), ["fulfilled", "rejected"])
    assert(race[1].reason instanceof StaleSave)
    assert.deepEqual((await saves.load(SLOT)).words, SECOND)
    await assert.rejects(open(dir), /already open/)
    assert.equal(await saves.commit("two", 0, SECOND), 1)
  })
  // A later process with an old number changes nothing either.
  const before = contents(dir)
  await using(dir, saves => assert.rejects(saves.commit(SLOT, 1, FIRST), StaleSave))
  assert.deepEqual(contents(dir), before)

  await using(dir, async saves => {
    for (let head = 2; head < 6; head++) await saves.commit(SLOT, head, SECOND.with(2, head))
    assert.deepEqual((await saves.load(SLOT, { through: 1 })).words, FIRST, "the last save of the old schema must stay")
    assert.equal((await saves.load("two")).generation, 1)
  })
  const rows = JSON.parse(readFileSync(state)).slots[SLOT]
  assert.deepEqual(rows.map(row => row.generation), [6, 5, 1])
  assert.equal(files(dir).length, 6, "expected the lock, the state and four saves")

  // Damage falls back in order, says so and destroys nothing.
  const object = i => join(dir, rows[i].hash), whole = rows.map((_, i) => readFileSync(object(i)))
  const flipped = Buffer.from(whole[0])
  flipped[flipped.length - 1] ^= 1
  for (const bytes of [flipped, whole[0].subarray(0, -3), Buffer.alloc(0), whole[1]]) {
    writeFileSync(object(0), bytes)
    await using(dir, async saves => {
      const found = await saves.load(SLOT)
      // Each of these generations holds the number before its own as gold.
      assert.deepEqual([found.head, found.generation, found.words[2], found.skipped.length], [6, 5, 4, 1])
    })
    assert.deepEqual(readFileSync(object(0)), Buffer.from(bytes))
  }
  for (const i of [1, 2]) writeFileSync(object(i), "damaged")
  const damaged = contents(dir)
  await using(dir, saves => assert.rejects(saves.load(SLOT), /Recovery is needed/))
  assert.deepEqual(contents(dir), damaged)
  rows.forEach((_, i) => writeFileSync(object(i), whole[i]))

  await using(dir, saves => assert.rejects(saves.load(SLOT), /belong to games\.test\.satchel/), "games.test.other")
  const text = readFileSync(state)
  for (const bad of ["{", '{"format":2}', `{"format":1,"game":"${GAME}","slots":{"one":[]}}`]) {
    writeFileSync(state, bad)
    await using(dir, async saves => {
      await assert.rejects(saves.load(SLOT))
      await assert.rejects(saves.commit(SLOT, 0, FIRST))
    })
    assert.equal(readFileSync(state, "utf8"), bad)
  }
  writeFileSync(state, text)
  await using(dir, async saves => assert.equal((await saves.load(SLOT)).generation, 6))
  console.log("Stale, damaged, foreign and oversized saves passed")
}

// What a commit keeps when generations before it cannot be read, and which lists of saves are refused.
async function damage(home) {
  const base = join(home, "base")
  await using(base, async saves => {
    await saves.commit(SLOT, 0, FIRST)
    for (let head = 1; head < 6; head++) await saves.commit(SLOT, head, SECOND.with(2, head))
  })
  const list = dir => JSON.parse(readFileSync(join(dir, "state.json"))).slots[SLOT]
  const numbers = dir => list(dir).map(row => row.generation)
  const object = (dir, generation) => join(dir, list(dir).find(row => row.generation === generation).hash)
  const spoil = (dir, ...generations) => generations.forEach(generation => writeFileSync(object(dir, generation), "damaged"))
  const copy = name => {
    const dir = join(home, name)
    cpSync(base, dir, { recursive: true })
    return dir
  }
  const next = SECOND.with(2, 50)
  assert.deepEqual(numbers(base), [6, 5, 1])

  // 6 is damaged, so 7 follows 5. When 7 is damaged too, 5 must still be there.
  const twice = copy("twice")
  spoil(twice, 6)
  await using(twice, async saves => {
    const found = await saves.load(SLOT)
    assert.deepEqual([found.head, found.generation], [6, 5])
    assert.equal(await saves.commit(SLOT, found.head, next), 7)
  })
  assert.deepEqual(numbers(twice), [7, 5, 1])
  spoil(twice, 7)
  await using(twice, async saves => {
    const found = await saves.load(SLOT)
    assert.deepEqual([found.head, found.generation, found.words], [7, 5, SECOND.with(2, 4)])
    assert.deepEqual((await saves.load(SLOT, { through: 1 })).words, FIRST)
    assert.equal(await saves.commit(SLOT, 7, next), 8, "a damaged generation's number is not used again")
  })
  assert.deepEqual(numbers(twice), [8, 5, 1])

  // With every newer save damaged, the last one of the old schema stays.
  const schema = copy("schema")
  spoil(schema, 6, 5)
  await using(schema, async saves => {
    assert.deepEqual((await saves.load(SLOT)).words, FIRST)
    await saves.commit(SLOT, 6, next)
  })
  assert.deepEqual(numbers(schema), [7, 1])

  const none = copy("none")
  spoil(none, 6, 5, 1)
  const before = contents(none)
  await using(none, saves => assert.rejects(saves.commit(SLOT, 6, next), /Recovery is needed/))
  assert.deepEqual(contents(none), before)

  // A read that fails now may work later, so it removes nothing.
  const flaky = copy("flaky"), stored = await openFiles(flaky), failing = new Set([list(flaky)[0].hash])
  const get = async hash => {
    if (failing.has(hash)) throw Error("input/output error")
    return stored.get(hash)
  }
  const saves = openSaves({ ...stored, get }, GAME)
  try {
    const old = contents(flaky).filter(([name]) => name !== "state.json")
    assert.equal(await saves.commit(SLOT, 6, next), 7)
    assert.deepEqual(numbers(flaky), [7, 6, 5, 1])
    for (const [name, hex] of old) assert.equal(readFileSync(join(flaky, name)).toString("hex"), hex)
    const whole = contents(flaky)
    for (const { hash } of list(flaky)) failing.add(hash)
    await assert.rejects(saves.commit(SLOT, 7, next), /Recovery is needed/)
    assert.deepEqual(contents(flaky), whole)
    failing.clear()
    await saves.commit(SLOT, 7, next)
    assert.deepEqual(numbers(flaky), [8, 7, 1])
  } finally { await saves.close() }

  // Too long for a save, then too long for the store to read at all.
  for (const size of [1 << 20, (16 << 20) + 1]) {
    const large = copy(`large-${size}`)
    truncateSync(object(large, 6), size)
    await using(large, async saves => {
      assert.equal((await saves.load(SLOT)).generation, 5)
      await saves.commit(SLOT, 6, next)
    })
    assert.deepEqual(numbers(large), [7, 5, 1])
  }

  const edited = copy("edited"), state = join(edited, "state.json"), good = JSON.parse(readFileSync(state))
  const rows = good.slots[SLOT], row = rows[0]
  const put = slots => writeFileSync(state, JSON.stringify({ ...good, slots }))
  const change = fields => ({ [SLOT]: [{ ...row, ...fields }, ...rows.slice(1)] })
  // Whole in every way, with one word too many.
  const head = JSON.stringify({ format: 1, game: GAME, slot: SLOT, generation: 6, words: 1024 })
  const long = Buffer.concat([Buffer.from(head + "\n"), Buffer.alloc(4096)])
  long[head.length + 1] = 2
  const hash = createHash("sha256").update(long).digest("hex")
  writeFileSync(join(edited, hash), long)
  put(change({ hash }))
  await using(edited, async saves => assert.equal((await saves.load(SLOT)).generation, 5))

  const nine = Array.from({ length: 9 }, (_, i) => ({ ...row, generation: 9 - i }))
  const lists = [null, [], [rows], "one", { "../out": rows }]
  for (const bad of [{}, [], [null], [[row]], [row, row], rows.toReversed(), nine]) lists.push({ [SLOT]: bad })
  for (const bad of [null, [row.hash], row.hash.toUpperCase(), row.hash.slice(1), row.hash + "\n"]) lists.push(change({ hash: bad }))
  for (const bad of [null, "2", -1, 1.5, 2 ** 32]) lists.push(change({ schema: bad }))
  for (const bad of [null, "6", 0, -1, 6.5, 2 ** 53, 1e300]) lists.push(change({ generation: bad }))
  for (const slots of lists) {
    put(slots)
    const before = contents(edited)
    await using(edited, async saves => {
      for (const slot of [SLOT, "0", "new"]) {
        await assert.rejects(saves.load(slot), /list of saves is damaged/, JSON.stringify(slots))
        await assert.rejects(saves.commit(slot, 0, next), /list of saves is damaged/, JSON.stringify(slots))
      }
    })
    assert.deepEqual(contents(edited), before)
  }

  // Nothing can follow the last number that counts exactly. Writing it anyway would make the whole list unreadable.
  const top = Number.MAX_SAFE_INTEGER
  put(change({ generation: top }))
  const full = contents(edited)
  await using(edited, async saves => {
    assert.equal((await saves.load(SLOT)).head, top)
    await assert.rejects(saves.commit(SLOT, top, next), /no number left/)
  })
  assert.deepEqual(contents(edited), full)
  console.log(`Damaged and unreadable generations kept the last good saves, ${lists.length} damaged lists were refused`)
}

// Runs in a process of its own. Counts every change that files.mjs asks the system for and stops at one of them.
async function write(dir, stop, when) {
  let count = 0
  const die = () => {
    process.kill(process.pid, "SIGKILL")
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  }
  const watch = (target, name) => {
    const real = target[name]
    target[name] = async function (...args) {
      if (++count !== stop) return real.apply(this, args)
      if (when === "full") throw Object.assign(Error("no space left on device"), { code: "ENOSPC" })
      if (when === "before") die()
      if (when === "during" && name === "writeFile") await real.call(this, args[0].subarray(0, args[0].length >> 1))
      else await real.apply(this, args)
      die()
    }
  }
  const saves = await open(dir), real = fsp.open
  for (const name of ["rename", "unlink"]) watch(fsp, name)
  fsp.open = async (...args) => {
    const file = await real(...args)
    for (const name of ["writeFile", "sync"]) watch(file, name)
    return file
  }
  syncBuiltinESMExports()
  await saves.commit(SLOT, 3, SECOND.with(2, 40))
  await saves.close()
  console.log(count)
}

async function crash(home) {
  const base = join(home, "base")
  await using(base, async saves => {
    await saves.commit(SLOT, 0, FIRST)
    for (const head of [1, 2]) await saves.commit(SLOT, head, SECOND.with(2, head * 10))
  })
  const child = (dir, stop, when) => new Promise(done =>
    execFile(process.execPath, [self, "--write", dir, stop, when], (error, out, err) => done({ signal: error?.signal, code: error?.code, out, err })))
  const plain = join(home, "plain")
  cpSync(base, plain, { recursive: true })
  const total = Number((await child(plain, 0, "never")).out)
  // Two files written, synced and renamed, each with its folder synced, then the old generation removed.
  assert.equal(total, 10, "files.mjs changed its order of writes, so read this test again")

  const jobs = []
  for (let stop = 1; stop <= total; stop++) for (const when of ["before", "during", "after", "full"]) jobs.push([stop, when])
  const results = new Map()
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let job; (job = jobs.shift());) {
      const [stop, when] = job, dir = join(home, `${stop}-${when}`)
      cpSync(base, dir, { recursive: true })
      const { signal, err } = await child(dir, stop, when)
      if (when !== "full") assert.equal(signal, "SIGKILL", err)
      await using(dir, async saves => {
        const found = await saves.load(SLOT), fresh = found.generation === 4
        assert.deepEqual([found.skipped, found.head], [[], found.generation])
        assert.deepEqual(found.words, SECOND.with(2, fresh ? 40 : 20), `${when} write ${stop}`)
        assert.deepEqual((await saves.load(SLOT, { through: 1 })).words, FIRST)
        assert(!files(dir).some(name => name.endsWith(".tmp")))
        results.set(`${stop} ${when}`, fresh)
        // The next start can always go on, and never from the number it had before.
        if (fresh) await assert.rejects(saves.commit(SLOT, 3, FIRST), StaleSave)
        assert.equal(await saves.commit(SLOT, found.head, SECOND), found.head + 1)
        assert.deepEqual((await saves.load(SLOT)).words, SECOND)
      })
      assert.equal(files(dir).length, 5, "an abandoned save stayed behind")
    }
  }))
  // Renaming the state is the one moment that counts: the seventh write.
  for (const [job, fresh] of results) {
    const [stop, when] = job.split(" "), at = Number(stop)
    assert.equal(fresh, at > 7 || at === 7 && ["during", "after"].includes(when), job)
  }
  console.log(`${results.size} interrupted or refused writes left a whole save`)
}

async function game(home) {
  const { root, wasm } = await import("../../tools/pixels/build.mjs")
  const { readGame } = await import("../../tools/export/project.mjs")
  const { machine } = await import("../../tools/pixels/machine.mjs")
  const { replay } = await import("../../tools/pixels/agent.mjs")
  const launcher = join(root, "rend"), source = join(root, "tests/games/satchel")
  process.chdir(root)
  process.env.BLOOD = execFileSync(launcher, ["blood-path"], { encoding: "utf8" }).trim()
  // Outside this repository, like any other game. The first release differs in its bag and the name of its tapes.
  const [older, newer] = ["first", "second"].map(name => {
    const folder = join(home, name)
    mkdirSync(folder)
    for (const file of ["src", "package.blood", "export.json"]) cpSync(join(source, file), join(folder, file), { recursive: true })
    return folder
  })
  cpSync(join(source, "first/bag.blood"), join(older, "src/bag.blood"))
  const config = JSON.parse(readFileSync(join(older, "export.json")))
  writeFileSync(join(older, "export.json"), JSON.stringify({ ...config, tape: { magic: ["SAT1"], extension: "sat" } }))
  const projects = [older, newer].map(folder => readGame(folder))
  const builds = []
  for (const project of projects) builds.push(dirname(await wasm(project, true)))
  const [first, second] = await Promise.all(projects.map(project => machine(project)))

  // What a host does: the save goes in with input zero, and each save point is written before the next tick.
  async function play(world, seed, start, save) {
    world.reset(seed)
    const tape = new world.codec.Tape(seed, 0), points = []
    while (world.outcome() === "running") {
      const keys = world.agent(0), batch = tape.length || !start ? undefined : starting(start)
      world.tick(keys, 0, 0, batch)
      assert(tape.append(keys, 0, 0, batch))
      const words = saved(world.request())
      if (words) {
        points.push(words)
        await save?.(words)
      }
    }
    return { outcome: world.outcome(), metrics: world.observe(), points, bytes: tape.encode(world.s) }
  }
  const dir = join(home, "saves"), last = async (slot = SLOT) => using(dir, saves => saves.load(slot))
  const writer = async saves => {
    let head = (await saves.load(SLOT))?.head ?? 0
    return async words => { head = await saves.commit(SLOT, head, words) }
  }
  const lost = await using(dir, async saves => play(first, 1, null, await writer(saves)))
  assert.deepEqual([lost.outcome, lost.points.length], ["loss", 3])
  assert.deepEqual((await last()).words, FIRST, "160 bits that no single profile word could hold")
  const stuck = await play(first, 1, FIRST)
  assert.deepEqual([stuck.outcome, stuck.metrics.room], ["loss", 3], "the first release cannot get further with this save")

  // Refusals leave every byte of the store alone.
  const before = contents(dir)
  assert.deepEqual(upgrade(second, FIRST), SECOND)
  assert.deepEqual(upgrade(second, FIRST), upgrade(second, SECOND))
  for (const bad of [[3, 0], [1, 9, 2, 1], [1, 1000, 2, 1, 3], [0, 9, 2, 1, 3], [...SECOND.with(1, 9)], [...SECOND.with(6, 1)],
    [...SECOND.with(8, 3)], [...SECOND, 0]]) assert.throws(() => upgrade(second, Uint32Array.from(bad)), SaveRefused, String(bad))
  assert.throws(() => upgrade(first, SECOND), /newer version/)
  assert.deepEqual(contents(dir), before)

  const won = await using(dir, async saves => {
    const old = await saves.load(SLOT), words = upgrade(second, old.words)
    await saves.commit(SLOT, old.head, words)
    return play(second, 1, words, await writer(saves))
  })
  assert.deepEqual([won.outcome, won.metrics.room, won.points.length], ["win", 6, 3])
  const found = await last()
  assert.deepEqual([found.generation, found.words[0], found.words[3]], [7, 2, 6])
  await using(dir, async saves => assert.deepEqual((await saves.load(SLOT, { through: 1 })).words, FIRST))

  // The recording needs neither the store nor this process.
  const stored = contents(dir), away = join(home, "away"), empty = join(home, "empty"), tape = join(empty, "won.sat")
  renameSync(dir, away)
  mkdirSync(empty)
  writeFileSync(tape, won.bytes)
  const rend = (...args) => JSON.parse(execFileSync(launcher, args, { cwd: empty, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }))
  const played = replay(second, second.codec.openTape(won.bytes))
  const again = rend("replay", newer, tape)
  assert.deepEqual([again.hash, again.outcome, again.metrics], [played.hash, "win", won.metrics])
  const child = join(empty, "child.sat")
  rend("fork", newer, tape, "--recorded", "--at", "4", "--keys", "KeyD", "--save", child)
  const branch = second.codec.openTape(readFileSync(child))
  assert.deepEqual(branch.at(0)[3], starting(SECOND), "a fork keeps the starting save")
  assert.equal(rend("replay", newer, child).hash, branch.finalHash)
  rend("playtest", newer, "--policy", "keeper", "--seed", "1")
  assert.deepEqual(files(empty), ["child.sat", "won.sat"])

  // The same inputs from an empty bag, or from another save, are another run.
  const inputs = second.codec.openTape(won.bytes)
  for (const start of [undefined, starting(SECOND.with(2, 0))]) {
    const other = new second.codec.Tape(1, 0)
    for (let tick = 0; tick < inputs.length; tick++) other.append(...inputs.at(tick).slice(0, 3), tick ? undefined : start)
    const words = new Uint32Array(other.encode(second.s).buffer)
    words[4] = inputs.finalHash
    words[5] = 0
    words[5] = second.codec.worldHash(words)
    assert.throws(() => replay(second, second.codec.openTape(new Uint8Array(words.buffer))), /diverged/)
  }

  // The first release's tape keeps its first save and plays on in the build that was kept, without its source.
  const kept = join(home, "kept")
  cpSync(builds[0], kept, { recursive: true })
  rmSync(older, { recursive: true })
  const archive = await machine(projects[0], false, false, kept)
  const old = archive.codec.openTape(stuck.bytes)
  assert.deepEqual(old.at(0)[3], starting(FIRST))
  assert.equal(replay(archive, old).outcome, "loss")
  assert.throws(() => second.codec.openTape(stuck.bytes), /build that recorded it/)

  renameSync(away, dir)
  assert.deepEqual(contents(dir), stored, "replay, fork or a bot touched the saves")
  console.log("A five word save became sixteen, won its run and replayed without a store, hash", played.hash)
}

if (process.argv[2] === "--write") await write(process.argv[3], Number(process.argv[4]), process.argv[5])
else {
  const parts = { store, damage, crash, game }, asked = process.argv.slice(2)
  for (const name of asked) if (!Object.hasOwn(parts, name)) throw Error(`Choose from ${Object.keys(parts).join(", ")}, not ${name}`)
  for (const name of asked.length ? asked : Object.keys(parts)) {
    const home = realpathSync(mkdtempSync(join(tmpdir(), `rend-saves-${name}-`)))
    try { await parts[name](home) } finally { rmSync(home, { recursive: true, force: true }) }
  }
}

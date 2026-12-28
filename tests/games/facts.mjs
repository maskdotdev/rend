// node tests/games/facts.mjs [PART...] [--portable] [--browser] [--webkit] [--cost]
// What a game asks of a server and what it knows from it. Harbor asks in five ways within one tick and holds a list of 10,000 rows.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { readGame } from "../../tools/export/project.mjs"
import { replay } from "../../tools/pixels/agent.mjs"
import { library, root, sized, wasm } from "../../tools/pixels/build.mjs"
import { tapeHeader } from "../../tools/pixels/tape.mjs"
import { sessionHeader } from "../../tools/export/portable.mjs"
import { tools } from "../../tools/lib/tools.mjs"
import { asked, factsBatch } from "../../tools/pixels/facts.mjs"
import { machine } from "../../tools/pixels/machine.mjs"
import { typedMessage } from "../../tools/pixels/typing.mjs"
import { playTrials } from "../../tools/pixels/worker.mjs"

process.chdir(root)
process.env.BLOOD = execFileSync("./rend", ["blood-path"], { encoding: "utf8" }).trim()
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/facts-"))
const raw = JSON.parse(readFileSync("tests/games/harbor/export.json")), source = readFileSync("tests/games/harbor/src/harbor.blood", "utf8")
const STEERS = 1, BURST = 2, ANEW = 4
const words = (...data) => new Uint32Array(data)

let made = 0
/** The game in a folder of its own, with other settings or other rules. Several can be built at once. */
function folder(change = {}, text = source) {
  const home = join(dir, String(++made), "harbor")
  cpSync("tests/games/harbor", home, { recursive: true })
  writeFileSync(join(home, "export.json"), JSON.stringify({ ...raw, ...change }))
  writeFileSync(join(home, "src/harbor.blood"), text)
  return home
}
const make = (...change) => readGame(folder(...change))
const messages = change => ({ messages: { ...raw.messages, ...change } })
/** Ships that differ in every word that could be mixed up. */
const fleet = (n, salt = 0) => Array.from({ length: n }, (_, i) => [i + 1, i * 7919 % 100003, i * 31 & 0xffffff, salt, i << 20 | 0, 5, 6, 7 + i % 3])

/** Every row that the world holds of its first list, read from its memory as fields.mjs would. */
function ships(world) {
  const { all, facts } = world.project.messages.server, [first] = facts, s = world.s, places = facts.reduce((n, { rows }) => n + rows + rows % 2, 0)
  const order = new Uint16Array(s.buffer, s.byteOffset + s.byteLength - 2 * places, first.rows), at = s.length - places / 2 - all
  return Array.from({ length: world.observe().ships }, (_, i) => [...s.subarray(at + order[i] * first.wide, at + (order[i] + 1) * first.wide)])
}
const plain = rows => rows.map(row => [...Uint32Array.from(row)])
/** Names the first wrong row. Node needs minutes to print how two long lists differ. */
function same(found, rows) {
  const at = rows.findIndex((row, i) => String(row) !== String(found[i]))
  assert(at < 0 && found.length === rows.length, `${found.length} rows instead of ${rows.length}. Row ${at} is ${found[at]} instead of ${rows[at]}`)
}
const refuses = (world, batch, why = /refused/) => {
  const before = world.s.slice()
  assert.throws(() => world.tick(0, 0, 0, batch), why)
  assert.deepEqual(world.s, before, "a refused batch changes nothing")
}

async function settings() {
  for (const [change, why] of [[{ requests: 0 }, /requests/], [{ requests: 65 }, /requests/], [{ facts: {} }, /1 to 32 names/], [{ facts: { Ships: { words: 1 } } }, /invalid name/],
    [{ facts: { ships: { rows: 65536, words: 1 } } }, /ships.rows/], [{ facts: { ships: { rows: 5 } } }, /ships.words/], [{ facts: { ships: { words: 1, room: 2 } } }, /room/],
    [{ facts: { a: { rows: 65535, words: 17 } } }, /1048576 words/]]) assert.throws(() => make(messages(change)), why)
  // Nobody can forget the one line, keep a server that no one listens to, get a name wrong, write into it or ask without room.
  const { requests, facts, ...older } = raw.messages
  const numbered = source.replaceAll("rend.facts.SHIPS", "0").replaceAll("rend.facts.TIDE", "1")
  const broken = [[/missing required method `server`/, {}, source.replace(/ {4}fn server.*\n/, "")],
    [/World keeps a rend.Server, which nobody listens to/, { messages: older }, numbered],
    [/SHIPS/, messages({ facts: { boats: facts.ships, tide: facts.tide } })],
    [/sealed_field_write: turn/, {}, source.replace("w.told |= 1 << fact", "w.told |= 1 << fact; w.server.turn = 0")],
    [/more in one tick than messages.requests/, messages({ requests: undefined })]].map(([why, ...change]) => build(folder(...change)).then(said => assert.match(said, why)))
  // Either half works alone.
  const alone = source.replaceAll(/w\.server\.(count|total)\(SHIPS\)/g, "0u32").replace(/rend\.facts\.(SHIPS|TIDE)/g, "0").replace("w.server.row(SHIPS, 0)[0]", "7")
    .replace(/let ship = .*\n/, "").replace(/c\.solid\(rend\.area\(20, 40 .*\n/, "").replace("w.server.fact(TIDE)[0]", "9u32")
  const silent = source.replaceAll(/w\.server\.(ask|latest)\(/g, "nothing(") + "\nfn nothing(words: [u32]) -> u32 { 0 }\n"
  const games = [make(messages({ facts: undefined }), alone), make(messages({ requests: undefined }), silent)]
  const [only, bare] = await Promise.all([...games.map(game => machine(game)), ...broken])
  only.reset(1)
  only.tick(BURST, 3)
  assert.equal(asked(only).length, 3)
  bare.reset(1)
  bare.tick(0, 0, 0, factsBatch(bare, { tide: [3, 4], ships: fleet(2) }))
  assert.equal(bare.observe().ships, 2)
  console.log("Settings, five mistakes that the build names and either half alone passed")
}

/** What the compiler and the build say about a game that must not build. */
async function build(home) {
  const code = `const { machine } = await import("./tools/pixels/machine.mjs"); const { readGame } = await import("./tools/export/project.mjs"); await machine(readGame(${JSON.stringify(home)}))`
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] })
  let said = ""
  child.stderr.setEncoding("utf8").on("data", text => { said += text })
  const [status] = await once(child, "close")
  assert.equal(status, 1, said)
  return said
}

async function requests(game, world) {
  world.reset(7)
  world.tick(0, 0, 0, factsBatch(world, { ships: fleet(5) }))
  assert.deepEqual(asked(world), [])
  // A finger lifts, a field gets a line, a message comes and the player steers. All of it in one tick, with two more on top.
  const land = words(2, 1, 40 | 50 << 12), lift = words(2, 1, 40 | 50 << 12 | 2 << 28)
  world.tick(0, 0, 0, land)
  world.tick(STEERS | BURST, 2, 9, words(16, 0, ...lift, ...typedMessage(game, { field: 1, text: "ab" })))
  const all = [{ number: 1, latest: false, words: [4, 16] }, { number: 2, latest: false, words: [1, 1] }, { number: 3, latest: false, words: [2, 2, 97] },
    { number: 4, latest: true, words: [5, 2, 9] }, { number: 5, latest: false, words: [6, 0] }, { number: 6, latest: false, words: [6, 1] }]
  assert.deepEqual(asked(world), all)
  assert.equal(world.observe().waiting, 2, "the game knows the number of what it asked for")
  // Each once. The next letter comes in the very next tick, and so does the focus.
  world.tick(0, 0, 0, typedMessage(game, { field: 1, text: "abc" }))
  assert.deepEqual(asked(world), [{ number: 7, latest: false, words: [2, 3, 97] }])
  world.tick(0, 0, 0, typedMessage(game, { field: 1, state: "focused" }))
  assert.deepEqual(asked(world), [{ number: 8, latest: false, words: [3, 1] }])
  world.tick(0)
  assert.deepEqual(asked(world), [])
  // An answer to the wrong number changes nothing.
  world.tick(0, 0, 0, words(20, 2, 9, 1))
  assert.equal(world.observe().waiting, 2)
  world.tick(0, 0, 0, words(20, 2, 2, 1))
  assert.equal(world.observe().waiting, 0)
  world.tick(BURST, 6)
  assert.equal(asked(world).length, 6)
  assert.throws(() => world.tick(BURST, 7), /more in one tick than messages.requests/)
  const long = await machine(make({}, source.replace("[MANY, i]", "[MANY, i, 3, 4, 5, 6, 7, 8, 9]")))
  long.reset(1)
  assert.throws(() => long.tick(BURST, 1), /more words than messages.words/)
  // A worker has no adapter, yet it ends in the same world and stops at the same error.
  const bots = change => source.replace("    fn observe", `    fn agent(w: Self, policy: u32, mut notes: [u32]) -> u32 { ${STEERS} }\n    fn observe`).replace("i in 0..input.x", `i in 0..${change}`)
  // Its list is short because the native compiler takes a minute for a world of 60,000 words, whatever is in it.
  const busy = make({ policies: ["steers"], ...messages({ facts: { ...raw.messages.facts, ships: { rows: 50, words: 8 } } }) }, bots("0u32"))
  const { rows: [run] } = await playTrials(busy, { seed: 3, policy: "steers", ticks: 50, rows: true })
  const same = await machine(busy)
  same.reset(3)
  for (let i = 0; i < 50; i++) same.tick(STEERS)
  assert.equal(run.hash, same.codec.worldHash(same.s))
  console.log("Six requests in one tick, their numbers, too many, too long and a campaign worker passed")
}

async function facts(game, world) {
  const { Tape, openTape, worldHash } = world.codec, tape = new Tape(7, 0)
  const go = (batch, keys = 0) => { world.tick(keys, 0, 0, batch); assert(tape.append(keys, 0, 0, batch)); return batch?.length ?? 0 }
  const tell = facts => go(factsBatch(world, facts)), is = rows => same(ships(world), plain(rows))
  world.reset(7)
  const all = fleet(10000), sizes = {}
  sizes.first = tell({ ships: all, tide: [12, -1] })
  is(all)
  assert.equal(tell({ ships: all, tide: [12, -1] }), 0, "nothing changed, so nothing travels")
  // A new sorting shows with the next tick, whole, and sends no row.
  const sorted = all.toSorted((a, b) => a[1] - b[1])
  sizes.sorted = tell({ ships: sorted })
  is(sorted)
  assert(sizes.sorted <= 5 + 5000)
  // A search leaves rows out. They come back although the world was never told them again.
  const found = sorted.filter(([id]) => id % 9 === 0)
  sizes.search = tell({ ships: found })
  is(found)
  sizes.back = tell({ ships: sorted })
  is(sorted)
  assert(sizes.back <= 5 + 5000, "the rows were still there")
  const changed = sorted.with(4321, sorted[4321].with(5, 99))
  sizes.changed = tell({ ships: changed })
  is(changed)
  assert.equal(sizes.changed, 2 + 3 + 9)
  const fewer = changed.slice(0, 9000), picked = fewer.toSpliced(17, 0, [20000, 1, 2, 3, 4, 5, 6, 7])
  tell({ ships: fewer })
  sizes.picked = tell({ ships: picked })
  is(picked)
  assert(sizes.picked < 20, "one that comes into the middle moves the others without a word")
  // Longer than its room. The game knows by how much.
  const long = fleet(12345, 3)
  tell({ ships: long })
  is(long.slice(0, 10000))
  assert.deepEqual([world.observe().ships, world.observe().fleet], [10000, 12345])
  // The game throws its world away in the middle of a run.
  go(undefined, ANEW)
  assert.equal(world.observe().ships, 0)
  tell({ ships: sorted })
  is(sorted)
  tell({ ships: [] })
  is([])
  const hash = worldHash(world.s), bytes = tape.encode(world.s)
  assert.equal(replay(world, openTape(bytes)).hash, hash)
  const watched = await machine(game, false, true)
  watched.reset(7)
  const record = openTape(bytes)
  for (let i = 0; i < record.length; i++) watched.tick(...record.at(i), ...record.at(i)[3] ? [] : [undefined], false)
  assert.equal(worldHash(watched.s), hash, "a player and a script end in the same world")
  writeFileSync(join(dir, "run"), bytes)
  assert.equal(JSON.parse(execFileSync("./rend", ["replay", game.home, join(dir, "run")], { encoding: "utf8", stdio: ["ignore", "pipe", 2] })).hash, hash)

  // Every damage to the message is refused before the world changes.
  world.reset(7)
  tell({ ships: fleet(3), crew: [[1], [2], [3]], tide: [1, 2] })
  const next = factsBatch(world, { ships: fleet(4).reverse(), crew: [[3], [4]], tide: [5, 6] })
  for (let i = 0; i < next.length; i++) for (const value of [0, 1, 255, 65535, 0xffffffff, next[i] + 1, next[i] ^ 1 << 16]) {
    const bad = next.with(i, value), before = world.s.slice(), turn = world.notes.slice(32)
    try { world.tick(0, 0, 0, bad) } catch (error) {
      assert.match(String(error), /refused/)
      assert.deepEqual(world.s, before)
      continue
    }
    // Taken, so it was a whole message with other words. Go back.
    world.s.set(before)
    world.notes.set(turn, 32)
  }
  for (const bad of [next.slice(0, -1), words(...next, ...next), words(6, 0), words(...next.slice(0, 1), next[1] - 1, ...next.slice(2, -1))]) refuses(world, bad)
  assert.throws(() => world.reset(7, 0, 1, next), /refused/)
  world.reset(7)
  for (const [facts, why] of [[{ ships: [[1, 2]] }, /8 words in row 0, got 2/], [{ tide: [1] }, /2 words, got 1/], [{ tide: [1.5, 2] }, /whole numbers.*got 1.5/],
    [{ ships: [fleet(1)[0], fleet(1)[0].with(3, undefined)] }, /got undefined in row 1/], [{ tide: 5 }, /array of 2/], [{ ships: words(1, 2, 3) }, /8 words for each row/], [{ boats: [] }, /no 'boats'/]]) {
    assert.throws(() => factsBatch(world, facts), why)
  }
  // One flat array is as good as rows.
  world.reset(7)
  world.tick(0, 0, 0, factsBatch(world, { ships: Uint32Array.from(fleet(5).flat()) }))
  is(fleet(5))
  console.log("10,000 rows sorted, searched, changed, cut off, thrown away and replayed. Words that travelled:", JSON.stringify(sizes))
}

/** The C player with this file as its input, once in machine code and once in the interpreter. */
async function portable() {
  const project = await sized(make({ renderer: "pixels", typing: undefined })), world = await machine(project), { Tape, openTape, worldHash } = world.codec
  const tape = new Tape(7, 0), go = (keys, batch) => { world.tick(keys, 0, 0, batch); tape.append(keys, 0, 0, batch) }
  world.reset(7)
  go(0, factsBatch(world, { ships: fleet(9), tide: [1, 2] }, words(16, 1, 5)))
  go(STEERS, factsBatch(world, { ships: fleet(9).reverse() }))
  const bytes = tape.encode(world.s)
  const [lib, module] = await Promise.all([library(project), wasm(project, false, true)])
  writeFileSync(join(dir, "pixel_tape_format.h"), tapeHeader(project))
  writeFileSync(join(dir, "cartridge.h"), sessionHeader(project))
  cpSync(module, join(dir, "game/game.wasm"))
  const sdl = execFileSync("pkg-config", ["--libs", "--cflags", "sdl3"], { encoding: "utf8" }).trim().split(/\s+/)
  const [wamr, runtime] = execFileSync("sh", ["-c", '. ./tools/lib/portable.sh; s=$(rend_wamr_source); echo "$s"; rend_wamr_library "$s"'], { encoding: "utf8" }).trim().split("\n")
  for (const mode of ["native", "interpreter"]) {
    const exe = join(dir, mode), link = mode === "native" ? ["-I", lib, join(lib, "game.a")] : ["-I", join(wamr, "core/iwasm/include"), runtime]
    execFileSync(tools("native")[0], ["-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror", "-DREND_PLAYER", "-DREND_SESSION", "-DREND_FACTS", `-DCOUNTS=${11 + project.messages.server.asks}`,
      "-Iplatform/desktop", "-I", dir, "tests/games/facts.c", `platform/portable/${mode}.c`, ...link, ...sdl, "-lm", "-lpthread", "-ldl", "-o", exe])
    const played = execFileSync(exe, [], { env: { ...process.env, SDL_VIDEO_DRIVER: "dummy" }, input: bytes, maxBuffer: 1 << 24, stdio: ["pipe", "pipe", 2] }), again = openTape(played)
    replay(world, again)
    const row = i => [i + 1, ...Array.from({ length: 7 }, (_, j) => i * 7919 + j + 1)]
    assert.deepEqual(ships(world), Array.from({ length: 100 }, (_, i) => 99 - i === 77 ? row(77).with(5, 1234567) : row(99 - i)))
    console.log(`The C player in ${mode === "native" ? "machine code" : "the interpreter"} asked, heard and was told the same, hash`, worldHash(world.s))
  }
}

const inBrowser = name => async () => (await import("./facts-page.mjs")).pages({ make, machine, source, dir }, name)
const parts = { portable, browser: inBrowser("chromium"), webkit: inBrowser("webkit"), cost: async () => (await import("./facts-page.mjs")).cost({ make, dir }, "chromium"), settings: async () => settings(), requests: async () => { const game = make(); await requests(game, await machine(game)) }, facts: async () => { const game = make(); await facts(game, await machine(game)) } }
const flags = process.argv.slice(2), optional = ["portable", "browser", "webkit", "cost"]
const chosen = Object.keys(parts).filter(name => flags.includes(name) || flags.includes("--" + name) || !optional.includes(name) && !flags.some(flag => parts[flag]))
try { for (const name of chosen) await parts[name]() }
finally { rmSync(dir, { recursive: true, force: true }) }

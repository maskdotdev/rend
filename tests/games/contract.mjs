// Exercise the public commands for every example and every future project. No title
// or renderer may select which operations a game gets. All artifacts are private.
// Name some games to check only those, for example to run several shards side by side.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { catalog, describe } from "../../tools/pixels/catalog.mjs"
import { sized, wasm } from "../../tools/pixels/build.mjs"
import { worldSpan } from "../../tools/pixels/host.mjs"
import { tapeCodec } from "../../tools/pixels/tape.mjs"

process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
const chosen = process.argv.slice(2).filter(name => !name.startsWith("--"))
const full = process.argv.includes("--full"), live = process.argv.includes("--live")
function run(args, refusal) {
  const r = spawnSync("./rend", args, { encoding: "utf8" })
  if (r.error) throw r.error
  assert.equal(r.status === 0, !refusal, `./rend ${args.join(" ")}\n${r.stderr}\n${r.stdout}`)
  if (refusal) return assert.match(r.stderr, refusal)
  return JSON.parse(r.stdout)
}
// Exercise the same access and input source as --demo, with no presenter.
async function checkDemo(game) {
  const { instance } = await WebAssembly.instantiate(readFileSync(await wasm(game, true)), {})
  const api = instance.exports
  api.__wasm_call_ctors()
  const { words } = await sized(game), span = worldSpan({ ...game, words })
  const state = [[words, span], [game.history], [words, span], [16]].flatMap(([size, count = size]) => {
    const address = api.blood_alloc(Math.max(1, size) * 4, 16)
    assert(address)
    new Uint32Array(api.memory.buffer, address, size).fill(0)
    return [address, count]
  })
  const output = new Uint32Array(api.memory.buffer, state.at(-2), 16)
  const open = () => assert.equal(api.rend_open(2, 0, game.tape.magic.length, 2, ...state), 1, game.name)
  open()
  for (let frame = 0; frame < 32; frame++) {
    assert.equal(api.rend_advance(0, 0, 0, 1, ...state), 1, game.name)
    assert(!(output[0] & 2), game.name + " demo tried to save")
    assert.equal(output[1] & ~game.keys, 0, game.name + " demo used an invalid button")
    if (output[0] & 128) open()
  }
}

const invalid = /recording|tape|replay|checksum|expected .*1/i
const games = catalog()
assert.ok(games.length, "The catalog is empty")
for (const name of chosen) assert(games.some(game => game.name === name), `There is no game ${name}`)
assert.deepEqual(run(["games", "--json"]), games.map(describe))
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(".rend/qa/games-")
try {
  const magic = new Set(), ids = new Set()
  const inputs = join(dir, "inputs.json")
  writeFileSync(inputs, JSON.stringify([{ keys: "none", ticks: 3 }, { keys: 0, point: "1,1" }]))
  let previous
  for (const game of games) {
    const { name } = game
    assert(!ids.has(game.id), `${name} reuses an existing game id`)
    ids.add(game.id)
    for (const version of game.tape.magic) {
      assert(!magic.has(version), `${name} reuses tape header ${version}`)
      magic.add(version)
    }
    if (chosen.length && !chosen.includes(name)) continue
    const tape = join(dir, name), other = tape + ".branch"
    // Every game works from ordinary inputs, including a new project without a bot.
    const manual = run(["playtest", name, "--inputs", inputs, "--save", other])
    assert.equal(manual.inputs, 4)
    assert.equal(run(["replay", name, other]).hash, manual.hash)
    if (game.demo) await checkDemo(game)
    const policy = game.policies[0]
    const pick = policy ? ["--policy", policy, "--ticks", "32"] : ["--inputs", inputs]
    const play = run(["playtest", name, "--seed", "2", ...pick, "--save", tape])
    assert.ok(play.inputs >= 1)
    assert.deepEqual(Object.keys(play.metrics), Object.keys(game.metrics))
    if (game.recordedReplies) assert.equal(play.replies, "recorded")
    const at = String(Math.floor(play.inputs / 2))
    const proof = live ? ["--target", "both", "--evidence", ".rend/qa/runs"] : []
    const verified = run(["replay", name, tape, "--at", at, ...proof])
    assert.equal(verified.verified, true)
    assert.equal(verified.hash, play.hash)
    const same = run(["fork", name, tape, "--at", at, "--recorded", "--keys", String(verified.at.input[0]), "--save", tape + ".copy"])
    assert.equal(same.hash, play.hash)
    assert.deepEqual(readFileSync(tape), readFileSync(tape + ".copy"))
    const follow = policy ? ["--policy", policy, "--ticks", "33"] : ["--recorded"]
    const fork = run(["fork", name, tape, ...follow, "--at", at, "--keys", "none", "--save", tape + ".fork"])
    assert.equal(fork.at.hash, verified.at.hash)
    assert.equal(fork.parent, play.hash)
    assert.equal(run(["replay", name, tape + ".fork"]).hash, fork.hash)
    const codec = tapeCodec(game), parent = codec.openTape(readFileSync(tape)), branch = codec.openTape(readFileSync(tape + ".fork"))
    for (let i = 0; i < Number(at); i++) assert.deepEqual(parent.at(i), branch.at(i))
    const corrupt = readFileSync(tape)
    corrupt[corrupt.length - 1] ^= 1
    writeFileSync(other, corrupt)
    run(["replay", name, other], invalid)
    run(["fork", name, other, "--recorded", "--at", at, "--keys", "none"], invalid)
    if (previous) run(["replay", name, previous], invalid)
    previous = tape
    if (full && policy) {
      const native = run(["playtest", name, "--seed", "2", ...pick, "--trials", "1", "--jobs", "1"])
      assert.deepEqual([native.hash, native.inputs, native.metrics], [play.hash, play.inputs, play.metrics], name)
      const many = run(["playtest", name, "--seed", "2", ...pick, "--trials", "2", "--jobs", "2"])
      const next = run(["playtest", name, "--seed", "3", ...pick])
      assert.equal(many.inputs, play.inputs + next.inputs)
      for (const [key, reduce] of Object.entries(game.metrics)) {
        const a = play.metrics[key], b = next.metrics[key]
        assert.equal(many.metrics[key], reduce === "last" ? b : reduce === "max" ? Math.max(a, b) : a + b, name + "." + key)
      }
    }
    console.log(`${name} • ${game.renderer} • ${play.inputs} inputs • ${play.hash} • recording, replay, fork, refusals OK`)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

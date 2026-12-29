// Exercise the public portable download, including the actual SDL window and
// WAMR interpreter. Replaying the extracted Wasm in Node alone cannot test them.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { readGame } from "../../tools/export/project.mjs"
import { encodePng } from "../../tools/lib/png.mjs"
import { gradient } from "../pixels/stream-fixture.mjs"
import { catalog } from "../../tools/pixels/catalog.mjs"

process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
const host = process.platform === "darwin" ? "macos" : process.platform
const { values: { packages }, positionals: selected } = parseArgs({
  allowPositionals: true, options: { packages: { type: "string" } },
})
if (packages === undefined) assert(["macos", "linux"].includes(host), "Run the portable window checks on macOS or Linux")
else assert(packages.trim(), "Choose a comma-separated list of export targets")
const compiles = ["linux-x64", "linux-arm64", "darwin-arm64"].includes(`${process.platform}-${process.arch}`)
function execute(program, args, refuse = false) {
  const child = spawnSync(program, args, { encoding: "utf8", timeout: program === "./rend" ? 600000 : 90000 })
  if (child.error) throw child.error
  assert.equal(child.signal, null, `${program} received ${child.signal}`)
  assert.equal(child.status === 0, !refuse, `${program} ${args.join(" ")}\n${child.stdout}\n${child.stderr}`)
  return child
}
const cli = (...args) => JSON.parse(execute("./rend", args).stdout)
mkdirSync(".rend/qa", { recursive: true })
const dir = mkdtempSync(join(process.cwd(), ".rend/qa/portable-"))
try {
  const games = selected.length ? selected.filter(n => n !== "walk").map(readGame) : catalog()
  const walk = join(dir, "fixtures/walk")
  if (!selected.length || selected.includes("walk")) {
    cpSync("tests/games/walk", walk, { recursive: true })
    // One page takes multiple upload frames. Both VMs must hold the same tick.
    const width = 520, height = 536, data = Buffer.alloc(width * height * 4)
    for (let i = 0; i < data.length; i++) data[i] = 47 * i + (i >>> 9) * 23
    writeFileSync(join(walk, "one.png"), encodePng({ width, height, data }))
    writeFileSync(join(walk, "two.webp"), gradient)
    games.push(readGame(walk))
  }
  const inputs = join(dir, "inputs.json")
  writeFileSync(inputs, JSON.stringify([{ keys: "none", ticks: 32 }]))
  for (const game of games) {
    const { name, title, policies, renderer } = game
    const called = name === "walk" ? walk : name
    const targets = packages ?? "web," + host
    const player = packages ? "session" : "portable"
    const { exports } = cli("export", called, "--targets", targets, "--player", player, "--out", dir, "--json")
    const { results, play: checked } = cli("export", "check", called, "--out", dir, "--runs", "2", "--json")
    assert.deepEqual(exports.map(e => e.target).sort(), targets.split(",").map(t => t.trim()).sort())
    assert.deepEqual(results.map(e => e.artifact).sort(), exports.map(e => e.artifact).sort())
    assert(checked.ticks > 0)
    // A reader that shares no code with the exporter finds the same files and sizes in every package.
    const native = exports.filter(entry => entry.target !== "web")
    const jobs = native.map(({ target, artifact, arch, sha256, compiled }) =>
      ({ target, artifact, sha256, wasm: true, player: [arch, title, compiled ? "compiled" : game.pictures ? "stream" : "session"] }))
    const measured = execFileSync("python3", ["-I", "tools/export/measure.py", "--batch"], { encoding: "utf8", input: JSON.stringify(jobs), maxBuffer: 256 << 20 })
    measured.trim().split("\n").forEach((line, i) => {
      const { wasm, art, ...sizes } = JSON.parse(line)
      assert(wasm, `${native[i].artifact}: ${sizes.error}`)
      for (const [key, value] of Object.entries(sizes)) assert.deepEqual(native[i][key], value, `${native[i].artifact}: ${key}`)
    })
    if (packages) {
      console.log(`${name} • ${renderer} • ${targets} • ${checked.ticks} ticks per package • ${checked.hash}`)
      continue
    }
    const folder = join(dir, name), tape = join(dir, name + ".tape")
    const pick = policies.length ? ["--policy", policies[0], "--ticks", name === "walk" ? "480" : "32"] : ["--inputs", inputs]
    const play = cli("playtest", called, "--seed", "2", ...pick, "--save", tape)
    if (name === "walk") {
      assert.equal(play.inputs, 480)
      assert.equal(play.metrics.arrivals, 12)
      assert.equal(play.hash, 412284216)
    }
    const { artifact, compiled } = exports.find(entry => entry.target === host)
    execute("unzip", ["-q", artifact, "-d", folder])
    const app = join(folder, title + ".app")
    const program = host === "macos" ? join(app, "Contents/MacOS", title) : join(folder, title)
    if (host === "macos") execute("codesign", ["--verify", "--strict", app])
    const verified = code => {
      const { stdout, stderr } = execute(program, ["--watch", tape])
      assert.ok((stdout + stderr).includes(`Verified ${play.inputs} recorded inputs, hash ${play.hash}, in ${code}`), stderr)
    }
    assert.equal(compiled, compiles, "Blood compiles for this computer, so the package must have machine code")
    verified(compiled ? "machine code" : "the interpreter")
    const assets = join(host === "macos" ? join(app, "Contents/Resources") : folder, "game")
    if (name === "walk") {
      const page = join(assets, "p1.rpi"), bytes = readFileSync(page)
      const damaged = Buffer.from(bytes)
      damaged[damaged.length - 1] ^= 1
      writeFileSync(page, damaged)
      const stopped = execute(program, ["--watch", tape], true)
      assert.match(stopped.stdout + stopped.stderr, /damaged picture 1/)
      writeFileSync(page, bytes)
    }
    if (compiled) {
      // An update brings another module. One with an extra note at its end plays the same, so only its bytes differ.
      const module = join(assets, "game.wasm"), own = readFileSync(module)
      writeFileSync(module, Buffer.concat([own, Buffer.from([0, 5, 4, ...Buffer.from("note")])]))
      verified("the interpreter")
      writeFileSync(module, own)
    }
    const corrupt = readFileSync(tape)
    corrupt[corrupt.length - 1] ^= 1
    writeFileSync(tape, corrupt)
    const rejected = execute(program, ["--watch", tape], true)
    assert.match(rejected.stdout + rejected.stderr, /Invalid recording|Replay diverged/)
    console.log(`${name} • ${renderer} • portable window verified ${play.inputs} inputs${compiled ? " in machine code and after an update" : ""} and refused a damaged recording`)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

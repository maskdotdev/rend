// One unlisted, bot-free game. The same source, input file, save contract and recording
// must be usable with every presentation. The game owns two words of custom art and
// explicitly refuses the renderer's texture data if it leaks into its callbacks.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { deflateSync } from "node:zlib"
import { renderers } from "../../tools/pixels/presentation.mjs"

const live = process.argv.includes("--live")
const root = fileURLToPath(new URL("../../", import.meta.url))
mkdirSync(join(root, ".rend/qa"), { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/switch-"))
const env = { ...process.env, BLOOD: execFileSync(join(root, "rend"), ["blood-path"], { encoding: "utf8" }).trim() }
const linker = join(root, ".rend/llvm/bin/wasm-ld")
if (!env.BLOOD_WASM_LD && existsSync(linker)) env.BLOOD_WASM_LD = linker
process.env.BLOOD = env.BLOOD
if (env.BLOOD_WASM_LD) process.env.BLOOD_WASM_LD = env.BLOOD_WASM_LD
const put = (file, value) => {
  mkdirSync(join(dir, dirname(file)), { recursive: true })
  writeFileSync(join(dir, file), value)
}
const cli = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, env, encoding: "utf8", stdio: "pipe" }))
const load = module => import(pathToFileURL(join(dir, module)).href)
const project = {
  id: "games.test.beacon", title: "Beacon", display: "Beacon", description: "Flash the light.",
  words: 2, width: 360, height: 640, keys: 1, bindings: { Space: 1 }, art: true, backdrop: true,
  save: { mac: "Signal", web: "org.example.signal" }, tape: { extension: "bcn", magic: ["BCN1"], profile: 255 },
  metrics: { count: "sum" }, downloadLimit: 5000000,
}
const game = `namespace beacon

pub fn reset(seed: u32, profile: u32, mut s: [u32]) -> u32 {
    s[0] = seed % 7
    s[1] = profile
    1
}
pub fn tick(keys: u32, x: u32, y: u32, mut s: [u32]) -> u32 {
    s[0] += keys
    if keys != 0 { s[1] = s[0] % 256 }
    1
}
pub fn profile(s: [u32]) -> u32 { s[1] }
pub fn observe(version: u32, s: [u32], mut fields: [u32]) -> u32 {
    fields[0] = s[0]
    1
}
pub fn prepare(mut art: [u32], mut wall: [u32]) -> u32 {
    if art.len() != 2 || art[1] != 42 || wall.len() != 230400 { return 0 }
    art[0] += 1
    1
}
pub fn backdrop(s: [u32]) -> u32 { 0 }
pub fn load_backdrop(index: u32, art: [u32], mut wall: [u32]) -> u32 {
    if art.len() != 2 || art[0] != 17 { return 0 }
    wall[0] = art[0]
    1
}
pub fn paint(s: [u32], prev: [u32], alpha: u32, art: [u32], wall: [u32], mut frame: [u32]) -> u32 {
    if art.len() != 2 || art[0] != 17 || wall[0] != 17 { return 0 }
    let color: u32 = if s[0] % 2 == 0 { 0x51adbe } else { 0xfea678 }
    if frame.len() == 230400 {
        rend.rect(mut frame, 360, 0, 0, 360, 640, rend.pixels.color(color), 255)
        rend.rect(mut frame, 360, 140, 280, 80, 80, rend.pixels.color(0xfff6bc), 255)
        return 1
    }
    let c = rend.Canvas.open()
    panel(color, mut c)
    frame[32] = c.write(mut frame[40..])
    if frame[32] == 2 { 1 } else { 0 }
}
fn panel(color: u32, mut c: rend.Canvas) {
    c.solid(rend.Area { x: 0, y: 0, w: 360, h: 640 }, (color << 8) | 255)
    c.solid(rend.Area { x: 140, y: 280, w: 80, h: 80 }, 0xfff6bcff)
}

pub fn draw(s: [u32], prev: [u32], alpha: u32, art: [u32], wall: [u32], mut frames: [rend.Canvas]) -> u32 {
    if art.len() != 2 || art[0] != 17 || wall[0] != 17 || frames.len() != 1 { return 0 }
    panel(if s[0] % 2 == 0 { 0x51adbe } else { 0xfea678 }, mut frames[0])
    1
}
`

try {
  for (const path of ["rend", "engine", "package.lock", "tools/build-wasm", "tools/pixels", "tools/export", "tools/bundle", "tools/lib", "tools/shade",
    "tools/art/easel", "platform/web", "platform/updates", "platform/quads",
    ...(live ? ["platform/native/macos", "platform/desktop"] : [])]) {
    cpSync(join(root, path), join(dir, path), { recursive: true })
  }
  put("workspace.blood", 'Workspace { members: ["engine", "platform/quads", "examples/beacon/art", "tools/art/easel", "tools/export/projects"] }\n')
  put("examples/beacon/package.blood", 'Package { name: "beacon", caps: [], deps: [Dep { name: "rend" }] }\n')
  put("examples/beacon/src/beacon.blood", game)
  assert.throws(() => cli("games", "--json"), /needs export.json/)
  const server = { seats: ["north", "south"] }
  put("examples/beacon/export.json", JSON.stringify({ ...project, renderer: "pixels", server }))
  assert.throws(() => cli("games", "--json"), /needs a local server/)
  put("examples/beacon/server/preview.mjs", `export function start(game, args) {
  console.log(JSON.stringify([game.renderer, game.server.seats, args]))
}
export function control(game, args) {
  console.log(JSON.stringify([game.name, game.server.seats, args]))
}
`)
  put("buttons.json", JSON.stringify([{ keys: "Space", ticks: 5 }, { keys: "none", ticks: 3 }, { keys: 1 }]))
  put("examples/beacon/assets/pack.json", JSON.stringify({ prepared: { from: "beacon", art: "game.rpk" } }))
  put("examples/beacon/art/package.blood", `Package { name: "beacon_art", caps: [.Fs, .Stdio, .Env, .Clock, .Process, .Scheduler, .Net, .Random],
    deps: [Dep { name: "easel", caps: [.Fs, .Stdio, .Env, .Clock, .Process, .Scheduler, .Net, .Random] },
        Dep { name: "projects", caps: [.Fs, .Stdio, .Env, .Clock, .Process, .Scheduler, .Net, .Random] }] }
`)
  put("examples/beacon/art/src/main.blood", `namespace beacon_art
pub fn main() -> u8 {
    provide { std.sys.Host } { try { copy()?; 0 } catch { projects.Invalid { message } => easel.stop(message) } }
}
priv fn copy() needs { std.sys.Fs, std.sys.Env } fails { projects.Invalid } {
    let job = easel.Job.open()?
    job.write("game.rpk", job.read("\${job.root}/custom")?)?
    (move job).finish()?
}
`)
  put("custom", Buffer.concat([Buffer.from([2, 0, 0, 0]), deflateSync(Buffer.from([16, 0, 0, 0, 42, 0, 0, 0]))]))
  const { readGame } = await load("tools/export/project.mjs")
  const { machine } = await load("tools/pixels/machine.mjs")
  // Upgrade the same two installations between presenters. Compare actual
  // client receipts and preserve a profile saved on the first release.
  const ota = (action, ...args) => cli("ota", "game", action, "beacon", ...args, "--json")
  function upgrade(sequence) {
    if (sequence === 1) ota("create")
    assert.equal(ota("sign", "--targets", "web,macos").sequence, sequence)
    for (const target of ["web", "macos"]) {
      const result = ota("activate", "--target", target)
      assert.equal(result.outcome, sequence === 1 ? "installed" : "updated")
      assert.equal(result.sequence, sequence)
      assert.match(result.presented, /^[0-9a-f]{64}$/)
      assert.equal(result.save, sequence === 1 ? null : 42)
      if (sequence === 1) {
        const state = `.rend/updates/beacon/installed/${target}/state.json`
        const record = JSON.parse(readFileSync(join(dir, state)))
        record.active.save = 42
        put(state, JSON.stringify(record))
      }
    }
  }
  // What a release promises an installed game. The head is signed text around this.
  cli("ota", "game", "create", "beacon", "--dir", "promises", "--json")
  function promised(page) {
    cli("ota", "game", "sign", "beacon", "--page", page, "--dir", "promises", "--json")
    const feed = join(dir, "promises/publisher/feed")
    const { releases } = JSON.parse(readFileSync(join(feed, "state.json")))
    return JSON.parse(Buffer.from(JSON.parse(readFileSync(join(feed, releases.at(-1)))).payload, "base64")).contract
  }
  let original, picture, contract, sequence = 0
  for (const renderer of renderers) {
    const home = join(dir, "examples/beacon/assets")
    if (renderer !== "pixels") {
      const source = join(root, "examples", renderer === "stage" ? "wispwake" : "sunskip", "assets")
      cpSync(join(source, "atlas.png"), join(home, "atlas.png"))
      if (renderer === "stage") {
        for (const name of ["lake.png", "material.json"]) cpSync(join(source, name), join(home, name))
      }
    }
    put("examples/beacon/export.json", JSON.stringify({ ...project, renderer, server }))
    assert.deepEqual(cli("dev", "beacon", "--server", "--seed", "9"), [renderer, server.seats, ["--seed", "9"]])
    assert.deepEqual(cli("--renderer", renderer, "dev", "./examples/beacon", "--server"), [renderer, server.seats, []])
    assert.throws(() => cli("--renderer", "unknown", "dev", "./examples/beacon", "--server"), /does not declare/)
    assert.deepEqual(cli("dev", "beacon", "--duo"), [renderer, server.seats, ["--duo"]])
    assert.deepEqual(cli("live", "beacon", "--server", "checkpoint"), ["beacon", server.seats, ["checkpoint"]])
    assert.deepEqual(cli("live", "beacon", "--duo", "return"), ["beacon", server.seats, ["--duo", "return"]])
    assert.equal(cli("games", "--json")[0].renderer, renderer)
    const descriptor = readGame("beacon")
    const run = cli("playtest", "beacon", "--inputs", "buttons.json", "--seed", "5", "--save", renderer)
    assert.equal(run.metrics.count, 11)
    original ??= renderer
    assert.deepEqual(readFileSync(join(dir, original)), readFileSync(join(dir, renderer)))
    const replay = cli("replay", "beacon", original, "--at", "3",
      "--frame", renderer + ".png", ...(live ? ["--target", "both", "--evidence", "proof"] : []))
    assert.equal(replay.hash, run.hash)
    assert.equal(replay.drawnBy, undefined)
    const png = readFileSync(join(dir, renderer + ".png"))
    picture ??= png
    assert(png.equals(picture), renderer + " changed the portrait image")
    const fork = cli("fork", "beacon", original, "--at", "3", "--keys", "none")
    assert.equal(fork.at.hash, replay.at.hash)
    assert.equal(fork.metrics.count, 10)
    assert.equal(fork.inputs, run.inputs)
    const visual = await machine(descriptor, true)
    visual.reset(5)
    visual.tick(1)
    assert.equal(visual.profile(), 6)
    const frame = visual.draw()
    if (descriptor.presentation) {
      if (renderer === "quads") {
        assert.equal(frame.readUInt32LE(0), 5)
        assert.equal(frame.length, (40 + 2 * 8) * 4)
      }
      assert.equal(frame.readUInt32LE(32 * 4), 2)
      assert.equal(frame.readUInt32LE(36 * 4), project.width)
      assert.equal(frame.readUInt32LE(37 * 4), project.height)
    } else assert.equal(frame.length, project.width * project.height * 4)
    const { exports: [{ artifact }] } = cli("export", "beacon", "--target", "web", "--out", renderer + "-out", "--json")
    contract ??= promised(artifact)
    assert.deepEqual(contract.save, project.save)
    assert.deepEqual(promised(artifact), contract)
    cli("export", "check", "beacon", "--runs", "1", "--out", renderer + "-out", "--json")
    if (live) {
      upgrade(++sequence)
      console.log(`${renderer} • release ${sequence} confirmed by both clients with the same save contract`)
    }
    console.log(`${renderer} • original tape, same inputs and save contract, prepared artwork, backdrop and download OK`)
  }
} finally {
  rmSync(dir, { force: true, recursive: true })
}

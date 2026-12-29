// Exercise the shipped executable over MCP. All generated projects and game files live in a scratch checkout.
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import { decodePng, encodePng } from "../tools/lib/png.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const rend = (...args) => execFileSync("./rend", args, { cwd: root, encoding: "utf8" }).trim()
const studio = rend("studio", "build")
const [cc, ld] = rend("tools", "wasm").split("\n")
const env = { ...process.env, BLOOD: rend("blood-path"), BLOOD_CC: cc, BLOOD_WASM_LD: ld }
mkdirSync(join(root, ".rend/qa"), { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/studio-"))
const file = join(dir, "work/scene.json"), output = join(dir, "examples")
const images = join(dir, "images")
const options = ["--mcp", "--project", file, "--output", output, "--images", images]
const game = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, env, encoding: "utf8" }))

async function session(show, visit, protocolVersion = "2025-11-25") {
  const proc = spawn(studio, [...options, ...show ? ["--window"] : []], { cwd: dir, stdio: ["pipe", "pipe", "inherit"] })
  const exit = once(proc, "exit")
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
  const deadline = setTimeout(() => proc.kill(), 30_000)
  const read = async () => JSON.parse((await lines.next()).value)
  let next = 1
  async function rpc(method, params) {
    const id = "request " + next++
    const message = JSON.stringify({ jsonrpc: "2.0", id, method, params })
    proc.stdin.write(message.slice(0, 9))
    proc.stdin.write(message.slice(9) + "\r\n")
    const reply = await read()
    assert.equal(reply.jsonrpc, "2.0")
    assert.equal(reply.id, id)
    assert(!reply.error, JSON.stringify(reply))
    return reply.result
  }
  async function call(name, args = {}, error = false) {
    const result = await rpc("tools/call", { name, arguments: args })
    assert.equal(result.isError, error, JSON.stringify(result))
    const part = result.content[0]
    const animation = ["inspect_animation", "import_sheet", "edit_animation"].includes(name)
    const sprite = animation || name === "inspect_sprite" || name === "convert_sprite"
    if (!error && protocolVersion >= "2025-06-18" && (sprite || ["inspect_scene", "edit_scene", "control_scene", "set_sprite"].includes(name))) {
      assert.deepEqual(result.structuredContent, JSON.parse(part.text))
    } else {
      assert.equal(result.structuredContent, undefined)
    }
    if (!error && sprite) {
      if (animation && !args.image) {
        assert.equal(result.content.length, 1)
        assert(part.text.length < 200)
        return JSON.parse(part.text)
      }
      const png = result.content[1]
      assert.equal(png.mimeType, "image/png")
      return { ...JSON.parse(part.text), png: decodePng(Buffer.from(png.data, "base64")) }
    }
    if (part.type === "text") return part.text
    assert.equal(part.type, "image")
    assert.equal(part.mimeType, "image/png")
    return decodePng(Buffer.from(part.data, "base64"))
  }
  try {
    const info = await rpc("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "1" } })
    assert.equal(info.protocolVersion, protocolVersion)
    assert.equal(info.serverInfo.name, "rend-studio")
    assert.deepEqual(info.capabilities.tools, {})
    proc.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    const expected = JSON.parse(readFileSync(join(root, "studio/tools.json")))
    assert.deepEqual((await rpc("tools/list", {})).tools, expected)
    proc.stdin.write("x".repeat(65537) + "\n")
    assert.equal((await read()).error.code, -32600)
    assert.deepEqual(await rpc("ping", {}), {})
    await visit(call)
    proc.stdin.end()
    assert.deepEqual(await exit, [0, null])
  } finally {
    clearTimeout(deadline)
    if (proc.exitCode === null) proc.kill()
  }
}

try {
  for (const flag of ["--output", "--project", "--image", "--images"]) {
    const bad = spawnSync(studio, [flag, "--mcp"], { cwd: dir, input: "", encoding: "utf8", timeout: 3000 })
    assert.equal(bad.status, 2)
    assert.match(bad.stderr, /Expected --project FILE or --output DIR/)
  }
  const name = "mesa"
  let image, initial
  const inputs = [{ keys: 2, ticks: 16 }, { keys: 6, ticks: 1 }, { keys: 2, ticks: 7 }]
  await session(process.argv.includes("--window"), async call => {
    const first = JSON.parse(await call("inspect_scene"))
    assert.equal(first.document.revision, 0)
    assert(!existsSync(file))
    const other = spawnSync(studio, options, { cwd: dir, input: "", encoding: "utf8", timeout: 3000 })
    assert.equal(other.status, 2)
    assert.match(other.stderr, /lock/)
    const batch = { revision: 0, edits: [{ op: "set", id: 5, x: 136, width: 48 }, { op: "set", id: 8, x: 100 }] }
    const changed = JSON.parse(await call("edit_scene", batch))
    assert.equal(changed.document.revision, 1)
    assert.deepEqual(changed.document, JSON.parse(readFileSync(file)))
    assert.match(await call("edit_scene", batch, true), /Stale/)
    const control = async (action, extra = {}) => JSON.parse(await call("control_scene", { revision: 1, action, ...extra }))
    initial = await call("render_scene")
    const playing = await control("play")
    assert(playing.preview.paused && playing.preview.can_jump)
    assert.deepEqual(playing.preview.remaining, [8, 9, 10])
    for (const input of inputs) await control("step", input)
    const { preview } = JSON.parse(await call("inspect_scene"))
    assert(preview.paused)
    assert.equal(preview.tick, 24)
    assert.equal(preview.keys, 2)
    assert(!preview.can_jump)
    image = await call("render_scene")
    assert(!initial.data.equals(image.data))
    await control("stop")
    const args = { revision: 1, name }
    for (const tool of ["preview_code", "export_game"]) {
      assert.match(await call(tool, { ...args, name: "seed" }, true), /seed2/)
    }
    const source = await call("preview_code", args)
    assert(!existsSync(output))
    assert.match(source, /x: 136, y: 92, width: 48/)
    assert.equal(await call("export_game", args), join(output, name))
    assert.match(await call("export_game", args, true), /exists/)
    assert.equal(readFileSync(join(output, name, "src/level.blood"), "utf8"), source)
  })
  for (const version of ["2024-11-05", "2025-03-26", "2025-06-18"]) {
    await session(false, async call => {
      const saved = JSON.parse(await call("inspect_scene"))
      assert.equal(saved.document.revision, 1)
      assert.equal(saved.document.objects[4].width, 48)
      assert(!saved.can_undo && saved.preview === null)
    }, version)
  }
  console.log("MCP round trip, structured and legacy results, project lock, persistence, stepping and source preview passed")
  for (const path of ["rend", "engine", "tools/build-wasm", "tools/pixels", "tools/export", "tools/lib", "tools/shade",
    "tools/art/pack.mjs", "tools/art/prepare.mjs", "tools/art/package.json", "tools/art/package-lock.json", "platform/web", "platform/updates"]) {
    cpSync(join(root, path), join(dir, path), { recursive: true })
  }
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine"] }\n')
  writeFileSync(join(dir, "keys.json"), JSON.stringify(inputs))
  assert.equal(game("games", "--json")[0].name, name)
  const run = game("playtest", name, "--inputs", "keys.json", "--save", "run.ridge")
  assert.equal(run.inputs, 24)
  for (const [tick, frame] of [[0, initial], [24, image]]) {
    const imageFile = "at" + tick + ".png"
    const replay = game("replay", name, "run.ridge", ...(tick ? [] : ["--at", "0"]), "--frame", imageFile)
    assert(replay.verified)
    const actual = decodePng(readFileSync(join(dir, imageFile)))
    assert.equal(actual.width, frame.width)
    assert.equal(actual.height, frame.height)
    assert(frame.data.equals(actual.data), "Studio and the exported game differ at tick " + tick)
  }
  assert.equal(game("playtest", name, "--policy", "climber", "--seed", "7").outcome, "win")
  console.log("Edited Blood export won, replay verified and all pixels matched at ticks 0 and 24")

  // The border and the enclosed highlight use the same white. A global color key would erase both.
  const data = Buffer.alloc(96 * 96 * 4, 255)
  for (let y = 12; y < 84; y++) for (let x = 12; x < 84; x++) {
    if (x < 60 || x >= 72 || y < 24 || y >= 36) data.writeUInt32BE(0x2088caff, (96*y+x)*4)
  }
  const picture = encodePng({ width: 96, height: 96, data })
  mkdirSync(images)
  writeFileSync(join(images, "bird.png"), picture)
  symlinkSync("bird.png", join(images, "alias.png"))
  const bird = "bluebird"
  let sprite, standing, jumping
  await session(process.argv.includes("--window"), async call => {
    const starter = await call("inspect_sprite")
    assert.equal(starter.custom, false)
    assert.equal(starter.png.width, 24)
    for (const bad of [{}, { file: "alias.png" }, { file: "../images/bird.png" }, { file: "/bird.png" },
      { data: "%%%" }, { file: "bird.png", size: 65 }, { file: "bird.png", data: "AAAA" }]) {
      await call("convert_sprite", bad, true)
    }
    const args = { size: 32, colors: 8 }
    const preview = await call("convert_sprite", { ...args, file: "bird.png" })
    assert.deepEqual(preview, await call("convert_sprite", { ...args, data: picture.toString("base64") }))
    assert.equal(preview.png.width, 32)
    assert.equal(preview.png.data.readUInt32BE(0), 0)
    assert.equal(preview.png.data.readUInt32BE((8*32+23)*4), 0xffffffff)
    assert.equal(preview.png.data.readUInt32BE((8*32+5)*4), 0x2088caff)
    assert.deepEqual(await call("inspect_sprite"), starter)
    sprite = preview.sprite
    for (const bad of [{}, { reset: false }, { sprite, reset: true }, { sprite: { palette: ["#ffffff"], rows: ["B"] } }]) {
      await call("set_sprite", { revision: 1, ...bad }, true)
    }
    const change = { revision: 1, sprite }
    const result = JSON.parse(await call("set_sprite", change))
    assert.equal(result.document.revision, 2)
    assert.deepEqual(result.document.sprite, sprite)
    assert.deepEqual((await call("inspect_sprite")).png, preview.png)
    assert.match(await call("set_sprite", change, true), /Stale/)
    standing = await call("render_scene")
    assert(!standing.data.equals(initial.data))
    const control = (action, extra = {}) => call("control_scene", { action, revision: 2, ...extra })
    await control("play")
    assert.match(await call("set_sprite", { revision: 2, reset: true }, true), /Stop play/)
    for (const input of inputs) await control("step", input)
    jumping = await call("render_scene")
    await control("stop")
    const request = { name: bird, revision: 2 }
    const source = await call("preview_code", { ...request, part: "sprite" })
    assert(source.includes(sprite.rows.join("\n")))
    const folder = await call("export_game", request)
    assert.equal(readFileSync(join(folder, "src/sprite.blood"), "utf8"), source)
  })
  rmSync(images, { recursive: true })
  await session(false, async call => {
    assert.deepEqual((await call("inspect_sprite")).sprite, sprite)
    await call("set_sprite", { revision: 2, reset: true })
    assert.deepEqual(await call("render_scene"), initial)
    await call("control_scene", { revision: 3, action: "undo" })
    assert.deepEqual(await call("render_scene"), standing)
  }, "2024-11-05")
  assert.equal(game("playtest", bird, "--inputs", "keys.json", "--save", "bird.ridge").inputs, 24)
  for (const [tick, frame] of [[0, standing], [24, jumping]]) {
    const file = "sprite" + tick + ".png"
    assert(game("replay", bird, "bird.ridge", ...(tick ? [] : ["--at", "0"]), "--frame", file).verified)
    assert.deepEqual(decodePng(readFileSync(join(dir, file))), frame)
  }
  assert.equal(game("playtest", bird, "--policy", "climber", "--seed", "7").outcome, "win")
  console.log("Converted sprite preview, PNG, undo, offline game win and exact exported pixels at ticks 0 and 24 passed")

  // An offset accent crosses a row break and the last cell is empty padding.
  const wing = "wing"
  const sheet = { file: "wing.png", columns: 3, rows: 2, fps: 12 }
  const pixels = Buffer.alloc(24 * 24 * 4)
  for (let i = 0; i < 5; i++) {
    const start = (i % 3) * 8 + Math.floor(i / 3) * 12 * 24
    for (let y = 4; y < 12; y++) for (let x = 2; x < 6; x++) {
      pixels.writeUInt32BE(0x27cef5ff, (start + y*24 + x)*4)
    }
    pixels.writeUInt32BE(0xff7755ff, (start + i + 24)*4)
  }
  const png = encodePng({ width: 24, height: 24, data: pixels })
  mkdirSync(images)
  writeFileSync(join(images, sheet.file), png)
  symlinkSync(sheet.file, join(images, "link.png"))
  const poses = []
  await session(process.argv.includes("--window"), async call => {
    const before = readFileSync(file)
    const { png: seen, ...meta } = await call("import_sheet", { sheet, image: true })
    assert.deepEqual(seen, { width: 24, height: 24, data: pixels })
    assert.deepEqual(meta, { revision: 4, custom: true, width: 8, height: 12, colors: 2, frames: 5, columns: 3, rows: 2, fps: 12 })
    assert.deepEqual(await call("import_sheet", { sheet: { ...sheet, file: undefined, data: png.toString("base64") } }), meta)
    for (const bad of [{ columns: 0 }, { rows: 5 }, { count: 6 }, { frame: 1 }, { margin: 12 },
      { gap: -1 }, { file: "link.png" }, { file: "../wing.png" }, { fps: 61 }, { colors: 17 }]) {
      await call("import_sheet", { sheet: { ...sheet, ...bad }, apply: true, revision: 4 }, true)
    }
    await call("import_sheet", { sheet, apply: true }, true)
    assert.match(await call("import_sheet", { sheet, apply: true, revision: 3 }, true), /Stale/)
    assert.deepEqual(readFileSync(file), before)
    const applied = await call("import_sheet", { sheet, apply: true, revision: 4 })
    assert.deepEqual(applied, { ...meta, revision: 5 })
    assert.deepEqual(await call("inspect_animation"), applied)
    const current = JSON.parse(await call("inspect_scene"))
    assert.deepEqual(current.animation, applied)
    assert.equal(current.document.format, 3)
    assert.equal(current.document.animation, null)
    assert.equal(JSON.parse(readFileSync(file)).animation.frames.length, 5)
    const f = await call("inspect_sprite", { frame: 4 })
    assert.equal(f.sprite.rows[1], "...A....")
    await call("inspect_sprite", { frame: 6 }, true)
    const edits = [{ op: "duplicate", frame: 5 }, { op: "move", frame: 6, to: 2 },
      { op: "color", ink: "C", color: "#FFE158" }, { op: "pixel", frame: 2, x: 2, y: 0, ink: "C" },
      { op: "columns", columns: 2 }, { op: "fps", fps: 10 }]
    await call("edit_animation", { revision: 5, edits: [...edits, { op: "delete", frame: 0 }] }, true)
    assert.deepEqual((await call("inspect_animation", { image: true })).png, seen)
    const changed = await call("edit_animation", { revision: 5, edits, image: true })
    assert.equal(changed.revision, 6)
    assert.equal(changed.png.width, 16)
    assert.equal(changed.png.height, 36)
    assert.equal(changed.png.data.readUInt32BE(10*4), 0xffe158ff)
    assert.equal((await call("inspect_sprite", { frame: 1 })).sprite.palette[2], "#FFE158")
    await call("control_scene", { revision: 6, action: "undo" })
    assert.deepEqual((await call("inspect_animation", { image: true })).png, seen)
    await call("control_scene", { revision: 7, action: "undo" })
    assert.deepEqual((await call("inspect_sprite")).sprite, sprite)
    await call("control_scene", { revision: 8, action: "redo" })
    await call("control_scene", { revision: 9, action: "play" })
    await call("import_sheet", { sheet, apply: true, revision: 9 }, true)
    await call("edit_animation", { revision: 9, edits }, true)
    for (const tick of [0, 4, 5, 15, 24, 25]) {
      const state = tick ? JSON.parse(await call("control_scene", { revision: 9, action: "step", keys: 0, ticks: tick - poses.at(-1)[0] })) : current
      if (tick) assert.equal(state.preview.frame, Math.floor(tick / 5) % 5 + 1)
      const frame = await call("render_scene")
      assert.equal(frame.data.readUInt32BE(((128 + 4 + 1) * 320 + 26 + Math.floor(tick / 5) % 5)*4), 0xff7755ff)
      poses.push([tick, frame])
    }
    await call("control_scene", { revision: 9, action: "stop" })
  })
  rmSync(images, { recursive: true })
  await session(false, async call => {
    const a = await call("inspect_animation", { image: true })
    assert.equal(a.frames, 5)
    assert.deepEqual(a.png.data, pixels)
    const source = await call("preview_code", { part: "sprite", revision: 9, name: wing })
    assert.match(source, /PLAYER_FRAMES: u64 = 5/)
    const path = await call("export_game", { name: wing, revision: 9 })
    assert.equal(readFileSync(join(path, "src/sprite.blood"), "utf8"), source)
  }, "2024-11-05")
  writeFileSync(join(dir, "wait.json"), JSON.stringify([{ keys: 0, ticks: 25 }]))
  assert.equal(game("playtest", wing, "--inputs", "wait.json", "--save", "wing.ridge").inputs, 25)
  for (const [tick, pose] of poses) {
    assert(game("replay", wing, "wing.ridge", ...(tick === 25 ? [] : ["--at", String(tick)]), "--frame", "wing" + tick + ".png").verified)
    assert.deepEqual(decodePng(readFileSync(join(dir, "wing" + tick + ".png"))), pose)
  }
  assert.equal(game("playtest", wing, "--policy", "climber", "--seed", "7").outcome, "win")
  console.log("Sheet import, bounded observations, frame edits, undo, reopening and exact exported ticks 0, 4, 5, 15, 24 and 25 passed")
} finally {
  rmSync(dir, { recursive: true, force: true })
}

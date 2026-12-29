// Exercise the shipped executable over MCP. All generated projects and game files live in a scratch checkout.
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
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
const options = ["--project", file, "--output", output, "--images", images]
const game = (...args) => JSON.parse(execFileSync("./rend", args, { cwd: dir, env, encoding: "utf8" }))

async function session(show, visit, protocolVersion = "2025-11-25", mode = ["--mcp", "--direct-tools"]) {
  const codeMode = !mode.includes("--direct-tools")
  const flags = [...mode, ...options, ...show ? ["--window"] : []]
  const proc = spawn(studio, flags, { cwd: dir, stdio: ["pipe", "pipe", "inherit"] })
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
    if (codeMode) {
      assert.equal(result.structuredContent, undefined)
      assert.equal(part.type, "text")
      if (error || args.help) {
        assert(part.text.length < 700)
        return part.text
      }
      const value = JSON.parse(part.text)
      if (result.content.length === 1) return value
      assert.equal(result.content.length, 2)
      assert.equal(result.content[1].mimeType, "image/png")
      return { ...value, png: decodePng(Buffer.from(result.content[1].data, "base64")) }
    }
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
    assert(info.instructions.includes(codeMode ? "studio_code" : "document.revision"))
    assert.deepEqual(info.capabilities.tools, {})
    proc.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    const expected = JSON.parse(readFileSync(join(root, codeMode ? "studio/code-tools.json" : "studio/tools.json")))
    const list = await rpc("tools/list", {})
    assert.deepEqual(list.tools, expected)
    if (codeMode) {
      assert.equal(expected.length, 1)
      assert(Buffer.byteLength(JSON.stringify(list)) < 900)
    }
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
  for (const flags of [["--mcp"], ["--code-mode"], ["--codemode"], ["--mcp", "--code-mode"]]) {
    await session(false, async call => {
      assert.equal((await call("studio_code")).revision, 0)
      assert.equal((await call("studio_code", { code: "return #objects()" })).result, 10)
      assert(!existsSync(file))
    }, "2025-11-25", flags)
  }
  for (const flags of [["--direct-tools"], ["--direct-tools", "--mcp"]]) {
    await session(false, async call => {
      assert.equal(JSON.parse(await call("inspect_scene")).document.revision, 0)
    }, "2025-11-25", flags)
  }
  for (const flags of [["--code-mode", "--direct-tools"], ["--direct-tools", "--codemode"]]) {
    const bad = spawnSync(studio, [...options, ...flags], { cwd: dir, input: "", encoding: "utf8", timeout: 3000 })
    assert.equal(bad.status, 2)
    assert.match(bad.stderr, /--code-mode.*--direct-tools/)
  }
  console.log("Default MCP code mode, explicit direct tools, aliases and mode conflicts passed")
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
    const other = spawnSync(studio, ["--mcp", ...options], { cwd: dir, input: "", encoding: "utf8", timeout: 3000 })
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
  writeFileSync(join(dir, "workspace.blood"), 'Workspace { members: ["engine", "engine/motion"] }\n')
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
  const climber = ["playtest", name, "--policy", "climber", "--seed", "7"], won = game(...climber)
  assert.equal(won.outcome, "win")
  console.log("Edited Blood export won, replay verified and all pixels matched at ticks 0 and 24")

  // Break one exported line by hand. The failed export names it, Studio says which object it is and what it wrote,
  // and the repaired source builds and plays the same without Studio.
  const level = join(output, name, "src/level.blood"), written = readFileSync(level, "utf8"), scene = readFileSync(file)
  writeFileSync(level, "// Mine\n" + written.replace("id: 5, kind: .Platform", "id: 5, kind: .Platfrom"))
  const failed = spawnSync("./rend", ["export", name, "--version", "1", "--json"], { cwd: dir, env, encoding: "utf8" })
  assert.equal(failed.status, 1, failed.stderr)
  const problem = JSON.parse(failed.stdout), broken = readFileSync(level, "utf8").split("\n")
  assert.equal(realpathSync(problem.file), realpathSync(level))
  assert.match(broken[problem.line - 1], /Platfrom/)
  await session(process.argv.includes("--window"), async call => {
    const find = async place => (await call("studio_code", { code: `return locate(${place})` })).result
    const spot = await find(JSON.stringify(problem.next))
    assert.deepEqual([spot.part, spot.line, spot.id, spot.kind, spot.matches], ["level", problem.line, 5, "platform", false])
    const own = await find(spot.id)
    assert.deepEqual([own.text, own.line], [spot.text, problem.line - 1])
    assert.match(await call("studio_code", { code: "return locate('mesa/src/world.blood:9')" }, true), /exported file/)
    broken[problem.line - 1] = spot.text
    writeFileSync(level, broken.join("\n"))
    assert.equal((await find(JSON.stringify(problem.next))).matches, true)
    assert.equal((await call("studio_code")).revision, 1)
  }, "2025-11-25", ["--mcp"])
  assert.equal(readFileSync(level, "utf8"), "// Mine\n" + written)
  assert.deepEqual(readFileSync(file), scene)
  assert.deepEqual(game(...climber), won)
  assert.equal(game("export", name, "--version", "1", "--json").exports.length, 1)
  console.log("An export error led to its object, and the repaired source built and played the same without Studio")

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

  mkdirSync(images)
  writeFileSync(join(images, sheet.file), png)
  symlinkSync(sheet.file, join(images, "link.png"))
  await session(process.argv.includes("--window"), async call => {
    const run = (code, extra = {}, error = false) => call("studio_code", { code, ...extra }, error)
    const status = await call("studio_code")
    assert.equal(status.revision, 9)
    assert.equal(status.frames, 5)
    assert(JSON.stringify(status).length < 180)
    for (const help of ["scene", "sprite", "animation", "play", "export"]) {
      assert((await call("studio_code", { help })).includes("("))
    }
    const before = readFileSync(file)
    const operation = [
      "sheet{file='wing.png',columns=3,rows=2}",
      "for i=1,animation().frames do pixel(i,i-1,0,'A') end",
      "fps(10) columns(5)",
      "for _,o in ipairs(objects()) do if o.kind=='platform' and o.id==5 then edit{op='set',id=o.id,width=o.width+2} end end",
      "local a=animation() return a.frames,a.fps"
    ].join("\n")
    const draft = await run(operation)
    assert.deepEqual(draft, { revision: 9, committed: false, result: [5, 10], draft: 1 })
    const save = { revision: 9, commit: true }
    assert.match(await run(operation, { commit: true }, true), /revision/)
    assert.match(await run(operation, { ...save, revision: 8 }, true), /Stale/)
    assert.match(await run("fps(13) while true do end", save, true), /instruction/)
    assert.match(await run("fps(13) local s='x' for i=1,28 do s=s..s end", save, true), /memory/)
    assert.match(await run("fps(13) error({})", save, true), /Script stopped/)
    assert.match(await run("for i=1,2049 do pixel(1,0,0,'A') end", save, true), /Too many Studio/)
    assert.match(await run("play() for i=1,61 do step(0,600) end", save, true), /36000/)
    assert.match(await run("for i=1,5 do source('level') end", save, true), /four source/)
    assert.match(await run("image{file='wing.png'} image{file='wing.png'}", save, true), /one image/)
    for (const code of [
      "fps(13) pixel(3,8,1,'B')", "fps(10) return 0/0", "return string.char(255)",
      "return function() end", "return {", "error('cancel')", "fps(12) show(3) show('sheet')",
      "sheet{file='link.png',columns=3,rows=2}", "image{file='../wing.png'}", "export('../mesa')",
      "edit{op='set',id=5,width=25} export('later')", "return ('x'):rep(10)", "return os.getenv('HOME')",
      "return io.open('ridge.json')", "return load('return 1')()", "return require('anything')",
      "return debug.traceback()", "return dofile('demo.lua')", "return 1" + " ".repeat(8192)
    ]) await run(code, save, true)
    assert.deepEqual(readFileSync(file), before)
    assert(!existsSync(join(output, "later")))
    assert.equal((await run("private=42 return private")).result, 42)
    assert.equal((await run("return private")).result, null)
    assert.deepEqual((await run("return nil,'ok',nil")).result, [null, "ok", null])
    assert.deepEqual((await run("for id=8,10 do edit{op='delete',id=id} end play() return step(0,1).remaining")).result, [])
    // Applying a reviewed draft must not rerun conversion or depend on the original file.
    rmSync(join(images, sheet.file))
    await call("studio_code", { draft: draft.draft, revision: 9 }, true)
    await call("studio_code", { draft: draft.draft, code: "return 1", ...save }, true)
    const saved = await call("studio_code", { draft: draft.draft, ...save })
    assert.deepEqual(saved, { revision: 10, committed: true, result: null })
    await call("studio_code", { draft: draft.draft, revision: 10, commit: true }, true)
    assert(Buffer.byteLength(JSON.stringify(saved)) < 64)
    assert.equal(JSON.parse(readFileSync(file)).objects[4].width, 50)
    const art = await run("show('sheet') return frame(4).rows[1]")
    assert.equal(art.result, "...A....")
    assert.equal(art.png.width, 40)
    assert.equal(art.png.height, 12)
    assert.equal((await run("return source('sprite','testgame'):sub(1,18)")).result, "namespace testgame")
    const stepped = await run("play() local w=step(0,12) show('scene') return w.tick,w.frame")
    assert.deepEqual(stepped.result, [12,3])
    assert.equal(stepped.png.width, 320)
    assert.equal((await call("studio_code")).preview, null)
    assert.equal((await run("undo()", { ...save, revision: 10 })).revision, 11)
    assert.deepEqual((await run("show('sheet')")).png.data, pixels)
    assert.equal(JSON.parse(readFileSync(file)).objects[4].width, 48)
    console.log("Code mode discovery, private runs, resource limits, filtering, opt-in PNGs, atomic edits and undo passed")
  }, "2025-11-25", ["--mcp"])

  // Exercise the largest supported clip and make sure discovery and status do
  // not grow to include 262,144 cells. Reopen it through a different transport mode.
  await session(false, async call => {
    const code = "local rows={} local row='' for x=1,64 do row=row..'A' end for y=1,64 do rows[y]=row end " +
      "sprite{palette={'#EE4433'},rows=rows} for i=1,63 do duplicate(i) end columns(8) fps(60) " +
      "for i=1,64 do hold(i,60) end pixel(64,63,63,'.') return animation().frames"
    const result = await call("studio_code", { code, revision: 11, commit: true })
    assert.deepEqual(result, { revision: 12, committed: true, result: 64 })
    const status = await call("studio_code")
    assert.equal(status.frames, 64)
    assert(!("holds" in status) && JSON.stringify(status).length < 180)
    assert(readFileSync(file).length > 262144)
  }, "2024-11-05", ["--mcp"])
  await session(false, async call => {
    const full = await call("inspect_animation", { image: true })
    assert.equal(full.frames, 64)
    assert.deepEqual(full.holds, Array(64).fill(60))
    assert.equal(full.png.width, 512)
    assert.equal(full.png.height, 512)
    assert.equal(full.png.data.at(-1), 0)
    assert((await call("inspect_scene")).length < 1400)
    assert.equal((await call("inspect_sprite", { frame: 64 })).sprite.rows[63].at(-1), ".")
    await call("edit_animation", { revision: 12, edits: [{ op: "duplicate", frame: 1 }] }, true)
  })
  console.log("Maximum 64 × 64 × 64 clip saved, reopened and inspected without expanding scene responses")

  // A held frame stays a single drawing. Check the two sides of each change
  // independently of Studio's clock, including a loop that ends between ticks.
  const held = "hover"
  writeFileSync(join(images, sheet.file), png)
  const holds = [2, 1, 3, 1, 1]
  await session(false, async call => {
    const code = "sheet{file='wing.png',columns=3,rows=2,fps=7} hold(1,2) hold(3,3) return animation().holds"
    const draft = await call("studio_code", { code })
    assert.deepEqual(draft.result, holds)
    assert.equal((await call("studio_code")).frames, 64)
    await call("studio_code", { draft: draft.draft, commit: true, revision: 12 })
    const doc = JSON.parse(readFileSync(file))
    assert.equal(doc.format, 4)
    assert.deepEqual(doc.animation.holds, holds)
    assert.equal(doc.animation.frames.length, 5)
  }, "2025-11-25", ["--mcp"])
  const samples = []
  await session(process.argv.includes("--window"), async call => {
    const change = (times, revision, error = false) =>
      call("edit_animation", { revision, edits: [{ op: "hold", frame: 3, times }] }, error)
    for (const bad of [0, 61, 1.5]) await change(bad, 13, true)
    assert.deepEqual((await change(1, 13)).holds, [2, 1, 1, 1, 1])
    await call("control_scene", { action: "undo", revision: 14 })
    const info = await call("inspect_animation", { image: true })
    assert.deepEqual(info.holds, holds)
    assert.deepEqual(info.png.data, pixels)
    const control = async (action, args = {}) => JSON.parse(await call("control_scene", { revision: 15, action, ...args }))
    for (const [tick, expected] of [[0,1], [17,1], [18,2], [25,2], [26,3], [51,3], [52,4], [60,5], [68,5], [69,1]]) {
      const state = tick ? await control("step", { keys: 0, ticks: tick - samples.at(-1)[0] }) : await control("play")
      assert.equal(state.preview.frame, expected)
      const frame = await call("render_scene")
      assert.equal(frame.data.readUInt32BE(((128 + 4 + 1) * 320 + 26 + expected - 1)*4), 0xff7755ff)
      samples.push([tick, frame])
    }
    await control("stop")
    const path = await call("export_game", { name: held, revision: 15 })
    assert.match(readFileSync(join(path, "package.blood"), "utf8"), /name: "motion"/)
    assert.match(readFileSync(join(path, "src/scene.blood"), "utf8"), /motion\.cycle/)
  })
  writeFileSync(join(dir, "hover.json"), JSON.stringify([{ keys: 0, ticks: 69 }]))
  assert.equal(game("playtest", held, "--inputs", "hover.json", "--save", "hover.ridge").inputs, 69)
  for (const [tick, frame] of samples) {
    const path = "hover" + tick + ".png"
    assert(game("replay", held, "hover.ridge", ...(tick === 69 ? [] : ["--at", String(tick)]), "--frame", path).verified)
    assert.deepEqual(decodePng(readFileSync(join(dir, path))), frame)
  }
  // At 7 fps the third pose begins at tick 180/7. Only the first two
  // quarter-tick pictures still show the orange pixel of the second pose.
  const near = game("replay", held, "hover.ridge", "--sheet", "near.png", "--at", "26",
    "--between", "4", "--crop", "27,133,1,1", "--zoom", "4")
  assert(near.verified)
  assert.deepEqual(near.moments.map(m => m.tick), [25.25, 25.5, 25.75, 26])
  const { data: closeup } = decodePng(readFileSync(join(dir, "near.png")))
  let orange = 0
  for (let i = 0; i < closeup.length; i += 4) if (closeup.readUInt32BE(i) === 0xff7755ff) orange++
  assert.equal(orange, 2 * 4 * 4)
  console.log("Held poses at 7 fps survived both MCP modes, undo, reopening and pixel-exact Blood replay")
} finally {
  rmSync(dir, { recursive: true, force: true })
}

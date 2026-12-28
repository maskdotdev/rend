// Exercise the shipped executable over MCP. All generated projects and game files live in a scratch checkout.
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import { decodePng } from "../tools/lib/png.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const rend = (...args) => execFileSync("./rend", args, { cwd: root, encoding: "utf8" }).trim()
const studio = rend("studio", "build")
const [cc, ld] = rend("tools", "wasm").split("\n")
const env = { ...process.env, BLOOD: rend("blood-path"), BLOOD_CC: cc, BLOOD_WASM_LD: ld }
mkdirSync(join(root, ".rend/qa"), { recursive: true })
const dir = mkdtempSync(join(root, ".rend/qa/studio-"))
const file = join(dir, "work/scene.json"), output = join(dir, "examples")
const options = ["--mcp", "--project", file, "--output", output]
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
    if (!error && protocolVersion >= "2025-06-18" && ["inspect_scene", "edit_scene", "control_scene"].includes(name)) {
      assert.deepEqual(result.structuredContent, JSON.parse(part.text))
    } else {
      assert.equal(result.structuredContent, undefined)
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
  for (const flag of ["--output", "--project"]) {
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
} finally {
  rmSync(dir, { recursive: true, force: true })
}

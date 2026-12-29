// Build the Mac app, unzip it elsewhere and use it from the root folder, where Finder starts apps.
// Add --open to see its window through Finder's own way of starting it.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

if (process.platform !== "darwin") {
  console.log("Skipped. The Mac app needs a Mac.")
  process.exit()
}
const root = fileURLToPath(new URL("../", import.meta.url))
const text = (program, ...args) => execFileSync(program, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const refused = (args, env = {}) => {
  const { status, stderr } = spawnSync("./rend", ["studio", "app", ...args], { cwd: root, encoding: "utf8", env: { ...process.env, ...env } })
  assert.equal(status, 1)
  return stderr
}
assert.match(refused(["--version", "0"]), /--version must/)
assert.match(refused(["--sign"]), /--version N/)
assert.match(refused([], { REND_NOTARY_PROFILE: "nobody", REND_MAC_IDENTITY: "" }), /REND_MAC_IDENTITY/)

const dir = realpathSync(mkdtempSync(join(tmpdir(), "rend studio app ")))
const made = mkdtempSync(join(tmpdir(), "rend-studio-made-"))
try {
  const [, zip] = text("./rend", "studio", "app", "--version", "7", "--out", made).split("\n")
  text("ditto", "-x", "-k", zip, dir)
  assert.deepEqual(readdirSync(dir), ["Rend Studio.app"])
  const bundle = join(dir, "Rend Studio.app"), program = join(bundle, "Contents/MacOS/rend-studio")
  assert.deepEqual(readdirSync(bundle, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name).sort(),
    ["CodeResources", "Info.plist", "Studio.icns", "rend-studio"])
  text("codesign", "--verify", "--strict", "--deep", bundle)
  const info = JSON.parse(text("plutil", "-convert", "json", "-o", "-", join(bundle, "Contents/Info.plist")))
  assert.equal(info.CFBundleShortVersionString, "1.0.7")
  assert.equal(info.LSMinimumSystemVersion, text("vtool", "-show-build", program).match(/minos (\S+)/)[1])
  assert.equal(readFileSync(program).includes(root), false, "The app names a folder of this computer")

  const home = join(dir, "home"), env = { HOME: home, PATH: "/usr/bin:/bin" }
  mkdirSync(home)
  const call = (id, args) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "studio_code", arguments: args } }) + "\n"
  const start = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } }) + "\n"
  const input = start + '{"jsonrpc":"2.0","method":"notifications/initialized"}\n' + call(2, { commit: true, revision: 0, code: "export('mesa')" })
  const { status, stdout, stderr } = spawnSync(program, ["--mcp"], { cwd: "/", env, input, encoding: "utf8", timeout: 10_000 })
  assert.equal(status, 0, stderr)
  assert.equal(JSON.parse(stdout.trim().split("\n").at(-1)).result.isError, false, stdout)
  const games = join(home, "rend-games")
  assert(readFileSync(join(games, "mesa/src/level.blood"), "utf8").startsWith("namespace mesa\n"))
  assert(existsSync(join(home, "Library/Application Support/rend-studio")))

  if (process.argv.includes("--open")) {
    text("open", "-n", "-g", "--env", "HOME=" + home, bundle)
    let pid
    try {
      for (let i = 0; i < 100 && !pid; i++) {
        pid = spawnSync("pgrep", ["-f", program], { encoding: "utf8" }).stdout.trim()
        if (!pid) spawnSync("sleep", ["0.1"])
      }
      assert(pid, "The app did not start")
      spawnSync("sleep", ["2"])
      assert.equal(spawnSync("kill", ["-0", pid]).status, 0, "The app ended by itself")
    } finally {
      if (pid) spawnSync("kill", [pid])
    }
  }
  console.log("The Mac app is complete, signed and works away from this checkout.")
} finally {
  for (const folder of [dir, made]) rmSync(folder, { recursive: true, force: true })
}

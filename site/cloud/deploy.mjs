// Run this file from a detached clone of the commit origin just accepted.
// No untracked local file, editor buffer or developer credential is packaged.
import { execFileSync, spawn } from "node:child_process"
import { existsSync, readFileSync, mkdirSync, cpSync, renameSync, writeFileSync, symlinkSync } from "node:fs"
import { resolve, join } from "node:path"
import { createServer } from "node:net"
import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import { stamps } from "./cache.mjs"

const [source, sha] = process.argv.slice(2)
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim()
assert.equal(git("rev-parse", "HEAD"), sha)
assert.equal(git("status", "--porcelain"), "")
const start = performance.now()
const root = resolve(".rend/site/release")
const base = join(source, ".rend/site/release")
mkdirSync(root, { recursive: true })
const current = stamps(sha)
const last = existsSync(join(base, "verified-inputs.json"))
  ? JSON.parse(readFileSync(join(base, "verified-inputs.json")))
  : {}
const fast = last.runtime === current.runtime && existsSync(join(base, "assets.json"))
const env = { ...process.env, REND_COMMIT: sha, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" }
delete env.REND_SITE_URL
delete env.REND_SITE_BATTLE
delete env.REND_SITE_VERIFIED
const run = (command, args) => execFileSync(command, args, { stdio: "inherit", env })
const script = (name) => run(process.execPath, ["site/cloud/" + name + ".mjs"])
const verified = join(root, "verified")
if (last.quiver === current.quiver && existsSync(join(base, "verified/catalog.json"))) {
  const folder = JSON.parse(readFileSync(join(base, "verified/catalog.json"))).sourceKey
  assert(/^[a-f0-9]{64}$/.test(folder))
  mkdirSync(verified)
  cpSync(join(base, "verified/catalog.json"), join(verified, "catalog.json"))
  cpSync(join(base, "verified", folder), join(verified, folder), { recursive: true })
}
let server
try {
  if (fast) {
    console.log("Reusing verified games and native downloads.")
    env.REND_SITE_VERIFIED = base
  } else {
    // Copy the signed-in machine's tools, never the machine's game outputs.
    for (const dir of ["site", "tools/art"]) {
      const lock = dir + "/package-lock.json"
      if (
        existsSync(join(source, dir, "node_modules")) &&
        readFileSync(lock).equals(readFileSync(join(source, lock)))
      )
        symlinkSync(join(source, dir, "node_modules"), dir + "/node_modules", "dir")
      else run("npm", ["ci", "--prefix", dir, "--no-audit", "--no-fund"])
    }
    for (const name of ["llvm", "toolchain"])
      if (existsSync(join(source, ".rend", name)))
        symlinkSync(join(source, ".rend", name), ".rend/" + name, "dir")
    if (existsSync(join(base, "public/Grand-Siege.html")))
      env.REND_SITE_BATTLE = join(base, "public/Grand-Siege.html")
    const socket = createServer()
    await new Promise((ok, fail) => socket.once("error", fail).listen(0, "127.0.0.1", ok))
    env.PORT = String(socket.address().port)
    await new Promise((ok) => socket.close(ok))
    server = spawn(process.execPath, ["site/server.mjs"], { stdio: "inherit", env })
    const health = "http://127.0.0.1:" + env.PORT + "/tools.json"
    for (let i = 0; !(await fetch(health).catch(() => null))?.ok; i++) {
      if (server.exitCode !== null || i >= 1500) throw Error("The local Rend build did not start")
      await delay(200)
    }
    if (!existsSync(join(verified, "catalog.json"))) script("variants")
  }
  script("local-kit")
  script("assemble")
} finally {
  server?.kill()
}
const elapsed = () => ((performance.now() - start) / 1000).toFixed(1) + "s"
console.log("Rend assembled in", elapsed())
const config = JSON.parse(readFileSync("site/wrangler.jsonc"))
assert.equal(config.name, "rend-unyth")
assert.deepEqual(config.routes, [{ pattern: "rend.unyth.com", custom_domain: true }])
assert.equal(config.assets.directory, "../.rend/site/release/public")
assert(!config.main && !config.workers_dev && !config.preview_urls)
const upstream = () => git("-C", source, "ls-remote", "origin", "refs/heads/main").split(/\s/)[0]
assert.equal(upstream(), sha, "Origin moved while building, skipping stale upload")
run("npm", [
  "exec",
  "--yes",
  "--package",
  "wrangler@4.177.0",
  "--",
  "wrangler",
  "deploy",
  "--config",
  "site/wrangler.jsonc",
  "--message",
  "Rend " + sha.slice(0, 12),
])
env.REND_SITE_URL = "https://rend.unyth.com"
for (let i = 0; i <= 18; i++) {
  const result = await fetch(env.REND_SITE_URL + "/release.json?sha=" + sha, { cache: "no-store" }).catch(
    () => null,
  )
  if (result?.ok && (await result.json()).commit === sha) break
  if (i === 18) throw Error("The deployed commit has not reached the hostname")
  await delay(1000)
}
console.log("Release marker reached", env.REND_SITE_URL, "in", elapsed())
script("check")
assert.equal(upstream(), sha, "Origin moved during verification, skipping stale cache")
mkdirSync(base, { recursive: true })
// Publish the verified cache only after the live hashes match. Keep one prior upload.
const previous = join(base, "last-good")
if (existsSync(join(base, "public"))) {
  const { rmSync } = await import("node:fs")
  if (existsSync(previous)) rmSync(previous, { recursive: true, force: true })
  mkdirSync(previous)
  for (const name of ["public", "assets.json", "verified-inputs.json"])
    if (existsSync(join(base, name))) renameSync(join(base, name), join(previous, name))
}
for (const name of ["public", "Rend-Studio.zip", "assets.json", "verified"])
  cpSync(join(root, name), join(base, name), { recursive: true })
writeFileSync(join(base, "verified-inputs.json"), JSON.stringify({ ...current, sha }))
console.log("Live and verified at", env.REND_SITE_URL, sha.slice(0, 12), "in", elapsed())

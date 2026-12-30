// What the tests and benchmarks of the siege ask ./rend siege for. It builds the players, the worker and the pages itself.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { roster } from "./rosters.mjs"

export const root = fileURLToPath(new URL("../../", import.meta.url))
const flags = legion => legion ? ["--" + roster(legion).folder] : []

// Keep stdout clean for the caller's results.
export function run(command, args) {
  execFileSync(command, args, { cwd: root, stdio: ["ignore", 2, 2] })
}

const rend = (args, env = process.env) =>
  execFileSync("./rend", ["siege", ...args.map(String)], { cwd: root, encoding: "utf8", env, stdio: ["ignore", "pipe", 2] })

export const siege = (legion, ...args) => JSON.parse(rend([...flags(legion), ...args]))
export const built = (target, legion = false) => siege(legion, "build", "--target", target)

// A saved case as the recording that the Mac and browser players read.
export function tape(worker, file, legion) {
  const { words } = JSON.parse(execFileSync(worker, [String(roster(legion).count), "tape", file], { encoding: "utf8" }))
  return Buffer.from(Uint32Array.from(words).buffer)
}

// The art of a battle as its own program makes it, for a comparison with what an app carries.
export function field(game, dir) {
  const maker = join(dir, "maker")
  run("./rend", ["blood", "build", game + "_art.main", "--release", "-o", maker])
  run(maker, [root, dir, "pixels"])
  rmSync(maker)
  return readFileSync(join(dir, "field.rpk"))
}

// The page that a fresh battle with this seed opens. A stand-in for `open` keeps the browser closed.
export function seedPage(seed, legion) {
  const dir = mkdtempSync(join(tmpdir(), "rend-siege-open-"))
  try {
    const open = join(dir, "open"), opened = join(dir, "opened")
    writeFileSync(open, `#!/bin/sh\nprintf '%s\\n' "$@" > '${opened}'\n`)
    chmodSync(open, 0o755)
    rend([...flags(legion), "web", "--seed", seed], { ...process.env, PATH: dir + ":" + process.env.PATH })
    const page = readFileSync(opened, "utf8").trim().split("\n").find(line => line.endsWith(".html"))
    assert.ok(page, "the command opened no page")
    return page
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// The game as a library for a program in C, with siege.h beside it.
export function compile(dir) {
  run("./rend", ["blood", "build", "siege_bridge.reset", "--release", "--opt", "3", "--emit", "staticlib",
    ...(process.platform === "darwin" ? ["--lto", "thin"] : []), "--rt-prefix", "game",
    "--emit-header", join(dir, "siege.h"), "-o", join(dir, "siege.a")])
}

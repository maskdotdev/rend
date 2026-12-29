// Check the actual Mac application while its window has no display callbacks.
// Only the freshly launched preview is hidden. It has a disposable seed and profile.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import { catalog } from "../../tools/pixels/catalog.mjs"
import { dev } from "./dev.mjs"

const run = promisify(execFile)
const games = catalog(), names = process.argv.slice(2)
const sample = names.length ? names : [...new Map(games.map(g => [g.renderer, g.name])).values()]
for (const name of sample) {
  assert(games.some(g => g.name === name))
  const session = await dev(name, { target: "macos", paused: true, seed: 12 })
  async function live(...args) {
    const reply = await run("./rend", ["live", name, ...args, "--pid", String(session.pid)], { timeout: 20000 })
    return JSON.parse(reply.stdout).clients.macos
  }
  try {
    const initial = await live("status")
    assert(initial.paused && initial.inputs === 0)
    // NSRunningApplication addresses just this process. No accessibility events or keystrokes.
    const app = Number((await run("pgrep", ["-P", String(session.pid)])).stdout.trim())
    assert(Number.isInteger(app) && app > 0)
    const find = 'ObjC.import("AppKit"); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(' + app + '); '
    const ask = async action => (await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", find + action])).stdout.trim()
    await ask("app.hide")
    await delay(900)
    assert.equal(await ask("String(app.isHidden)"), "true", "The private preview did not hide")
    console.log(name + " • window hidden after confirming the initial position")
    const hidden = { ...initial, suspended: true }
    assert.deepEqual(await live("status"), hidden)
    const resumed = await live("resume")
    assert(!resumed.paused && resumed.suspended)
    await delay(350)
    assert.deepEqual(await live("status"), resumed, "A hidden window advanced the game")
    assert.deepEqual(await live("pause"), hidden)
    const advanced = await live("step", "2")
    assert(advanced.paused && advanced.suspended && advanced.inputs === 2)
    assert.deepEqual(await live("reset"), hidden)
    assert.equal(await ask("String(app.isHidden)"), "true")
    console.log(name + " • paused preview answered status, step and reset with its window hidden")
  } finally {
    await session.close()
  }
}

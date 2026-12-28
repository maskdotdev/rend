// On an unlocked Apple silicon Mac, compare practice in a real window with an independent replay.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { promisify } from "node:util"
import { native } from "../../tools/pixels/build.mjs"
import { tidy } from "./moth.mjs"
import { practiceFixture } from "./practice.mjs"

async function check(screen) {
  const { project, bytes, at, length, before, hash } = await practiceFixture(screen)
  const parent = resolve(project.home, "loss.moth")
  writeFileSync(parent, bytes)
  const app = await native(project, { rematch: true, qa: true, qaHeader: "tests/pixels/practice_qa.h" })
  const exe = resolve(app, "Contents/MacOS", project.title)
  for (const selected of screen ? [at] : [at, undefined]) {
    const tick = selected ?? Math.max(0, length - 180)
    const args = ["--rematch", parent, ...selected === undefined ? [] : ["--at", String(selected)]]
    const { stdout } = await promisify(execFile)(exe, args, { timeout: 30000, env: {
      ...process.env, PARENT_LENGTH: length, PARENT_FILE: parent, START_HASH: hash(before(tick)), PRESS_HASH: hash(before(tick, true)),
      BACK_HASH: hash(before(Math.max(0, tick - 60))), LOSS_HASH: hash(before(length)),
    } })
    assert.match(stdout, /verified rematch/)
    assert.deepEqual(readFileSync(parent), Buffer.from(bytes))
    console.log("ok   Mac practice", project.title, "from input", tick)
  }
}

try {
  await check(false)
  await check(true)
} finally { tidy() }

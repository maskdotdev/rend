import { test } from "node:test"
import assert from "node:assert/strict"
import { verifyFiles } from "./verify.mjs"

test("mixed releases retry only stale files, including the homepage", async () => {
  const attempts = new Map()
  await verifyFiles(
    ["", "release.json", "game.wasm", "index.html", "play.mjs"],
    async (name) => {
      const attempt = (attempts.get(name) || 0) + 1
      attempts.set(name, attempt)
      if (name === "game.wasm" && attempt < 3) throw Error("HTTP 404")
      if (!name && attempt < 2) throw Error("old homepage")
    },
    [0, 0],
  )
  assert.deepEqual(Object.fromEntries(attempts), {
    "": 2,
    "release.json": 1,
    "game.wasm": 3,
    "index.html": 1,
    "play.mjs": 1,
  })
})

test("an unchanged mismatch still fails, with no retries for local checks", async () => {
  for (const retries of [[], [0, 0]]) {
    let attempts = 0
    await assert.rejects(
      verifyFiles(
        ["demo.wasm"],
        async () => {
          attempts++
          throw Error("wrong game")
        },
        retries,
      ),
      /demo\.wasm wrong game/,
    )
    assert.equal(attempts, retries.length + 1)
  }
})

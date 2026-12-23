import { test } from "node:test"
import assert from "node:assert/strict"
import { sharedResets } from "../examples/fractara/resets.mjs"

function setup() {
  const turns = [], calls = []
  const reset = sharedResets(async work => { turns.push(work) }, message => calls.push(message))
  const seat = key => ({ client: { key, closed: false }, world: "original" })
  return { turns, calls, reset, native: seat("native"), web: seat("web") }
}

test("one fresh turn waits for both hosts, even if the server has already prepared its reply", async () => {
  const { turns, calls, reset, native, web } = setup()
  reset(native, 2)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [])
  reset(web, 3)
  assert.equal(turns.length, 1)
  turns.shift()()
  assert.deepEqual(calls, [{
    op: "reset", world: "original", requests: [{ key: "native", serial: 2 }, { key: "web", serial: 3 }],
  }])
  native.world = "next"
  reset(native, 3)
  turns.shift()()
  assert.deepEqual(calls[1], { op: "reset", world: "next", requests: [{ key: "native", serial: 3 }] })
})

test("the latest serial wins, and closed or replaced clients do not reset the next world", () => {
  const { turns, calls, reset, native, web } = setup()
  reset(web, 4)
  reset(web, 5)
  reset(native, 6)
  native.client.closed = true
  turns.shift()()
  assert.deepEqual(calls[0].requests, [{ key: "web", serial: 5 }])
  reset(web, 6)
  web.world = "next"
  turns.shift()()
  assert.equal(calls.length, 1)
})

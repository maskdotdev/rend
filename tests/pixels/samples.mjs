// node --test tests/pixels/samples.mjs
// How ./rend check hands pictures to a browser, without one. node tests/pixels/check.mjs material uses the real Chromium.
import assert from "node:assert/strict"
import { test } from "node:test"
import { batches, pageError } from "../../tools/pixels/pictures.mjs"

// An empty list of quads in memory that the next picture overwrites, as a game's is.
const memory = new Uint32Array(48), bytes = Buffer.from(memory.buffer)
const list = tick => { memory[0] = 5; memory[1] = tick; return bytes }
const ticks = lists => lists.map(text => Buffer.from(text, "base64").readUInt32LE(4))

test("pictures arrive in order and in few trips", async () => {
  const trips = [], seen = []
  const reel = batches(async lists => { trips.push(lists.length); return Buffer.from(ticks(lists)) },
    (samples, count) => { assert.equal(samples.length, count); seen.push(...samples) }, { most: 4 })
  for (let i = 0; i < 10; i++) await reel.add(list(i))
  assert.deepEqual(await reel.finish(), { shown: 10, failure: "" })
  assert.deepEqual(trips, [4, 4, 2])
  assert.deepEqual(seen, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
})

test("long lists make a batch shorter", async () => {
  const trips = [], reel = batches(async lists => { trips.push(lists.length); return Buffer.alloc(1) }, () => {}, { room: 500 })
  for (let i = 0; i < 5; i++) await reel.add(list(i)) // 216 letters each
  await reel.finish()
  assert.deepEqual(trips, [2, 2, 1])
})

test("a browser that fails is asked no more and counts only what arrived", async () => {
  let asked = 0, got = 0
  const reel = batches(async lists => {
    if (++asked === 2) throw Error("page.evaluate: Error: The browser took the graphics card away\n    at window.sample")
    return Buffer.alloc(lists.length)
  }, (_, count) => { got += count }, { most: 2 })
  for (let i = 0; i < 9; i++) await reel.add(list(i))
  assert.deepEqual(await reel.finish(), { shown: 2, failure: "The browser took the graphics card away" })
  assert.deepEqual([asked, got], [2, 2])
})

test("a message keeps what matters", () => {
  const shader = "A shader does not compile. ERROR: line 2: 'nothing' : undeclared identifier"
  assert.equal(pageError(Error(`page.evaluate: Error: ${shader}\nmore`)), shader)
  assert.equal(pageError(Error("browserType.launch: Executable doesn't exist at /x\nbox")), "Executable doesn't exist at /x")
  const missing = "Browser evidence and WebGL capture need Playwright in .rend/qa"
  assert.equal(pageError(Error(missing)), missing)
})

test("drawing overlaps a slow pipe but writes stay ordered and finish waits for the last", async () => {
  const drawing = [], writing = [], drains = []
  const reel = batches(async lists => {
    const [tick] = ticks(lists)
    drawing.push(tick)
    return Buffer.of(tick)
  }, samples => new Promise(resolve => {
    writing.push(samples[0])
    drains.push(resolve)
  }), { most: 1 })
  await reel.add(list(1))
  const next = reel.add(list(2))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(drawing, [1, 2])
  assert.deepEqual(writing, [1])
  drains.shift()()
  await next
  assert.deepEqual(writing, [1, 2])
  let done = false
  const last = reel.finish().then(result => { done = true; return result })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(done, false)
  drains.shift()()
  assert.deepEqual(await last, { shown: 2, failure: "" })
})

test("a failed delivery cannot turn into a successful observation", async () => {
  const reel = batches(async () => Buffer.alloc(4), async () => { throw Error("pipe closed") })
  await reel.add(list(1))
  await assert.rejects(reel.finish(), /pipe closed/)
})

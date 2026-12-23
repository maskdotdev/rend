import { test } from "node:test"
import assert from "node:assert/strict"
import { delivery } from "../examples/fractara/delivery.mjs"

function setup() {
  let tail = Promise.resolve()
  const enqueue = task => (tail = tail.then(task))
  const fact = delivery(enqueue, () => false)
  const seat = (name, request) => ({ client: { name, request }, world: "first", lane: 0, receipt: 0 })
  return { enqueue, fact, seat, finish: () => tail }
}

const fresh = { tag: 1, value: 0, aux: 0 }
const life = { tag: 3, value: 90, aux: 100 }

test("the new world begins on the first receipt, independently for each player", async () => {
  const { fact, seat, finish } = setup()
  const ack = Promise.withResolvers()
  const drawn = []
  const native = seat("native", async (_, { x }) => {
    drawn.push(["native", x])
    if (x === 257) await ack.promise
  })
  const web = seat("web", async (_, { x }) => { drawn.push(["web", x]) })
  for (const s of [native, web]) {
    fact(s, fresh, "next")
    fact(s, life, "next")
  }
  assert.equal(native.receipt, 2)
  assert.equal(native.world, "first")
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(native.world, "first")
  assert.equal(web.world, "next")
  assert.deepEqual(drawn, [["native", 257], ["web", 257], ["web", 515]])
  ack.resolve()
  await finish()
  assert.equal(native.world, "next")
  assert.deepEqual(drawn.at(-1), ["native", 515])
})

test("a later burst cannot overtake a queued command or leak into a restored frame", async () => {
  const { fact, seat, enqueue, finish } = setup()
  const drawn = []
  const s = seat("web", async (_, call) => { drawn.push(call.y) })
  fact(s, life)
  await Promise.resolve()
  enqueue(() => { drawn.push("input") })
  fact(s, { ...life, value: 76 })
  await Promise.resolve()
  enqueue(() => { s.lane++ })
  fact(s, fresh, "old")
  fact(s, { tag: 10, value: 29, aux: 0 })
  await finish()
  assert.deepEqual(drawn, [90, "input", 76])
  assert.equal(s.world, "first")
  assert.equal(s.pickup, undefined)
})

test("a fresh snapshot repairs a missed update and clears the previous pickup", async t => {
  const { fact, seat, finish } = setup()
  const log = t.mock.method(console, "error", () => {})
  const drawn = []
  const s = seat("web", async (_, call) => {
    if (call.y === 90) throw Error("lost receipt")
    drawn.push(call.y)
  })
  fact(s, { tag: 10, value: 24, aux: 0 })
  fact(s, life)
  fact(s, { ...life, value: 80 })
  await finish()
  assert.equal(s.stalled, true)
  assert.equal(s.pickup.y, 24)
  assert.equal(log.mock.calls.length, 1)
  fact(s, fresh, "next")
  fact(s, { ...life, value: 100 }, "next")
  await finish()
  assert.deepEqual(drawn, [24, 0, 100])
  assert.deepEqual([s.world, s.stalled, s.error, s.pickup], ["next", false, null, null])
})

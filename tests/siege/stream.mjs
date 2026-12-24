// Test the HTTP decoder independently of a browser's choice of chunk sizes.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { loadLegions } from "../../platform/web/legions-stream.mjs"

const code = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)
const art = Uint8Array.of(41, 42, 43, 44, 45, 46, 47, 48)
const packet = new Uint8Array([...code, ...art])
const sha = bytes => createHash("sha256").update(bytes).digest("hex")
const load = (size = code.length, words = art.length / 4) => loadLegions("field.bin", size, words, sha(code), sha(art))

function serve(...chunks) {
  const response = { calls: 0, cancelled: false }
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "field.bin")
    assert.equal(options.mode, "same-origin")
    assert.equal(options.cache, "force-cache")
    response.calls++
    return new Response(new ReadableStream({
      start(c) {
        for (const chunk of chunks) c.enqueue(chunk)
        c.close()
      },
      cancel() { response.cancelled = true },
    }))
  }
  return response
}

test("all packet splits, including a split inside the last program word, deliver the same field", async () => {
  const singleBytes = Array.from(packet, b => Uint8Array.of(b))
  for (let i = -1; i <= packet.length; i++) {
    const res = i < 0 ? serve(...singleBytes) : serve(packet.slice(0, i), new Uint8Array(), packet.slice(i))
    const { program, field, cancel } = await load()
    assert.deepEqual(program, code)
    assert.equal(field.words, 2)
    const dest = new Uint8Array(art.length + 2).fill(187)
    await field.readInto(dest.subarray(1, -1))
    assert.deepEqual(dest, Uint8Array.of(187, ...art, 187))
    assert.equal(res.calls, 1)
    await assert.rejects(field.readInto(dest), /already used/)
    cancel()
  }
})

test("rejects invalid lengths before fetching and refuses damaged or incomplete bytes", async () => {
  const res = serve(packet)
  for (const n of [0, -1, 1.5, 524289]) {
    await assert.rejects(load(n), /game size/)
    await assert.rejects(load(8, n), /field size/)
  }
  assert.equal(res.calls, 0)
  serve(code.slice(1))
  await assert.rejects(load(), /Truncated/)
  const bad = serve(code.slice().reverse(), art)
  await assert.rejects(load(), /Damaged game/)
  assert.equal(bad.calls, 1)
  const cases = [
    [[code, art.slice(1)], /Truncated/],
    [[code, Uint8Array.from([...art, 0])], /Trailing/],
    [[packet, Uint8Array.of(0)], /Trailing/],
    [[code, art.slice().reverse()], /Damaged field/],
  ]
  for (const [chunks, expected] of cases) {
    serve(...chunks)
    const { field } = await load()
    await assert.rejects(field.readInto(new Uint8Array(art.length)), expected)
  }
  globalThis.fetch = async () => new Response("missing", { status: 404 })
  await assert.rejects(load(), /HTTP 404/)
})

test("a failed or cancelled startup releases the remaining response", async () => {
  const res = serve(code, art, art)
  const stopped = await load()
  stopped.cancel()
  stopped.cancel()
  assert.ok(res.cancelled)
  await assert.rejects(stopped.field.readInto(new Uint8Array(8)), /already used/)
  const active = serve(code, art, art)
  const { field } = await load()
  await assert.rejects(field.readInto(new Uint8Array(7)), /Bad field buffer/)
  assert.ok(active.cancelled)
})

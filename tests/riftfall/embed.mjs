// Cover every tag and ragged end in both alphabets. Unlike a browser's
// inline script loader, the writer must never be able to emit markup.
import assert from "node:assert/strict"
import { embed } from "../../tools/lib/embed.mjs"
import { unpack } from "../../platform/web/unpack.mjs"

export function checkEmbedding() {
  const data = Buffer.alloc(8192)
  let x = 0x5f56799
  for (let i = 0; i < data.length; i++) {
    x = (Math.imul(1664525, x) + 1013904223) >>> 0
    data[i] = x >>> 24
  }
  for (const n of [...Array(257).keys(), 4095, 4096, 8191, 8192]) {
    const block = data.subarray(0, n)
    const text = embed(block)
    assert.doesNotMatch(text, /[\x00-\x08\x0b-\x1f<\x7f-\x9f\u061c]/)
    assert.ok(block.equals(unpack(Buffer.from(text).toString(), n)))
    if (!n) continue
    assert.throws(() => unpack(text.slice(0, -1), n))
    assert.throws(() => unpack(text + " ", n))
  }
  for (const c of ["\r", "<", "\0", "\u061c", "⭐"]) assert.throws(() => unpack(c, 1))
}

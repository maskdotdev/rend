// The writer must never emit markup, bidi controls or a partial UTF-8 character.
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
    assert.doesNotMatch(text, /[\x00-\x08\x0b-\x1f<\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ud800-\udfff\ufeff]/)
    assert.ok(Buffer.byteLength(text) <= Math.ceil(n / 6) * 7 + 2)
    assert.ok(block.equals(unpack(Buffer.from(text).toString(), n)))
    if (!n) continue
    assert.throws(() => unpack(text.slice(0, -1), n))
    assert.throws(() => unpack(text + " ", n))
  }
  for (const c of ["\r", "<", "\0", "\u061c", "\u200e", "\u2028", "\u2066", "\ud800", "\ufeff", "🌤"]) {
    assert.throws(() => unpack(c + "\t".repeat(6), 6))
  }
  // A full high block near 2^48 and both forms of non-canonical padding.
  const ones = Buffer.alloc(6, 255)
  assert.ok(ones.equals(unpack(embed(ones), 6)))
  assert.throws(() => unpack("\ufaaf".repeat(2) + "\u206f", 6))
  assert.throws(() => unpack("\ufaaf".repeat(2) + "~", 6))
  assert.throws(() => unpack("\t".repeat(6) + "\u00a1", 6))
  assert.throws(() => unpack(embed(Buffer.from([0, 1])), 1))
}

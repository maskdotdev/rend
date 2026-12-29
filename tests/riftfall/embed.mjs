// The writer must never emit markup, bidi controls or a partial UTF-8 character.
import assert from "node:assert/strict"
import { deflateSync } from "node:zlib"
import { embedded, pageHost } from "../../tools/lib/embed.mjs"
import { open } from "../../platform/web/open.mjs"
import { inflate, unpack } from "../../platform/web/unpack.mjs"

// Pack arbitrary bytes as UTF-8 text in a non-executable HTML script element.
// Six bytes become seven base-116 digits (116^7 is just above 2^48), and a character
// taking N UTF-8 bytes carries exactly N digits, chosen by its first digit:
//   0..95     1 byte:  tab, LF and printable ASCII except '<'
//   96..111   2 bytes: 16 * 116 values, U+00A0..U+05FF and U+0620..U+07FF
//   112..115  3 bytes: 4 * 116^2 values, U+2070..U+D7FF and U+E000..U+FAAF
// This leaves out NUL, CR, C1, tag openers, bidi controls, U+2028/2029, surrogates,
// the BOM and noncharacters. Any input needs 7/6 (1.1667) bytes per byte, plus at
// most 8 bytes of zero padding at the end. See platform/web/unpack.mjs.
function embed(bytes) {
  const total = Math.ceil(bytes.length / 6) * 7
  const digits = new Uint8Array(total + 2) // The last character may need two more.
  for (let i = 0, at = 0; i < bytes.length; i += 6, at += 7) {
    // Reads past the end are undefined, which the bitwise operators turn into zero.
    const top = bytes[i] << 16 | bytes[i + 1] << 8 | bytes[i + 2]
    const rest = bytes[i + 3] << 16 | bytes[i + 4] << 8 | bytes[i + 5]
    const value = top * 16777216 + rest // Below 2^48, so exact in a double.
    let high = Math.floor(value / 1560896) // 116^3
    let low = value - high * 1560896
    for (let j = 6; j > 3; j--) {
      digits[at + j] = low % 116
      low = low / 116 | 0
    }
    for (let j = 3; j >= 0; j--) {
      digits[at + j] = high % 116
      high = high / 116 | 0
    }
  }
  const codes = new Uint16Array(total)
  let used = 0
  for (let at = 0; at < total;) {
    const digit = digits[at++]
    if (digit < 96) {
      codes[used++] = digit + (digit < 2 ? 9 : digit < 30 ? 30 : 31)
    } else if (digit < 112) {
      const value = (digit - 96) * 116 + digits[at++]
      codes[used++] = value + (value < 1376 ? 160 : 192)
    } else {
      const value = ((digit - 112) * 116 + digits[at++]) * 116 + digits[at++]
      codes[used++] = value + (value < 46992 ? 8304 : 10352)
    }
  }
  return Buffer.from(codes.buffer, 0, used * 2).toString("utf16le")
}

export async function checkEmbedding() {
  const data = Buffer.alloc(65539)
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
    assert.ok(block.equals(open(text).slice(0, n)), "the short reader in a page must agree")
    assert.ok(block.equals(embedded(text).subarray(0, n)))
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

  assert.ok(ones.equals(open(embed(ones)).slice(0, 6)))
  // A current page and the two earlier forms of the base64 bootstrap.
  const program = 'const note = "é <"', stream = deflateSync(program)
  assert.equal(pageHost(`<script id="host">${embed(stream)}</script>`), program)
  assert.equal(pageHost(`<script type="module">try{atob("${stream.toString("base64")}")}`), program)
  assert.equal(pageHost(`<script type="module">const encodedHost="${stream.toString("base64")}"</script>`), program)
  assert.throws(() => pageHost("<main></main>"), /no Rend web player/)

  // Cross two input chunks and exercise both the code and direct-to-Wasm paths.
  const packed = deflateSync(data)
  assert.ok(packed.length > 65536)
  assert.ok(data.equals(await inflate(packed)))
  const guarded = Buffer.alloc(data.length + 2, 0x55)
  const target = guarded.subarray(1, -1)
  assert.equal(await inflate(packed, target), target)
  assert.ok(data.equals(target))
  assert.equal(guarded[0], 0x55)
  assert.equal(guarded.at(-1), 0x55)
  await assert.rejects(inflate(packed, Buffer.alloc(data.length - 1)), /exceeds/)
  await assert.rejects(inflate(packed, Buffer.alloc(data.length + 1)), /expected/)
  await assert.rejects(inflate(packed.subarray(0, -1), target))
}

// Inverse of html_embed in tools/export/projects/src/html_text.blood. Each character holds as many base-116 digits as it
// has UTF-8 bytes, and seven digits hold six bytes. All padding must be zero.
// Both deflate streams carry checksums.
export function unpack(text, length) {
  const fail = () => { throw new Error("Invalid embedded data") }
  if (!Number.isInteger(length) || length < 0 || length > text.length * 3) fail()
  const blocks = Math.ceil(length / 6), total = blocks * 7
  const digits = new Uint8Array(total + 2)
  let at = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (at >= total) fail()
    if (c < 128) {
      if (c !== 9 && c !== 10 && (c < 32 || c === 60 || c > 126)) fail()
      digits[at++] = c - (c < 11 ? 9 : c < 60 ? 30 : 31)
    } else if (c < 2048) {
      if (c < 160 || (c >= 1536 && c < 1568)) fail()
      const value = c - (c < 1536 ? 160 : 192)
      digits[at++] = 96 + (value / 116 | 0)
      digits[at++] = value % 116
    } else {
      if (c < 8304 || (c >= 55296 && c < 57344) || c >= 64176) fail()
      const value = c - (c < 55296 ? 8304 : 10352)
      const upper = value / 116 | 0
      digits[at++] = 112 + (upper / 116 | 0)
      digits[at++] = upper % 116
      digits[at++] = value % 116
    }
  }
  if (at < total || digits[total] !== 0 || digits[total + 1] !== 0) fail()
  // Reading seven digits frees space for the six output bytes. Reuse that scratch.
  const bytes = digits.subarray(0, blocks * 6)
  for (let i = 0, j = 0; i < total; i += 7, j += 6) {
    const high = ((digits[i] * 116 + digits[i + 1]) * 116 + digits[i + 2]) * 116 + digits[i + 3]
    const low = (digits[i + 4] * 116 + digits[i + 5]) * 116 + digits[i + 6]
    const value = high * 1560896 + low // At most 116^7 - 1, so exact in a double.
    const top = value / 16777216 | 0
    const rest = value - top * 16777216 | 0
    if (top > 16777215) fail()
    bytes[j] = top >> 16
    bytes[j + 1] = top >> 8
    bytes[j + 2] = top
    bytes[j + 3] = rest >> 16
    bytes[j + 4] = rest >> 8
    bytes[j + 5] = rest
  }
  for (let i = length; i < bytes.length; i++) if (bytes[i] !== 0) fail()
  return bytes.subarray(0, length)
}

export async function inflate(packed, target) {
  let at = 0, length = 0
  // Small slices keep the decompressor from queueing the whole output at once.
  const source = new ReadableStream({
    pull(controller) {
      if (at === packed.length) return controller.close()
      const chunk = packed.subarray(at, at + 32768)
      at += chunk.length
      controller.enqueue(chunk)
    },
  }, { highWaterMark: 0 })
  const stream = source.pipeThrough(new DecompressionStream("deflate"))
  if (!target) return new Uint8Array(await new Response(stream).arrayBuffer())
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value.length > target.length - length) {
      reader.cancel().catch(() => {})
      throw new Error(`data exceeds the expected ${target.length} bytes`)
    }
    target.set(value, length)
    length += value.length
  }
  if (length !== target.length) throw new Error(`data has ${length} bytes, expected ${target.length}`)
  return target
}

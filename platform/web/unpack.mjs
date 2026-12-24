// Inverse of tools/lib/embed.mjs. A single leading tag represents 7, 12 or 13 bits.
// The final character may contain zero padding. Both deflate streams carry checksums.
export function unpack(text, length) {
  const fail = () => { throw new Error("Invalid embedded data") }
  if (!Number.isInteger(length) || length < 0 || length > text.length * 2) fail()
  const bytes = new Uint8Array(length)
  let bits = 0, count = 0, at = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (at === length) fail()
    if (c < 128) {
      if (c !== 9 && c !== 10 && (c < 32 || c === 60 || c > 126)) fail()
      bits |= (c - (c < 11 ? 9 : c < 60 ? 30 : 31)) << count
      count += 7
    } else {
      if (c < 160 || (c >= 1536 && c < 1568) || c >= 1984) fail()
      const value = c - (c < 1536 ? 160 : 192)
      const long = value < 1536
      const tag = long ? (value >> 6) + 96 : ((value - 1536) >> 5) + 120
      bits |= (tag | ((value & (long ? 63 : 31)) << 7)) << count
      count += long ? 13 : 12
    }
    while (count >= 8 && at < length) {
      bytes[at++] = bits & 255
      bits >>>= 8
      count -= 8
    }
  }
  if (at !== length || bits !== 0) fail()
  return bytes
}

// Pack arbitrary bytes as UTF-8 text in a non-executable HTML script element.
// The first 96 seven-bit values fit in one byte (tab, LF and printable ASCII except
// '<'). The other 32 consume another six or five bits, yielding a two-byte character.
// This leaves out NUL, CR, tag openers, and the Arabic letter mark at U+061C.
// A random input needs about 1.185 bytes per byte. See platform/web/unpack.mjs.
export function embed(bytes) {
  const codes = new Uint16Array(Math.ceil(bytes.length * 8 / 7))
  let at = 0, used = 0, bits = 0, count = 0
  while (at < bytes.length || count > 0) {
    while (count < 13 && at < bytes.length) {
      bits |= bytes[at++] << count
      count += 8
    }
    const tag = bits & 127
    count -= 7
    bits >>>= 7
    if (tag < 96) {
      codes[used++] = tag + (tag < 2 ? 9 : tag < 30 ? 30 : 31)
    } else {
      const long = tag < 120
      const start = long ? (tag - 96) * 64 : 1536 + (tag - 120) * 32
      const value = start + (bits & (long ? 63 : 31))
      codes[used++] = value + (value < 1376 ? 160 : 192)
      count -= long ? 6 : 5
      bits >>>= long ? 6 : 5
    }
  }
  return Buffer.from(codes.buffer, 0, used * 2).toString("utf16le")
}

// Pack arbitrary bytes as UTF-8 text in a non-executable HTML script element.
// Six bytes become seven base-116 digits (116^7 is just above 2^48), and a character
// taking N UTF-8 bytes carries exactly N digits, chosen by its first digit:
//   0..95     1 byte:  tab, LF and printable ASCII except '<'
//   96..111   2 bytes: 16 * 116 values, U+00A0..U+05FF and U+0620..U+07FF
//   112..115  3 bytes: 4 * 116^2 values, U+2070..U+D7FF and U+E000..U+FAAF
// This leaves out NUL, CR, C1, tag openers, bidi controls, U+2028/2029, surrogates,
// the BOM and noncharacters. Any input needs 7/6 (1.1667) bytes per byte, plus at
// most 8 bytes of zero padding at the end. See platform/web/unpack.mjs.
export function embed(bytes) {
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

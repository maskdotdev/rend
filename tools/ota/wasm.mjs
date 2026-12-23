// Removes debug names from a WebAssembly module. The linker puts its temporary file name
// there, so two builds of the same sources would otherwise differ.
const HEADER = Buffer.from('0061736d01000000', 'hex')
const NAME = Buffer.from('name')

/** Returns a copy without custom "name" sections. Every other byte is kept in order. */
export function withoutNames(bytes) {
  if (Buffer.compare(bytes.subarray(0, HEADER.length), HEADER)) throw new Error('The game is not a WebAssembly 1 module')
  const kept = [HEADER]
  for (let start = HEADER.length, end; start < bytes.length; start = end) {
    const body = readSize(bytes, start + 1, bytes.length)
    end = body.end
    if (bytes[start] === 0) {
      const name = readSize(bytes, body.start, end)
      if (!Buffer.compare(bytes.subarray(name.start, name.end), NAME)) continue
    }
    kept.push(bytes.subarray(start, end))
  }
  const module = new Uint8Array(Buffer.concat(kept))
  if (!WebAssembly.validate(module)) throw new Error('The game is not a valid WebAssembly module')
  return module
}

// Reads an unsigned 32-bit LEB128 size and returns the range it covers.
function readSize(bytes, at, limit) {
  let size = 0, start = at, byte
  do {
    if (start === limit) throw new Error(`The WebAssembly size at byte ${at} is cut off`)
    byte = bytes[start]
    size += (byte & 127) * 2 ** (7 * (start++ - at))
    if (size > 0xffffffff || (start - at === 5 && byte > 127)) {
      throw new Error(`The WebAssembly size at byte ${at} does not fit in 32 bits`)
    }
  } while (byte > 127)
  if (size > limit - start) {
    throw new Error(`The WebAssembly size at byte ${at} is ${size}, but only ${limit - start} bytes remain`)
  }
  return { start, end: start + size }
}

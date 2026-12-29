// Writes WebAssembly modules byte by byte, knows every instruction that Rend's own machine plays and invents programs
// with them. Only the standard was read for this, not the machine.

export const I = 0x7f, L = 0x7e, F = 0x7d, D = 0x7c, V = 0x7b, NONE = 0x40
export const u = n => { const out = []; do { out.push(n % 128 + (n > 127 ? 128 : 0)); n = Math.floor(n / 128) } while (n); return out }
export const s = value => {
  const out = []
  for (let n = BigInt(value); ;) {
    const low = Number(n & 127n)
    n >>= 7n
    if (n === 0n && low < 64 || n === -1n && low > 63) return [...out, low]
    out.push(low + 128)
  }
}
export const fixed = (value, size) => { const out = []; for (let n = BigInt.asUintN(64, BigInt(value)), i = 0; i < size; i++, n >>= 8n) out.push(Number(n & 255n)); return out }
/** A constant from its bits. */
export const constant = (type, bits, high = 0n) => type === I ? [0x41, ...s(BigInt.asIntN(32, BigInt(bits)))] : type === L ? [0x42, ...s(BigInt.asIntN(64, BigInt(bits)))]
  : type === F ? [0x43, ...fixed(bits, 4)] : type === D ? [0x44, ...fixed(bits, 8)] : [0xfd, 12, ...fixed(bits, 8), ...fixed(high, 8)]

const vector = list => [...u(list.length), ...list.flat()], section = (id, bytes) => [id, ...u(bytes.length), ...bytes]
/** Functions are `{ takes, gives, locals, code, name }`. Code comes without its last end. */
export function assemble({ functions, table = [], memory, globals = [], data = [] }) {
  const types = [], kinds = functions.map(({ takes, gives }) => {
    const text = JSON.stringify([takes, gives ?? 0]), at = types.indexOf(text)
    return at < 0 ? types.push(text) - 1 : at
  })
  const out = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]
  const add = (id, list) => { if (list.length) out.push(...section(id, vector(list))) }
  add(1, types.map(text => { const [takes, gives] = JSON.parse(text); return [0x60, ...vector(takes.map(one => [one])), ...gives ? [1, gives] : [0]] }))
  add(3, kinds.map(u))
  add(4, table.length ? [[0x70, 0, ...u(table.length + 1)]] : [])
  add(5, memory ? [memory.length > 1 ? [1, ...u(memory[0]), ...u(memory[1])] : [0, ...u(memory[0])]] : [])
  add(6, globals.map(({ type, bits }) => [type, 1, ...constant(type, bits), 0x0b]))
  const names = functions.flatMap((one, i) => one.name ? [[one.name, 0, i]] : [])
  if (memory) names.push(["memory", 2, 0])
  globals.forEach((_, i) => names.push([`g${i}`, 3, i]))
  add(7, names.map(([name, kind, index]) => [...u(name.length), ...Buffer.from(name), kind, ...u(index)]))
  add(9, table.length ? [[0, 0x41, 0, 0x0b, ...vector(table.map(u))]] : [])
  add(10, functions.map(({ locals = [], code }) => { const body = [...vector(locals.map(type => [1, type])), ...code, 0x0b]; return [...u(body.length), ...body] }))
  add(11, data.map(({ at, bytes }) => [0, 0x41, ...s(at), 0x0b, ...u(bytes.length), ...bytes]))
  return Uint8Array.from(out)
}
export const kindOf = (functions, index) => [...new Set(functions.map(({ takes, gives }) => JSON.stringify([takes, gives ?? 0])))].indexOf(JSON.stringify([functions[index].takes, functions[index].gives ?? 0]))

/** Every instruction that calculates: its bytes, what it takes and gives, and whether what is not a number may come out in any form. */
export const instructions = []
const many = (from, to, takes, gives, loose = () => false) => { for (let n = from; n <= to; n++) instructions.push({ name: n.toString(16), code: [n], takes, gives, loose: loose(n) }) }
many(0x45, 0x45, [I], I); many(0x46, 0x4f, [I, I], I); many(0x50, 0x50, [L], I); many(0x51, 0x5a, [L, L], I)
many(0x5b, 0x60, [F, F], I); many(0x61, 0x66, [D, D], I)
many(0x67, 0x69, [I], I); many(0x6a, 0x78, [I, I], I); many(0x79, 0x7b, [L], L); many(0x7c, 0x8a, [L, L], L)
many(0x8b, 0x91, [F], F, n => n > 0x8c); many(0x92, 0x98, [F, F], F, n => n < 0x98)
many(0x99, 0x9f, [D], D, n => n > 0x9a); many(0xa0, 0xa6, [D, D], D, n => n < 0xa6)
for (const [n, from, to] of [[0xa7, L, I], [0xa8, F, I], [0xa9, F, I], [0xaa, D, I], [0xab, D, I], [0xac, I, L], [0xad, I, L], [0xae, F, L], [0xaf, F, L],
  [0xb0, D, L], [0xb1, D, L], [0xb2, I, F], [0xb3, I, F], [0xb4, L, F], [0xb5, L, F], [0xb6, D, F], [0xb7, I, D], [0xb8, I, D], [0xb9, L, D],
  [0xba, L, D], [0xbb, F, D], [0xbc, F, I], [0xbd, D, L], [0xbe, I, F], [0xbf, L, D], [0xc0, I, I], [0xc1, I, I], [0xc2, L, L], [0xc3, L, L], [0xc4, L, L]]) {
  many(n, n, [from], to, () => n === 0xb6 || n === 0xbb)
}
for (let n = 0; n < 8; n++) instructions.push({ name: `fc ${n}`, code: [0xfc, n], takes: [n % 4 < 2 ? F : D], gives: n < 4 ? I : L })
const wide = (list, takes, gives, loose, more = []) => { for (const n of list) instructions.push({ name: `fd ${n}`, code: [0xfd, ...u(n)], takes, gives, loose, more }) }
const span = (from, to, ...without) => Array.from({ length: to - from + 1 }, (_, i) => from + i).filter(n => !without.includes(n))
wide([14], [V, V], V)
wide([15, 16, 17], [I], V); wide([18], [L], V); wide([19], [F], V); wide([20], [D], V)
for (const [n, type, lanes, puts] of [[21, I, 16], [22, I, 16], [23, I, 16, 1], [24, I, 8], [25, I, 8], [26, I, 8, 1], [27, I, 4], [28, I, 4, 1],
  [29, L, 2], [30, L, 2, 1], [31, F, 4], [32, F, 4, 1], [33, D, 2], [34, D, 2, 1]]) {
  for (const lane of new Set([0, 1, lanes / 2, lanes - 1])) wide([n], puts ? [V, type] : [V], puts ? V : type, undefined, [lane])
}
for (const picks of [span(0, 15), span(16, 31), [31, 0, 30, 1, 29, 2, 28, 3, 27, 4, 26, 5, 25, 6, 24, 7]]) wide([13], [V, V], V, undefined, picks)
wide(span(35, 76), [V, V], V); wide([77], [V], V); wide(span(78, 81), [V, V], V); wide([82], [V, V, V], V); wide([83], [V], I)
wide([94], [V], V, 32); wide([95], [V], V, 64)
wide([96, 97, 98, 124, 125, 126, 127], [V], V); wide([99, 100], [V], I); wide([101, 102, ...span(110, 115), ...span(118, 121), 123], [V, V], V)
wide(span(103, 106), [V], V, 32); wide([116, 117, 122, 148], [V], V, 64); wide([107, 108, 109, 139, 140, 141, 171, 172, 173, 203, 204, 205], [V, I], V)
wide([128, 129, ...span(135, 138), 160, 161, ...span(167, 170), 192, 193, ...span(199, 202)], [V], V); wide([131, 132, 163, 164, 195, 196], [V], I)
wide([130, 133, 134, ...span(142, 159, 148, 154), 174, 177, ...span(181, 191, 187), 206, 209, ...span(213, 223)], [V, V], V)
wide([224, 225], [V], V); wide([227], [V], V, 32); wide(span(228, 233), [V, V], V, 32); wide([234, 235], [V, V], V)
wide([236, 237], [V], V); wide([239], [V], V, 64); wide(span(240, 245), [V, V], V, 64); wide([246, 247], [V, V], V); wide(span(248, 255), [V], V)
for (const one of instructions) { one.code.push(...one.more ?? []); if (one.loose === true) one.loose = one.gives === F ? 32 : 64 }

/** Loads and stores: the number, the type, how many bytes and whether it has a lane. */
export const loads = [[0x28, I, 4], [0x29, L, 8], [0x2a, F, 4], [0x2b, D, 8], [0x2c, I, 1], [0x2d, I, 1], [0x2e, I, 2], [0x2f, I, 2], [0x30, L, 1], [0x31, L, 1],
  [0x32, L, 2], [0x33, L, 2], [0x34, L, 4], [0x35, L, 4], ...[16, 8, 8, 8, 8, 8, 8, 1, 2, 4, 8].map((size, n) => [n, V, size]), [92, V, 4], [93, V, 8]]
export const stores = [[0x36, I, 4], [0x37, L, 8], [0x38, F, 4], [0x39, D, 8], [0x3a, I, 1], [0x3b, I, 2], [0x3c, L, 1], [0x3d, L, 2], [0x3e, L, 4], [11, V, 16]]
export const laneLoads = [84, 85, 86, 87].map((n, i) => [n, 1 << i]), laneStores = [88, 89, 90, 91].map((n, i) => [n, 1 << i])
export const reach = (n, type, size, offset, hint = size) => [...type === V ? [0xfd, ...u(n)] : [n], Math.log2(hint), ...u(offset)]

const NAN = { [F]: 0x7fc00000n, [D]: 0x7ff8000000000000n }
/** Gives what is not a number in `local` one form, because machines may choose any. It ends with the value on the stack. */
export const settle = (type, local) => type === V ? [] : [0x20, ...u(local), ...constant(type, NAN[type]), 0x20, ...u(local), 0x20, ...u(local), type === F ? 0x5b : 0x61, 0x1b]
export const settleWide = (bits, local) => [0x20, ...u(local), ...bits === 32 ? constant(V, 0x7fc000007fc00000n, 0x7fc000007fc00000n) : constant(V, NAN[D], NAN[D]),
  0x20, ...u(local), 0x20, ...u(local), 0xfd, bits === 32 ? 65 : 71, 0xfd, 82]

export function chance(seed) {
  let state = Math.imul(seed, 2654435761) >>> 0
  const next = () => { state = Math.imul(state ^ state >>> 15, 2246822519) + 0x9e3779b9 >>> 0; const x = Math.imul(state ^ state >>> 13, 3266489917); return (x ^ x >>> 16) >>> 0 }
  return { next, below: n => next() % n, one: list => list[next() % list.length], odds: n => next() % n === 0 }
}
export const numbers = {
  [I]: [0n, 1n, 2n, 3n, 7n, 31n, 32n, 33n, 127n, 128n, 255n, 256n, 32767n, 32768n, 65535n, 65536n, 0x7ffffffen, 0x7fffffffn, 0x80000000n, 0x80000001n, 0xfffffffen, 0xffffffffn, 0x12345678n, 0xdeadbeefn],
  [L]: [0n, 1n, 2n, 5n, 63n, 64n, 65n, 255n, 0x7fffffffn, 0x80000000n, 0xffffffffn, 0x100000000n, 0x7fffffffffffffffn, 0x8000000000000000n, 0x8000000000000001n, 0xffffffffffffffffn, 0xfffffffffffffffen, 0x0123456789abcdefn,
    0xffffffff80000000n, 0x8080808080808080n, 0x7fff80007fff8000n, 0x00ff00ff00ff00ffn],
  [F]: [0, -0, 1, -1, 0.5, -0.5, 1.5, 2.5, -2.5, 3.7, -0.9, 1e-45, 1.1754943508222875e-38, 3.4028234663852886e38, -3.4028234663852886e38, Infinity, -Infinity, NaN, 2147483520, 2147483648, -2147483648, -2147483904,
    4294967040, 4294967296, 9223371487098961920, 9223372036854775808, -9223372036854775808, 18446742974197923840, 18446744073709551616, 16777216, 16777217, 8388607.5].map(x => BigInt(new Uint32Array(new Float32Array([x]).buffer)[0])),
  [D]: [0, -0, 1, -1, 0.5, -0.5, 1.5, 2.5, -2.5, 3.7, -0.9, 5e-324, 2.2250738585072014e-308, 1.7976931348623157e308, Infinity, -Infinity, NaN, 2147483647, 2147483647.5, 2147483648, -2147483648, -2147483648.5, -2147483649,
    4294967295, 4294967295.5, 4294967296, 9223372036854774784, 9223372036854775808, -9223372036854775808, -9223372036854777856, 18446744073709549568, 18446744073709551616, 9007199254740993, 3.4028235677973366e38, 1e-46]
    .map(x => new BigUint64Array(new Float64Array([x]).buffer)[0]),
}
numbers[F].push(0xffc00001n, 0x7f800001n); numbers[D].push(0xfff8000000000001n, 0x7ff0000000000001n)

const byGift = new Map()
for (const one of instructions) byGift.set(one.gives, [...byGift.get(one.gives) ?? [], one])
const TYPES = [I, I, I, L, L, F, D, V]

/** An invented module. Its functions call each other, jump, repeat and stop with errors, but always come to an end. */
export function invent(seed) {
  const { below, one, odds, next } = chance(seed)
  const globals = [{ type: I, bits: 0n }, { type: I, bits: 7n }, { type: L, bits: numbers[L][below(20)] }, { type: F, bits: numbers[F][below(8)] }, { type: D, bits: numbers[D][below(8)] }]
  const functions = Array.from({ length: 2 + below(4) }, () => ({ takes: Array.from({ length: below(4) }, () => one(TYPES)), gives: odds(4) ? undefined : one(TYPES) }))
  const table = Array.from({ length: 1 + below(4) }, () => below(functions.length))
  const value = type => type === V ? constant(V, one(numbers[L]), one(numbers[L])) : constant(type, odds(4) ? BigInt.asUintN(type === I || type === F ? 32 : 64, BigInt(next()) * 4294967291n) : one(numbers[type]))
  functions.forEach((f, number) => {
    const free = Array.from({ length: 2 + below(5) }, () => one(TYPES)), first = f.takes.length
    // The last three only give what is not a number one form.
    const locals = [...free, F, D, V], types = [...f.takes, ...free], scratch = { [F]: first + free.length, [D]: first + free.length + 1, [V]: first + free.length + 2 }
    let room = 20 + below(120)
    const blocks = [{ gives: f.gives }]
    const seen = type => type === F || type === D ? [0x21, ...u(scratch[type]), ...settle(type, scratch[type])] : []
    const having = type => types.flatMap((is, i) => is === type ? [i] : [])
    // Everything that repeats or calls uses up a little, and at zero the module gives up.
    const spend = () => [0x23, 0, 0x45, 0x04, NONE, 0x00, 0x0b, 0x23, 0, 0x41, 1, 0x6b, 0x24, 0]
    const inside = (gives, loops, make) => { blocks.push({ gives, loops }); const code = make(); blocks.pop(); return code }
    const between = () => odds(8) ? act() : []
    const place = size => odds(60) ? make(I) : [...make(I), ...constant(I, 65536 - 256 - size), 0x71]
    const offset = () => odds(200) ? 70000 : below(200)
    const call = target => {
      const code = functions[target].takes.flatMap(type => [...make(type), ...between()])
      if (table.includes(target) && odds(2)) return [...code, ...constant(I, odds(40) ? table.length : table.indexOf(target)), 0x11, ...u(kindOf(functions, target)), 0]
      return [...code, 0x10, ...u(target)]
    }
    /** Code that makes a value. */
    function make(type) {
      if (--room < 0) { const known = having(type); return known.length && odds(2) ? [0x20, ...u(one(known))] : value(type) }
      const known = having(type)
      switch (below(16)) {
        case 0: return value(type)
        case 1: case 2: if (known.length) return [0x20, ...u(one(known))]; break
        case 3: if (known.length) return [...make(type), 0x22, ...u(one(known))]; break
        case 4: { const i = globals.findIndex((g, at) => at && g.type === type); if (i > 0) return [0x23, i]; break }
        case 5: {
          const [n, , size] = one(loads.filter(([, is]) => is === type))
          if (type === V && odds(4)) { const [lane, wide] = one(laneLoads); return [...place(wide), ...make(V), ...reach(lane, V, wide, offset()), below(16 / wide)] }
          return [...place(size), ...reach(n, type, size, offset(), 1 << below(Math.log2(size) + 1))]
        }
        case 6: return [...make(type), ...between(), ...make(type), ...make(I), ...odds(3) ? [0x1c, 1, type] : [0x1b]]
        case 7: return [0x02, type, ...inside(type, false, () => [...acts(), ...make(type)]), 0x0b]
        case 8: return [...make(I), 0x04, type, ...inside(type, false, () => [...acts(), ...make(type), 0x05, ...acts(), ...make(type)]), 0x0b]
        case 9: return [0x03, type, ...inside(type, true, () => [...spend(), ...acts(), ...make(type)]), 0x0b]
        case 10: { const fits = functions.flatMap((g, i) => g.gives === type ? [i] : []); if (fits.length) return call(one(fits)); break }
        case 11: if (type === I) return odds(3) ? [...constant(I, odds(6) ? 1 : 0), 0x40, 0] : [0x3f, 0]; break
        case 12: {
          const targets = blocks.flatMap((b, i) => !b.loops && b.gives === type ? [blocks.length - 1 - i] : [])
          if (targets.length) return [...make(type), ...make(I), 0x0d, ...u(one(targets))]
        }
      }
      const how = one(byGift.get(type)), code = how.takes.flatMap((from, i) => {
        // The sign of what is not a number is as free as the rest of it.
        const settled = (how.code[0] === 0x98 || how.code[0] === 0xa6) && i === 1 || how.code[0] === 0xbc || how.code[0] === 0xbd || how.code[0] === 0xfd
        return [...make(from), ...settled ? seen(from) : [], ...between()]
      })
      return [...code, ...how.code, ...type === V && how.loose ? [0x21, ...u(scratch[V]), ...settleWide(how.loose, scratch[V])] : []]
    }
    function acts() { const code = []; for (let i = below(4); i > 0 && room > 0; i--) code.push(...act()); return code }
    /** Code that leaves the stack as it was. */
    function act() {
      if (--room < 0) return []
      switch (below(15)) {
        case 0: case 1: case 2: case 3: { const local = below(types.length); return [...make(types[local]), 0x21, ...u(local)] }
        case 4: { const i = 1 + below(globals.length - 1), { type } = globals[i]; return [...make(type), ...seen(type), 0x24, i] }
        case 5: case 6: {
          const [n, type, size] = one(stores)
          if (odds(8)) { const [lane, wide] = one(laneStores); return [...place(wide), ...make(V), ...reach(lane, V, wide, offset()), below(16 / wide)] }
          return [...place(size), ...make(type), ...seen(type), ...reach(n, type, size, offset())]
        }
        case 7: return [...make(one(TYPES)), 0x1a]
        case 8: return [0x02, NONE, ...inside(undefined, false, acts), 0x0b]
        case 9: return [0x03, NONE, ...inside(undefined, true, () => [...spend(), ...acts()]), 0x0b]
        case 10: return [...make(I), 0x04, NONE, ...inside(undefined, false, () => [...acts(), ...odds(2) ? [0x05, ...acts()] : []]), 0x0b]
        case 11: {
          const targets = blocks.flatMap((b, i) => b.loops || !b.gives ? [blocks.length - 1 - i] : [])
          if (!targets.length) return []
          if (odds(3)) return [0x02, NONE, ...inside(undefined, false, () => {
            const list = Array.from({ length: below(5) }, () => one(targets) + 1)
            return [...make(I), 0x0e, ...u(list.length), ...list.flatMap(u), 0, ...rest()]
          }), 0x0b]
          return [...make(I), 0x0d, ...u(one(targets))]
        }
        case 12: {
          const fits = functions.flatMap((g, i) => g.gives ? [] : [i])
          return fits.length ? call(one(fits)) : [0x01]
        }
        case 13: {
          const size = [...make(I), ...constant(I, 255), 0x71]
          return [...place(255), ...odds(2) ? [...place(255), ...size, 0xfc, 10, 0, 0] : [...make(I), ...size, 0xfc, 11, 0]]
        }
        // A way out of the function or of a block in the middle of everything, behind a condition so that some code still runs.
        default: return [...make(I), 0x04, NONE, ...inside(undefined, false, () => {
          const depth = below(blocks.length), target = blocks[blocks.length - 1 - depth]
          if (odds(12)) return [0x00, ...rest()]
          if (odds(3)) return [...f.gives ? make(f.gives) : [], 0x0f, ...rest()]
          return [...!target.loops && target.gives ? make(target.gives) : [], 0x0c, ...u(depth), ...rest()]
        }), 0x0b]
      }
    }
    /** What stands after a jump. It never runs, may use values that nobody made and still has to be read. */
    function rest() { return odds(2) ? [] : odds(2) ? [...one([[0x6a, 0x1a], [0x1b, 0x1a], [0xfd, 82, 0x1a], [0x20, 0, 0x1a, 0xa7, 0x21, ...u(scratch[F]), 0x1a].slice(types.length ? 0 : 3, 3), [0x45, 0x04, NONE, 0x0b]]), ...acts()] : acts() }
    f.locals = locals
    f.code = [...spend(), ...acts(), ...acts(), ...f.gives ? make(f.gives) : []]
    void number
  })
  // Vectors cannot leave a module, and what is not a number would lose its form on the way.
  const inner = functions.length
  for (let i = 0; i < inner; i++) {
    const { takes, gives } = functions[i], from = { [F]: 0xbe, [D]: 0xbf }
    const outer = takes.flatMap(type => type === V ? [L, L] : [type === F ? I : type === D ? L : type])
    let at = 0
    const code = takes.flatMap(type => type === V ? [0x20, at++, 0xfd, 18, 0x20, at++, 0xfd, 30, 1] : [0x20, at++, ...from[type] ? [from[type]] : []])
    const result = gives === V ? L : gives === F ? I : gives === D ? L : gives, local = outer.length
    functions.push({ name: `f${i}`, takes: outer, gives: result, locals: gives ? [gives] : [], code: [...constant(I, 300), 0x24, 0, ...code, 0x10, ...u(i),
      ...gives ? [0x21, local, ...gives === V ? [0x20, local, 0xfd, 29, 1, 0x24, 2, 0x20, local, 0xfd, 29, 0] : gives === F || gives === D ? [...settle(gives, local), gives === F ? 0xbc : 0xbd] : [0x20, local]] : []] })
  }
  const calls = Array.from({ length: 2 + below(5) }, () => {
    const { name, takes } = functions[inner + below(inner)]
    return { name, given: takes.map(type => odds(3) ? BigInt.asUintN(type === I ? 32 : 64, BigInt(next()) * 4294967291n) : one(numbers[type])), types: takes }
  })
  const bytes = Array.from({ length: 200 }, () => next() & 255)
  return { bytes: assemble({ functions, table, memory: [1, 3], globals, data: [{ at: 0, bytes }, { at: 65400, bytes: bytes.slice(0, 136) }] }), calls }
}

// Turns the shaders of a game that draws packets into one WebAssembly module that draws packets without a GPU.
//
// Four pixels in a square are drawn at once, one in each lane of a 128-bit value, as GPUs do. So a derivative is the
// difference between two lanes. Lanes that take another way through the code are masked. Functions are written out
// where they are called. Every number is a 32-bit float or integer, and the rest of the arithmetic follows WebGL 2.
import { readShader, Refused, typeOf } from "./glsl.mjs"

export { Refused }
/** Where the host leaves its numbers, in bytes. */
export const PLACE = { fault: 0, time: 16, material: 20, stage: 36, packet: 64, rect: 112, inputs: 128, corners: 1024, columns: 8192, free: 65536 }
const MOST = 1 << 16 // turns of one loop
const VERTEX = { aRect: "uvec4", aSource: "uvec4", aStyle: "uvec4", gl_VertexID: "int", gl_Position: "vec4" }
const UNIFORMS = { uTime: ["float", PLACE.time], uMaterial: ["vec4", PLACE.material], uStage: ["vec2", PLACE.stage] }

// ---- The bytes of a module ----

const leb = value => { const out = []; do { const more = value > 127; out.push(value & 127 | (more ? 128 : 0)); value >>>= 7 } while (value); return out }
const signed = value => { const out = []; for (;;) { const byte = value & 127; value >>= 7; if (value === 0 && !(byte & 64) || value === -1 && byte & 64) return [...out, byte]; out.push(byte | 128) } }
const section = (id, body) => [id, ...leb(body.length), ...body]
const several = items => [...leb(items.length), ...items.flat()]
const I32 = 0x7f, V128 = 0x7b, NOTHING = 0x40
const word = new DataView(new ArrayBuffer(4))
const bitsOf = value => { word.setFloat32(0, value); return word.getUint32(0) }
const floatOf = bits => { word.setUint32(0, bits); return word.getFloat32(0) }

// Each operation with its opcode and, where a constant result is worth having, what it does to two numbers.
const F = f => (a, b) => bitsOf(f(floatOf(a), floatOf(b)))
const OPS = {
  fadd: [0xe4, F((a, b) => a + b)], fsub: [0xe5, F((a, b) => a - b)], fmul: [0xe6, F((a, b) => a * b)], fdiv: [0xe7, F((a, b) => a / b)],
  fmin: [0xea, F((a, b) => b < a ? b : a)], fmax: [0xeb, F((a, b) => a < b ? b : a)],
  feq: [0x41], fne: [0x42], flt: [0x43], fgt: [0x44], fle: [0x45], fge: [0x46],
  iadd: [0xae, (a, b) => a + b], isub: [0xb1, (a, b) => a - b], imul: [0xb5, Math.imul], imin: [0xb6], umin: [0xb7], imax: [0xb8], umax: [0xb9],
  ieq: [0x37], ine: [0x38], ilt: [0x39], ult: [0x3a], igt: [0x3b], ugt: [0x3c], ile: [0x3d], ule: [0x3e], ige: [0x3f], uge: [0x40],
  and: [0x4e, (a, b) => a & b], andnot: [0x4f, (a, b) => a & ~b], or: [0x50, (a, b) => a | b], xor: [0x51, (a, b) => a ^ b],
}
const ALONE = {
  not: [0x4d, a => ~a], fabs: [0xe0], fneg: [0xe1, a => a ^ 0x80000000], fsqrt: [0xe3], ceil: [0x67], floor: [0x68], trunc: [0x69], nearest: [0x6a],
  iabs: [0xa0], ineg: [0xa1, a => -a], toint: [0xf8], touint: [0xf9], fromint: [0xfa, a => bitsOf(a | 0)], fromuint: [0xfb, a => bitsOf(a >>> 0)],
}

/** Writes one function. A cell is one number in each lane, either { local } or, when it is known, { bits }. */
function writer(params) {
  const code = []
  let used = params, most = params, depth = 0
  const put = (...bytes) => { for (const byte of bytes) code.push(byte) }
  const simd = (op, ...rest) => put(0xfd, ...leb(op), ...rest)
  const known = bits => ({ bits: bits >>> 0 }), num = value => known(bitsOf(value))
  const local = () => { most = Math.max(most, ++used); return { local: used - 1 } }
  const four = lanes => simd(12, ...lanes.flatMap(bits => [bits & 255, bits >>> 8 & 255, bits >>> 16 & 255, bits >>> 24]))
  const push = cell => cell.bits === undefined ? put(0x20, ...leb(cell.local)) : four([cell.bits, cell.bits, cell.bits, cell.bits])
  const store = (cell = local()) => { put(0x21, ...leb(cell.local)); return cell }
  const op = (name, a, b) => {
    const [code, fold] = OPS[name]
    if (fold && a.bits !== undefined && b.bits !== undefined) return known(fold(a.bits, b.bits))
    push(a); push(b); simd(code)
    return store()
  }
  const one = (name, a) => {
    const [code, fold] = ALONE[name]
    if (fold && a.bits !== undefined) return known(fold(a.bits))
    push(a); simd(code)
    return store()
  }
  return {
    put, simd, known, num, local, push, store, op, one, four,
    int: value => put(0x41, ...signed(value | 0)),
    /** The lanes of `a` where `mask` is set and of `b` elsewhere. */
    pick(mask, a, b, to) {
      if (mask.bits !== undefined) return to ? (push(mask.bits ? a : b), store(to)) : mask.bits ? a : b
      push(a); push(b); push(mask); simd(0x52)
      return store(to)
    },
    move(to, from) { push(from); store(to) },
    shift(name, a, by) {
      if (a.bits !== undefined) return known({ shl: a.bits << by, shr: a.bits >> by, ushr: a.bits >>> by }[name])
      push(a); put(0x41, ...signed(by & 31)); simd({ shl: 0xab, shr: 0xac, ushr: 0xad }[name])
      return store()
    },
    /** Lanes of `a` in another order. */
    order(a, lanes) {
      push(a); push(a); simd(13, ...lanes.flatMap(lane => [0, 1, 2, 3].map(byte => 4 * lane + byte)))
      return store()
    },
    any(cell) { push(cell); simd(0x53) },
    block(kind, body) {
      put(kind, NOTHING)
      const label = ++depth
      body(label)
      depth--
      put(0x0b)
    },
    leave: (label, when = false) => put(when ? 0x0d : 0x0c, ...leb(depth - label)),
    /** What `body` allocates is free again afterwards. */
    scratch(body) { const from = used, result = body(); used = from; return result },
    finish: ints => [...leb(2), ...leb(ints), I32, ...leb(most - params - ints), V128, ...code, 0x0b],
    ints(count) { const from = used; used += count; most = Math.max(most, used); return from },
  }
}

// ---- Built-in functions, one cell at a time ----

function mathematics(w) {
  const { op, one, num, known, pick, shift } = w
  const add = (a, b) => op("fadd", a, b), sub = (a, b) => op("fsub", a, b), mul = (a, b) => op("fmul", a, b), div = (a, b) => op("fdiv", a, b)
  const min = (a, b) => op("fmin", a, b), max = (a, b) => op("fmax", a, b), floor = a => one("floor", a), abs = a => one("fabs", a)
  const series = (x, ...terms) => terms.slice(1).reduce((sum, term) => add(mul(sum, x), num(term)), num(terms[0]))
  // Pi in three parts, so that a whole number of them can be taken away without losing the rest.
  const PARTS = [3.140625, 9.67502593994140625e-4, 1.509957990978376432e-7]
  const wave = (x, half) => {
    const turns = one("nearest", half ? sub(mul(x, num(1 / Math.PI)), num(0.5)) : mul(x, num(1 / Math.PI))), by = half ? add(turns, num(0.5)) : turns
    const r = PARTS.reduce((r, part) => sub(r, mul(by, num(part))), x), s = mul(r, r)
    const value = add(r, mul(mul(r, s), series(s, 2.7557319e-6, -1.9841270e-4, 8.3333333e-3, -1.6666667e-1)))
    const odd = shift("shl", one("toint", turns), 31)
    return op("xor", value, half ? op("xor", odd, known(0x80000000)) : odd)
  }
  const power2 = (whole, r) => { // e to the r, for a small r, times two to a whole power
    const value = series(r, 1 / 720, 1 / 120, 1 / 24, 1 / 6, 0.5, 1, 1)
    const up = shift("shl", op("iadd", one("toint", min(max(whole, num(-126)), num(127))), known(127)), 23)
    const big = pick(op("fgt", whole, num(127)), num(Infinity), mul(value, up))
    return pick(op("flt", whole, num(-126)), num(0), big)
  }
  const m = {
    add, sub, mul, div, min, max, floor, abs,
    clamp: (x, a, b) => min(max(x, a), b),
    fract: x => sub(x, floor(x)),
    mod: (x, y) => sub(x, mul(y, floor(div(x, y)))),
    mix: (a, b, t) => add(mul(a, sub(num(1), t)), mul(b, t)),
    step: (edge, x) => op("and", op("fge", x, edge), num(1)),
    smoothstep(a, b, x) { const t = m.clamp(div(sub(x, a), sub(b, a)), num(0), num(1)); return mul(mul(t, t), sub(num(3), mul(num(2), t))) },
    sign: x => op("or", op("and", op("fne", x, num(0)), num(1)), op("and", x, known(0x80000000))),
    sqrt: x => one("fsqrt", x), inversesqrt: x => div(num(1), one("fsqrt", x)),
    ceil: x => one("ceil", x), trunc: x => one("trunc", x), round: x => one("nearest", x), roundEven: x => one("nearest", x),
    radians: x => mul(x, num(Math.PI / 180)), degrees: x => mul(x, num(180 / Math.PI)),
    sin: x => wave(x, false), cos: x => wave(x, true), tan: x => div(wave(x, false), wave(x, true)),
    exp(x) {
      const n = one("nearest", mul(x, num(Math.LOG2E)))
      return power2(n, sub(sub(x, mul(n, num(0.693359375))), mul(n, num(-2.12194440e-4))))
    },
    exp2(x) { const n = one("nearest", x); return power2(n, mul(sub(x, n), num(Math.LN2))) },
    log2(x) {
      const e = shift("shr", op("isub", x, known(0x3f3504f3)), 23), part = op("isub", x, shift("shl", e, 23))
      const s = div(sub(part, num(1)), add(part, num(1))), z = mul(s, s)
      const value = add(one("fromint", e), mul(mul(s, series(z, 2 / 9, 2 / 7, 2 / 5, 2 / 3, 2)), num(Math.LOG2E)))
      return pick(op("fgt", x, num(0)), value, pick(op("feq", x, num(0)), num(-Infinity), num(NaN)))
    },
    log: x => mul(m.log2(x), num(Math.LN2)),
    // GLSL leaves a negative base open. Compilers multiply when the exponent is a small whole number, and games rely on it.
    pow(x, y) {
      const times = y.bits === undefined ? 0 : floatOf(y.bits)
      if (!(Number.isInteger(times) && times >= 1 && times <= 16)) return m.exp2(mul(m.log2(x), y))
      const power = n => n === 1 ? x : n % 2 ? mul(power(n - 1), x) : (half => mul(half, half))(power(n / 2))
      return power(times)
    },
    atan2(y, x) {
      const [ax, ay] = [abs(x), abs(y)], steep = op("fgt", ay, ax), t = div(min(ax, ay), max(max(ax, ay), num(1e-37)))
      const far = op("fgt", t, num(0.41421356)), near = pick(far, div(sub(t, num(1)), add(t, num(1))), t), z = mul(near, near)
      const part = add(near, mul(mul(near, z), series(z, 8.05374449538e-2, -1.38776856032e-1, 1.99777106478e-1, -3.33329491539e-1)))
      const angle = add(part, op("and", far, num(Math.PI / 4))), up = pick(steep, sub(num(Math.PI / 2), angle), angle)
      return op("or", pick(op("flt", x, num(0)), sub(num(Math.PI), up), up), op("and", y, known(0x80000000)))
    },
    atan: (y, x) => m.atan2(y, x ?? num(1)),
    asin: x => m.atan2(x, one("fsqrt", max(sub(num(1), mul(x, x)), num(0)))),
    acos: x => m.atan2(one("fsqrt", max(sub(num(1), mul(x, x)), num(0))), x),
  }
  return m
}

// ---- One shader ----

/** Writes the body of `main`. `cells` holds the variables of the host, `pictures` its samplers. */
function body(w, { main, globals }, { cells, pictures, lines, discard }) {
  const { op, one, num, known, pick, local, store, push, int, put, simd } = w, m = mathematics(w)
  const ALL = known(0xffffffff)
  // Each region is code that only some lanes run: { mask, label, kind }. A mask of null means every lane.
  const regions = []
  const samplers = new Map() // the picture that a parameter stands for
  let result
  const now = () => regions.at(-1)?.mask ?? null
  const assign = (to, from, mask = now()) => { if (mask) pick(mask, from, to, to); else w.move(to, from) }
  const copy = from => { const to = local(); w.move(to, from); return to }

  /** Runs `inner` for the lanes in `mask`, and skips it when there are none. */
  function region(kind, mask, inner) {
    const own = copy(mask)
    w.block(0x02, label => {
      regions.push({ mask: own, label, kind })
      w.any(own); put(0x45); w.leave(label, true)
      inner()
      regions.pop()
    })
  }
  /** Takes the running lanes out of every region up to the nearest one of these kinds. */
  function leave(...kinds) {
    const from = regions.findLastIndex(({ kind }) => kinds.includes(kind)), going = copy(now() ?? ALL)
    for (const { mask } of regions.slice(Math.max(0, from))) if (mask) assign(mask, op("andnot", mask, going), null)
  }

  // ---- Expressions become one cell for each number ----

  const each = (type, make) => Array.from({ length: type.n * (type.count || 1) }, (_, i) => make(i))
  const wide = (cells, i) => cells.length === 1 ? cells[0] : cells[i]
  const convert = (cell, from, to) => {
    if (from === to || from === "int" && to === "uint" || from === "uint" && to === "int") return cell
    if (to === "bool") return from === "float" ? op("fne", cell, num(0)) : op("ine", cell, known(0))
    if (from === "bool") return op("and", cell, to === "float" ? num(1) : known(1))
    return one(to === "float" ? from === "int" ? "fromint" : "fromuint" : to === "int" ? "toint" : "touint", cell)
  }
  const SIGNS = { "+": "add", "-": "sub", "*": "mul", "/": "div", "<": "lt", ">": "gt", "<=": "le", ">=": "ge" }

  /** Whole-number work that has no instruction for four lanes, one lane after another. */
  function lanes(base, sign, a, b) {
    const to = local()
    w.move(to, known(0))
    const lane = (cell, i) => { push(cell); simd(0x1b, i) }
    for (let i = 0; i < 4; i++) {
      push(to)
      lane(a, i)
      if (sign === "/" || sign === "%") {
        // Dividing by zero has no meaning in GLSL. Neither has the smallest number by -1. Both would stop the module.
        int(1); lane(b, i); lane(b, i); put(0x45)
        if (base === "int") { lane(b, i); int(-1); put(0x46); lane(a, i); int(0x80000000); put(0x46, 0x71, 0x72) }
        put(0x1b)
        put({ "/int": 0x6d, "/uint": 0x6e, "%int": 0x6f, "%uint": 0x70 }[sign + base])
      } else { lane(b, i); put(sign === "<<" ? 0x74 : base === "int" ? 0x75 : 0x76) }
      simd(0x1c, i)
      store(to)
    }
    return to
  }

  function arithmetic(sign, base, a, b) {
    if (base === "float") return op("f" + SIGNS[sign], a, b)
    if (/^[&|^]$/.test(sign)) return op({ "&": "and", "|": "or", "^": "xor" }[sign], a, b)
    if (/^(<<|>>)$/.test(sign) && b.bits !== undefined) return w.shift(sign === "<<" ? "shl" : base === "int" ? "shr" : "ushr", a, b.bits)
    if (/^(<<|>>|[/%])$/.test(sign)) return lanes(base, sign, a, b)
    return op((/[<>]/.test(sign) && base === "uint" ? "u" : "i") + SIGNS[sign], a, b)
  }
  const equal = (base, a, b) => op(base === "float" ? "feq" : "ieq", a, b)
  const every = cells => cells.reduce((a, b) => op("and", a, b))
  const sum = cells => cells.reduce((a, b) => op("fadd", a, b))
  const dot = (a, b) => sum(a.map((cell, i) => op("fmul", cell, b[i])))

  /** Evaluates `make` for the lanes in `mask` alone when it calls something, since that may turn in a loop. */
  function apart(mask, e, type) {
    const calls = e => e && (e.k === "call" || [e.a, e.b, e.c, e.index, ...e.args ?? []].some(calls))
    if (!calls(e)) return value(e)
    const to = each(type, () => { const cell = local(); w.move(cell, known(0)); return cell })
    region("choice", now() ? op("and", now(), mask) : mask, () => w.scratch(() => value(e).forEach((cell, i) => assign(to[i], cell))))
    return to
  }

  function value(e) {
    switch (e.k) {
      case "number": return [e.type.base === "float" ? num(e.value) : e.type.base === "bool" ? known(e.value ? ~0 : 0) : known(e.value)]
      case "name": return cells.get(e.of)
      case "pick": { const from = value(e.a); return e.picks.map(i => from[i]) }
      case "item": {
        const from = value(e.a), { n } = e.type
        if (e.known !== undefined) return from.slice(e.known * n, (e.known + 1) * n)
        // Outside an array anything may come. Here it is the nearest end.
        const [at] = value(e.index)
        return each(e.type, i => {
          let found = from[i]
          for (let k = 1; k * n < from.length; k++) found = pick(op(e.index.type.base === "int" ? "ige" : "uge", at, known(k)), from[k * n + i], found)
          return found
        })
      }
      case "one": return value(e.a).map(cell => e.op === "-" ? one(e.type.base === "float" ? "fneg" : "ineg", cell) : one("not", cell))
      case "two": {
        const a = value(e.a), { base } = e.a.type
        if (e.op === "&&") return [op("and", a[0], apart(a[0], e.b, e.type)[0])]
        if (e.op === "||") return [op("or", a[0], apart(one("not", a[0]), e.b, e.type)[0])]
        const b = value(e.b)
        if (e.op === "*" && (e.a.type.side || e.b.type.side) && a.length > 1 && b.length > 1) return product(e.a.type, a, b)
        if (e.op === "^^") return [op("xor", a[0], b[0])]
        if (e.op === "==" || e.op === "!=") { const same = every(a.map((cell, i) => equal(base, cell, b[i]))); return [e.op === "==" ? same : one("not", same)] }
        return each(e.type, i => arithmetic(e.op, base === "mat" ? "float" : base, wide(a, i), wide(b, i)))
      }
      case "choose": {
        const [c] = value(e.c)
        if (c.bits !== undefined) return value(c.bits ? e.a : e.b)
        const a = apart(c, e.a, e.type), b = apart(one("not", c), e.b, e.type)
        return a.map((cell, i) => pick(c, cell, b[i]))
      }
      case "make": {
        const from = e.args.flatMap(arg => value(arg).map(cell => convert(cell, arg.type.side ? "float" : arg.type.base, e.type.side ? "float" : e.type.base)))
        return each(e.type, i => wide(from, i))
      }
      case "array": return e.args.flatMap(value)
      case "diagonal": { const [cell] = value(e.args[0]); return each(e.type, i => i % (e.type.side + 1) ? num(0) : cell) }
      case "sample": return sample(e)
      case "call": return call(e)
      case "built": return built(e)
    }
  }

  /** Matrix times matrix, matrix times column or row times matrix, with columns one after another. */
  function product(type, a, b) {
    const side = type.side ?? type.n, rows = type.side ? side : 1, out = []
    for (let column = 0; column < b.length / side; column++) for (let row = 0; row < rows; row++) {
      out.push(sum(Array.from({ length: side }, (_, i) => op("fmul", a[type.side ? i * side + row : i], b[column * side + i]))))
    }
    return out
  }

  // The lanes are the top left, top right, bottom left and bottom right pixel, and y grows upward in GLSL. A square has one
  // difference each way, taken from its bottom left pixel. GL allows that, and Chromium without a GPU does the same.
  const from = (cell, lane) => m.sub(w.order(cell, [lane, lane, lane, lane]), w.order(cell, [2, 2, 2, 2]))
  const across = cell => from(cell, 3), upward = cell => from(cell, 0)

  const COMPARE = { lessThan: "lt", lessThanEqual: "le", greaterThan: "gt", greaterThanEqual: "ge" }
  function built({ name, type, args }) {
    const [a, b, c] = args.map(value), { base } = args[0].type
    if (COMPARE[name]) return a.map((cell, i) => op({ float: "f", int: "i", uint: "u" }[base] + COMPARE[name], cell, b[i]))
    switch (name) {
      case "equal": return a.map((cell, i) => equal(base, cell, b[i]))
      case "notEqual": return a.map((cell, i) => one("not", equal(base, cell, b[i])))
      case "any": return [a.reduce((x, y) => op("or", x, y))]
      case "all": return [every(a)]
      case "not": return a.map(cell => one("not", cell))
      case "length": return [m.sqrt(dot(a, a))]
      case "distance": { const by = a.map((cell, i) => m.sub(cell, b[i])); return [m.sqrt(dot(by, by))] }
      case "dot": return [dot(a, b)]
      case "normalize": { const by = m.inversesqrt(dot(a, a)); return a.map(cell => m.mul(cell, by)) }
      case "reflect": { const by = m.mul(num(2), dot(b, a)); return a.map((cell, i) => m.sub(cell, m.mul(by, b[i]))) }
      case "cross": return [[1, 2], [2, 0], [0, 1]].map(([i, j]) => m.sub(m.mul(a[i], b[j]), m.mul(b[i], a[j])))
      case "floatBitsToInt": case "floatBitsToUint": case "intBitsToFloat": case "uintBitsToFloat": return a
      case "dFdx": return a.map(across)
      case "dFdy": return a.map(upward)
      case "fwidth": return a.map(cell => m.add(m.abs(across(cell)), m.abs(upward(cell))))
    }
    const whole = { abs: ["iabs"], min: ["imin", "umin"], max: ["imax", "umax"], sign: 1, clamp: 1 }[name]
    return each(type, i => {
      const [x, y, z] = [a, b, c].map(cells => cells && wide(cells, i))
      if (name === "mix" && args[2].type.base === "bool") return pick(z, y, x)
      if (base === "float" || !whole) return m[name](x, y, z)
      const kind = base === "int" ? "i" : "u"
      if (name === "sign") return op("imax", op("imin", x, known(1)), known(-1))
      if (name === "clamp") return op(kind + "min", op(kind + "max", x, y), z)
      return name === "abs" ? one("iabs", x) : op(kind + name, x, y)
    })
  }

  // Pictures are read like a texture with CLAMP_TO_EDGE and either NEAREST or, when `smooth`, LINEAR. GL leaves the last
  // bits of a coordinate to the driver. Chromium without a GPU keeps 16 after the point, and so does this, so that a
  // test can hold the two together closely.
  function sample({ name, of, a }) {
    const picture = pictures[samplers.get(of) ?? of.name], sizes = [picture.width, picture.height]
    if (name === "textureSize") return sizes.map(known)
    const place = value(a)
    if (name !== "texture") return texel(picture, place)
    if (!picture.smooth) {
      return texel(picture, place.map((cell, i) => w.shift("shr", op("imul", one("toint", op("fmul", m.clamp(cell, num(0), num(1)), num(65536))), known(sizes[i])), 16)))
    }
    const middle = place.map((cell, i) => m.sub(op("fmul", m.clamp(cell, num(0), num(1)), num(sizes[i])), num(.5)))
    const base = middle.map(m.floor), [fx, fy] = middle.map((cell, i) => m.sub(cell, base[i])), [x, y] = base.map(cell => one("toint", cell))
    const [right, below] = [x, y].map(cell => op("iadd", cell, known(1)))
    const [p, q, r, s] = [[x, y], [right, y], [x, below], [right, below]].map(at => texel(picture, at))
    return p.map((cell, i) => m.mix(m.mix(cell, q[i], fx), m.mix(r[i], s[i], fx), fy))
  }

  /** The color at a whole place, or at the nearest one inside the picture. */
  function texel({ at, width, height }, place) {
    const [x, y] = place.map((cell, i) => op("imax", op("imin", cell, known([width, height][i] - 1)), known(0)))
    const address = w.shift("shl", op("iadd", op("imul", y, known(width)), x), 2), found = local()
    w.move(found, known(0))
    for (let lane = 0; lane < 4; lane++) {
      push(address); simd(0x1b, lane)
      push(found); simd(0x56, 2, ...leb(at), lane)
      store(found)
    }
    return [0, 8, 16, 24].map(by => op("fdiv", one("fromint", op("and", by ? w.shift("ushr", found, by) : found, known(255))), num(255)))
  }

  function call({ to, args, type }) {
    const given = args.map((arg, i) => arg.k === "sampler" ? null : to.params[i].into ? value(arg) : each(arg.type, () => known(0)))
    const back = type.name === "void" ? [] : each(type, local)
    const kept = to.params.map(({ of, out }, i) => {
      if (!given[i]) return samplers.set(of, samplers.get(args[i].of) ?? args[i].of.name)
      // A value that nobody changes needs no copy of its own.
      const own = of.written || out || to.writes ? given[i].map(copy) : given[i]
      cells.set(of, own)
      return own
    })
    routine(to, back)
    to.params.forEach(({ out }, i) => { if (out) set(args[i], kept[i]) })
    return back
  }

  /** The body of a function. Lanes that return early wait at its end. */
  function routine({ body, discards }, back) {
    const before = result, last = body.list.at(-1)
    result = back
    const early = discards || body.list.some(one => one.jumps && one !== last) || last?.jumps && last.s !== "return"
    const run = () => w.scratch(() => statements(body.list))
    if (early) region("function", now() ?? ALL, run)
    else { regions.push({ mask: now(), kind: "function" }); run(); regions.pop() }
    result = before
  }

  // ---- Statements ----

  function set(to, from) {
    let base = to
    while (base.k !== "name") base = base.a
    // In p.xy = p.yx the first store must not reach the second.
    const target = new Set(cells.get(base.of))
    from = from.map(cell => target.has(cell) ? copy(cell) : cell)
    if (to.k === "name") return cells.get(to.of).forEach((cell, i) => assign(cell, from[i]))
    // Work out the whole variable with the new part in it. Only the parts that changed are stored.
    const part = (e, from) => {
      if (e.k === "name") return cells.get(e.of).forEach((cell, i) => { if (from[i]) assign(cell, from[i]) })
      const whole = Array(each(e.a.type, () => 0).length).fill(null), { n } = e.type
      if (e.k === "pick") e.picks.forEach((to, i) => { whole[to] = from[i] })
      else if (e.known !== undefined) from.forEach((cell, i) => { whole[e.known * n + i] = cell })
      else {
        const [at] = value(e.index), old = value(e.a)
        whole.forEach((_, i) => { if (from[i % n]) whole[i] = pick(op("ieq", at, known(Math.floor(i / n))), from[i % n], old[i]) })
      }
      part(e.a, whole)
    }
    part(to, from)
  }

  function statements(list) {
    for (const one of list) {
      if (one.s === "let") {
        const { of, e } = one, own = of.fixed && e ? null : each(of.type, local)
        if (own) w.scratch(() => { const from = e ? value(e) : null; own.forEach((cell, i) => w.move(cell, from ? from[i] : known(0))) })
        // Keep a constant as it is, so that whatever it decides is decided now.
        cells.set(of, own ?? value(e).map(cell => cell.bits === undefined ? copy(cell) : cell))
      } else w.scratch(() => statement(one))
      if (one.jumps && one !== list.at(-1) && now()) { w.any(now()); put(0x45); w.leave(regions.at(-1).label, true) }
    }
  }

  function statement(one) {
    switch (one.s) {
      case "block": return statements(one.list)
      case "set": return set(one.to, value(one.e))
      case "call": return void value(one.e)
      case "return":
        if (one.e) value(one.e).forEach((cell, i) => assign(result[i], cell))
        if (regions.at(-1).mask && (regions.at(-1).kind !== "function" || regions.at(-1).label)) leave("function")
        return
      case "break": return leave("loop")
      case "continue": return leave("turn")
      case "discard": discard(now() ?? ALL); return leave()
      case "if": {
        const [c] = value(one.c)
        if (c.bits !== undefined) { const taken = c.bits ? one.a : one.b; return taken ? statements(taken.list) : undefined }
        const mask = now(), then = mask ? op("and", mask, c) : c, rest = one.b && copy(mask ? op("andnot", mask, c) : w.one("not", c))
        region("if", then, () => statements(one.a.list))
        if (one.b) region("if", rest, () => statements(one.b.list))
        return
      }
      case "loop": return loop(one)
    }
  }

  function loop({ first, c, after, body, at }) {
    statements(first)
    const turns = w.turn()
    int(0); put(0x21, ...leb(turns))
    region("loop", now() ?? ALL, () => {
      const { mask, label } = regions.at(-1)
      w.block(0x03, again => w.scratch(() => {
        if (c) {
          const [more] = value(c)
          w.move(mask, op("and", mask, more))
          w.any(mask); put(0x45); w.leave(label, true)
        }
        // A loop that never ends would hold up everything after it.
        put(0x20, ...leb(turns)); int(1); put(0x6a, 0x22, ...leb(turns)); int(MOST); put(0x4b, 0x04, NOTHING)
        int(PLACE.fault); int(lines.push(at)); put(0x36, 2, 0, 0x00, 0x0b)
        region("turn", mask, () => statements(body.list))
        for (const one of after) w.scratch(() => statement(one))
        if (!c) { w.any(mask); put(0x45); w.leave(label, true) }
        w.leave(again)
      }))
    })
  }

  statements(globals.filter(({ s }) => s === "let"))
  routine(main, [])
}

/** Loops in a shader, each of which needs a counter. Functions are written out, so a call counts again. */
function loopsIn({ body }) {
  let count = 0
  const look = one => {
    if (!one || typeof one !== "object") return
    if (one.s === "loop") count++
    if (one.k === "call") count += loopsIn(one.to)
    for (const [key, inner] of Object.entries(one)) if (!["type", "of", "to"].includes(key) || key === "to" && inner?.k) Array.isArray(inner) ? inner.forEach(look) : look(inner)
  }
  look(body)
  return count
}

/** The vertex shader for the four corners of one packet. The host reads the corners at PLACE.corners. */
function corners(shader, pictures) {
  const w = writer(0), cells = new Map(), lines = [], outputs = []
  counters(w, shader)
  const uniforms = hosted(w)
  for (const { of } of shader.globals.filter(({ s }) => s === "host")) {
    if (pictures[of.name]) continue
    if (uniforms.has(of.name)) { cells.set(of, uniforms.get(of.name)); continue }
    if (of.name === "gl_VertexID") { w.four([0, 1, 2, 3]); cells.set(of, [w.store()]); continue }
    const attribute = Object.keys(VERTEX).indexOf(of.name)
    cells.set(of, Array.from({ length: of.type.n }, (_, i) => {
      if (attribute < 0 || attribute > 2) { const cell = w.local(); w.move(cell, w.known(0)); return cell }
      w.int(PLACE.packet + 16 * attribute + 4 * i); w.simd(9, 2, 0)
      return w.store()
    }))
    if (!of.fixed) outputs.push(of)
  }
  body(w, shader, { cells, pictures, lines, discard: () => {} })
  let at = PLACE.corners
  const varyings = outputs.sort((a, b) => (b.name === "gl_Position") - (a.name === "gl_Position")).map(of => {
    const from = at
    for (const cell of cells.get(of)) { w.int(at); w.push(cell); w.simd(11, 4, 0); at += 16 }
    return { name: of.name, type: of.type, flat: Boolean(of.flat), at: from }
  })
  return { code: w.finish(w.counted), varyings, lines }
}

/** The uniforms that the host fills in, by name. */
function hosted(w) {
  return new Map(Object.entries(UNIFORMS).map(([name, [type, at]]) => [name, Array.from({ length: { float: 1, vec2: 2, vec4: 4 }[type] }, (_, i) => {
    w.int(at + 4 * i); w.simd(9, 2, 0)
    return w.store()
  })]))
}

function counters(w, shader) {
  const count = loopsIn(shader.main), from = w.ints(count)
  let next = 0
  w.counted = count
  w.turn = () => from + next++
}

/**
 * The fragment shader over one pair of rows, as strip(columns, count, y, frame). `columns` points to the left edge of
 * each square as a float and `frame` to its four pixels, which are blended as platform/web/renderer.mjs asks of WebGL.
 */
function strip(shader, varyings, pictures, height) {
  const w = writer(4), cells = new Map(), lines = []
  counters(w, shader)
  const { op, one, num, known, push, store, put, simd, int } = w
  const read = at => { int(at); simd(9, 2, 0); return store() }
  const [left, right, top, bottom] = [0, 4, 8, 12].map(by => read(PLACE.rect + by))
  put(0x20, 2, 0xb2); simd(0x13)
  const base = store(), y = (() => { push(base); w.four([.5, .5, 1.5, 1.5].map(bitsOf)); simd(0xe4); return store() })()
  const uniforms = hosted(w)
  // Each input starts at the corner and grows with x and y. What is flat has no growth to add.
  let at = PLACE.inputs
  const inputs = varyings.map(({ name, type, flat }) => ({ name, flat, cells: Array.from({ length: type.n }, () => {
    const cell = flat ? [read(at)] : [read(at), read(at + 4), read(at + 8)]
    at += 12
    return cell
  }) }))
  const used = shader.globals.filter(({ s }) => s === "host").map(({ of }) => of), out = used.find(of => !of.fixed)

  w.block(0x02, end => w.block(0x03, again => w.scratch(() => {
    put(0x20, 1, 0x45); w.leave(end, true)
    put(0x20, 0); simd(9, 2, 0); w.four([.5, 1.5, .5, 1.5].map(bitsOf)); simd(0xe4)
    const x = store()
    const cover = op("and", op("and", op("fge", x, left), op("flt", x, right)), op("and", op("fge", y, top), op("flt", y, bottom)))
    w.block(0x02, skip => {
      w.any(cover); put(0x45); w.leave(skip, true)
      const across = op("fsub", x, left), down = op("fsub", y, top)
      for (const of of used) {
        const input = inputs.find(({ name }) => name === of.name)
        if (input) cells.set(of, input.cells.map(([start, dx, dy]) => input.flat ? start : op("fadd", op("fadd", start, op("fmul", across, dx)), op("fmul", down, dy))))
        else if (uniforms.has(of.name)) cells.set(of, uniforms.get(of.name))
        else if (of.name === "gl_FragCoord") cells.set(of, [x, op("fsub", num(height), y), num(0.5), num(1)])
        else if (of === out) cells.set(of, [0, 0, 0, 0].map(() => { const cell = w.local(); w.move(cell, known(0)); return cell }))
      }
      body(w, shader, { cells, pictures, lines, discard: mask => w.move(cover, op("andnot", cover, mask)) })

      const unit = cell => op("fmin", op("fmax", num(0), cell), num(1)), color = cells.get(out).map(unit), rest = op("fsub", num(1), color[3])
      put(0x20, 3); simd(0, 4, 0)
      const old = store()
      const mixed = [0, 8, 16].map((by, i) => {
        const under = one("fromint", op("and", by ? w.shift("ushr", old, by) : old, known(255)))
        const sum = op("fadd", op("fmul", op("fmul", color[i], num(255)), color[3]), op("fmul", under, rest))
        const whole = one("toint", one("nearest", sum))
        return by ? w.shift("shl", whole, by) : whole
      }).reduce((a, b) => op("or", a, b), known(0xff000000))
      put(0x20, 3); push(w.pick(cover, mixed, old)); simd(11, 4, 0)
    })
    put(0x20, 0); int(4); put(0x6a, 0x21, 0, 0x20, 1); int(1); put(0x6b, 0x21, 1, 0x20, 3); int(16); put(0x6a, 0x21, 3)
    w.leave(again)
  })))
  return { code: w.finish(w.counted), lines }
}

/**
 * Compiles both shaders, each a list of { file, text }. `pictures` maps each sampler to { at, width, height }, where
 * `at` is its place in memory. `height` is that of the frame. With `smooth` a
 * picture is read between its texels, as LINEAR does. Returns the bytes of the module, which imports its memory
 * and exports `corners` and `strip`, the inputs in the order that the host fills them, and the lines of the loops.
 */
export function compileShaders({ vertex, fragment, pictures, height }) {
  const uniforms = Object.fromEntries(Object.entries(UNIFORMS).map(([name, [type]]) => [name, type]))
  const vert = readShader(vertex, { ...VERTEX, ...OUTPUTS, ...uniforms, ...SAMPLERS })
  const sized = ({ globals }) => globals.some(({ of }) => of.name === "uStage"), { smooth } = pictures.uLake
  pictures.uLake.smooth = smooth ?? sized(vert)
  const first = corners(vert, pictures), [position, ...inputs] = first.varyings
  const types = Object.fromEntries(inputs.map(({ name, type }) => [name, type.name]))
  const frag = readShader(fragment, { gl_FragCoord: "vec4", oColor: "vec4", ...SAMPLERS,
    ...uniforms, ...types })
  for (const { of } of frag.globals) {
    const input = inputs.find(({ name }) => name === of.name)
    if (input && input.flat !== of.flat) throw new Refused(`${fragment[0].file}: ${of.name} must be ${input.flat ? "flat" : "smooth"}, as in ${vertex[0].file}`)
  }
  if (!frag.globals.some(({ of }) => of.name === "oColor")) throw new Refused(`${fragment[0].file}: there is no out vec4 oColor`)
  pictures.uLake.smooth = smooth ?? (sized(vert) || sized(frag))
  const second = strip(frag, inputs, pictures, height)
  const text = name => { const bytes = [...Buffer.from(name)]; return [...leb(bytes.length), ...bytes] }
  const module = Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, several([[0x60, 0, 0], [0x60, 4, I32, I32, I32, I32, 0]])),
    ...section(2, several([[...text("host"), ...text("memory"), 2, 0, 1]])),
    ...section(3, several([[0], [1]])),
    ...section(7, several([[...text("corners"), 0, 0], [...text("strip"), 0, 1]])),
  ])
  const codes = Buffer.concat([Buffer.from([2]), ...[first.code, second.code].flatMap(code => [Buffer.from(leb(code.length)), Buffer.from(code)])])
  return { bytes: Buffer.concat([module, Buffer.from([10, ...leb(codes.length)]), codes]), position, inputs, lines: [...first.lines, ...second.lines] }
}
const SAMPLERS = { uLake: "sampler2D", uAtlas: "sampler2D" }
const OUTPUTS = { vLocal: "vec2", vTexel: "vec2", vKind: "int", vRegion: "ivec4", vColor: "vec4", vRadius: "vec2", vEffect: "vec2" }

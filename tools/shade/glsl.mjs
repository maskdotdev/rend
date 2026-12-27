// Reads the part of GLSL ES 3.00 that a game's shaders may use and gives it types. compile.mjs turns the result into
// WebAssembly and metal.mjs into Metal's language. Anything else is refused with its file and line, so a picture is
// never drawn from a guess.
//
// The rules are those of WebGL 2. There are no implicit conversions, so 1 + 1. is an error here as it is there.

const BASES = { float: "vec", int: "ivec", uint: "uvec", bool: "bvec" }
const types = new Map()
/** One object for each type. `count` is the length of an array. */
export function typeOf(base, n = 1, count = 0) {
  const name = (n === 1 ? base : BASES[base] + n) + (count ? `[${count}]` : "")
  if (!types.has(name)) types.set(name, { base, n, count, name })
  return types.get(name)
}
const VOID = typeOf("void"), SAMPLER = typeOf("sampler2D"), FLOAT = typeOf("float"), INT = typeOf("int"), UINT = typeOf("uint"), BOOL = typeOf("bool")
const named = new Map([["void", VOID], ["sampler2D", SAMPLER]])
// A matrix holds its columns one after another.
for (const side of [2, 3, 4]) named.set("mat" + side, { base: "mat", n: side * side, side, count: 0, name: "mat" + side })
for (const base of Object.keys(BASES)) for (const n of [1, 2, 3, 4]) named.set(typeOf(base, n).name, typeOf(base, n))
/** The type that a shader calls by this name. */
export const typeNamed = name => named.get(name)

const PRECISION = new Set(["highp", "mediump", "lowp"])
// Words of the language that this does not read, with what an author could do instead.
const REFUSED = { struct: "structs", switch: "switch. Use if", do: "do loops. Use for", layout: "layout", centroid: "centroid", invariant: "invariant",
  varying: "varying. Use in", attribute: "attribute", gl_FragDepth: "gl_FragDepth", gl_PointCoord: "gl_PointCoord", gl_FrontFacing: "gl_FrontFacing", gl_FragColor: "gl_FragColor. Write to oColor" }
const LEVELS = [["||"], ["^^"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", ">", "<=", ">="], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]]

// Arguments and results of the built-in functions. A capital stands for any size, the same for every capital, and a
// small letter for one number. F is float, I int, U uint and B bool.
const same = "F:F", pair = "FF:F", ordered = "FF:B II:B UU:B"
const BUILTINS = {
  radians: same, degrees: same, sin: same, cos: same, tan: same, asin: same, acos: same, atan: "F:F FF:F", exp: same, log: same, exp2: same, log2: same,
  sqrt: same, inversesqrt: same, floor: same, ceil: same, trunc: same, round: same, roundEven: same, fract: same, pow: pair,
  abs: "F:F I:I", sign: "F:F I:I", mod: "FF:F Ff:F", min: "FF:F Ff:F II:I Ii:I UU:U Uu:U", max: "FF:F Ff:F II:I Ii:I UU:U Uu:U",
  clamp: "FFF:F Fff:F III:I Iii:I UUU:U Uuu:U", mix: "FFF:F FFf:F FFB:F", step: "FF:F fF:F", smoothstep: "FFF:F ffF:F",
  length: "F:f", distance: "FF:f", dot: "FF:f", normalize: same, reflect: pair, cross: pair, any: "B:b", all: "B:b", not: "B:B",
  lessThan: ordered, lessThanEqual: ordered, greaterThan: ordered, greaterThanEqual: ordered, equal: ordered + " BB:B", notEqual: ordered + " BB:B",
  floatBitsToInt: "F:I", floatBitsToUint: "F:U", intBitsToFloat: "I:F", uintBitsToFloat: "U:F", dFdx: same, dFdy: same, fwidth: same,
}
const letters = { F: "float", I: "int", U: "uint", B: "bool" }
const vectors = new Set(["any", "all", "not", "lessThan", "lessThanEqual", "greaterThan", "greaterThanEqual", "equal", "notEqual"])

export class Refused extends Error {}
const refuse = (at, message) => { throw new Refused(`${at}: ${message}`) }

/** Takes out comments and the lines that #ifdef leaves out. Every other line keeps its number. */
function prepare({ file, text }, defines) {
  const open = [], active = () => open.every(({ on }) => on)
  const lines = text.replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, found => found.replace(/[^\n]+/g, " ")).split("\n").map((line, i) => {
    const at = `${file}:${i + 1}`, [, word, rest] = line.match(/^\s*#\s*(\w*)(.*)$/) ?? []
    if (word === undefined) return active() ? line : ""
    const [, name, value] = rest.match(/^\s+([A-Za-z_]\w*)(?:\s+(.*?))?\s*$/) ?? []
    if (/^ifn?def$/.test(word) && name) open.push({ at, on: defines.has(name) === (word === "ifdef") })
    else if (word === "else" && open.length) open.at(-1).on = !open.at(-1).on
    else if (word === "endif" && open.length) open.pop()
    else if (word === "define" && name) { if (active()) defines.set(name, value ?? "") }
    else refuse(at, `Rend cannot draw '${line.trim()}' outside a browser. It reads #ifdef, #ifndef, #else, #endif and #define NAME VALUE`)
    return ""
  })
  if (open.length) refuse(open[0].at, "this has no #endif")
  return lines.join("\n")
}

function scan(parts) {
  const tokens = [], defines = new Map()
  const token = /[ \t\r]+|(\n)|((?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?[fF]?|\d+[eE][+-]?\d+[fF]?)|(0[xX][\da-fA-F]+[uU]?|\d+[uU]?)|([A-Za-z_]\w*)|(<<=|>>=|\+\+|--|&&|\|\||\^\^|[=!<>+\-*/%&|^]=|<<|>>|[-+*/%<>=!~&|^?:;,.(){}[\]])/y
  const read = (text, file, first, within) => {
    let line = first, next = 0
    while (next < text.length) {
      const from = token.lastIndex = next, at = `${file}:${line}`, found = token.exec(text)
      if (!found) refuse(at, `cannot read '${text[from]}'`)
      next = token.lastIndex
      const [whole, , float, whole10, name, sign] = found
      if (whole === "\n") line++
      if ((float || whole10) && /[\w.]/.test(text[next] ?? "")) refuse(at, `cannot read the number '${whole}${text[next]}'`)
      if (float) tokens.push({ at, kind: "number", type: FLOAT, value: Math.fround(parseFloat(float)), text: float })
      else if (whole10) {
        const unsigned = /u$/i.test(whole10), digits = whole10.replace(/u$/i, "")
        const value = /^0\d/.test(digits) ? parseInt(digits, 8) : Number(digits)
        if (!(value <= 0xffffffff)) refuse(at, `${whole10} does not fit in 32 bits`)
        tokens.push({ at, kind: "number", type: unsigned ? UINT : INT, value: value >>> 0, text: whole10 })
      } else if (defines.has(name) && !within.includes(name)) read(defines.get(name), file, line, [...within, name])
      else if (name) tokens.push({ at, kind: "name", text: name })
      else if (sign) tokens.push({ at, kind: "sign", text: sign })
    }
  }
  for (const part of parts) read(prepare(part, defines), part.file, 1, [])
  return tokens
}

/**
 * Reads a shader made of `parts`, each { file, text }. `host` maps the uniforms, inputs and outputs that the host
 * supplies to their types, such as { uTime: "float" }. Returns { main, globals, functions }, a tree in which every name
 * is resolved and every expression has a type. With `levels` the pictures have smaller copies that textureLod may read,
 * and with `open` the shader may have outputs that the host does not know.
 */
export function readShader(parts, host, { levels = false, open = false, block: uniformBlock } = {}) {
  const tokens = scan(parts), functions = new Map(), globals = []
  const end = { at: tokens.at(-1)?.at ?? parts[0].file, kind: "end", text: "the end" }
  let next = 0, scopes = [new Map()], inside = null, loops = 0

  const peek = (ahead = 0) => tokens[next + ahead] ?? end
  const is = text => peek().text === text && peek().kind !== "number"
  const accept = text => is(text) && ++next > 0
  const expect = text => accept(text) || refuse(peek().at, `expected '${text}' and found '${peek().text}'`)
  const take = () => tokens[next++] ?? end

  function declare(name, type, more, at) {
    if (scopes.at(-1).has(name)) refuse(at, `${name} is declared twice`)
    if (named.has(name) || Object.hasOwn(REFUSED, name) || /^gl_/.test(name)) refuse(at, `${name} cannot be a name`)
    const variable = { name, type, written: false, ...more }
    scopes.at(-1).set(name, variable)
    return variable
  }
  const lookup = name => scopes.findLast(scope => scope.has(name))?.get(name)

  /** A type and its length, or null when the next word is no type. */
  function type(required = false) {
    while (PRECISION.has(peek().text)) next++
    const { text, at } = peek()
    if (Object.hasOwn(REFUSED, text)) refuse(at, `Rend cannot draw ${REFUSED[text]} outside a browser`)
    if (/^mat[234]x/.test(text)) refuse(at, `Rend cannot draw ${text} outside a browser. Use a square matrix`)
    const found = named.get(text)
    if (!found) return required ? refuse(at, `expected a type and found '${text}'`) : null
    next++
    return found
  }
  function length(required) {
    if (!accept("[")) return 0
    if (!required && accept("]")) return -1
    const at = peek().at, size = constant(expression())
    expect("]")
    if (!(size > 0 && size <= 64)) refuse(at, "an array needs a constant length from 1 to 64")
    return size
  }
  /** The value of a whole number that is known while compiling, or undefined. */
  function constant(e) {
    if (e.k === "number") return e.value | 0
    if (e.k === "name") return e.of.known
    const [a, b] = [e.a, e.b].map(e => e && constant(e))
    if (e.k !== "two" || a === undefined || b === undefined) return undefined
    return { "+": a + b, "-": a - b, "*": Math.imul(a, b) }[e.op]
  }

  // ---- Expressions. Each has a kind `k`, a `type` and the place `at` where it starts ----

  /** An expression that ends here. A function that changes something may only be called as the whole of it, since both
   *  sides of a choice are worked out. */
  function value(e = expression()) {
    const look = one => {
      if (one !== e && one.k === "call" && one.to.writes) refuse(one.at, `${one.to.name} changes something, so call it on a line of its own`)
      for (const inner of [one.a, one.b, one.c, one.index, ...one.args ?? []]) if (inner) look(inner)
    }
    look(e)
    return e
  }

  function expression() {
    const condition = binary(0)
    if (/^(?:[-+*/%&|^]|<<|>>)?=$/.test(peek().text) || is("++") || is("--")) refuse(peek().at, "an assignment inside an expression is not supported. Give it a line of its own")
    if (!accept("?")) return condition
    if (condition.type !== BOOL) refuse(condition.at, `a condition must be a bool and this is ${condition.type.name}`)
    const a = expression()
    expect(":")
    const b = expression()
    if (a.type !== b.type || a.type.count || a.type === SAMPLER) refuse(a.at, `both sides of ':' need one type and these are ${a.type.name} and ${b.type.name}`)
    return { k: "choose", type: a.type, at: condition.at, c: condition, a, b }
  }

  function binary(level) {
    if (level === LEVELS.length) return unary()
    let a = binary(level + 1)
    while (peek().kind === "sign" && LEVELS[level].includes(peek().text)) {
      const { text: op } = take()
      a = two(op, a, binary(level + 1))
    }
    return a
  }

  function two(op, a, b, at = a.at) {
    const [x, y] = [a.type, b.type], wrong = () => refuse(at, `'${op}' does not take ${x.name} and ${y.name}` + (x.base !== y.base ? ". Convert one of them" : ""))
    if (x.count || y.count) wrong()
    const make = type => ({ k: "two", type, at, op, a, b })
    if (x.side || y.side) {
      if (x === y && /^[-+*/]$/.test(op)) return make(x)
      if (x === FLOAT || y === FLOAT) return /^[*/]$/.test(op) && (op === "*" || y === FLOAT) ? make(x.side ? x : y) : wrong()
      const vector = x.side ? y : x
      return op === "*" && vector.base === "float" && vector.n === (x.side ?? y.side) ? make(vector) : wrong()
    }
    if (/^(&&|\|\||\^\^)$/.test(op)) return x === BOOL && y === BOOL ? make(BOOL) : wrong()
    if (op === "==" || op === "!=") return x === y && x.base in BASES ? make(BOOL) : wrong()
    if (/^[<>]=?$/.test(op)) return x === y && x.n === 1 && x !== BOOL && x.base in BASES ? make(BOOL) : wrong()
    const whole = type => type.base === "int" || type.base === "uint"
    if (op === "<<" || op === ">>") return whole(x) && whole(y) && (y.n === 1 || y.n === x.n) ? make(x) : wrong()
    if (/^[%&|^]$/.test(op) && !whole(x)) wrong()
    if (x.base !== y.base || x.base === "bool" || !(x.base in BASES) || x.n !== y.n && x.n !== 1 && y.n !== 1) wrong()
    return make(x.n > 1 ? x : y)
  }

  function unary() {
    const { text: op, at, kind } = peek()
    if (kind === "sign" && (op === "++" || op === "--")) refuse(at, `'${op}' inside an expression is not supported. Give it a line of its own`)
    if (kind !== "sign" || !/^[-+!~]$/.test(op)) return postfix()
    next++
    const e = unary(), { type } = e
    const fits = !type.count && (op === "!" ? type === BOOL : op === "~" ? /int/.test(type.base) : /float|int/.test(type.base))
    if (!fits) refuse(at, `'${op}' does not take ${type.name}`)
    return op === "+" ? e : { k: "one", type, at, op, a: e }
  }

  function postfix() {
    let e = primary()
    for (;;) {
      const { at } = peek()
      if (accept(".")) {
        const name = take().text
        if (e.type.count) {
          if (name !== "length") refuse(at, `an array has no ${name}`)
          expect("("); expect(")")
          e = { k: "number", type: INT, at, value: e.type.count }
          continue
        }
        const set = ["xyzw", "rgba", "stpq"].find(set => [...name].every(letter => set.includes(letter)))
        const picks = set && [...name].map(letter => set.indexOf(letter))
        if (!set || !(e.type.base in BASES) || e.type.n === 1 || name.length > 4 || picks.some(pick => pick >= e.type.n)) refuse(at, `${e.type.name} has no .${name}`)
        e = { k: "pick", type: typeOf(e.type.base, picks.length), at: e.at, a: e, picks }
      } else if (accept("[")) {
        const index = expression(), known = constant(index), size = e.type.count || e.type.side || e.type.n
        expect("]")
        if (index.type !== INT && index.type !== UINT || size === 1) refuse(at, `${e.type.name} cannot be read at ${index.type.name}`)
        if (known !== undefined && !(known >= 0 && known < size)) refuse(at, `${known} is outside ${e.type.name}`)
        const type = e.type.count ? typeOf(e.type.base, e.type.n) : e.type.side ? typeOf("float", e.type.side) : typeOf(e.type.base)
        e = { k: "item", type, at: e.at, a: e, index, known }
      } else return e
    }
  }

  function list() {
    const found = []
    if (accept(")")) return found
    do found.push(expression()); while (accept(","))
    expect(")")
    return found
  }

  function primary() {
    const from = peek(), { at, kind, text } = from
    if (kind === "number") { next++; return { k: "number", type: from.type, at, value: from.value } }
    if (accept("(")) { const e = expression(); expect(")"); return e }
    if (kind !== "name") refuse(at, `expected a value and found '${text}'`)
    if (accept("true") || accept("false")) return { k: "number", type: BOOL, at, value: Number(text === "true") }
    const made = type()
    if (made) {
      const count = length(false)
      expect("(")
      return construct(made, count, list(), at)
    }
    next++
    if (is("(")) { next++; return call(text, list(), at) }
    const variable = lookup(text)
    if (!variable) refuse(at, `nothing here is called ${text}`)
    if (variable.type === SAMPLER) return { k: "sampler", type: SAMPLER, at, of: variable }
    return { k: "name", type: variable.type, at, of: variable }
  }

  function construct(type, count, args, at) {
    if (!(type.base in BASES || type.side) || !args.length) refuse(at, `cannot make ${type.name} from nothing`)
    if (type.side && !count && args.length === 1 && args[0].type === FLOAT) return { k: "diagonal", type, at, args }
    if (count) {
      if (count > 0 && count !== args.length || args.some(e => e.type !== type)) refuse(at, `${type.name}[] needs ${count > 0 ? count : "only"} values of ${type.name}`)
      return { k: "array", type: typeOf(type.base, type.n, args.length), at, args }
    }
    if (args.some(({ type }) => !(type.base in BASES) || type.count)) refuse(at, `cannot make ${type.name} from these`)
    const sizes = args.map(({ type }) => type.n), total = sizes.reduce((a, b) => a + b, 0)
    if (type.side && total !== type.n) refuse(at, `${type.name} needs ${type.n} numbers and these are ${total}`)
    if (!(args.length === 1 && (type.n === 1 || total === 1)) && (total < type.n || total - sizes.at(-1) >= type.n)) refuse(at, `${type.name} cannot take ${total} numbers in ${args.length} parts`)
    return { k: "make", type, at, args }
  }

  function call(name, args, at) {
    const given = args.map(({ type }) => type.name).join(", ")
    const own = functions.get(name)
    if (own) {
      const found = own.find(({ params }) => params.length === args.length && params.every(({ type }, i) => type === args[i].type))
      if (!found) refuse(at, `${name} does not take (${given})`)
      if (found === inside) refuse(at, `${name} calls itself`)
      found.params.forEach(({ out }, i) => { if (out) writable(args[i]) })
      if (inside) { inside.writes ||= found.writes; inside.calls.push({ at, to: found }) }
      return { k: "call", type: found.type, at, to: found, args }
    }
    if (/^texture|^texel/.test(name)) return sample(name, args, at)
    if (!Object.hasOwn(BUILTINS, name)) refuse(at, /^[a-z]\w*[A-Z]|^(sinh|cosh|tanh|asinh|acosh|atanh|modf|refract|outerProduct|transpose|inverse|determinant|faceforward|isnan|isinf)$/.test(name)
      ? `Rend cannot draw ${name} outside a browser` : `no function here is called ${name}`)
    for (const form of BUILTINS[name].split(" ")) {
      const [takes, gives] = form.split(":")
      if (takes.length !== args.length) continue
      const wide = [...takes].findIndex(letter => letter <= "Z"), n = args[Math.max(0, wide)].type.n
      if (args.some(({ type }, i) => type.count || type.base !== letters[takes[i].toUpperCase()] || type.n !== (takes[i] <= "Z" ? n : 1))) continue
      if (vectors.has(name) && n === 1 || name === "cross" && n !== 3) continue
      return { k: "built", type: typeOf(letters[gives.toUpperCase()], gives <= "Z" ? n : 1), at, name, args }
    }
    refuse(at, `${name} does not take (${given})`)
  }

  function sample(name, args, at) {
    const from = args.shift(), given = args.map(({ type }) => type.name).join(", ")
    const takes = { texture: "vec2", textureLod: "vec2, float", texelFetch: "ivec2, int", textureSize: "int" }[name]
    if (!takes) refuse(at, `Rend cannot draw ${name} outside a browser`)
    if (from?.k !== "sampler" || given !== takes) refuse(at, `${name} takes a sampler2D and (${takes})`)
    if (levels && name === "textureLod") return { k: "sample", type: typeOf("float", 4), at, name, of: from.of, a: args[0], b: args[1] }
    if (name !== "texture" && !(args.at(-1).k === "number" && !args.at(-1).value)) refuse(at, "the pictures have no level but 0")
    return { k: "sample", type: name === "textureSize" ? typeOf("int", 2) : typeOf("float", 4), at, name: name === "textureLod" ? "texture" : name, of: from.of, a: args[0] }
  }

  // ---- Statements ----

  /** Checks that something can be assigned to and marks its variable. */
  function writable(e) {
    let base = e
    while (base.k === "pick" || base.k === "item") {
      if (base.k === "pick" && new Set(base.picks).size !== base.picks.length) refuse(e.at, "the same part is assigned twice")
      base = base.a
    }
    if (base.k !== "name") refuse(e.at, "this cannot be assigned to")
    if (base.of.fixed) refuse(e.at, `${base.of.name} cannot be changed`)
    base.of.written = true
    if (base.of.global && inside) inside.writes = true
    return e
  }

  function simple() {
    const { at, text } = peek()
    if (accept("++") || accept("--")) return step(writable(postfix()), text, at)
    const to = binary(0), { text: op, at: place } = peek()
    if (accept("++") || accept("--")) return step(writable(to), op, at)
    const assign = op.match(/^(<<|>>|[-+*/%&|^]|)=$/)
    if (!assign || peek().kind !== "sign") {
      if (to.k !== "call") refuse(at, is("?") ? "a choice on its own does nothing" : "this line does nothing")
      return { s: "call", at, e: value(to) }
    }
    next++
    writable(to)
    let e = value()
    if (assign[1]) e = two(assign[1], to, e, place)
    if (e.type !== to.type) refuse(place, `${to.type.name} cannot hold ${e.type.name}`)
    return { s: "set", at, to, e }
  }
  const step = (to, sign, at) => {
    if (!/float|int/.test(to.type.base)) refuse(at, `'${sign}' does not take ${to.type.name}`)
    return { s: "set", at, to, e: two(sign[0], to, { k: "number", type: typeOf(to.type.base), at, value: 1 }, at) }
  }

  /** The variables of one declaration, after its type. */
  function variables(type, more = {}) {
    const found = [], shared = length(false)
    if (!(type.base in BASES || type.side)) refuse(peek().at, `a variable cannot be ${type.name}`)
    do {
      const { text: name, at, kind } = take()
      if (kind !== "name") refuse(at, `expected a name and found '${name}'`)
      let count = shared || length(false), e = null
      if (accept("=")) e = value()
      if (count < 0) count = e?.type.count ?? 0
      if (type.side && count) refuse(at, "Rend cannot draw arrays of matrices outside a browser")
      const whole = type.side ? type : typeOf(type.base, type.n, count)
      if (e && e.type !== whole) refuse(at, `${name} is ${whole.name} and cannot hold ${e.type.name}`)
      if (more.fixed && !e) refuse(at, `${name} is const and needs a value`)
      const known = more.fixed && e && /int/.test(whole.name) && !whole.count && whole.n === 1 ? constant(e) : undefined
      found.push({ s: "let", at, of: declare(name, whole, { ...more, known }, at), e })
    } while (accept(","))
    expect(";")
    return found
  }

  function declaration() {
    if (accept("const")) return variables(type(true), { fixed: true })
    const at = next, found = type()
    if (found && (peek().kind === "name" || is("["))) {
      // vec3[2](a, b) on its own is no declaration, and nobody writes it.
      return variables(found)
    }
    next = at
    return null
  }

  function scoped(read) {
    scopes.push(new Map())
    try { return read() } finally { scopes.pop() }
  }
  const condition = () => {
    const e = value()
    if (e.type !== BOOL) refuse(e.at, `a condition must be a bool and this is ${e.type.name}`)
    return e
  }

  /** Reads one statement into a list. `jumps` on a statement says that lanes may leave from inside it. */
  function statement() {
    const { at } = peek()
    if (accept(";")) return []
    if (is("{")) return [scoped(block)]
    if (accept("if")) {
      expect("(")
      const c = condition()
      expect(")")
      const a = scoped(() => group(statement())), b = accept("else") ? scoped(() => group(statement())) : null
      return [{ s: "if", at, c, a, b, jumps: a.jumps || Boolean(b?.jumps) }]
    }
    if (is("for") || is("while")) return [scoped(loop)]
    if (accept("return")) {
      const e = is(";") ? null : value()
      expect(";")
      if ((e?.type ?? VOID) !== inside.type) refuse(at, `${inside.name} returns ${inside.type.name} and not ${(e?.type ?? VOID).name}`)
      return [{ s: "return", at, e, jumps: true }]
    }
    for (const word of ["break", "continue"]) if (accept(word)) {
      expect(";")
      if (!loops) refuse(at, `${word} outside a loop`)
      return [{ s: word, at, jumps: true }]
    }
    if (accept("discard")) {
      expect(";")
      inside.discards = true
      return [{ s: "discard", at, jumps: true }]
    }
    const declared = declaration()
    if (declared) return declared
    const e = simple()
    expect(";")
    return [e]
  }
  const group = list => ({ s: "block", list, jumps: list.some(({ jumps }) => jumps) })
  function block() {
    expect("{")
    const list = []
    while (!is("}")) {
      if (peek() === end) refuse(end.at, "a '}' is missing")
      list.push(...statement())
    }
    next++
    return group(list)
  }

  function loop() {
    const { text, at } = take()
    let first = [], c = null, after = []
    expect("(")
    if (text === "for") {
      if (!accept(";")) { first = declaration() ?? [simple()]; if (first[0].s !== "let") expect(";") }
      if (!is(";")) c = condition()
      expect(";")
      if (!is(")")) do after.push(simple()); while (accept(","))
    } else c = condition()
    expect(")")
    loops++
    const body = scoped(() => group(statement()))
    loops--
    const leaves = ({ s, list = [], a, b, body }) => s === "return" || s === "discard" || [...list, a, b, body].some(inner => inner?.s && leaves(inner))
    return { s: "loop", at, first, c, after, body, jumps: leaves(body) }
  }

  function define(type, name, at) {
    const params = []
    if (is("void") && peek(1).text === ")") next++
    if (!is(")")) do {
      accept("const")
      const way = ["in", "out", "inout"].find(accept) ?? "in", of = typeOfParam(), { text, at: place, kind } = is(",") || is(")") ? { text: "", at: peek().at, kind: "name" } : take()
      if (kind !== "name") refuse(place, `expected a name and found '${text}'`)
      if (length(true)) refuse(place, "Rend cannot draw arrays as parameters outside a browser")
      if (way !== "in" && of === SAMPLER) refuse(place, "a sampler2D can only go in")
      params.push({ name: text, type: of, out: way !== "in", into: way !== "out", at: place })
    } while (accept(","))
    expect(")")
    const known = functions.get(name) ?? [], alike = known.find(other => other.params.length === params.length && other.params.every(({ type }, i) => type === params[i].type))
    const writes = params.some(({ out }) => out)
    if (alike?.body || Object.hasOwn(BUILTINS, name) || named.has(name)) refuse(at, `${name} is defined twice`)
    if (alike && (alike.type !== type || alike.params.some(({ out, into }, i) => out !== params[i].out || into !== params[i].into))) refuse(at, `${name} differs from its announcement at ${alike.at}`)
    inside = Object.assign(alike ?? { name }, { type, params, at, writes, discards: false, calls: [] })
    if (!alike) functions.set(name, [...known, inside])
    if (accept(";")) { inside = null; return }
    scoped(() => {
      for (const param of params) param.of = declare(param.name || " " + params.indexOf(param), param.type, {}, param.at)
      inside.body = block()
    })
    // Calls that came before this were read without knowing it.
    if (alike && inside.writes !== writes) refuse(at, `${name} changes something outside itself, so it cannot be announced. Move the function up instead`)
    inside = null
  }
  /** Checks what the calls of a function lead to, and lets it inherit what they do. */
  function settle(own, path = []) {
    if (own.settled) return
    for (const { at, to } of own.calls) {
      if (!to.body) refuse(at, `${to.name} is announced and never written`)
      if (to === own || path.includes(to)) refuse(at, `${to.name} calls itself`)
      settle(to, [...path, own])
      own.discards ||= to.discards
    }
    own.settled = true
  }
  const typeOfParam = () => { const found = type(true); return found !== VOID ? found : refuse(peek().at, `a parameter cannot be ${found.name}`) }

  // ---- The file ----

  for (const [name, text] of Object.entries(host)) if (/^gl_/.test(name)) {
    const variable = { name, type: named.get(text), fixed: true, written: false, global: true, host: true }
    scopes[0].set(name, variable)
    if (name === "gl_Position") variable.fixed = false
    globals.push({ s: "host", of: variable })
  }
  while (peek() !== end) {
    const { at, text } = peek()
    if (accept(";")) continue
    if (accept("precision")) { next++; type(true); expect(";"); continue }
    if (is("const")) { globals.push(...declaration().map(one => { one.of.global = true; return one })); continue }
    // A vertex buffer of four-word records. This layout has the same stride in std140 and Metal.
    if (uniformBlock && accept("layout")) {
      expect("("); expect("std140"); expect(")"); expect("uniform"); expect(uniformBlock.name); expect("{")
      expect("uvec4"); expect(uniformBlock.member); expect("[")
      if (constant(expression()) !== uniformBlock.count) refuse(at, `${uniformBlock.member} needs ${uniformBlock.count} entries`)
      expect("]"); expect(";"); expect("}"); expect(";")
      const of = declare(uniformBlock.member, typeOf("uint", 4, uniformBlock.count), { fixed: true, global: true, host: true, buffer: true }, at)
      globals.push({ s: "host", of })
      continue
    }
    const flat = accept("flat") || accept("smooth")
    if (is("uniform") || is("in") || is("out")) {
      const way = take().text, of = type(true)
      do {
        const { text: name, at: place } = take()
        if (host[name] !== of.name && !(open && way === "out" && !host[name]) || is("[")) refuse(place, host[name] ? `${name} must be ${host[name]}` : `the host has no ${way === "uniform" ? "uniform" : "value"} called ${name}`)
        const variable = declare(name, of, { fixed: way !== "out", out: way === "out", global: true, host: true, flat: text === "flat" }, place)
        globals.push({ s: "host", of: variable })
      } while (accept(","))
      expect(";")
      continue
    }
    if (flat) refuse(at, `expected in or out after ${text}`)
    const of = type(true), { text: name, at: place } = take()
    if (accept("(")) define(of, name, place)
    else refuse(place, `Rend cannot draw a variable outside every function, such as ${name}, outside a browser. Make it const or pass it on`)
  }
  const main = functions.get("main")?.[0]
  if (!main || main.params.length || main.type !== VOID) refuse(end.at, "there is no void main()")
  const all = [...functions.values()].flat().filter(({ body }) => body)
  all.forEach(own => settle(own))
  return { main, globals, functions: all }
}

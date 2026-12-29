// Writes a vertex and a fragment shader in Metal's language from the tree that glsl.mjs reads, so that a Mac draws from
// the same GLSL as a browser. What has no faithful translation is refused with its line.
//
// Each shader becomes a struct whose members are the uniforms, inputs, outputs and pictures, and whose functions are
// those of the shader. So every function reaches what GLSL lets it reach. Every name gets a number, because names such as
// `half` and `metal` have a meaning in Metal, and because `float x = x;` there reads the new x.
import { readShader, Refused, typeNamed, typeOf } from "./glsl.mjs"

const refuse = (at, message) => { throw new Refused(`${at}: ${message}`) }

const PRELUDE = `#include <metal_stdlib>
using namespace metal;
struct Picture { texture2d<float> pixels; sampler how; };
template <typename T> T rend_mod(T a, T b) { return a - b * floor(a / b); }
// Metal leaves edges in falling order open. GLSL does too, but every browser works out this.
template <typename T> T rend_smoothstep(T a, T b, T x) { T t = clamp((x - a) / (b - a), T(0), T(1)); return t * t * (T(3) - T(2) * t); }
template <typename M> M rend_over(M m, float by) { return m * (1.0f / by); }
template <typename T, int N> matrix<T, N, N> rend_over(matrix<T, N, N> m, matrix<T, N, N> by) {
    for (int i = 0; i < N; i++) m[i] /= by[i];
    return m;
}
`

const BASES = { float: "float", int: "int", uint: "uint", bool: "bool" }
function named({ base, n, side, count }) {
  if (base === "void") return "void"
  if (base === "sampler2D") return "Picture"
  const one = side ? `float${side}x${side}` : BASES[base] + (n > 1 ? n : "")
  return count ? `array<${one}, ${count}>` : one
}

const COMPARE = { lessThan: "<", lessThanEqual: "<=", greaterThan: ">", greaterThanEqual: ">=", equal: "==", notEqual: "!=" }
const RENAMED = { inversesqrt: "rsqrt", roundEven: "rint", dFdx: "dfdx", mod: "rend_mod", smoothstep: "rend_smoothstep" }

/** The struct of one shader, as text, and the names of its members. */
function shader(name, { main, globals, functions }) {
  const names = new Map()
  const nameOf = of => {
    if (!names.has(of)) names.set(of, `${of.name.trim()}_${names.size}`)
    return names.get(of)
  }
  let lines = [], indent = "    ", known = true
  const put = text => lines.push(indent + text)

  // ---- Expressions ----

  /** `e` with every number turned into `base`. */
  const as = (e, base) => e.type.base === base ? value(e) : `${named(typeOf(base, e.type.n))}(${value(e)})`
  /** `e` as `type`, where one number stands for all of a vector. */
  const wide = (e, type) => e.type === type ? value(e) : `${named(type)}(${value(e)})`

  function number({ type: { base }, value: v }) {
    if (base === "bool") return v ? "true" : "false"
    if (base === "uint") return `${v >>> 0}u`
    if (base === "int") return (v | 0) < 0 ? `int(${v >>> 0}u)` : String(v)
    if (!Number.isFinite(v)) return "INFINITY"
    return (/[.e]/.test(String(v)) ? v : `${v}.0`) + "f"
  }

  function two({ op, a, b, type, at }) {
    const [x, y] = [value(a), value(b)]
    if (type.side && op === "/") return a.type.side ? `rend_over(${x}, ${y})` : refuse(at, "Metal cannot divide by a matrix")
    if (op === "^^") return `(${x} != ${y})`
    if (op === "==" || op === "!=") return a.type.n === 1 ? `(${x} ${op} ${y})` : `${op === "==" ? "all" : "any"}(${x} ${op} ${y})`
    const by = op === "<<" || op === ">>" ? wide(b, a.type) : y
    // GLSL wraps around, while an int that overflows has no meaning in Metal.
    if (type.base === "int" && /^([-+*]|<<)$/.test(op)) {
      const whole = named(typeOf("uint", type.n))
      return `${named(type)}(${whole}(${x}) ${op} ${whole}(${by}))`
    }
    return `(${x} ${op} ${by})`
  }

  function make({ type, args, at }) {
    if (type.side) {
      // Metal takes whole columns.
      const columns = [], { side } = type
      let column = [], filled = 0
      for (const arg of args) {
        column.push(as(arg, "float"))
        filled += arg.type.n
        if (filled > side) refuse(at, `Metal needs whole columns for ${type.name}`)
        if (filled === side) { columns.push(`float${side}(${column.join(", ")})`); column = []; filled = 0 }
      }
      return `${named(type)}(${columns.join(", ")})`
    }
    if (args.length === 1 && args[0].type.n === 1) return `${named(type)}(${value(args[0])})`
    let left = type.n
    const parts = args.map(arg => {
      const kept = Math.min(left, arg.type.n), whole = as(arg, type.base)
      left -= kept
      return kept < arg.type.n ? `${whole}.${"xyzw".slice(0, kept)}` : whole
    })
    return parts.length === 1 ? parts[0] : `${named(type)}(${parts.join(", ")})`
  }

  function built({ name, args, type, at }) {
    const [a, b] = args, n = a.type.n, one = n === 1
    if (Object.hasOwn(COMPARE, name)) return `(${value(a)} ${COMPARE[name]} ${value(b)})`
    if (/Bits/.test(name)) return `as_type<${named(type)}>(${value(a)})`
    // Metal knows these for vectors alone.
    if (one && name === "length") return `abs(${value(a)})`
    if (one && name === "distance") return `abs(${value(a)} - ${value(b)})`
    if (one && name === "dot") return `(${value(a)} * ${value(b)})`
    if (one && name === "normalize") return `sign(${value(a)})`
    switch (name) {
      case "not": return `(!${value(a)})`
      case "any": case "all": return `${name}(${value(a)})`
      case "radians": return `(${value(a)} * 0.017453292519943295f)`
      case "degrees": return `(${value(a)} * 57.29577951308232f)`
      case "atan": if (b) return `atan2(${value(a)}, ${value(b)})`; break
      case "sign": if (type.base === "int") return `clamp(${value(a)}, ${named(type)}(-1), ${named(type)}(1))`; break
      case "mix": if (args[2].type.base === "bool") return `select(${args.map(value).join(", ")})`; break
      case "reflect": if (one) refuse(at, "Metal cannot reflect one number"); break
      case "dFdy": return `(-dfdy(${value(a)}))` // rows count from the top there
    }
    const alike = ["mod", "min", "max", "clamp", "mix", "step", "smoothstep"].includes(name)
    return `${RENAMED[name] ?? name}(${args.map(arg => alike ? wide(arg, type) : value(arg)).join(", ")})`
  }

  function sample({ name, of, a, b }) {
    const picture = nameOf(of)
    if (name === "textureSize") return `int2(${picture}.pixels.get_width(), ${picture}.pixels.get_height())`
    if (name === "texelFetch") return `${picture}.pixels.read(uint2(${value(a)}))`
    const level = b ? `, level(${value(b)})` : main.stage === "Vertex" ? ", level(0.0f)" : ""
    return `${picture}.pixels.sample(${picture}.how, ${value(a)}${level})`
  }

  /** A call that changes its arguments. GLSL hands over copies and puts them back, which also allows p.xz. */
  function change({ to, args, type, at }) {
    if (!known) refuse(at, `Metal cannot call ${to.name} here, since it changes something. Give it a line of its own before the loop or in it`)
    const back = [], given = args.map((arg, i) => {
      const { out, into, type } = to.params[i]
      if (!out) return value(arg)
      const kept = `kept_${names.size}`
      names.set({}, kept)
      put(`${named(type)} ${kept} = ${into ? value(arg) : "{}"};`)
      back.push(`${place(arg)} = ${kept};`)
      return kept
    })
    const call = `${nameOf(to)}(${given.join(", ")})`, result = `kept_${names.size}`
    if (type.base === "void") put(call + ";")
    else { names.set({}, result); put(`${named(type)} ${result} = ${call};`) }
    back.forEach(put)
    return type.base === "void" ? "" : result
  }

  function value(e) {
    switch (e.k) {
      case "number": return number(e)
      case "name": case "sampler": return nameOf(e.of)
      case "two": return two(e)
      case "one": return e.type.base === "int" && e.op === "-" ? `${named(e.type)}(0u - ${named(typeOf("uint", e.type.n))}(${value(e.a)}))` : `(${e.op}${value(e.a)})`
      case "choose": return `(${value(e.c)} ? ${value(e.a)} : ${value(e.b)})`
      case "pick": return `${value(e.a)}.${e.picks.map(pick => "xyzw"[pick]).join("")}`
      case "item": {
        // A browser never reads outside, so hold the index inside.
        const { count, side, n } = e.a.type
        return `${value(e.a)}[${e.known ?? `clamp(int(${value(e.index)}), 0, ${(count || side || n) - 1})`}]`
      }
      case "make": return make(e)
      case "diagonal": return `${named(e.type)}(${value(e.args[0])})`
      case "array": return `${named(e.type)}{${e.args.map(value).join(", ")}}`
      case "call": return e.to.writes ? change(e) : `${nameOf(e.to)}(${e.args.map(value).join(", ")})`
      case "built": return built(e)
      case "sample": return sample(e)
    }
  }

  /** Something that can be assigned to. Metal takes one swizzle and no index after it. */
  function place(e) {
    if (e.k !== "name" && e.a.k === "pick") {
      const { a, picks } = e.a
      if (e.k === "item" && e.known === undefined) refuse(e.at, "Metal cannot change one part of a swizzle chosen by an index")
      return place({ ...e, k: "pick", a, picks: e.k === "pick" ? e.picks.map(pick => picks[pick]) : [picks[e.known]] })
    }
    return e.k === "name" ? value(e) : value({ ...e, a: { k: "name", of: { name: "" }, ...e.a } })
  }

  // ---- Statements ----

  const within = list => {
    indent += "    "
    list.forEach(statement)
    indent = indent.slice(4)
  }
  const set = ({ s, to, e }) => s === "call" ? value(e) : `${place(to)} = ${value(e)}`

  function statement(one) {
    switch (one.s) {
      case "let": return put(`${named(one.of.type)} ${nameOf(one.of)} = ${one.e ? value(one.e) : "{}"};`)
      case "set": case "call": { const text = set(one); return text && put(text + ";") }
      case "return": return put(one.e ? `return ${value(one.e)};` : "return;")
      case "break": case "continue": return put(one.s + ";")
      case "discard": put("discard_fragment();"); return put(returns.base === "void" ? "return;" : "return {};")
      case "block": put("{"); within(one.list); return put("}")
      case "if":
        put(`if (${value(one.c)}) {`); within(one.a.list)
        if (one.b) { put("} else {"); within(one.b.list) }
        return put("}")
      case "loop": {
        put("{")
        within([...one.first, { s: "turns", one }])
        return put("}")
      }
      case "turns": {
        const { c, after, body } = one.one
        known = false
        const head = `for (; ${c ? value(c) : ""}; ${after.map(set).join(", ")}) {`
        known = true
        put(head); within(body.list)
        return put("}")
      }
    }
  }

  let returns
  const members = []
  for (const { s, of, e } of globals) {
    const type = of.buffer ? "device const uint4 *" : named(of.type)
    members.push(`    ${type} ${nameOf(of)}${s === "let" ? ` = ${value(e)}` : ""};`)
  }
  for (const own of functions) {
    returns = own.type
    put(`${named(own.type)} ${nameOf(own)}(${own.params.map(({ of, type, out }) => `${out ? "thread " : ""}${named(type)} ${out ? "&" : ""}${nameOf(of)}`).join(", ")}) {`)
    within(own.body.list)
    put("}")
  }
  return { text: `struct ${name} {\n${[...members, ...lines].join("\n")}\n};\n`, main: nameOf(main), nameOf }
}

/**
 * Translates both shaders, each a list of { file, text }. The host supplies `attributes` and `uniforms`, each a map
 * from names to types, and `samplers`, a list of names. Attributes and textures count from 0 in that order, and the
 * uniforms are the struct in buffer 0 of both functions, rend_vertex and rend_fragment. With `height` that struct ends
 * with the height of the target as a float, and the fragment shader may use gl_FragCoord. A vertex `block` of
 * uvec4 entries borrows buffer 2, after the uniforms and the attributes.
 */
export function metalShaders({ vertex, fragment, attributes, uniforms, samplers, height = false, block }) {
  const pictures = Object.fromEntries(samplers.map(name => [name, "sampler2D"])), levels = true
  const vert = readShader(vertex, { gl_VertexID: "int", gl_Position: "vec4", ...attributes, ...uniforms, ...pictures }, { levels, open: true, block })
  const outputs = vert.globals.map(({ of }) => of).filter(({ out }) => out), varyings = Object.fromEntries(outputs.map(({ name, type }) => [name, type]))
  const frag = readShader(fragment, { ...(height && { gl_FragCoord: "vec4" }), oColor: "vec4", ...uniforms, ...pictures,
    ...Object.fromEntries(outputs.map(({ name, type }) => [name, type.name])) }, { levels })
  for (const { of } of frag.globals) {
    const output = outputs.find(({ name }) => name === of.name)
    if (output && output.flat !== of.flat) throw new Refused(`${fragment[0].file}: ${of.name} must be ${output.flat ? "flat" : "smooth"}, as in ${vertex[0].file}`)
  }
  if (!frag.globals.some(({ of }) => of.name === "oColor")) throw new Refused(`${fragment[0].file}: there is no out vec4 oColor`)

  vert.main.stage = "Vertex"
  const first = shader("Vertex", vert), second = shader("Fragment", frag)
  const fields = (list, mark = () => "") => list.map(([name, type], i) => `    ${named(type)} host_${name}${mark(name, i)};\n`).join("")
  const known = map => Object.entries(map).map(([name, text]) => [name, typeNamed(text)])
  // Fills the members that the host supplies.
  const fill = ({ globals }, { nameOf }, from) => globals.filter(({ s, of }) => s === "host" && from(of.name)).map(({ of }) => `    run.${nameOf(of)} = ${from(of.name)};\n`).join("")
  const shared = name => Object.hasOwn(uniforms, name) ? `host.host_${name}` : samplers.includes(name) ? `{texture${samplers.indexOf(name)}, sampler${samplers.indexOf(name)}}` : null
  const parameters = samplers.map((_, i) => `, texture2d<float> texture${i} [[texture(${i})]], sampler sampler${i} [[sampler(${i})]]`).join("")
  const buffer = vert.globals.find(({ of }) => of.buffer)?.of
  const position = vert.globals.find(({ of }) => of.name === "gl_Position").of

  return `${PRELUDE}
struct Uniforms {
${fields(known(uniforms))}${height ? "    float host_height;\n" : ""}};
struct Attributes {
${fields(known(attributes), (_, i) => ` [[attribute(${i})]]`)}};
struct Varyings {
    float4 position [[position]];
${fields(Object.entries(varyings), (_, i) => outputs[i].flat ? " [[flat]]" : "")}};

// A build can compile either stage alone, each with its own rules for arithmetic.
#ifndef REND_ONLY_FRAGMENT
${first.text}
vertex Varyings rend_vertex(Attributes in [[stage_in]], uint index [[vertex_id]], constant Uniforms &host [[buffer(0)]]${buffer ? ", device const uint4 *records [[buffer(2)]]" : ""}${parameters}) {
    Vertex run;
${fill(vert, first, name => name === buffer?.name ? "records" : name === "gl_VertexID" ? "int(index)" : Object.hasOwn(attributes, name) ? `in.host_${name}` : shared(name))}    run.${first.main}();
    float4 at = run.${first.nameOf(position)};
    // Metal counts depth from 0 and GL from -1.
    return {float4(at.xy, (at.z + at.w) * 0.5f, at.w)${outputs.map(of => `, run.${first.nameOf(of)}`).join("")}};
}
#endif

#ifndef REND_ONLY_VERTEX
${second.text}
fragment float4 rend_fragment(Varyings in [[stage_in]], constant Uniforms &host [[buffer(0)]]${parameters}) {
    Fragment run;
${fill(frag, second, name => name === "gl_FragCoord" ? "float4(in.position.x, host.host_height - in.position.y, in.position.zw)" : Object.hasOwn(varyings, name) ? `in.host_${name}` : shared(name))}    run.${second.main}();
    return run.${second.nameOf(frag.globals.find(({ of }) => of.name === "oColor").of)};
}
#endif
`
}

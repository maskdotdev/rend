// Names the numbers in a typed world and answers questions about them. The names, types and places come from
// the C header that the compiler writes, read by layouts in world.mjs. A name is what the rules would say,
// such as hearts or lights[3].y.

const readers = {
  bool: (view, at) => view.getUint8(at) !== 0,
  int8_t: (view, at) => view.getInt8(at), uint8_t: (view, at) => view.getUint8(at),
  int16_t: (view, at) => view.getInt16(at, true), uint16_t: (view, at) => view.getUint16(at, true),
  int32_t: (view, at) => view.getInt32(at, true), uint32_t: (view, at) => view.getUint32(at, true),
  int64_t: (view, at) => view.getBigInt64(at, true), uint64_t: (view, at) => view.getBigUint64(at, true),
  float: (view, at) => view.getFloat32(at, true), double: (view, at) => view.getFloat64(at, true),
}

/** A view of a world's words that the fields can read. */
export const viewOf = words => new DataView(words.buffer, words.byteOffset, words.byteLength)

/**
 * Every number of a world in memory order, as { path, kind, read(view) }. With `most`, an array shows only that
 * many entries and `left` counts the others by the name of their array. `facts` are those of export.json, which name what a
 * rend.Server holds: server.goods[3][1] is a word of the fourth row, and reads as undefined while the list is shorter.
 */
export function readFields(type, most = Infinity, facts = []) {
  const fields = [], left = {}
  /** Whether a world was built with these facts. An older one keeps the names of its memory. */
  function told({ name, fields }) {
    const long = what => fields.find(field => field.name === what)?.counts[0]
    return name === "rend_Server" && facts.length > 0 && long("counts") === facts.length && long("words") === facts.reduce((sum, { rows, wide }) => sum + (rows || 1) * wide, 0)
  }
  function server(type, at, path) {
    const kind = "uint32_t", place = name => at + type.fields.find(field => field.name === name).at, word = at => view => view.getUint32(at, true)
    let words = place("words"), order = place("order")
    for (const field of type.fields.filter(({ counts }) => !counts.length)) entries(field.type, field.counts, at + field.at, `${path}.${field.name}`)
    for (const [k, { name, rows, wide }] of facts.entries()) {
      const own = `${path}.${name}`, from = words, places = order, count = word(place("counts") + 4 * k), across = Math.min(wide, most)
      if (rows) fields.push({ path: own + ".count", kind, read: count }, { path: own + ".total", kind, read: word(place("totals") + 4 * k) })
      for (let i = 0; i < Math.min(rows || 1, most); i++) for (let j = 0; j < across; j++) {
        fields.push(rows ? { path: `${own}[${i}][${j}]`, kind, read: view => i < count(view) ? view.getUint32(from + 4 * (view.getUint16(places + 2 * i, true) * wide + j), true) : undefined }
          : { path: `${own}[${j}]`, kind, read: word(from + 4 * j) })
      }
      if (rows > most) left[own] = rows - most
      if (!rows && wide > most) left[own] = wide - most
      words += 4 * (rows || 1) * wide
      order += 2 * (rows + rows % 2)
    }
  }
  function add(type, at, path) {
    if (type.fields && told(type)) return server(type, at, path)
    if (!type.fields) {
      const read = readers[type.kind]
      fields.push({ path, kind: type.kind, read: view => read(view, at) })
      return
    }
    for (const field of type.fields) entries(field.type, field.counts, at + field.at, path + (path && ".") + field.name)
  }
  function entries(type, [count, ...inner], at, path) {
    if (count === undefined) return add(type, at, path)
    const size = inner.reduce((a, b) => a * b, type.size)
    for (let i = 0; i < Math.min(count, most); i++) entries(type, inner, at + i * size, `${path}[${i}]`)
    if (count > most) left[path] = count - most
  }
  add(type, 0, "")
  return { fields, left }
}

/** A field's value as JSON can hold it. A 64-bit number too large for JSON becomes text, and a float the shortest
 *  number that means the same to the field. */
export function plain(value, kind) {
  if (value === undefined) return null // a row that is not there
  if (typeof value === "bigint") return Number.isSafeInteger(Number(value)) ? Number(value) : String(value)
  if (typeof value !== "number") return value
  if (!Number.isFinite(value)) return String(value)
  for (let digits = 1; kind === "float" && digits < 10; digits++) {
    const short = Number(value.toPrecision(digits))
    if (Math.fround(short) === value) return short
  }
  return value
}

const bare = path => path.replace(/\[[^\]]*\]/g, "")

function distance(a, b) {
  let row = [...b, 0].map((_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]))
    row = next
  }
  return row[b.length]
}

function unknown(fields, name) {
  const within = fields.filter(({ path }) => bare(path) === bare(name) || bare(path).startsWith(bare(name) + "."))
  if (within.length) return Error(`World has no ${name}. The names run from ${within[0].path} to ${within.at(-1).path}`)
  const names = new Set()
  for (const { path } of fields) bare(path).split(".").forEach((_, i, parts) => names.add(parts.slice(0, i + 1).join(".")))
  const [near] = [...names].map(known => [distance(bare(name).toLowerCase(), known.toLowerCase()), known]).sort(([a], [b]) => a - b)
  const top = [...names].filter(known => !known.includes("."))
  return Error(`World has no field '${name}'. ` + (near[0] <= Math.max(1, name.length / 3) ? `Did you mean ${near[1]}? ` : "") +
    `It has ${top.slice(0, 40).join(", ")}${top.length > 40 ? ` and ${top.length - 40} more` : ""}`)
}

/**
 * The fields a pattern names, in memory order. A comma separates names. The name of a struct or an array stands for
 * everything in it, and * for any one name or index, as in lights[*].y.
 */
export function select(fields, pattern) {
  const found = new Set()
  for (const name of pattern.split(",").map(part => part.trim())) {
    const text = name.split("*").map(part => part.replace(/[.[\]\\^$+?(){}|]/g, "\\$&")).join("[^.[\\]]*")
    const match = new RegExp(`^${text}(?![^.[])`)
    let any = false
    if (name) for (const field of fields) if (match.test(field.path)) { found.add(field); any = true }
    if (!any) throw name ? unknown(fields, name) : Error("Name a field, or several with commas between them")
  }
  return fields.filter(field => found.has(field))
}

const compare = {
  "==": (a, b) => a == b, "!=": (a, b) => a != b, // a bool equals 1 and a 64-bit integer equals an ordinary one
  "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b, ">=": (a, b) => a >= b,
}
const grammar = "Compare a field with a number or a field using ==, !=, <, <=, > or >=, or write 'FIELD changed'. Join them with and, which binds first, or or"

/**
 * Reads a condition such as "hearts < 3 and speed changed". Returns the fields it compares and holds(view, before),
 * where `before` is a view of the tick before, or null at the start. Nothing in the text ever runs as code.
 */
export function condition(fields, text) {
  const token = /\s*(?:(-?\d+(?:\.\d+)?)(?![\w.])|([A-Za-z_]\w*(?:\[\d+\]|\.[A-Za-z_]\w*)*)|([=!<>]=|[<>])|$)/y, tokens = []
  while (token.lastIndex < text.length) {
    const from = token.lastIndex, found = token.exec(text)
    if (!found) throw Error(`Cannot read the condition at '${text.slice(from).trim()}'. ${grammar}`)
    const [, number, name, sign] = found
    if (number ?? name ?? sign) tokens.push({ number, name, sign })
  }
  let next = 0
  const used = new Set(), fail = () => { throw Error(`Cannot read the condition '${text}'. ${grammar}`) }
  const word = name => tokens[next]?.name === name && ++next > 0

  function operand() {
    const { number, name } = tokens[next++] ?? fail()
    if (number !== undefined) {
      const value = Number(number)
      return { value: Number.isInteger(value) && !Number.isSafeInteger(value) ? BigInt(number) : value }
    }
    if (name === undefined) fail()
    if (name === "true" || name === "false") return { value: name === "true" }
    return { name, list: select(fields, name) }
  }
  function single({ name, list }) {
    if (list.length > 1) throw Error(`${name} holds ${list.length} numbers. Compare one of them, such as ${list[0].path}`)
    used.add(list[0])
    return list[0]
  }
  function term() {
    const a = operand()
    if (a.list && word("changed")) {
      for (const field of a.list) used.add(field)
      return (view, before) => before !== null && a.list.some(({ read }) => !Object.is(read(view), read(before)))
    }
    const test = compare[tokens[next++]?.sign] ?? fail(), b = operand()
    if (!a.list && !b.list) throw Error(`'${text}' compares two numbers. Name a field`)
    // 0.1 in the text means the nearest value that the field can hold.
    const side = (own, other) => {
      if (own.list) return single(own).read
      const value = typeof own.value === "number" && single(other).kind === "float" ? Math.fround(own.value) : own.value
      return () => value
    }
    const left = side(a, b), right = side(b, a)
    return view => test(left(view), right(view))
  }
  const all = (part, joint, method) => {
    const parts = [part()]
    while (word(joint)) parts.push(part())
    return parts.length === 1 ? parts[0] : (view, before) => parts[method](holds => holds(view, before))
  }
  const holds = all(() => all(term, "and", "every"), "or", "some")
  if (next < tokens.length) fail()
  return { holds, fields: [...used] }
}

/** The names of held keys, in a form that --keys takes back. */
export function keyNames({ controls = {}, bindings = {} }, mask) {
  const names = []
  let left = mask
  for (const [name, bits] of [...Object.entries(controls), ...Object.entries(bindings)]) {
    if (!bits || (left & bits) !== bits) continue
    names.push(name)
    left &= ~bits
  }
  return left ? String(mask) : names.join("+") || "none"
}

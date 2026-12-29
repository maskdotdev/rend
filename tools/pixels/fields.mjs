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
 * many entries and `left` counts the others by the name of their array. `facts` are those that the world was built with.
 * They name what a rend.Server holds: server.goods[3][1] is a word of the fourth row, and undefined while the list is shorter.
 */
export function readFields(type, most = Infinity, facts = []) {
  const fields = [], left = {}
  function server(type, at, path) {
    const kind = "uint32_t", place = name => at + type.fields.find(field => field.name === name).at, word = at => view => view.getUint32(at, true)
    let words = place("words"), order = place("order")
    for (const field of type.fields.filter(({ counts }) => !counts.length)) entries(field.type, field.counts, at + field.at, `${path}.${field.name}`)
    for (const [k, { name, rows, wide }] of facts.entries()) {
      const own = `${path}.${name}`, count = place("counts") + 4 * k, across = Math.min(wide, most)
      fields.push({ path: own + ".count", kind, read: word(count) })
      if (rows) fields.push({ path: own + ".total", kind, read: word(place("totals") + 4 * k) })
      for (let i = 0; i < Math.min(rows || 1, most); i++) for (let j = 0; j < across; j++) {
        const slot = order + 2 * i, column = words + 4 * j, step = 4 * wide
        fields.push(rows ? { path: `${own}[${i}][${j}]`, kind, read: view => i < view.getUint32(count, true) ? view.getUint32(column + step * view.getUint16(slot, true), true) : undefined }
          : { path: `${own}[${j}]`, kind, read: word(column) })
      }
      if (rows > most) left[own] = rows - most
      if (!rows && wide > most) left[own] = wide - most
      words += 4 * (rows || 1) * wide
      order += 2 * (rows + rows % 2)
    }
  }
  function add(type, at, path) {
    if (type.name === "rend_Server" && facts.length) return server(type, at, path)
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

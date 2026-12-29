// Reads the layout of a typed world from the header that the compiler wrote. The build has its own reader in
// tools/export/projects/src/typed.blood, and the checks compare the two.

/** Reads the structs in a header the compiler wrote. A type it does not know gets no layout. */
export function layouts(header) {
  const types = new Map([["bool", 1], ["float", 4], ["double", 8]].map(([name, size]) => [name, { size, kind: name }]))
  for (const bits of [8, 16, 32, 64]) for (const sign of ["", "u"]) types.set(`${sign}int${bits}_t`, { size: bits / 8, kind: `${sign}int${bits}_t` })
  const number = (what, name) => Number(header.match(new RegExp(`_Static_assert\\(${what}\\(${name}\\) == (\\d+)`))?.[1])
  for (const [, alias, name] of header.matchAll(/^typedef (\w+) (\w+);$/gm)) if (types.has(alias)) types.set(name, { ...types.get(alias), choice: true })
  for (const [, body, name] of header.matchAll(/^typedef struct \w+ \{\n([^}]*)\} (\w+);$/gm)) {
    const fields = [], size = number("sizeof", name), align = number("_Alignof", name)
    let at = 0, known = size > 0 && align > 0, most = 1
    for (const line of body.trim().split("\n")) {
      const [, type, field, lengths] = line.trim().match(/^(\w+) (\w+)((?:\[\d+\])*);$/) ?? []
      const found = types.get(type)
      if (!found) { known = false; break }
      const step = found.align ?? found.size, counts = [...lengths.matchAll(/\d+/g)].map(Number)
      at = Math.ceil(at / step) * step
      most = Math.max(most, step)
      fields.push({ name: field, at, type: found, counts })
      at += found.size * counts.reduce((a, b) => a * b, 1)
    }
    // The compiler's own numbers decide whether this was read correctly.
    if (known && most === align && Math.ceil(at / align) * align === size) types.set(name, { name, size, align, fields })
  }
  return types
}

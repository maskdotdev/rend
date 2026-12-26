// Checks that every byte of a typed world belongs to the game. Hosts hash, copy and compare worlds as plain
// memory, so a byte nobody writes would make two equal runs look different.
import { createHash } from "node:crypto"

const ONE = 1, OUTPUT_WORDS = 16, SCRIPTED = 3
export const NOTES = 32 // words a bot may keep, the same as rend.play.NOTES
export const FRAME = 12328 // words of one drawn frame, rend.play.FRAME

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
    if (known && most === align && Math.ceil(at / align) * align === size) types.set(name, { size, align, fields })
  }
  return types
}

/** Names the field that holds a byte, or the one a gap follows. */
export function locate(type, byte) {
  let path = "", after = "", at = byte
  for (;;) {
    if (!type.fields) return { field: path }
    const field = type.fields.findLast(field => field.at <= at)
    let size = field.type.size * field.counts.reduce((a, b) => a * b, 1)
    at -= field.at
    after = path + (path && ".") + field.name
    if (at >= size) return { after }
    path = after
    for (const count of field.counts) {
      size /= count
      path += `[${Math.floor(at / size)}]`
      at %= size
    }
    type = field.type
  }
}

/**
 * What a host may know about a World without running it. `words` is its size and `fields` the word and type of
 * each number at its top level. `layout` changes with the name, type or place of any field. A session must never
 * move into a world with another layout, even one of the same size.
 */
export function describeWorld(name, header, size) {
  const types = header.slice(header.indexOf('extern "C"'), header.search(/^extern \w+ rend_/m)).replaceAll(name + "_", "")
  const body = types.match(new RegExp(`^typedef struct \\w+ \\{\\n([^}]*)\\} World;$`, "m"))?.[1] ?? ""
  const simple = new Map([...body.matchAll(/^ +(u?int32_t|float) (\w+);$/gm)].map(([, type, field]) => [field, type]))
  const fields = (layouts(header).get(name + "_World")?.fields ?? []).filter(({ name }) => simple.has(name))
  return { words: size / 4, layout: createHash("sha256").update(types).digest("hex").slice(0, 16),
    fields: Object.fromEntries(fields.map(({ name, at }) => [name, [at / 4, simple.get(name)]])) }
}

// Blood refuses a bool that is not 0 or 1 and an enum without that value, so dirty memory needs a legal one.
function dirty(bytes, type, at = 0) {
  if (!type?.fields) {
    bytes.fill(type?.choice ? 0 : 1, at, type ? at + type.size : undefined)
    bytes[at] = 1
    return
  }
  for (const { at: from, type: inner, counts } of type.fields) {
    for (let i = counts.reduce((a, b) => a * b, 1); i--;) dirty(bytes, inner, at + from + i * inner.size)
  }
}

/**
 * Plays the same runs in memory filled with zeros and again in memory where every byte is 1, and compares every byte
 * after each tick. Throws a sentence that names the field. `header` is the one written with the module. Returns
 * the size of the world in bytes.
 */
export async function checkWorld(project, bytes, header) {
  const { name, keys, policies } = project, type = layouts(header).get(name + "_World")
  const fail = message => { throw Error(`${project.home}: ${message}`) }
  if (type) {
    for (let byte = 0; byte < type.size; byte++) {
      const { after } = locate(type, byte)
      if (after) fail(`World has padding after ${after}, at byte ${byte}. Padding can hold anything and is part of the hash. ` +
        "Store the smaller field as u32, or put fields of the same size next to each other.")
    }
  }

  const { instance: { exports: game } } = await WebAssembly.instantiate(bytes, {})
  game.__wasm_call_ctors()
  const size = game.rend_size() >>> 0
  if (!size || size % 4) fail(`World has ${size} bytes. It needs a multiple of 4, for example one u32.`)
  const sides = ["zeros", "ones"].map(fill => {
    const [run, output, notes] = [size, OUTPUT_WORDS * 4, NOTES * 4].map(count => game.blood_alloc(count, 16) >>> 0)
    if (!run || !output || !notes) fail("the world does not fit in memory")
    return { fill, run, output, notes }
  })
  const view = (at, count) => new Uint8Array(game.memory.buffer, at, count)
  function call(side, when, name, ...args) {
    try { return game[name](...args) >>> 0 }
    catch {
      fail(`${when} trapped in memory full of ${side.fill}.` +
        (side.fill === "ones" ? " It worked in zeros, so reset reads a field before it assigns it." : ""))
    }
  }
  const session = ({ run, output }) => [run, ONE, run, 0, output, OUTPUT_WORDS]
  function same(when, hint) {
    const [zeros, ones] = sides.map(({ run }) => view(run, size))
    const byte = zeros.findIndex((value, i) => value !== ones[i])
    if (byte < 0) return
    const field = type && locate(type, byte).field
    fail(`${field ? `World.${field}` : `byte ${byte} of World`} depends on what the memory held ${when}. ${hint}`)
  }

  let random = 1
  const mash = () => (random = Math.imul(random, 1664525) + 1013904223 >>> 0) >>> 8 & keys
  for (let policy = -1; policy < policies.length; policy++) {
    for (const side of sides) {
      if (side.fill === "ones") dirty(view(side.run, size), type)
      else view(side.run, size).fill(0)
      view(side.notes, NOTES * 4).fill(0)
      if (call(side, "Opening a run", "rend_open", 7, 0, 1, 0, ...session(side)) !== 1) fail("the world refused to open")
    }
    same("before the run", "reset must assign every field. The surest way is w = World { seed }.")
    for (let tick = 0; tick < 240; tick++) {
      // Without a policy, hold each random set of keys for a few ticks.
      const held = policy < 0 ? (tick % 6 ? random >>> 8 & keys : mash()) : undefined
      for (const side of sides) {
        const input = held ?? call(side, `Policy ${policies[policy]} at tick ${tick}`, "rend_agent", side.run, ONE, policy, side.notes, NOTES)
        if (call(side, `Tick ${tick}`, "rend_advance", input, 0, 0, SCRIPTED, ...session(side)) !== 1) {
          fail(`tick ${tick} refused ${policy < 0 ? "keys" : "policy " + policies[policy]} ${input}`)
        }
      }
      same(`before tick ${tick}`, "A step may only store values it worked out from the world and the input.")
    }
  }
  return size
}

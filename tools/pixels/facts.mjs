// messages.requests and messages.facts in export.json, for a world that keeps a rend.Server. engine/src/server.blood explains the
// words. The build writes two files of the engine anew, since Blood wants the length of an array as a number.
import { layout, writeFact } from "../../platform/web/facts.mjs"

export const TOLD = 6 // the kind of the message with facts, as in engine/src/server.blood
const sum = numbers => numbers.reduce((a, b) => a + b, 0)

/** What the project asks for, with every size that follows from it. Nothing without either setting. */
export function serverSettings({ requests, facts }, words, record, whole, fail) {
  if (requests === undefined && facts === undefined) return
  if (requests !== undefined) whole(requests, "messages.requests", 1, 64)
  const names = Object.keys(record(facts ?? {}, "messages.facts"))
  if (facts && !names.length || names.length > 32) fail("needs 1 to 32 names in messages.facts")
  const list = names.map(name => {
    if (!/^[a-z][A-Za-z0-9]{0,31}$/.test(name)) fail(`has an invalid name '${name}' in messages.facts. Use letters and digits, such as goods`)
    const what = "messages.facts." + name, { rows, words: wide } = record(facts[name], what, ["rows", "words"])
    if (rows !== undefined) whole(rows, what + ".rows", 1, 65535)
    return { name, rows: rows ?? 0, wide: whole(wide, what + ".words", 1, 1024) }
  })
  const all = sum(list.map(({ rows, wide }) => (rows || 1) * wide)), most = Math.max(0, ...list.map(({ rows }) => rows))
  if (all > 1 << 20) fail(`needs at most ${1 << 20} words in messages.facts, got ${all}`)
  let heads = most && 1
  while (heads < most) heads *= 2
  const asks = (requests ?? 0) * (2 + words)
  // The order of the rows, two in a word. The whole is always a multiple of 8 bytes, so another fact never opens a gap in a world
  // that has a wider field.
  let places = Math.max(2, sum(list.map(({ rows }) => rows + rows % 2)))
  if ((5 + Math.max(1, asks) + 3 * Math.max(1, list.length) + Math.max(1, all) + places / 2) % 2) places += 2
  return { requests: requests ?? 0, asks, facts: list, all, places, most, heads,
    part: 2 + asks + list.length + all + 3 * most + heads, // the end of the history
    message: sum(list.map(({ rows, wide }) => rows ? 3 + rows * (1 + wide) + Math.ceil(rows / 2) : 1 + wide)) }
}

const constant = name => name.replace(/[A-Z]/g, "_$&").toUpperCase()

/** The two files of the engine for this project, by path. */
export function serverFiles({ words, server }) {
  const { requests, asks, facts, all, places, most, heads, part } = server, count = Math.max(1, facts.length)
  const each = pick => `[u32; ${count}] = [${facts.length ? facts.map(pick).join(", ") : 0}]`
  const before = size => (_, i) => sum(facts.slice(0, i).map(size))
  const cells = Math.max(1, all), room = Math.max(1, asks)
  return [["engine/src/facts.blood", `namespace rend.facts\n\n${facts.map(({ name }, i) => `pub const ${constant(name)}: u32 = ${i}\n`).join("")}`],
    ["engine/src/room.blood", `namespace rend

const SERVER_REQUESTS: u32 = ${requests}
const SERVER_WORDS: u64 = ${words}
const SERVER_FACTS: u64 = ${facts.length}
const SERVER_ROWS: ${each(({ rows }) => rows)}
const SERVER_WIDE: ${each(({ wide }) => wide)}
const SERVER_START: ${each(before(({ rows, wide }) => (rows || 1) * wide))}
const SERVER_FIRST: ${each(before(({ rows }) => rows + rows % 2))}
const SERVER_ALL: u64 = ${all}
const SERVER_MOST: u64 = ${most}
const SERVER_HEADS: u64 = ${heads}
const SERVER_PART: u64 = ${part}
const SERVER_ASKS: u64 = ${asks}

@derive(Copy, Eq) @repr(C)
pub struct Server {
    priv turn: u32 = 0, priv number: u32 = 0, priv many: u32 = 0, priv used: u32 = 0, priv lost: u32 = 0,
    priv asks: [u32; ${room}] = [0; ${room}],
    priv counts: [u32; ${count}] = [0; ${count}], priv totals: [u32; ${count}] = [0; ${count}], priv known: [u32; ${count}] = [0; ${count}],
    priv words: [u32; ${cells}] = [0; ${cells}], priv order: [u16; ${places}] = [0; ${places}]
}
`]]
}

/** Plays the adapter of a headless machine: the batch that makes these facts true in its world, or nothing if they are. Pass it to the
 *  next `tick`. `batch` holds messages that travel with them. */
export function factsBatch(world, facts, batch = new Uint32Array()) {
  const { project, notes } = world, { at, facts: known } = layout(project), start = 34 + project.messages.words
  for (const [name, value] of Object.entries(facts)) {
    const fact = known.find(fact => fact.name === name)
    if (!fact) throw Error(`messages.facts has no '${name}'`)
    notes[at + fact.flag] = writeFact(fact, value, notes.subarray(at + fact.at, at + fact.at + (fact.rows || 1) * fact.wide)) + 1
  }
  notes[32] = batch.length
  notes.set(batch, start)
  world.facts()
  return notes[32] ? notes.slice(start, start + notes[32]) : undefined
}

/** What the game asked for in the last tick of a headless machine. */
export function asked({ project, notes }) {
  const { at } = layout(project), list = []
  for (let i = at + 2; i < at + 2 + notes[at + 1];) {
    const count = notes[i] & 0x7fffffff
    list.push({ number: notes[i + 1], latest: notes[i] >>> 31 === 1, words: [...notes.subarray(i + 2, i + 2 + count)] })
    i += 2 + count
  }
  return list
}

// EXPERIMENTAL. Keeps generations of a game's save in a store from files.mjs. No player or installer uses it yet.
// docs/save-trial.md explains the prototype and what it does not cover.
//
// A save is a list of words whose first is the game's own schema. This file never interprets the others. Each
// generation is one object that names its game, slot and number. The state lists their hashes, so replacing the
// state is the moment a save counts.
import { createHash } from 'node:crypto'
import { isHash } from './store.mjs'

const FORMAT = 1
const MAX_WORDS = 1023 // the longest message, less the word before a save in a request
const MAX_BYTES = MAX_WORDS * 4 + 256 // the line before the words has at most 204
const MAX_ROWS = 8
const START = 16, SAVED = 1, STARTED = 2, REFUSED = 3
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/

export class StaleSave extends Error {}
export class SaveRefused extends Error {}
class DamagedSave extends Error {} // it cannot become readable again, unlike a read that failed

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i])
const own = (slots, slot) => Object.hasOwn(slots, slot) ? slots[slot] : undefined

/// Owns `store` and closes it. `game` is the project's id, so a copied folder cannot feed another game.
export function openSaves(store, game) {
  checkName('game', game)
  let last = Promise.resolve()
  // The store orders single calls. A commit makes several, so whole operations wait for each other too.
  const run = work => {
    const result = last.then(work)
    last = result.catch(() => {})
    return result
  }

  async function state() {
    const doc = await store.read()
    if (!doc) return { format: FORMAT, game, slots: {} }
    if (doc.format !== FORMAT) throw new Error(`These saves have format ${doc.format}, expected ${FORMAT}. Nothing was changed.`)
    if (doc.game !== game) throw new Error(`These saves belong to ${doc.game}, not ${game}. Nothing was changed.`)
    if (!isList(doc.slots)) throw new Error('The list of saves is damaged. Recovery is needed. Nothing was changed.')
    return doc
  }

  async function open(slot, row) {
    let bytes
    try { bytes = await store.get(row.hash) }
    catch (error) {
      // Too long for the store is too long for a save. Any other failure may pass.
      if (error.cause instanceof RangeError) throw new DamagedSave(`Generation ${row.generation} is too long.`)
      throw error
    }
    if (!bytes) throw new DamagedSave(`Generation ${row.generation} is missing.`)
    if (bytes.length > MAX_BYTES) throw new DamagedSave(`Generation ${row.generation} is too long.`)
    if (digest(bytes) !== row.hash) throw new DamagedSave(`Generation ${row.generation} is damaged.`)
    const words = decode(bytes)
    if (!words || !same(bytes, encode(game, slot, row.generation, words)) || words[0] !== row.schema) {
      throw new DamagedSave(`Generation ${row.generation} is not a save of ${game} in ${slot}.`)
    }
    return words
  }

  const unusable = (slot, reasons) =>
    new Error(`No save in ${slot} can be used. Recovery is needed. Nothing was changed. ${reasons.join(' ')}`)

  return {
    /// The newest readable save, or null for a slot never written. `head` is what the next commit must name.
    /// `skipped` says why newer generations were passed over. `through` is the newest schema a build can read.
    load(slot, { through = Infinity } = {}) {
      checkName('slot', slot)
      return run(async () => {
        const rows = own((await state()).slots, slot)
        if (!rows) return null
        const skipped = []
        for (const row of rows) {
          if (row.schema > through) {
            skipped.push(`Generation ${row.generation} has the newer schema ${row.schema}.`)
            continue
          }
          try { return { head: rows[0].generation, generation: row.generation, words: await open(slot, row), skipped } }
          catch (error) { skipped.push(error.message) }
        }
        throw unusable(slot, skipped)
      })
    },
    /// Adds a generation after `head`, 0 for a new slot, and returns its number. After an error, load again to
    /// learn whether it counts.
    commit(slot, head, words) {
      checkName('slot', slot)
      if (!(words instanceof Uint32Array) || !words.length || words.length > MAX_WORDS) {
        throw new RangeError(`A save needs 1 to ${MAX_WORDS} words in a Uint32Array.`)
      }
      const copy = words.slice()
      return run(async () => {
        const doc = await state(), rows = own(doc.slots, slot) ?? [], found = rows[0]?.generation ?? 0
        if (found !== head) throw new StaleSave(`The slot is at generation ${found}, not ${head}. Load it before saving again.`)
        if (found === Number.MAX_SAFE_INTEGER) throw new RangeError(`There is no number left for a save in ${slot}. Nothing was changed.`)
        // Only a save that can still be read is one to fall back on, so damaged ones make no other one surplus.
        const readable = [], failures = []
        for (const row of rows) {
          try {
            await open(slot, row)
            readable.push(row)
          } catch (error) { failures.push(error) }
        }
        if (rows.length && !readable.length) throw unusable(slot, failures.map(error => error.message))
        const unsure = failures.some(error => !(error instanceof DamagedSave))
        const generation = found + 1, bytes = encode(game, slot, generation, copy), hash = digest(bytes)
        const all = [{ generation, schema: copy[0], hash }, ...unsure ? rows : readable]
        // Two generations, and the newest of every other schema so that an older build has something to return to.
        // While a read fails for a reason that may pass, everything stays.
        const kept = unsure ? all : all.filter((row, i) => i < 2 || !all.slice(0, i).some(({ schema }) => schema === row.schema))
        if (kept.length > MAX_ROWS) throw new Error(`A slot keeps at most ${MAX_ROWS} generations. The last save still counts.`)
        await store.put(hash, bytes)
        const back = await store.get(hash)
        if (!back || !same(back, bytes)) throw new Error('The save read back differently. The last one still counts.')
        const slots = { ...doc.slots, [slot]: kept }
        await store.commit({ ...doc, slots })
        // The save counts already. After a failure here the next commit removes the rest.
        if (!unsure) await store.prune(new Set(Object.values(slots).flat().map(row => row.hash))).catch(() => {})
        return generation
      })
    },
    close: () => run(() => store.close()),
  }
}

/// The batch that carries a save into the first tick. A recording keeps it like any other message.
export const starting = words => Uint32Array.of(START, words.length, ...words)

/// The save in a request, or null for a tick that is no save point.
export const saved = request => request[0] === SAVED ? request.slice(1) : null

/// Lets a candidate build read, check and upgrade a copy. `world` is a headless machine whose run is lost.
/// Returns the words in that build's schema, which the build must read back unchanged.
export function upgrade(world, words) {
  function ask(input) {
    world.reset(0)
    world.tick(0, 0, 0, starting(input))
    const answer = world.request().slice()
    if (answer[0] === STARTED && answer.length > 1) return answer.slice(1)
    if (answer[0] === REFUSED) {
      throw new SaveRefused(answer[1] === 1 ? 'This save comes from a newer version of the game.' : 'The game cannot read this save.')
    }
    throw new Error('The game did not answer its starting save.')
  }
  const result = ask(words)
  if (!same(ask(result), result)) throw new Error('The upgraded save changes when it is read again.')
  return result
}

function checkName(what, value) {
  if (typeof value !== 'string' || !NAME.test(value)) throw new TypeError(`The ${what} needs a short lowercase name.`)
}

const isList = slots => typeof slots === 'object' && slots !== null && !Array.isArray(slots) &&
  Object.entries(slots).every(([slot, rows]) =>
    NAME.test(slot) && Array.isArray(rows) && rows.length > 0 && rows.length <= MAX_ROWS && rows.every((row, i) =>
      Number.isSafeInteger(row?.generation) && row.generation > 0 && (!i || row.generation < rows[i - 1].generation) &&
      Number.isInteger(row.schema) && row.schema >= 0 && row.schema <= 0xffffffff && isHash(row.hash)))

// A line of text, then the words in little endian.
function encode(game, slot, generation, words) {
  const head = new TextEncoder().encode(JSON.stringify({ format: FORMAT, game, slot, generation, words: words.length }) + '\n')
  const bytes = new Uint8Array(head.length + words.length * 4), view = new DataView(bytes.buffer, head.length)
  bytes.set(head)
  words.forEach((word, i) => view.setUint32(i * 4, word, true))
  return bytes
}

// Only takes the words. The caller compares the whole object with a new encoding of them.
function decode(bytes) {
  const start = bytes.indexOf(10) + 1, size = bytes.length - start
  if (!start || !size || size % 4 || size / 4 > MAX_WORDS) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, size)
  return Uint32Array.from({ length: size / 4 }, (_, i) => view.getUint32(i * 4, true))
}

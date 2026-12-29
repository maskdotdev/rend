// Keeps one game's save in IndexedDB. The first word is the game's own schema and nothing else is interpreted here.
// The rules are those of tools/export/projects/src/saves.blood. Each generation is a record under its number, and one transaction
// checks the head, adds the next generation and removes the surplus. So a save counts completely or not at all.
//
// Errors to tell apart have a name. StaleSave: another tab saved first. DamagedSave: no generation can be used.
// NewerSave: a newer release wrote it. Anything else, such as a full disk, may pass, and the call can be repeated.
const FORMAT = 1 // the version of the database, so an older player cannot open a newer layout
const MAX_WORDS = 1023, MAX_GENERATIONS = 8
const RECORDS = "generations"

const failure = (name, message) => Object.assign(Error(message), { name })

const settle = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

export async function openSaveStore(game, slot, maxWords) {
  if (!/^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/i.test(game)) throw TypeError("A save needs the game's reverse domain name.")
  if (typeof slot !== "string" || !/^[a-z][a-z0-9._-]{0,119}$/i.test(slot)) throw TypeError("A save needs a web key.")
  if (!Number.isInteger(maxWords) || maxWords < 1 || maxWords > MAX_WORDS) throw RangeError(`A save has 1 to ${MAX_WORDS} words.`)
  let connection, closed = false

  // The browser may drop a connection, for example when a phone suspends the page. The next call opens a new one.
  function connect() {
    if (closed) throw Error("The save store is closed.")
    return connection ??= open(`rend-save:${game}:${slot}`, () => { connection = undefined })
  }

  // Resolves once the browser has the whole transaction on disk. `work` may only wait for requests.
  async function transact(mode, work) {
    const transaction = (await connect()).transaction(RECORDS, mode, { durability: "strict" })
    const done = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve
      transaction.onabort = () => reject(transaction.error ?? Error("The browser cancelled the save."))
    })
    done.catch(() => {}) // `work` usually fails first and says why
    try {
      const result = await work(transaction.objectStore(RECORDS))
      await done
      return result
    } catch (error) {
      try { transaction.abort() } catch { /* it has ended */ }
      throw error
    }
  }

  // Binds the words to their place, so a record copied from another game, slot or generation counts as damaged.
  function checksum(generation, words) {
    let sum = -1
    const mix = value => {
      sum ^= value
      for (let bit = 0; bit < 32; bit++) sum = sum >>> 1 ^ (sum & 1 && 0xedb88320)
    }
    new TextEncoder().encode(JSON.stringify([game, slot, generation, words.length])).forEach(mix)
    words.forEach(mix)
    return ~sum >>> 0
  }

  // The words of a record, or null if it is damaged. A failed read never gets here.
  function check(generation, record) {
    const words = record?.words
    return words instanceof Uint32Array && words[0] && words.length <= MAX_WORDS && record.sum === checksum(generation, words) ? words : null
  }

  // Newest first. A damaged generation keeps its number, so it still counts as the head.
  async function list(records) {
    const [numbers, values] = await Promise.all([settle(records.getAllKeys()), settle(records.getAll())])
    return numbers.map((generation, i) => ({ generation, words: check(generation, values[i]) })).reverse()
  }

  function readable(rows) {
    const found = rows.filter(row => row.words)
    if (rows.length && !found.length) throw failure("DamagedSave", "The save is damaged and no earlier one can be used. Nothing was changed.")
    return found
  }

  await connect() // blocked storage shows at once
  return {
    /// The newest readable save, or null words and head 0 before the first. `head` is what the next commit must name.
    /// `recovered` says that a newer generation was damaged.
    async load() {
      const rows = await transact("readonly", list), [newest] = readable(rows)
      if (!newest) return { head: 0, words: null, recovered: false }
      // It is intact, so passing it over would quietly take progress away.
      if (newest.words.length > maxWords) throw failure("NewerSave", "This save comes from a newer version of the game. Nothing was changed.")
      return { head: rows[0].generation, words: newest.words, recovered: newest !== rows[0] }
    },
    /// Adds a generation after `expectedHead` and returns its number. After an error the last save still counts.
    async commit(expectedHead, words) {
      if (!(words instanceof Uint32Array) || !words[0] || words.length > maxWords) {
        throw RangeError(`A save needs 1 to ${maxWords} words in a Uint32Array, and its first word cannot be 0.`)
      }
      const copy = words.slice() // the caller may reuse its array at once
      return transact("readwrite", async records => {
        const rows = await list(records), head = rows[0]?.generation ?? 0, generation = head + 1
        if (head !== expectedHead) throw failure("StaleSave", "Another tab has saved this game. Load that save before saving again.")
        if (!Number.isSafeInteger(generation)) throw RangeError("There is no number left for a save.")
        // The new one, the last good one and the newest of every other schema, for a build that is rolled back.
        const all = [{ generation, words: copy }, ...readable(rows)]
        const kept = all.filter((row, i) => i < 2 || !all.slice(0, i).some(({ words }) => words[0] === row.words[0]))
        if (kept.length > MAX_GENERATIONS) throw RangeError(`A game keeps at most ${MAX_GENERATIONS} generations. The last save still counts.`)
        await settle(records.add({ words: copy, sum: checksum(generation, copy) }, generation))
        if (!check(generation, await settle(records.get(generation)))) throw Error("The save read back differently. The last one still counts.")
        for (const row of rows) if (!kept.includes(row)) records.delete(row.generation)
        return generation
      })
    },
    /// Calls made before this still finish.
    close() {
      if (closed) return
      closed = true
      connection?.then(database => database.close(), () => {})
    },
  }
}

function open(name, lost) {
  const opening = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) throw Error("This browser offers no storage for saves.")
    const request = indexedDB.open(name, FORMAT)
    request.onupgradeneeded = () => request.result.createObjectStore(RECORDS)
    request.onerror = () => reject(request.error?.name === "VersionError"
      ? failure("NewerSave", "This save comes from a newer version of the game. Nothing was changed.") : request.error)
    request.onsuccess = () => {
      const database = request.result
      database.onclose = lost
      // Someone clears the storage or a newer player changes the layout. Do not stand in the way.
      database.onversionchange = () => { database.close(); lost() }
      resolve(database)
    }
  })
  opening.catch(lost) // the next call tries again
  return opening
}

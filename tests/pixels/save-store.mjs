// node --test tests/pixels/save-store.mjs
// Checks the rules of platform/web/save-store.mjs against a small IndexedDB fake with atomic, ordered transactions.
// The fake proves nothing about a real browser's locking, quotas, durability or lost connections.
import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import { setImmediate as turn } from "node:timers/promises"
import { openSaveStore } from "../../platform/web/save-store.mjs"

const GAME = "org.example.moth", SLOT = "org.example.moth.save", NAME = `rend-save:${GAME}:${SLOT}`
const save = (schema, ...rest) => Uint32Array.of(schema, ...rest)
const named = name => error => error.name === name
let disk

beforeEach(() => {
  disk = { databases: new Map(), connections: new Set(), version: 1, fail: {}, writes: 0 }
  globalThis.indexedDB = { open: openFake }
})

const opened = (max = 8, game = GAME, slot = SLOT) => openSaveStore(game, slot, max)
const records = () => disk.databases.get(NAME)
const numbers = () => [...records().keys()].sort((a, b) => a - b)
const contents = () => structuredClone(records())

async function filled(...saves) {
  const store = await opened()
  let head = 0
  for (const words of saves) head = await store.commit(head, words)
  return store
}

test("a save survives reopening and the caller may reuse its array", async () => {
  const store = await opened()
  assert.deepEqual(await store.load(), { head: 0, words: null, recovered: false })
  const words = save(1, 0xffffffff, 0), first = store.commit(0, words)
  words.fill(7)
  store.close() // a commit made before it still finishes
  assert.equal(await first, 1)
  await assert.rejects(store.load(), /closed/)
  assert.deepEqual(await (await opened()).load(), { head: 1, words: save(1, 0xffffffff, 0), recovered: false })
  assert.equal([...disk.connections].filter(({ closed }) => !closed).length, 1)
})

test("games and slots stay apart", async () => {
  await filled(save(1, 5))
  assert.equal((await (await opened(8, "org.example.other")).load()).head, 0)
  assert.equal((await (await opened(8, GAME, "second")).load()).head, 0)
})

test("bad arguments are refused before anything is written", async () => {
  for (const args of [["moth", SLOT, 8], [GAME, "", 8], [GAME, "a:b", 8], [GAME, undefined, 8]]) await assert.rejects(openSaveStore(...args), TypeError)
  for (const max of [0, 1024, 1.5, null]) await assert.rejects(opened(max), RangeError)
  const store = await opened(3)
  for (const words of [[1], save(0, 1), new Uint32Array(), save(1, 2, 3, 4)]) await assert.rejects(store.commit(0, words), RangeError)
  assert.equal(records().size, 0)
  assert.equal(await (await opened(1023)).commit(0, new Uint32Array(1023).fill(9)), 1)
})

test("only one of two tabs can follow a generation", async () => {
  const one = await filled(save(1, 1)), two = await opened()
  const race = await Promise.allSettled([one.commit(1, save(1, 2)), two.commit(1, save(1, 3))])
  assert.deepEqual(race.map(({ status }) => status), ["fulfilled", "rejected"])
  assert.equal(race[1].reason.name, "StaleSave")
  const before = contents()
  for (const head of [0, 1, 3, undefined]) await assert.rejects(two.commit(head, save(1, 4)), named("StaleSave"))
  assert.deepEqual(contents(), before)
  assert.deepEqual((await two.load()).words, save(1, 2))
})

test("the last good save and the newest of every other schema stay", async () => {
  await filled(save(1, 1), save(1, 2), save(2, 3), save(2, 4), save(2, 5))
  assert.deepEqual(numbers(), [2, 4, 5])
})

test("a slot stays bounded", async () => {
  const store = await filled(...[1, 2, 3, 4, 5, 6, 7, 8].map(schema => save(schema)))
  const before = contents()
  await assert.rejects(store.commit(8, save(9)), RangeError)
  assert.deepEqual(contents(), before)
  assert.equal(await store.commit(8, save(1, 2)), 9)
  assert.equal(records().size, 8)
})

test("damage falls back, and the next save follows the damaged number", async () => {
  await filled(save(1, 1), save(1, 2), save(1, 3))
  const good = contents()
  const bad = {
    "a changed word": { ...good.get(3), words: save(1, 4) },
    "a changed schema": { ...good.get(3), words: save(2, 3) },
    "a lost word": { ...good.get(3), words: save(1) },
    "another generation": good.get(2),
    "another type": { ...good.get(3), words: [1, 3] },
    "nothing": undefined,
  }
  for (const [what, record] of Object.entries(bad)) {
    disk.databases.set(NAME, structuredClone(good).set(3, record))
    const store = await opened()
    assert.deepEqual(await store.load(), { head: 3, words: save(1, 2), recovered: true }, what)
    assert.deepEqual(records().get(3), record, "loading must not repair anything")
    assert.equal(await store.commit(3, save(1, 9)), 4)
    assert.deepEqual(numbers(), [2, 4], what)
  }
})

test("a record of another game counts as damaged", async () => {
  await (await opened(8, "org.example.other")).commit(0, save(1, 99))
  await filled(save(1, 1), save(1, 2))
  records().set(2, disk.databases.get(`rend-save:org.example.other:${SLOT}`).get(1))
  assert.deepEqual((await (await opened()).load()).words, save(1, 1))
})

test("without a good copy nothing is loaded or replaced", async () => {
  const store = await filled(save(1, 1), save(1, 2))
  for (const record of records().values()) record.sum ^= 1
  const before = contents()
  await assert.rejects(store.load(), named("DamagedSave"))
  await assert.rejects(store.commit(2, save(1, 3)), named("DamagedSave"))
  assert.deepEqual(contents(), before)
})

test("a newer intact save is never passed over", async () => {
  await filled(save(1, 1), save(7, 1, 2, 3))
  assert.deepEqual((await (await opened(4)).load()).words, save(7, 1, 2, 3), "the game judges the schema")
  const before = contents()
  await assert.rejects((await opened(3)).load(), named("NewerSave"))
  assert.deepEqual(contents(), before)
  disk.version = 2
  await assert.rejects(opened(), named("NewerSave"))
})

test("a failed read is reported as it is and can be repeated", async () => {
  const store = await filled(save(1, 1), save(1, 2)), before = contents()
  for (const call of [() => store.load(), () => store.commit(2, save(1, 3))]) {
    disk.fail.getAll = "UnknownError"
    await assert.rejects(call(), named("UnknownError"))
    assert.deepEqual(contents(), before)
  }
  disk.fail = {}
  assert.deepEqual(await store.load(), { head: 2, words: save(1, 2), recovered: false })
})

test("a failed write leaves the last save in place", async () => {
  const store = await filled(save(1, 1), save(1, 2)), before = contents()
  for (const [step, name] of [["add", "QuotaExceededError"], ["get", "UnknownError"], ["delete", "UnknownError"], ["finish", "QuotaExceededError"]]) {
    disk.fail = { [step]: name }
    await assert.rejects(store.commit(2, save(1, 3)), named(name), step)
    assert.deepEqual(contents(), before, step)
  }
  disk.fail = {}
  assert.equal(await store.commit(2, save(1, 3)), 3)
})

test("storage that cannot open is reported", async () => {
  disk.fail.open = "UnknownError"
  await assert.rejects(opened(), named("UnknownError"))
  delete globalThis.indexedDB
  await assert.rejects(opened(), /no storage/)
})

test("a lost connection is opened again", async () => {
  const store = await filled(save(1, 1)), [first] = disk.connections
  first.close()
  first.onclose()
  disk.fail.open = "UnknownError"
  await assert.rejects(store.load(), named("UnknownError"))
  disk.fail = {}
  assert.equal(await store.commit(1, save(1, 2)), 2)
  // Clearing the storage takes the save, so this tab's number no longer counts.
  const last = [...disk.connections].at(-1)
  last.onversionchange()
  assert(last.closed)
  disk.databases.clear()
  await assert.rejects(store.commit(2, save(1, 3)), named("StaleSave"))
})

// One queue per database runs its transactions in the order they were made, each on a copy that counts when it ends.
const queues = new Map()

function openFake(name, version) {
  const request = {}
  turn().then(() => {
    const error = disk.fail.open ?? (version < disk.version && "VersionError")
    if (error) {
      request.error = new DOMException("Fake", error)
      return request.onerror()
    }
    const database = request.result = {
      closed: false, close() { database.closed = true }, createObjectStore() {},
      transaction: (_, mode, options) => transaction(database, name, mode, options),
    }
    disk.connections.add(database)
    if (!disk.databases.has(name)) {
      request.onupgradeneeded()
      disk.databases.set(name, new Map())
    }
    request.onsuccess()
  })
  return request
}

function transaction(database, name, mode, { durability }) {
  if (database.closed) throw new DOMException("Fake", "InvalidStateError")
  assert.equal(durability, "strict")
  const pending = [], result = { error: null }
  let ended = false, values
  const ask = (step, work) => {
    if (ended) throw new DOMException("Fake", "TransactionInactiveError")
    const request = {}
    pending.push({ step, work, request })
    return request
  }
  const sorted = () => [...values].sort(([a], [b]) => a - b)
  const change = (step, work) => {
    assert.equal(mode, "readwrite")
    return ask(step, work)
  }
  result.objectStore = () => ({
    getAllKeys: () => ask("getAllKeys", () => sorted().map(([key]) => key)),
    getAll: () => ask("getAll", () => structuredClone(sorted().map(([, value]) => value))),
    get: key => ask("get", () => structuredClone(values.get(key))),
    add(value, key) {
      const copy = structuredClone(value)
      return change("add", () => {
        assert(!values.has(key))
        values.set(key, copy)
      })
    },
    delete: key => change("delete", () => { values.delete(key) }),
  })
  result.abort = () => {
    if (ended) throw new DOMException("Fake", "InvalidStateError")
    ended = true
  }
  const fail = error => {
    result.error = new DOMException("Fake", error)
    ended = true
  }
  const run = async () => {
    await turn()
    values = structuredClone(disk.databases.get(name))
    while (!ended && pending.length) {
      const { step, work, request } = pending.shift()
      if (disk.fail[step]) {
        fail(disk.fail[step])
        request.error = result.error
        request.onerror?.()
      } else {
        request.result = work()
        request.onsuccess?.()
      }
      await turn() // promises that wait for the request go on first
    }
    if (!ended && mode === "readwrite" && disk.fail.finish) fail(disk.fail.finish)
    if (ended) return result.onabort()
    ended = true
    if (mode === "readwrite") disk.databases.set(name, values)
    result.oncomplete()
  }
  queues.set(name, (queues.get(name) ?? Promise.resolve()).then(run))
  return result
}

// Checks the native update store on a real disk, including killed processes, and
// the web store's logic against a small IndexedDB fake.
// The fake proves nothing about real browser locking, quotas or durability.
// Usage: node --test --test-timeout=60000 tests/ota-stores.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { setImmediate as turn, setTimeout as sleep } from 'node:timers/promises'
import { openFiles } from '../platform/updates/files.mjs'
import { openIndexed } from '../platform/updates/indexed.mjs'
import { MAX_OBJECT, MAX_STATE } from '../platform/updates/store.mjs'

const bytes = text => new TextEncoder().encode(text)
const hash = data => createHash('sha256').update(data).digest('hex')
const A = bytes('first object')
const B = bytes('second object')

function folder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rend-stores-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// Both stores must pass every test in this section.
const kinds = {
  native: t => {
    const dir = folder(t)
    return name => openFiles(join(dir, name))
  },
  web: t => {
    browser(t)
    return openIndexed
  },
}
for (const [kind, setup] of Object.entries(kinds)) {
  const contract = (name, body) => test(`${kind}: ${name}`, async t => {
    const open = setup(t)
    await body(open, await open('main'))
  })

  contract('state and objects survive reopening', async (open, store) => {
    assert.equal(await store.read(), null)
    assert.equal(await store.get(hash(A)), null)
    const doc = { head: '{"payload":"é\ud800"}', high: 3, list: [1, null, true, { a: [] }] }
    assert.equal(await store.put(hash(A), A), undefined)
    assert.equal(await store.commit(doc), undefined)
    await store.close()
    const next = await open('main')
    assert.deepEqual(await next.read(), doc)
    const found = await next.get(hash(A))
    assert.equal(Object.getPrototypeOf(found), Uint8Array.prototype)
    assert.deepEqual(found, A)
    await next.close()
  })

  contract('calls take effect in order with the values passed in', async (open, store) => {
    const doc = { n: 1 }
    const data = Buffer.from(A)
    const keep = new Set([hash(A)])
    const calls = [
      store.commit(doc), store.put(hash(A), data), store.put(hash(B), B), store.read(), store.prune(keep),
      store.get(hash(B)), store.commit({ n: 2 }), store.read(), store.get(hash(A)),
    ]
    doc.n = 9
    data.fill(0)
    keep.clear()
    const closing = store.close()
    const results = await Promise.all(calls)
    assert.deepEqual(results.slice(3), [{ n: 1 }, undefined, null, undefined, { n: 2 }, A])
    await closing
  })

  contract('prune removes exactly the objects not kept', async (open, store) => {
    await store.commit({ n: 1 })
    await store.put(hash(A), A)
    await store.put(hash(B), B)
    await store.prune(new Set([hash(B), hash('absent')]))
    assert.equal(await store.get(hash(A)), null)
    assert.deepEqual(await store.get(hash(B)), B)
    await store.prune(new Set())
    assert.equal(await store.get(hash(B)), null)
    assert.deepEqual(await store.read(), { n: 1 })
    await store.close()
  })

  contract('bad arguments are refused and change nothing', async (open, store) => {
    await store.commit({ n: 1 })
    await store.put(hash(A), A)
    const cycle = {}
    cycle.self = cycle
    const states = [
      undefined, null, [], 'x', 1, new Map(), new Date(), cycle, { a: undefined }, { a: NaN }, { a: 1n },
      { a: () => {} }, { a: new Date() }, { a: [, 1] }, { a: B }, { toJSON: () => ({}) },
    ]
    for (const doc of states) await assert.rejects(store.commit(doc), TypeError)
    const names = [
      undefined, null, 1, '', 'state.json', '../' + hash(A), hash(A).toUpperCase(), hash(A).slice(1), hash(A) + '\n',
      [hash(A)],
    ]
    for (const name of names) {
      await assert.rejects(store.get(name), /64 lowercase hex/)
      await assert.rejects(store.put(name, B), /64 lowercase hex/)
      await assert.rejects(store.prune(new Set([name])), /64 lowercase hex/)
    }
    for (const data of [undefined, 'text', [1], B.buffer, new Uint16Array(1)]) {
      await assert.rejects(store.put(hash(A), data), /must be a Uint8Array/)
    }
    for (const keep of [undefined, [hash(A)], new Map()]) await assert.rejects(store.prune(keep), /needs a Set/)
    assert.deepEqual(await store.read(), { n: 1 })
    assert.deepEqual(await store.get(hash(A)), A)
    await store.close()
  })

  contract('size limits count bytes and are inclusive', async (open, store) => {
    const envelope = JSON.stringify({ a: '' }).length
    const fits = { a: 'é'.repeat((MAX_STATE - envelope) / 2) }
    await store.commit(fits)
    await assert.rejects(store.commit({ a: fits.a + 'x' }), { name: 'RangeError', message: /65537 bytes/ })
    assert.deepEqual(await store.read(), fits)
    const large = new Uint8Array(MAX_OBJECT).fill(7)
    await store.put(hash(A), large)
    await assert.rejects(store.put(hash(A), new Uint8Array(MAX_OBJECT + 1)), RangeError)
    assert.equal(Buffer.compare(await store.get(hash(A)), large), 0)
    await store.close()
  })

  contract('one owner at a time, and names are separate', async (open, store) => {
    await store.commit({ n: 1 })
    await store.put(hash(A), A)
    await assert.rejects(open('main'), /already open|another tab/)
    const other = await open('other')
    assert.equal(await other.read(), null)
    assert.equal(await other.get(hash(A)), null)
    await other.commit({ n: 2 })
    await other.prune(new Set())
    await other.close()
    assert.deepEqual(await store.read(), { n: 1 })
    assert.deepEqual(await store.get(hash(A)), A)
    await store.close()
    await (await open('main')).close()
  })

  contract('a closed store refuses every call', async (open, store) => {
    await store.close()
    await store.close()
    const calls = [
      () => store.read(), () => store.commit({}), () => store.get(hash(A)), () => store.put(hash(A), A),
      () => store.prune(new Set()),
    ]
    for (const call of calls) await assert.rejects(call(), /is closed/)
  })
}

test('native: damaged or oversized state is an error, never an empty install', async t => {
  const dir = folder(t)
  const file = join(dir, 'state.json')
  const store = await openFiles(dir)
  const damaged = ['', '{"n":', '[]', 'null', '1', '\ufeff{}', Buffer.from('{"\xff":1}', 'latin1')]
  for (const content of damaged) {
    writeFileSync(file, content)
    await assert.rejects(store.read(), /Could not read the update state/)
  }
  writeFileSync(file, '{}'.padEnd(MAX_STATE + 1))
  await assert.rejects(store.read(), /65537 bytes/)
  await store.commit({ n: 1 })
  assert.deepEqual(await store.read(), { n: 1 })
  await store.close()
})

test('native: unreadable objects fail alone and can be replaced', async t => {
  const dir = folder(t)
  const store = await openFiles(dir)
  const file = join(dir, hash(A))
  await store.put(hash(B), B)
  // Sparse, so it takes no disk space.
  writeFileSync(file, '')
  truncateSync(file, 2 ** 36)
  await assert.rejects(store.get(hash(A)), /limit is 16777216/)
  await store.put(hash(A), A)
  assert.deepEqual(await store.get(hash(A)), A)
  // Damage within the limit is returned as is. Hashes are the caller's job.
  writeFileSync(file, 'damaged')
  assert.deepEqual(await store.get(hash(A)), bytes('damaged'))
  rmSync(file)
  symlinkSync(join(dir, hash(B)), file)
  await assert.rejects(store.get(hash(A)), /Could not read object/)
  await store.put(hash(A), A)
  assert.deepEqual(await store.get(hash(B)), B)
  rmSync(file)
  mkdirSync(file)
  await assert.rejects(store.get(hash(A)), /not a regular file/)
  await assert.rejects(store.put(hash(A), A), /Could not save object/)
  assert.deepEqual(readdirSync(dir).sort(), [hash(A), hash(B), 'lock'].sort())
  await store.close()
})

test('native: opening and pruning leave unrelated files alone', async t => {
  const dir = folder(t)
  const names = ['notes.txt', 'notes.tmp', hash(A) + '.png', hash(A).slice(1)]
  for (const name of names) writeFileSync(join(dir, name), name)
  for (const name of [hash(A), 'state.json']) writeFileSync(join(dir, name + '.tmp'), 'partial')
  const store = await openFiles(dir)
  await store.put(hash(A), A)
  await store.prune(new Set())
  await store.close()
  assert.deepEqual(readdirSync(dir).sort(), [...names, 'lock'].sort())
})

test('native: a failed write keeps the old value', { skip: process.getuid?.() === 0 }, async t => {
  const dir = folder(t)
  const store = await openFiles(dir)
  await store.commit({ n: 1 })
  chmodSync(dir, 0o500)
  try {
    await assert.rejects(store.commit({ n: 2 }), error => error.cause.code === 'EACCES')
    await assert.rejects(store.put(hash(A), A), error => error.cause.code === 'EACCES')
  } finally { chmodSync(dir, 0o700) }
  assert.deepEqual(await store.read(), { n: 1 })
  assert.equal(await store.get(hash(A)), null)
  await store.commit({ n: 3 })
  assert.deepEqual(await store.read(), { n: 3 })
  await store.close()
})

test('native: bad paths are refused, and new directories are private', async t => {
  const dir = folder(t)
  for (const path of [undefined, null, 1, '', new URL('file:///tmp')]) await assert.rejects(openFiles(path), TypeError)
  writeFileSync(join(dir, 'file'), '')
  await assert.rejects(openFiles(join(dir, 'file')), { code: 'EEXIST' })
  const inner = join(dir, 'a/b/c')
  const store = await openFiles(inner)
  await store.commit({})
  assert.equal(statSync(join(dir, 'a')).mode & 0o777, 0o700)
  assert.equal(statSync(join(inner, 'state.json')).mode & 0o777, 0o600)
  symlinkSync(inner, join(dir, 'alias'))
  await assert.rejects(openFiles(join(dir, 'alias')), /already open/)
  await store.close()
  writeFileSync(join(inner, 'lock'), 'not a database'.repeat(100))
  await assert.rejects(openFiles(inner), /Could not lock .*lock\./)
})

// Runs `source` in a new process, with `store` open and `say` printing a line.
function child(t, dir, source) {
  const module = new URL('../platform/updates/files.mjs', import.meta.url).href
  const program = `
    import { createHash } from 'node:crypto'
    import { openFiles } from ${JSON.stringify(module)}
    const say = text => process.stdout.write(text + '\\n')
    try {
      const store = await openFiles(${JSON.stringify(dir)})
      say('open')
      ${source}
    } catch (error) { say(error.message) }`
  const running = spawn(process.execPath, ['--input-type=module', '-e', program], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => running.kill('SIGKILL'))
  const lines = createInterface({ input: running.stdout })[Symbol.asyncIterator]()
  return {
    line: async () => (await lines.next()).value,
    exited: once(running, 'close'),
    kill: () => running.kill('SIGKILL'),
  }
}

test('native: of several processes opening at once one wins, and killing it frees the store', async t => {
  const dir = folder(t)
  const all = Array.from({ length: 6 }, () => child(t, dir, 'setInterval(() => store, 1000)'))
  const first = await Promise.all(all.map(p => p.line()))
  assert.equal(first.filter(line => line === 'open').length, 1, first.join('\n'))
  assert.equal(first.filter(line => /already open/.test(line)).length, 5, first.join('\n'))
  await assert.rejects(openFiles(dir), /already open/)
  all[first.indexOf('open')].kill()
  await Promise.all(all.map(p => p.exited))
  await (await openFiles(dir)).close()
})

test('native: a process killed mid-write loses nothing it was told was saved', async t => {
  const dir = folder(t)
  const size = 1 << 20
  let partial = 0
  for (let round = 0; round < 12; round++) {
    const writer = child(t, dir, `
      for (let n = (await store.read())?.n ?? 0;;) {
        const data = new Uint8Array(${size}).fill(++n)
        const hash = createHash('sha256').update(data).digest('hex')
        await store.put(hash, data)
        await store.commit({ n, hash })
        say(String(n))
        await store.prune(new Set([hash]))
      }`)
    assert.equal(await writer.line(), 'open')
    let saved = Number(await writer.line())
    await sleep(round * 3)
    writer.kill()
    for (let line; (line = await writer.line()) !== undefined;) saved = Number(line)
    await writer.exited
    if (readdirSync(dir).some(name => name.endsWith('.tmp'))) partial++
    const store = await openFiles(dir)
    const state = await store.read()
    assert.ok(state.n === saved || state.n === saved + 1, `saved ${saved}, found ${state.n}`)
    const data = await store.get(state.hash)
    assert.equal(data.length, size)
    assert.equal(hash(data), state.hash)
    assert.ok(!readdirSync(dir).some(name => name.endsWith('.tmp')))
    await store.close()
  }
  t.diagnostic(`${partial} of 12 kills left a temporary file`)
})

test('web: a failed transaction keeps the old value', async t => {
  const tab = browser(t)
  const store = await openIndexed('main')
  await store.commit({ n: 1 })
  tab.full = true
  await assert.rejects(store.commit({ n: 2 }), error => error.cause.name === 'QuotaExceededError')
  await assert.rejects(store.put(hash(A), A), /Could not save object .*full/)
  tab.full = false
  assert.deepEqual(await store.read(), { n: 1 })
  assert.equal(await store.get(hash(A)), null)
  await store.commit({ n: 3 })
  assert.deepEqual(await store.read(), { n: 3 })
  await store.close()
})

test('web: a tab that lost its lock cannot write over the new owner', async t => {
  const tab = browser(t)
  const stale = await openIndexed('main')
  await stale.commit({ n: 1 })
  tab.held.clear()
  const owner = await openIndexed('main')
  await owner.commit({ n: 2 })
  for (const call of [() => stale.commit({ n: 9 }), () => stale.read(), () => stale.prune(new Set())]) {
    await assert.rejects(call(), /Another tab has changed/)
  }
  assert.deepEqual(await owner.read(), { n: 2 })
  await owner.close()
})

test('web: a reload waits for the previous page to let go', async t => {
  const tab = browser(t)
  await openIndexed('main')
  setTimeout(() => tab.held.clear(), 100)
  await (await openIndexed('main')).close()
})

test('web: damaged values are errors, never an empty install', async t => {
  const tab = browser(t)
  const store = await openIndexed('main')
  await store.commit({ n: 1 })
  const values = tab.databases.get('main')
  for (const value of ['text', null, bytes('{'), bytes('[]'), new Uint8Array(MAX_STATE + 1)]) {
    values.set('state.json', value)
    await assert.rejects(store.read(), /Could not read the update state/)
  }
  await store.commit({ n: 2 })
  assert.deepEqual(await store.read(), { n: 2 })
  await store.close()
})

test('web: a failed open releases the lock, and unsuitable pages are named', async t => {
  const tab = browser(t)
  tab.broken = true
  await assert.rejects(openIndexed('main'), /Could not open the update store "main"/)
  assert.equal(tab.held.size, 0)
  tab.broken = false
  await (await openIndexed('main')).close()
  await assert.rejects(openIndexed(1), TypeError)
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true })
  await assert.rejects(openIndexed('main'), /secure page/)
})

// Models only what indexed.mjs relies on: requests answer in order, values are
// cloned, and a transaction applies all of its writes on completion or none.
function browser(t) {
  const tab = { databases: new Map(), held: new Map(), full: false, broken: false }
  const locks = {
    async request(name, { signal }, work) {
      while (tab.held.has(name)) {
        signal.throwIfAborted()
        await sleep(5)
      }
      const token = {}
      tab.held.set(name, token)
      try { return await work() }
      finally { if (tab.held.get(name) === token) tab.held.delete(name) }
    },
  }
  const indexedDB = {
    open(name) {
      const request = {}
      turn().then(() => {
        if (tab.broken) {
          request.error = new DOMException('Storage is unavailable.', 'UnknownError')
          request.onerror()
          return
        }
        request.result = connect(tab, name)
        if (!tab.databases.has(name)) {
          request.onupgradeneeded()
          tab.databases.set(name, new Map())
        }
        request.onsuccess()
      })
      return request
    },
  }
  for (const [name, value] of Object.entries({ navigator: { locks }, indexedDB })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before)
      else delete globalThis[name]
    })
  }
  return tab
}

function connect(tab, name) {
  let closed = false
  return {
    createObjectStore() {},
    close() { closed = true },
    transaction(_, mode = 'readonly', options) {
      if (closed) throw new DOMException('The connection is closed.', 'InvalidStateError')
      if (mode === 'readwrite') assert.equal(options.durability, 'strict')
      const values = new Map(tab.databases.get(name))
      const pending = []
      let ended = false
      const ask = work => {
        assert.ok(!ended, 'request on a finished transaction')
        const request = {}
        pending.push([work, request])
        return request
      }
      const write = work => {
        assert.equal(mode, 'readwrite')
        return ask(work)
      }
      const files = {
        get: key => ask(() => structuredClone(values.get(key))),
        getAllKeys: () => ask(() => [...values.keys()]),
        put(value, key) {
          const copy = structuredClone(value)
          return write(() => { values.set(key, copy) })
        },
        delete: key => write(() => { values.delete(key) }),
      }
      const transaction = {
        error: null,
        objectStore: () => files,
        abort() {
          ended = true
          turn().then(() => transaction.onabort())
        },
      }
      turn().then(async () => {
        while (!ended && pending.length) {
          const [work, request] = pending.shift()
          request.result = work()
          request.onsuccess?.()
          await turn()
        }
        if (ended) return
        ended = true
        if (mode === 'readwrite' && tab.full) {
          transaction.error = new DOMException('Storage is full.', 'QuotaExceededError')
          transaction.onabort()
          return
        }
        if (mode === 'readwrite') tab.databases.set(name, values)
        transaction.oncomplete?.()
      })
      return transaction
    },
  }
}

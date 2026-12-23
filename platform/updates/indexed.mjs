// Keeps installed updates in one IndexedDB database. A Web Lock admits one tab.
import { checkSize, createStore } from './store.mjs'

const FILES = 'files'
const REVISION = 'revision'
// After a reload the previous page can hold its lock for a moment longer.
const LOCK_WAIT = 1000

export async function openIndexed(name) {
  if (typeof name !== 'string') throw new TypeError('The update store needs a database name.')
  if (!globalThis.navigator?.locks || !globalThis.indexedDB) {
    throw new Error('Updates need Web Locks and IndexedDB, which require a secure page.')
  }
  const unlock = await lock(name)
  let database, revision
  try {
    database = await openDatabase(name)
    revision = await settle(database.transaction(FILES).objectStore(FILES).get(REVISION))
  } catch (cause) {
    database?.close()
    await unlock()
    throw new Error(`Could not open the update store "${name}". ${cause.message}`, { cause })
  }

  // Resolves only once the whole transaction is complete, with the result of the
  // request that `work` returns. Every write advances the revision. A page that
  // lost its lock, for example while suspended, finds a revision it does not
  // know and can no longer touch the store.
  const transact = (mode, work) => new Promise((resolve, reject) => {
    const transaction = database.transaction(FILES, mode, { durability: 'strict' })
    const files = transaction.objectStore(FILES)
    const next = mode === 'readwrite' ? (revision ?? 0) + 1 : revision
    let request, refusal
    transaction.oncomplete = () => {
      revision = next
      resolve(request?.result)
    }
    transaction.onabort = () => {
      reject(refusal ?? transaction.error ?? new Error('The browser cancelled the transaction.'))
    }
    const current = files.get(REVISION)
    current.onsuccess = () => {
      if (current.result !== revision) {
        refusal = new Error('Another tab has changed the update store. Reload this page.')
        transaction.abort()
        return
      }
      if (next !== revision) files.put(next, REVISION)
      request = work(files)
    }
  })

  return createStore({
    async load(name, limit) {
      const bytes = await transact('readonly', files => files.get(name))
      if (bytes === undefined) return null
      if (!(bytes instanceof Uint8Array)) throw new TypeError('The saved value is not a Uint8Array.')
      checkSize('The saved value', bytes.length, limit)
      return bytes
    },
    save: (name, bytes) => transact('readwrite', files => files.put(bytes, name)),
    prune: isStale => transact('readwrite', files => {
      const names = files.getAllKeys()
      names.onsuccess = () => {
        for (const name of names.result) if (isStale(name)) files.delete(name)
      }
    }),
    close() {
      database.close()
      return unlock()
    },
  })
}

// Resolves with a function that releases the lock and waits until it is free.
// The browser releases it if the page goes away first.
function lock(name) {
  const signal = AbortSignal.timeout(LOCK_WAIT)
  return new Promise((resolve, reject) => {
    const held = navigator.locks.request('rend-updates:' + name, { signal }, () => (
      new Promise(release => resolve(() => {
        release()
        return held
      }))
    )).catch(cause => {
      reject(signal.aborted ? new Error(`The update store "${name}" is open in another tab.`, { cause }) : cause)
    })
  })
}

async function openDatabase(name) {
  const request = indexedDB.open(name, 1)
  request.onupgradeneeded = () => request.result.createObjectStore(FILES)
  const database = await settle(request)
  // Let the browser or a test delete the database. Later calls then fail.
  database.onversionchange = () => database.close()
  return database
}

function settle(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

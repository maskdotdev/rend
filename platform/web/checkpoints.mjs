// The run and the recording keep the same opening, even if a checkpoint commits while they are playing.
import { openSaveStore } from "./save-store.mjs"

export async function openCheckpoints({ game, web, words, schema }, fail) {
  const store = await openSaveStore(game, web, words)
  let { head, words: initial, recovered } = await store.load()
  if (initial && initial[0] > schema) throw Error("This save needs a newer game. Nothing was changed.")
  if (recovered) console.warn("Recovered the last intact save.")
  const batch = data => Uint32Array.of(7, data.length, ...data) // a save, as in engine/src/play.blood
  let latest = initial && batch(initial), pending, writing = false

  // One transaction at a time. Keep only the most recent waiting checkpoint.
  async function flush() {
    writing = true
    try {
      while (pending) {
        const next = pending
        pending = null
        head = await store.commit(head, next.subarray(2))
      }
    } catch (error) {
      store.close()
      fail(error)
    } finally { writing = false }
  }

  return {
    opening: () => latest,
    record(history) {
      const count = history[33]
      if (!count || count > words || history[34] !== schema) throw Error("The game supplied an invalid save.")
      const data = history.subarray(34, 34 + count)
      if (latest && count === latest[1] && data.every((value, i) => latest[i + 2] === value)) return
      pending = latest = batch(data)
      if (!writing) void flush()
    },
  }
}

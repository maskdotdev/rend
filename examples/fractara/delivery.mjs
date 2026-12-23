// A gateway snapshot arrives as a burst of private facts. Present the two
// streams in parallel, preserving order within each player's stream.
import { IDLE } from "../../tools/preview/actions.mjs"

const FRESH = 1, STUN = 8, BAG = 10

async function deliver(seat, updates, closing) {
  for (const { lane, world, tag, call, expiresAtMs } of updates) {
    if (seat.client.closed || closing() || seat.lane !== lane) return
    if (seat.stalled && tag !== FRESH) continue
    if (tag === STUN && Number.isFinite(expiresAtMs)) {
      call.pointer = Math.max(0, Math.ceil((expiresAtMs - Date.now()) * 0.06))
    }
    try {
      await seat.client.request("call", call)
      // An input received before this acknowledgement still belongs to the
      // previous hunt. Never send that input to the replacement world.
      if (tag === FRESH) {
        if (world) seat.world = world
        seat.pickup = null
        seat.stalled = false
        seat.error = null
      }
      if (tag === BAG && call.y > 0) seat.pickup = call
    } catch (error) {
      if (seat.client.closed || closing() || seat.lane !== lane) return
      seat.error = error.message
      seat.stalled = true
      console.error(seat.client.name, "could not apply gateway update", error.message)
    }
  }
}

export function delivery(enqueue, closing) {
  let batch
  return function fact(seat, { tag, value, aux, expiresAtMs }, world) {
    // Reserve the receipt immediately so a pending switch detects the update.
    const x = ++seat.receipt * 256 + tag
    const call = { ...IDLE, op: 8, x, y: value, pointer: aux }
    if (!batch) {
      const group = batch = new Map()
      // Only batch facts from this synchronous read. A later read must queue
      // behind any intervening user action, save, reload or server switch.
      queueMicrotask(() => { batch = null })
      enqueue(() => Promise.all([...group].map(([seat, updates]) => deliver(seat, updates, closing))))
        .catch(error => { if (!closing()) console.error("Fractara delivery failed", error.message) })
    }
    if (!batch.has(seat)) batch.set(seat, [])
    batch.get(seat).push({ lane: seat.lane, world, tag, call, expiresAtMs })
  }
}

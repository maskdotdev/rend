// The desktop and browser acknowledge the same input on different transports.
// The preview queue finishes the whole input before it runs this flush. That
// makes even a fully prepared world wait for both serials, without a timer.
export function sharedResets(enqueue, post) {
  const waiting = new Map()
  return (seat, serial) => {
    const first = waiting.size === 0
    waiting.set(seat.client.key, { seat, serial, world: seat.world })
    if (!first) return
    enqueue(() => {
      const turns = new Map()
      for (const [key, { seat, serial, world }] of waiting) {
        if (seat.client.closed || seat.world !== world) continue
        const requests = turns.get(world) ?? []
        requests.push({ key, serial })
        turns.set(world, requests)
      }
      waiting.clear()
      for (const [world, requests] of turns) post({ op: "reset", world, requests })
    }).catch(() => waiting.clear()) // The preview closed before this input finished.
  }
}

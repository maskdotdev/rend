// Keep the landing until a tick has seen it, even if the same finger has already moved or lifted.
const KIND = 2, DOWN = 1 << 28, LEFT = 2 << 28, CANCELED = 3 << 28
const FREE = -1

export function trackFingers(project) {
  const slots = Array.from({ length: project.fingers }, () => ({ pointer: null, first: FREE, now: FREE, sent: FREE }))
  const start = 34 + project.messages.words
  let history

  function clear(slot) {
    slot.pointer = null
    slot.first = slot.now = slot.sent = FREE
  }

  return {
    bind(buffer, at) { history = new Uint32Array(buffer, at, project.history) },
    reset() { slots.forEach(clear) },
    get busy() {
      for (let i = 0; i < slots.length; i++) if (slots[i].now !== FREE) return true
      return false
    },
    point(event, point, reader) {
      const { pointerId, type } = event
      const place = point && (point.x | point.y << 12)
      if (type === "pointerdown") {
        if (!point.inside || reader?.available(point)) return
        for (let i = 0; i < slots.length; i++) {
          const slot = slots[i]
          if (slot.now !== FREE) continue
          slot.pointer = pointerId
          slot.first = place
          slot.now = place | DOWN
          return
        }
        return
      }
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i]
        if (slot.pointer !== pointerId) continue
        if (type === "pointermove") slot.now = place | DOWN
        else {
          slot.pointer = null
          slot.now = type === "pointerup" ? place | LEFT : slot.now | CANCELED
        }
      }
    },
    // Waiting consumes no gestures. Cancel only fingers the game has actually seen.
    interrupt() {
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i]
        if (slot.first !== FREE) clear(slot)
        else if (slot.pointer !== null) {
          slot.pointer = null
          slot.now |= CANCELED
        }
      }
    },
    queue(messages) {
      const at = start + messages.length
      let n = 0, changed = false
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i]
        if (slot.now === FREE) continue
        const word = slot.first !== FREE ? slot.first : slot.now
        if (word !== slot.sent) changed = true
        history[at + 2 + n++] = word | i << 24
      }
      if (!changed) return
      history[at] = KIND
      history[at + 1] = n
      history[32] = messages.length += 2 + n
    },
    consumed(length, playback) {
      for (let at = start; at < start + length; at += 2 + history[at + 1]) {
        if (history[at] !== KIND) continue
        for (let i = 0; i < history[at + 1]; i++) {
          const word = history[at + 2 + i]
          const slot = slots[word >> 24 & 15]
          if (word >= LEFT) clear(slot)
          else {
            slot.first = FREE
            slot.sent = (word & 0xffffff) | DOWN
            // A recording may stop with a finger still down. It has no live pointer.
            if (playback) slot.now = slot.sent | CANCELED
          }
        }
      }
    },
  }
}

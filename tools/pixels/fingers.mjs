// The kind of their message, as in engine/src/fingers.blood.
export const FINGERS = 2

// Each step names the fingers still down. Send the ones that left at their last place, once.
export function fingerSteps({ fingers, width, height }) {
  let previous = []
  return (list, step) => {
    if (!fingers) throw Error("Add fingers to export.json before using fingers in --inputs")
    if (!Array.isArray(list) || list.length > fingers) throw Error(`Input step ${step} needs a list of at most ${fingers} fingers`)
    const next = []
    for (const point of list) {
      if (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isInteger)) {
        throw Error(`Input step ${step} needs [id, x, y] in whole numbers for each finger`)
      }
      const [id, x, y] = point
      if (id < 0 || id >= fingers || next[id] !== undefined || x < 0 || x >= width || y < 0 || y >= height) {
        throw Error(`Input step ${step} needs distinct finger numbers from 0 to ${fingers - 1} and places on the stage`)
      }
      next[id] = x | y << 12 | id << 24
    }
    let changed = false
    const data = []
    for (let id = 0; id < fingers; id++) {
      const a = previous[id], b = next[id]
      if (a !== b) changed = true
      if (b !== undefined) data.push(a === undefined ? b : b | 1 << 28)
      else if (a !== undefined) data.push(a | 2 << 28)
    }
    previous = next
    if (changed) return new Uint32Array([FINGERS, data.length, ...data])
  }
}

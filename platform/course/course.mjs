// The course of tools/pixels/devices.mjs for JavaScript. course.c does the same on a device and must stay the same step
// for step. A browser loads this file alone, so it imports nothing.
const MAGIC = 0x31524352, HEAD = 6, WHOLE = 256

/** Packs legs of { seed, profile, version, runs: [[keys, x, y, ticks]] } into the bytes that every device reads. */
export function encodeCourse(legs, { every, report, words }) {
  const ticks = legs.reduce((sum, { runs }) => sum + runs.reduce((sum, run) => sum + run[3], 0), 0)
  return new Uint8Array(Uint32Array.from([MAGIC, ticks, legs.length, every, report, words,
    ...legs.flatMap(({ seed, profile, version, runs }) => [seed, profile, runs.length, version, ...runs.flatMap(([keys, x, y, n]) => [keys, (x | y << 16) >>> 0, n])])]).buffer)
}

export function decodeCourse(bytes) {
  const words = new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  if (words[0] !== MAGIC) throw Error("Cannot read the course")
  const legs = []
  for (let at = HEAD, leg = 0; leg < words[2]; leg++) {
    const [seed, profile, count, version] = words.subarray(at, at += 4), runs = []
    for (let i = 0; i < count; i++, at += 3) runs.push([words[at], words[at + 1] & 0xffff, words[at + 1] >>> 16, words[at + 2]])
    legs.push({ seed, profile, version, runs })
  }
  return { ticks: words[1], every: words[3], report: words[4], words: words[5], legs }
}

function digest(hash, words) {
  for (let i = 0; i < words.length; i++) {
    hash = Math.imul(hash ^ words[i], 16777619)
    hash ^= hash >>> 15 // see mix in course.c
  }
  return hash >>> 0
}
const hex = value => value.toString(16).padStart(8, "0")

/**
 * Plays the course in a machine that connect() of machine.mjs made with visual and interactive. `pause` is awaited at every
 * checkpoint, so a page can show how far it is. With `worldAt` it returns the world after that tick instead.
 */
export async function play(world, course, { pause, worldAt } = {}) {
  if (world.s.length !== course.words) throw Error("The course belongs to another build")
  const checkpoints = []
  let tick = 0, worlds = 2166136261, pictures = worlds, screens = worlds, frames = 0, ticking = 0, drawing = 0
  for (const { seed, profile, version, runs } of course.legs) {
    world.reset(seed, profile, version)
    for (const [keys, x, y, count] of runs) for (let n = 0; n < count; n++) {
      const from = performance.now()
      world.tick(keys, x, y, undefined, false)
      ticking += performance.now() - from
      tick++
      worlds = digest(worlds, world.s)
      screens = digest(screens, world.output)
      if (tick === worldAt) return world.s.slice()
      if (tick % course.every === 0) {
        const start = performance.now(), frame = world.frame(tick / course.every * 37 % (WHOLE + 1))
        drawing += performance.now() - start
        frames++
        pictures = digest(pictures, frame)
      }
      if (tick % course.report === 0 || tick === course.ticks) {
        checkpoints.push([tick, hex(worlds), hex(pictures), hex(screens)])
        await pause?.(tick, course.ticks)
      }
    }
  }
  if (tick !== course.ticks) throw Error("The course has another length")
  return { checkpoints, ticks: tick, frames, tickMs: ticking / tick, drawMs: drawing / Math.max(frames, 1) }
}

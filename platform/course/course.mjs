// The course of tools/pixels/devices.mjs for JavaScript. course.c does the same on a device and must stay the same step
// for step. A browser loads this file alone, so it imports nothing.
const MAGIC = 0x32524352, HEAD = 5, LEG = 7, WHOLE = 256, FRESH = 2166136261
const DIRTY = 8 // the bit of the first output word that waits for a picture. Only drawing clears it.

/**
 * Packs legs into the bytes that every device reads. A leg is { seed, profile, version, every, runs: [[keys, x, y, ticks]],
 * opening, mail: [[tick, message words]] }. It draws after each `every` ticks, or never if that is 0. `opening` is the message
 * that a run starts with, and the ticks of the mail count from the start of the leg.
 */
export function encodeCourse(legs, { report, words }) {
  const all = [MAGIC, 0, legs.length, report, words]
  for (const { seed, profile, version, every, runs, opening = [], mail = [] } of legs) {
    all.push(seed, profile, version, every, runs.length, opening.length, mail.reduce((sum, [, batch]) => sum + 2 + batch.length, 0))
    for (const [keys, x, y, n] of runs) {
      all.push(keys, (x | y << 16) >>> 0, n)
      all[1] += n
    }
    for (const word of opening) all.push(word)
    for (const [tick, batch] of mail) {
      all.push(tick, batch.length)
      for (const word of batch) all.push(word)
    }
  }
  return new Uint8Array(Uint32Array.from(all).buffer)
}

export function decodeCourse(bytes) {
  const words = new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  if (words[0] !== MAGIC) throw Error("Cannot read the course")
  const legs = []
  for (let at = HEAD, leg = 0; leg < words[2]; leg++) {
    const [seed, profile, version, every, count, opened, sent] = words.subarray(at, at += LEG), runs = [], mail = []
    for (let i = 0; i < count; i++, at += 3) runs.push([words[at], words[at + 1] & 0xffff, words[at + 1] >>> 16, words[at + 2]])
    const opening = words.slice(at, at += opened)
    for (const end = at + sent; at < end;) mail.push([words[at], words.slice(at + 2, at += 2 + words[at + 1])])
    legs.push({ seed, profile, version, every, runs, opening, mail })
  }
  return { ticks: words[1], report: words[3], words: words[4], legs }
}

function mix(hash, word) {
  hash = Math.imul(hash ^ word, 16777619)
  return hash ^ hash >>> 15 // see mix in course.c
}
function digest(hash, words) {
  for (let i = 0; i < words.length; i++) hash = mix(hash, words[i])
  return hash >>> 0
}
/** The hash that a recording keeps of its last world. */
function recorded(words) {
  let hash = FRESH
  for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ words[i], 16777619)
  return hash >>> 0
}
const hex = value => value.toString(16).padStart(8, "0")

/**
 * Plays the course in a machine that connect() of machine.mjs made with visual and interactive. `pause` is awaited at every
 * checkpoint, so a page can show how far it is. With `worldAt` it returns the world after that tick instead. `ends` has a row for
 * each leg: the hash of its last world, and the digests of all its worlds and of all its sessions. The last leaves out DIRTY, so
 * none of them depends on how often the leg drew. The checkpoints have every bit.
 */
export async function play(world, course, { pause, worldAt } = {}) {
  if (world.s.length !== course.words) throw Error("The course belongs to another build")
  const checkpoints = [], ends = []
  let tick = 0, pictures = FRESH, frames = 0, ticking = 0, drawing = 0, pastWorlds = FRESH, pastScreens = FRESH
  for (const { seed, profile, version, every, runs, opening, mail = [] } of course.legs) {
    world.reset(seed, profile, version, opening?.length ? opening : undefined)
    let worlds = FRESH, screens = FRESH, quiet = FRESH, step = 0, post = 0
    for (const [keys, x, y, count] of runs) for (let n = 0; n < count; n++) {
      const batch = mail[post]?.[0] === step ? mail[post++][1] : undefined, from = performance.now()
      world.tick(keys, x, y, batch, false)
      ticking += performance.now() - from
      tick++
      step++
      worlds = digest(worlds, world.s)
      screens = digest(screens, world.output)
      quiet = digest(mix(quiet, world.output[0] & ~DIRTY), world.output.subarray(1))
      if (world.project?.messages) { // what it asks the world outside
        const request = world.request()
        screens = digest(screens, request)
        quiet = digest(quiet, request)
      }
      if (tick === worldAt) return world.s.slice()
      if (every && step % every === 0) {
        const start = performance.now(), frame = world.frame(step / every * 37 % (WHOLE + 1))
        drawing += performance.now() - start
        frames++
        pictures = digest(pictures, frame)
      }
      if (tick % course.report === 0 || tick === course.ticks) {
        checkpoints.push([tick, hex(mix(pastWorlds, worlds) >>> 0), hex(pictures), hex(mix(pastScreens, screens) >>> 0)])
        await pause?.(tick, course.ticks)
      }
    }
    if (post !== mail.length) throw Error("The course has messages after its last tick")
    ends.push([recorded(world.s), hex(worlds), hex(quiet)])
    pastWorlds = mix(pastWorlds, worlds)
    pastScreens = mix(pastScreens, screens)
  }
  if (tick !== course.ticks) throw Error("The course has another length")
  return { checkpoints, ends, ticks: tick, frames, tickMs: ticking / tick, drawMs: drawing / Math.max(frames, 1) }
}

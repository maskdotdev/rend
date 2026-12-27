// Turns the events of a session into sound, with the table that the game names in export.json. sound.mjs explains
// the table. Browsers only start sound from a gesture, and a device without sound must not stop the game.
import { createSound } from "./sound.mjs"

/** `recordings` is the block that tools/pixels/build.mjs packs: a list of names and sizes, then the files. `reads`
 *  gives the place and type of the fields of World that `voice` follows. */
export function createEventSound({ cues, voice, reads = {}, recordings }) {
  const start = 4 + new DataView(recordings.buffer, recordings.byteOffset).getUint32(0, true), files = {}
  let at = start, opening
  for (const [name, size] of JSON.parse(new TextDecoder().decode(recordings.subarray(4, start)))) {
    files[name] = recordings.subarray(at, at += size)
  }
  const sound = createSound({ cues, voice, load: async name => files[name].slice().buffer })
  return {
    unlock() { opening ??= sound.toggle().catch(() => {}) },
    mute() { if (opening) opening = opening.then(() => sound.toggle()).catch(() => {}) },
    /** With vibration the player unpacks events once for both and passes (id, level). */
    hear(low, high) {
      if (import.meta.rendVibration) return sound.play(low, high)
      for (const word of [low, high]) for (let bits = word; bits; bits >>>= 8) sound.play((bits & 255) >> 3, bits & 7)
    },
    /** Moves the sounds that never stop, or fades them out. `run` holds the words of the world. */
    follow(run, playing) {
      if (!sound.on || !voice) return
      if (!playing) return sound.hush()
      const { buffer, byteOffset, length } = run
      const view = { uint32_t: run, int32_t: new Int32Array(buffer, byteOffset, length), float: new Float32Array(buffer, byteOffset, length) }
      sound.follow(Object.fromEntries(Object.entries(reads).map(([name, [at, type]]) => [name, view[type][at]])))
    },
  }
}

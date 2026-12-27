// Turns the events of a session into sound, with the table that the game names in export.json. sound.mjs explains
// the table. Browsers only start sound from a gesture, and a device without sound must not stop the game.
import { createSound } from "./sound.mjs"

/** `recordings()` brings the block that tools/pixels/build.mjs packs: a list of names and sizes, then the files. `reads`
 *  gives the place and type of the fields of World that `voice` follows. */
export function createEventSound({ cues, voice, reads = {}, recordings }) {
  let files, opening
  async function open() {
    const block = await recordings(), start = 4 + new DataView(block.buffer, block.byteOffset).getUint32(0, true), found = {}
    let at = start
    for (const [name, size] of JSON.parse(new TextDecoder().decode(block.subarray(4, start)))) found[name] = block.subarray(at, at += size)
    return found
  }
  const all = () => files ??= open(), sound = createSound({ cues, voice, load: async name => (await all())[name].slice().buffer })
  return {
    /** Brings the recordings before anyone asks for sound. Without them the game stays quiet. */
    fetch() { all().catch(() => { files = undefined }) },
    level: sound.level,
    unlock() { opening ??= sound.toggle().catch(() => {}) },
    mute() { if (opening) opening = opening.then(() => sound.toggle()).catch(() => {}) },
    /** Plays the events of one tick, as engine/src/events.blood packs them. */
    hear(events) {
      for (let i = 0; i < events.length && events[i]; i++) sound.play(events[i] >> 3, events[i] & 7)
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

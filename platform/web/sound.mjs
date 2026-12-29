// Plays the sounds a game's table asks for. The game reports what happened and never knows how it sounds.
//
// A cue is one part or a list of parts. Each part is one of
//   { sound: "impact" }                     a recording, by name, or a list of takes that play in turn
//   { tone: [880, 1320], wave: "square" }   a note that slides from one pitch to the other, in hertz
//   { noise: [4000, 300] }                  filtered noise, by its cutoff
// with `gain`, `after` and `time` in seconds, and `pitch`, a multiplier for each event level.
//
// `voice(state)` describes the sounds that never stop, such as an engine: { engine: { tone: 90, gain: 0.1 } }.
// Each one glides to its new pitch and loudness. Leave a name out, or call `hush`, to fade it out.

/** The names of the recordings a game needs. */
export const recordings = (cues) => [
  ...new Set(
    Object.values(cues)
      .flat()
      .flatMap((part) => part.sound ?? []),
  ),
]

/** `load(name)` returns the bytes of a recording. */
export function createSound({ cues, voice, load }) {
  const samples = {}, turns = new Map()
  const voices = new Map()
  let context, output, hiss, gain, level = 1
  let on = false

  async function open() {
    context = new AudioContext()
    await context.resume()
    // Several loud events in one tick must not clip.
    output = context.createDynamicsCompressor()
    gain = context.createGain()
    gain.gain.value = level
    output.connect(gain).connect(context.destination)
    await Promise.all(
      recordings(cues).map(async (name) => {
        samples[name] = await context.decodeAudioData(await load(name))
      }),
    )
    // A browser builds the table of a wave when it first needs one, and noise has to be made. On a phone that takes as long
    // as two pictures, which nobody may notice now and everybody would in the middle of a fight.
    const parts = Object.values(cues).flat()
    for (const wave of new Set(parts.filter((part) => part.tone).map((part) => part.wave ?? "sine"))) {
      context.createOscillator().type = wave
      await new Promise((done) => setTimeout(done))
    }
    if (parts.some((part) => part.noise)) hiss = noise()
  }
  /** A second of noise, for a game that has any. */
  function noise() {
    const made = context.createBuffer(1, context.sampleRate, context.sampleRate), wave = made.getChannelData(0)
    for (let i = 0; i < wave.length; i++) wave[i] = Math.random() * 2 - 1
    return made
  }
  function source(part) {
    if (part.noise) {
      hiss ??= noise()
      const node = context.createBufferSource()
      const filter = context.createBiquadFilter()
      node.buffer = hiss
      node.loop = true
      filter.type = part.band ? "bandpass" : "lowpass"
      filter.Q.value = part.band ?? 0.7
      node.connect(filter)
      return { node, out: filter, pitch: filter.frequency }
    }
    const node = context.createOscillator()
    node.type = part.wave ?? "sine"
    return { node, out: node, pitch: node.frequency }
  }
  function sound(part, level) {
    const pitch = part.pitch?.[Math.min(level, part.pitch.length - 1)] ?? 1
    const start = context.currentTime + (part.after ?? 0)
    const gain = context.createGain()
    gain.connect(output)
    if (part.sound) {
      const node = context.createBufferSource()
      const takes = [part.sound].flat(), turn = turns.get(part) ?? 0
      turns.set(part, (turn + 1) % takes.length)
      node.buffer = samples[takes[turn]]
      node.playbackRate.value = pitch
      gain.gain.value = part.gain ?? 0.39
      node.connect(gain)
      node.start(start)
      return
    }
    const { node, out, pitch: hertz } = source(part)
    const [from, to = from] = part.tone ?? part.noise
    const end = start + (part.time ?? 0.12)
    hertz.setValueAtTime(from * pitch, start)
    hertz.exponentialRampToValueAtTime(to * pitch, end)
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(part.gain ?? 0.1, start + 0.008)
    gain.gain.exponentialRampToValueAtTime(0.0001, end)
    out.connect(gain)
    node.start(start)
    node.stop(end + 0.02)
  }
  return {
    level(value) {
      level = value
      if (gain) gain.gain.setTargetAtTime(value, context.currentTime, 0.01)
    },
    get on() {
      return on
    },
    /** Turns sound on or off. The first call must come from a click, or the browser refuses it. */
    async toggle() {
      try {
        if (!context) await open()
        if (on) await context.suspend()
        else await context.resume()
        on = !on
      } catch (error) {
        await context?.close().catch(() => {})
        context = gain = null
        voices.clear()
        on = false
        throw error
      }
      return on
    },
    /** Plays one event. Unknown events are silent. */
    play(id, level = 0) {
      if (!on || document.hidden || !cues[id]) return
      for (const part of [cues[id]].flat()) sound(part, level)
    },
    /** Moves the continuous sounds to match the game. Call it once per drawn frame. */
    follow(state) {
      if (!on || !voice) return
      const wanted = voice(state)
      for (const [name, part] of Object.entries(wanted)) {
        let v = voices.get(name)
        if (!v) {
          v = source(part)
          v.gain = context.createGain()
          v.gain.gain.value = 0
          v.out.connect(v.gain).connect(output)
          v.node.start()
          voices.set(name, v)
        }
        v.pitch.setTargetAtTime(part.tone ?? part.noise, context.currentTime, 0.05)
        v.gain.gain.setTargetAtTime(part.gain, context.currentTime, 0.04)
      }
      for (const [name, v] of voices)
        if (!wanted[name]) v.gain.gain.setTargetAtTime(0, context.currentTime, 0.06)
    },
    /** Fades out the continuous sounds, for a pause or the end of a run. */
    hush() {
      if (context) for (const v of voices.values()) v.gain.gain.setTargetAtTime(0, context.currentTime, 0.06)
    },
  }
}

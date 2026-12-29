// Only the web player hears this. The world names a track after a tick. Nothing about playback goes back.
const rate = 48000, overlap = 0.005
// WebKit on a Mac leaves 576 samples before the music, other decoders 1105. Find the peak of
// a single encoded sample, then skip that delay and the 100 ms the builder keeps on either side.
export async function musicOffset(context, pulse) {
  const samples = (await context.decodeAudioData(pulse)).getChannelData(0)
  let peak = 0
  for (let i = 1; i < samples.length; i++) if (samples[i] > samples[peak]) peak = i
  return 0.1 + peak / rate
}

export function schedule(context, output, { buffer, frames }, when, first, offset) {
  const node = context.createBufferSource(), seam = context.createGain()
  const duration = frames / rate
  if (buffer.duration < offset + duration + overlap) throw Error("The music piece is too short.")
  node.buffer = buffer
  node.connect(seam).connect(output)
  if (!first) {
    // The source can round its first sample down while the gain rounds up.
    seam.gain.value = 0
    seam.gain.setValueAtTime(0, when)
    seam.gain.linearRampToValueAtTime(1, when + overlap)
  }
  seam.gain.setValueAtTime(1, when + duration)
  seam.gain.linearRampToValueAtTime(0, when + duration + overlap)
  node.start(when, offset, duration + overlap)
  return node
}

export function createMusic({ fade, tracks, pulse }, decodeBytes) {
  let context, output, timing, requested = 0, wanted = 0, paused = true, muted = false, level = 1
  const voices = new Map()
  function volume() {
    if (context) output.gain.setTargetAtTime(muted ? 0 : level, context.currentTime, 0.006)
  }

  function remove(voice) {
    if (voice.timer) voice.timer.onended = null
    voices.delete(voice.id)
    voice.controller.abort()
    for (const node of voice.nodes) {
      node.onended = null
      node.stop()
    }
    voice.gain.disconnect()
  }

  // A reversal cuts the old line at the exact level reached, even on browsers without cancelAndHoldAtTime.
  function ramp(voice, to, seconds) {
    const at = context.currentTime + 0.01, gain = voice.gain.gain
    if (voice.to === to && (to || voice.timer && voice.end <= at + seconds)) return
    const crossing = at <= voice.end
    const from = crossing ? voice.from + (voice.to - voice.from) * (at - voice.start) / (voice.end - voice.start) : voice.to
    gain.cancelScheduledValues(at)
    if (crossing) gain.linearRampToValueAtTime(from, at)
    else gain.setValueAtTime(from, at)
    gain.linearRampToValueAtTime(to, at + seconds)
    Object.assign(voice, { start: at, end: at + seconds, from, to })

    // Retire a silent track on the same clock, so a pause stops this too.
    if (voice.timer) {
      voice.timer.onended = null
      voice.timer.stop()
      voice.timer = null
    }
    if (!to) {
      const timer = voice.timer = context.createConstantSource()
      timer.onended = () => { remove(voice); mix() }
      timer.start()
      timer.stop(voice.end)
    }
  }

  // Keep one piece ahead. A short introduction may be only one sample long, so have both pieces
  // before starting. The end event only refills the queue. Joins are scheduled on the audio clock.
  async function play(voice, track) {
    const { id, gain, nodes, controller: { signal } } = voice
    const { parts, repeat } = track
    let index = 0, when, loop, offset
    async function next() {
      if (loop) return loop
      const [part, frames] = parts[index]
      let bytes
      if (typeof part === "number") {
        // An adaptive page can play before the browser has read its music.
        if (import.meta.rendVariants && document.readyState === "loading") {
          await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }))
        }
        bytes = decodeBytes(document.getElementById("music" + part).textContent).buffer
      } else {
        const response = await fetch(part, { signal })
        if (!response.ok) throw Error(`${part} returned ${response.status}`)
        bytes = await response.arrayBuffer()
      }
      const piece = { buffer: await context.decodeAudioData(bytes), frames }
      if (index === repeat && repeat === parts.length - 1) loop = piece
      if (++index === parts.length) index = repeat
      return piece
    }
    function queue(piece) {
      when = Math.max(when, context.currentTime)
      const node = schedule(context, gain, piece, when, !voice.ready, offset)
      nodes.add(node)
      when += piece.frames / rate
      return new Promise(done => { node.onended = () => { nodes.delete(node); done() } })
    }
    try {
      timing ??= musicOffset(context, decodeBytes(pulse).buffer)
      offset = await timing
      if (signal.aborted) return
      let first = await next()
      if (signal.aborted) return
      let piece = await next()
      if (signal.aborted) return
      when = context.currentTime + 0.01
      let ended = queue(first)
      first = null // This function can stay asleep between pieces for the whole run.
      voice.ready = true
      mix()
      while (!signal.aborted) {
        const following = queue(piece)
        await ended
        if (signal.aborted) return
        ended = following
        piece = await next()
      }
    } catch (error) {
      if (signal.aborted) return
      console.warn(`Cannot play music track ${id}. Check its file and audio support.`, error)
      remove(voice)
      if (id === wanted) wanted = 0
      mix()
    }
  }

  function mix() {
    if (!context || paused) return
    const target = voices.get(wanted)
    if (wanted && !target) {
      if (voices.size === 2) {
        // A third place must wait for a slot. Shorten the outgoing fade.
        for (const voice of voices.values()) if (!voice.to) { ramp(voice, 0, 0.02); break }
        return
      }
      const gain = context.createGain()
      gain.gain.value = 0
      gain.connect(output)
      const voice = { id: wanted, gain, nodes: new Set(), controller: new AbortController(), to: 0, end: 0 }
      voices.set(wanted, voice)
      play(voice, tracks[wanted - 1])
      return
    }
    if (target && !target.ready) return
    for (const voice of voices.values()) ramp(voice, voice === target ? tracks[wanted - 1].volume : 0, fade)
  }

  return {
    unlock() {
      try {
        if (!context) {
          const device = new AudioContext({ sampleRate: 48000 })
          output = device.createGain()
          output.gain.value = muted ? 0 : level
          output.connect(device.destination)
          context = device
          mix()
        }
        if (!paused && context.state !== "running") context.resume().catch(() => {})
      } catch (error) { console.warn("Music needs a working audio device.", error) }
    },
    want(id) {
      if (id === requested) return
      requested = id
      if (id > tracks.length) {
        console.warn(`Add music track ${id} to export.json or return zero for silence.`)
        id = 0
      }
      wanted = tracks[id - 1]?.volume ? id : 0
      mix()
    },
    level(value) { level = value; volume() },
    mute() { muted = !muted; volume() },
    pause() {
      if (paused) return
      paused = true
      context?.suspend().catch(() => {})
    },
    follow(wait, focused) {
      if (wait || !focused || document.hidden) {
        this.pause()
      } else if (paused) {
        paused = false
        context?.resume().catch(() => {})
        mix()
      }
    },
  }
}

// Only the web player hears this. The world names a track after a tick. Nothing about playback goes back.
async function decode(context, part, signal) {
  if (typeof part === "number") {
    const data = document.getElementById("music" + part).textContent
    return context.decodeAudioData(Uint8Array.fromBase64(data).buffer)
  }
  const response = await fetch(part, { signal })
  if (!response.ok) throw Error(`${part} returned ${response.status}`)
  return context.decodeAudioData(await response.arrayBuffer())
}

// Sliders live with the player, even when the game has no save.
function levels(key, effects, change) {
  const panel = document.createElement("details")
  panel.style.cssText = "position:fixed;top:max(.5em,env(safe-area-inset-top));right:.5em;z-index:3;" +
    "background:#050912e6;padding:.6em;border-radius:.5em"
  panel.innerHTML = "<summary>Volume</summary>"
  panel.onkeydown = event => { if (event.code !== "KeyM" && event.code !== "Escape") event.stopPropagation() }
  function slider(name, set) {
    const label = document.createElement("label"), input = document.createElement("input")
    const storage = `rend:${key}:${name}`
    input.type = "range"
    input.style.cssText = "margin-left:.8em;min-height:2.6em;accent-color:#ffcd75"
    input.value = "100"
    try { input.value = localStorage.getItem(storage) ?? "100" } catch {}
    set(input.valueAsNumber / 100)
    input.oninput = () => {
      set(input.valueAsNumber / 100)
      try { localStorage.setItem(storage, input.value) } catch {}
    }
    label.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-top:.5em"
    label.append(name, input)
    panel.append(label)
  }
  slider("Music", change)
  if (effects) slider("Sounds", value => effects.set(value))
  document.getElementById("app").append(panel)
  return panel
}

export function createMusic({ name, music: { fade, tracks } }, effects) {
  let context, output, requested = 0, wanted = 0, paused = true, muted = false, level
  const voices = new Map()
  const panel = levels(name, effects, value => { level = value; volume() })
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
    let index = 0, when
    async function next() {
      const buffer = await decode(context, parts[index], signal)
      const loop = index === repeat && repeat === parts.length - 1
      if (++index === parts.length) index = repeat
      return { buffer, loop }
    }
    function queue({ buffer, loop }) {
      const node = context.createBufferSource()
      node.buffer = buffer
      node.loop = loop
      node.connect(gain)
      nodes.add(node)
      when = Math.max(when, context.currentTime)
      node.start(when)
      when += buffer.duration
      return new Promise(done => { node.onended = () => { nodes.delete(node); done() } })
    }
    try {
      let first = await next()
      if (signal.aborted) return
      let piece = !first.loop && await next()
      if (signal.aborted) return
      when = context.currentTime + 0.01
      let ended = queue(first)
      first = null // This function can stay asleep between pieces for the whole run.
      voice.ready = true
      mix()
      while (piece && !signal.aborted) {
        const following = queue(piece)
        if (piece.loop) return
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
    mute() { muted = !muted; volume() },
    pause() {
      if (paused) return
      paused = true
      context?.suspend().catch(() => {})
    },
    follow(wait, focused) {
      if (panel.hidden === wait) panel.hidden = !wait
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

// The phone takes a whole pattern. A controller takes one pulse at a time.
// Leave quiet after either, even when the game reports a hit on every tick.
export function createVibration(app, project) {
  const key = "rend:vibration:" + project.name
  const reduce = matchMedia("(prefers-reduced-motion: reduce)")
  let touch = matchMedia("(any-pointer: coarse)").matches
  let choice, on, pad, best
  let motor, timer, end = -Infinity, pattern, index, due
  const effect = { duration: 0, strongMagnitude: 0, weakMagnitude: 0 }
  try { choice = localStorage.getItem(key) } catch {}
  const button = document.createElement("button")
  button.hidden = true
  button.style.cssText = `position:absolute; z-index:2; top:max(8px,env(safe-area-inset-top)); right:max(8px,env(safe-area-inset-right));
    padding:.6em; color:inherit; background:#050912de; border:1px solid #ffedcc66; border-radius:.6em`
  app.append(button)

  function update() {
    on = choice == null ? !reduce.matches : choice === "on"
    button.textContent = "Vibration " + (on ? "on" : "off")
    button.ariaPressed = String(on)
    if (!on) stop()
  }
  function toggle() {
    choice = on ? "off" : "on"
    update()
    try { localStorage.setItem(key, choice) } catch {}
  }
  button.onclick = toggle
  reduce.addEventListener("change", update)
  update()

  // Browsers may throw, reject or do nothing when a device goes away.
  const ignore = () => {}
  function stop() {
    if (!pattern) return
    pattern = null
    clearTimeout(timer)
    if (performance.now() >= end) return
    try {
      if (!motor) navigator.vibrate(0)
      else (motor.reset ? motor.reset() : motor.pulse(0, 0))?.catch(ignore)
    } catch {}
  }
  function pulse() {
    const now = performance.now()
    if (document.hidden || !pad?.connected || now > due + 32) return stop()
    effect.duration = pattern[index]
    end = Math.max(end, now + effect.duration)
    try {
      const done = motor.playEffect ? motor.playEffect("dual-rumble", effect) : motor.pulse(effect.strongMagnitude, effect.duration)
      done?.catch(ignore)
    } catch { return }
    if (index + 1 < pattern.length) {
      due = now + effect.duration + pattern[index + 1]
      index += 2
      timer = setTimeout(pulse, due - performance.now())
    }
  }

  // Build the eight strengths once. Phones have duration alone, controllers have amplitude too.
  const patterns = []
  for (const [id, times] of Object.entries(project.vibration)) for (let level = 0; level < 8; level++) {
    const strength = (level + 1) / 8
    const phone = times.map((ms, i) => i % 2 ? ms : Math.round(ms * (1 + strength) / 2))
    patterns[id * 8 + level] = { times, phone, strength, length: times.reduce((a, b) => a + b) }
  }
  const rumble = pad => pad?.vibrationActuator ?? pad?.hapticActuators?.[0]
  return {
    toggle, stop,
    device(next, pointerType) {
      if (pointerType === "touch") touch = true
      if (pad?.index !== next?.index) stop()
      pad = next
    },
    // One byte per event, first to last, from engine/src/events.blood.
    read(events) {
      for (let i = 0; i < events.length && events[i]; i++) {
        const hit = patterns[events[i]]
        if (hit && (!best || hit.strength > best.strength)) best = hit
      }
    },
    show(live, waiting) {
      const hit = best
      best = null
      const hide = !waiting || !(touch && navigator.vibrate || rumble(pad))
      if (button.hidden !== hide) button.hidden = hide
      if (!live || !hit || !on || document.hidden) return
      const now = performance.now()
      if (now < end + 150) return
      clearTimeout(timer)
      end = now + hit.length
      motor = rumble(pad)
      if (motor) {
        pattern = hit.times
        effect.strongMagnitude = effect.weakMagnitude = hit.strength
        index = 0
        due = now
        pulse()
      } else if (navigator.vibrate && navigator.userActivation?.hasBeenActive !== false) {
        pattern = hit.phone
        try { navigator.vibrate(pattern) } catch {}
      }
    },
  }
}

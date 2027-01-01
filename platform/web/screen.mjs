// Only the message sent to Blood can change the stage. A new window can always show the old list.
import { fit } from "./quads.mjs"

export function followScreen(project, app, canvas, surface, listen, route) {
  const { min, max, pixel, kind, words } = project.screen
  const view = window.visualViewport
  const safe = document.getElementById("safe"), layers = app.querySelectorAll(".stage")
  const pressed = new Set(), size = new Uint32Array(2 + words), next = new Uint32Array(2 + words)
  const start = 34 + project.messages.words
  let history, pending, timer, lost, settled, ready = false, across, down, place, before

  // A drag, browser bars or a keyboard can give us a different size every frame.
  function changed() {
    // A phone that turns or unfolds takes the picture from under a finger, and may never say that it left.
    if (pressed.size && Math.abs((view?.width || innerWidth) - before) > before / 5) {
      clearTimeout(lost)
      lost = setTimeout(() => pressed.clear(), 2000)
    }
    settled = ready = false
    clearTimeout(timer)
    timer = setTimeout(() => { ready = true }, 150)
  }
  listen(window, "resize", changed)
  if (view) listen(view, "resize scroll", changed)
  new ResizeObserver(changed).observe(safe)
  listen(window, "pointerdown", event => pressed.add(event.pointerId))
  listen(window, "pointerup pointercancel", event => pressed.delete(event.pointerId))
  listen(window, "blur", () => pressed.clear())

  function measure() {
    const w = before = view?.width || innerWidth, h = view?.height || innerHeight
    // Keep the preferred scale where it fits, then keep the shape where that is possible.
    const scale = Math.min(w / min[0], h / min[1], Math.max(pixel, w / max[0], h / max[1]))
    const x = Math.min(max[0], Math.max(min[0], Math.round(w / scale)))
    const y = Math.min(max[1], Math.max(min[1], Math.round(h / scale)))
    const ratio = devicePixelRatio || 1
    const a = Math.round(w * ratio), b = Math.round(h * ratio)
    const [left, top, wide, high] = fit(a, b, x, y)
    // The safe area can depend on the height of the app.
    app.style.width = w + "px"
    app.style.height = h + "px"
    app.style.left = (view?.offsetLeft || 0) + "px"
    app.style.top = (view?.offsetTop || 0) + "px"
    const css = getComputedStyle(safe)
    const inset = (edge, bar, length, units) => Math.max(0, Math.ceil((parseFloat(edge) * ratio - bar) * units / length))
    next[0] = kind
    next[1] = words
    next[2] = x
    next[3] = y
    next[4] = inset(css.top, top, high, y)
    next[5] = inset(css.right, a - left - wide, wide, x)
    next[6] = inset(css.bottom, b - top - high, high, y)
    next[7] = inset(css.left, left, wide, x)
    ready = false
    settled = true
  }

  return {
    bind(buffer, at) { history = new Uint32Array(buffer, at, project.history) },
    open(first) {
      measure()
      // A recording with no opening message starts at the project's size.
      pending = first !== null
      size.set(pending ? first ?? next : [kind, words, project.width, project.height, 0, 0, 0, 0])
      history[32] = pending ? size.length : 0
      if (pending) history.set(size, start)
    },
    // Called only between gestures. A quick tap waiting for a tick belongs to the old picture too.
    resize(live) {
      if (pressed.size) return false
      if (ready) measure()
      if (!live || !settled) return false
      settled = false
      for (let i = 2; i < next.length; i++) if (size[i] !== next[i]) {
        size.set(next)
        pending = true
        return true
      }
      return false
    },
    queue(messages) {
      if (!pending) return
      messages.add(size, size.length)
    },
    consumed(length) {
      // On playback only the batch knows which size to resume from. Skip the adapter's words.
      if (length && !pending) {
        for (let at = start; at < start + length; at += 2 + history[at + 1]) {
          if (history[at] === kind) for (let i = 0; i < size.length; i++) size[i] = history[at + i]
        }
      }
      pending = false
    },
    first() { return Array.from(size) },
    // A replay keeps its stage until the first live press.
    resume() { changed() },
    show(list) {
      if (this.width === list[36] && this.height === list[37] && across === surface.width && down === surface.height) return
      this.width = list[36]
      this.height = list[37]
      across = surface.width
      down = surface.height
      place = fit(across, down, this.width, this.height)
      if (layers.length) {
        const [x, y, w, h] = place
        const css = `left:${100 * x / across}%;top:${100 * y / down}%;width:${100 * w / across}%;height:${100 * h / down}%`
        for (const layer of layers) layer.style.cssText = css
      }
    },
    route(action, x, y = 0) { return route(action, x | this.width << 16, y | this.height << 16) },
    locate(event) {
      const { width, height } = this
      const box = canvas.getBoundingClientRect()
      const x = Math.floor(((event.clientX - box.left) * across / box.width - place[0]) * width / place[2])
      const y = Math.floor(((event.clientY - box.top) * down / box.height - place[1]) * height / place[3])
      return { x: Math.min(Math.max(x, 0), width - 1), y: Math.min(Math.max(y, 0), height - 1),
        inside: x >= 0 && x < width && y >= 0 && y < height, scale: place[2] * box.width / (across * width) }
    },
  }
}

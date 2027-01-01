// The layout of rend.Form. Only this page owns focus, selection and uncommitted text.
const HEADER = 3, LINE = 12, EDITING = 0, FINISHED = 1, LEFT = 2, FOCUSED = 3, MIDDLE = 256, BOLD = 512, FRAMED = 1024, KEYS = 2048
const keyboards = ["text", "numeric", "search", "email"]
const color = word => "#" + word.toString(16).padStart(8, "0")

export function createForm(project, stage, canvas, listen, release) {
  const { fields, bytes, kind } = project.typing
  const words = HEADER + fields * LINE, size = words + Math.ceil(fields * (bytes + 256) / 4)
  const root = document.createElement("div")
  root.id = "fields"
  root.className = "stage"
  // Safari on a phone zooms into a field with letters under 16 px and stays there. It ignores this for fingers.
  document.querySelector("meta[name=viewport]").content += ",maximum-scale=1"
  canvas.after(root) // Tab reaches these in order, then the reader's controls.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }), encoder = new TextEncoder()
  const lines = new Map(), pending = []
  let address, list, text, scene, changed, generation = 0, active, across, down, keys = 0

  // The keyboard may cover a fixed stage. Lift the whole picture so taps still line up.
  const view = window.visualViewport, app = canvas.parentElement
  let lift = 0
  function reveal() {
    if (project.screen || !view) return
    let next = 0
    if (active) {
      const box = active.node.getBoundingClientRect()
      next = Math.max(view.offsetTop - box.top + lift, Math.min(0, view.offsetTop + view.height - box.bottom + lift))
    }
    if (lift === next) return
    lift = next
    app.style.translate = lift ? "0 " + lift + "px" : ""
  }
  if (!project.screen && view) listen(view, "resize scroll", reveal)

  const room = () => { if (pending.length === 64) throw Error("Too many text fields are waiting. Resume play before typing more.") }
  /** The game may make room before the first letter. It gets no text, since it may be about to change its own. */
  function meet(line) {
    room()
    pending.push({ line, state: FOCUSED, data: Uint32Array.of(kind, 3, line.id, FOCUSED, 0) })
  }
  function submit(line, state) {
    const node = line.node
    // encodeInto stops before a scalar that would cross the limit. Leave selection alone on ordinary edits.
    const value = line.composing ? line.committed : node.value
    const edit = pending.at(-1)
    // Whoever leaves before the game heard that they came was never there.
    const replace = edit?.line === line && (edit.state === EDITING || edit.state === FOCUSED && state === LEFT)
    if (!replace) room()
    const data = new Uint32Array(5 + Math.ceil(line.bytes / 4))
    const { read, written } = encoder.encodeInto(value, new Uint8Array(data.buffer, 20, line.bytes))
    if (read !== value.length || line.composing) node.value = value.slice(0, read)
    line.committed = node.value
    data.set([kind, 3 + Math.ceil(written / 4), line.id, state, written])
    if (replace) pending.pop()
    pending.push({ line, state, data })
    line.pending = data
  }

  function create(id) {
    const node = document.createElement("input"), line = { id, node }
    node.autocomplete = "off"
    listen(node, "focus", () => {
      release()
      active = line
      line.committed = node.value
      meet(line)
      reveal()
    })
    listen(node, "compositionstart", () => { line.composing = true })
    listen(node, "compositionend", () => {
      line.composing = false
      if (active === line) submit(line, EDITING)
    })
    listen(node, "input", event => {
      if (active === line && !line.composing && !event.isComposing) submit(line, EDITING)
    })
    listen(node, "keydown", event => {
      event.stopPropagation()
      if (line.composing || event.isComposing || event.keyCode === 229) return
      if (event.key !== "Enter" && event.key !== "Escape") return
      event.preventDefault()
      line.finished = event.key === "Enter"
      node.blur()
    })
    listen(node, "blur", () => {
      if (active === line) {
        active = null
        submit(line, line.finished ? FINISHED : LEFT)
        reveal()
      }
      line.composing = line.finished = false
    })
    lines.set(id, line)
    return line
  }

  function close() {
    active = null
    pending.length = 0
    root.replaceChildren()
    lines.clear()
    reveal()
  }

  return {
    size,
    /** The game draws keys for one of its fields, so touches are text as well. */
    get keys() { return keys },
    reset(at, buffer) {
      address = at
      keys = 0
      new Uint32Array(buffer, at, size).fill(0)
      scene = undefined
    },
    queue(messages) {
      if (!pending.length) return false
      const { data } = pending[0]
      messages.add(data, 2 + data[1])
      return true
    },
    consumed() {
      if (!pending.length) return
      const { line, data, state } = pending.shift()
      if (line.pending === data) {
        line.pending = null
        // Enter and refocus may both happen before the game gets a tick to clear a chat line.
        if (state !== EDITING) line.value = undefined
      }
      changed = true
    },
    read(game, world, token) {
      if (scene !== token) {
        close()
        scene = token
        changed = true
      }
      const status = game.rend_fields(world, 1, address, 1)
      if (status & 2) throw Error("Increase typing.fields in export.json to fit the form.")
      if (status & 4) throw Error("A password never belongs in a field. Sign in on the page before the game.")
      if (status & 8) throw Error("Choose text, number, search or email for the field kind.")
      if (status & 16) throw Error("Use a label up to 256 bytes and UTF-8 text within the field limit and typing.bytes.")
      if (status) changed = true
      const buffer = game.memory.buffer
      if (list?.buffer !== buffer || list.byteOffset !== address) {
        list = new Uint32Array(buffer, address, words)
        text = new Uint8Array(buffer, address + 4 * words, fields * (bytes + 256))
      }
      if (status) {
        keys = 0
        for (let i = 0; i < list[0]; i++) keys |= list[HEADER + i * LINE + 8] & KEYS
      }
      return changed
    },
    show() {
      const { width, height } = stage
      // Measuring the page is slow, so look after the keyboard only when the edited field itself has moved.
      let moved = width !== across || height !== down
      if (!changed && !moved) return
      across = width
      down = height
      changed = false
      generation++
      let next = root.firstChild, start = 0
      for (let i = HEADER; i < HEADER + LINE * list[0]; i += LINE) {
        const id = list[i], x = list[i + 1], y = list[i + 2], w = list[i + 3], h = list[i + 4], size = list[i + 5]
        const line = lines.get(id) ?? create(id), { node } = line
        if (!id || line.generation === generation) throw Error("Give each text field a different positive id.")
        line.generation = generation
        if (!w || !h || x + w > width || y + h > height || !size || size > h || (list[i + 7] & 255) !== 255) {
          throw Error("Keep the field and letters on stage and give the field an opaque background.")
        }
        const label = decoder.decode(text.subarray(start, list[i + 10]))
        const value = decoder.decode(text.subarray(list[i + 10], list[i + 11]))
        start = list[i + 11]
        if (!label.trim() || /[\r\n]/.test(value)) throw Error("Give each field a label and one line of text.")
        const look = list[i + 8], keyboard = keyboards[look & 255]
        line.bytes = list[i + 9]
        if (node.inputMode !== keyboard) {
          node.inputMode = keyboard
          node.enterKeyHint = keyboard === "search" ? "search" : "done"
        }
        if (node.ariaLabel !== label) node.ariaLabel = label
        const css = `left:${100 * x / width}%;top:${100 * y / height}%;width:${100 * w / width}%;height:${100 * h / height}%;` +
          `font-size:${100 * size / width}cqw;color:${color(list[i + 6])};background:${color(list[i + 7])}` +
          (look & MIDDLE ? ";text-align:center" : "") + (look & BOLD ? ";font-weight:700" : "") + (look & FRAMED ? ";outline:none" : "")
        if (css !== line.css) {
          node.style.cssText = line.css = css
          // Another color moves nothing, so nobody has to measure for it.
          const place = [x, y, w, h].join()
          if (line === active && place !== line.place) moved = true
          line.place = place
        }
        // An older echo never replaces a newer edit. A changed value after delivery is the game's reply.
        if (!line.pending && !line.composing && (line !== active || value !== line.value) && node.value !== value) {
          node.value = line.committed = value
        }
        line.value = value
        if (node !== next) {
          if (node.isConnected && root.moveBefore) root.moveBefore(node, next)
          else root.insertBefore(node, next)
        }
        next = node.nextSibling
      }
      for (const [id, line] of lines) if (line.generation !== generation) {
        if (active === line) {
          active = null
          moved = true
        }
        line.node.remove()
        lines.delete(id)
      }
      if (moved) reveal()
    },
  }
}

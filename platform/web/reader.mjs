// The words of rend.Reader. Buttons stay transparent even in high contrast, with a visible keyboard focus ring.
// One update per 15 ticks at 60 Hz bounds the wait for touch exploration to about a quarter second.
const INTERVAL = 250
const HEADER = 3, ENTRY = 7
const TOGGLE = 1, TAB = 2, ITEM = 3, HEADING = 4, TEXT = 5, POLITE = 6, URGENT = 7
const PRESSED = 8, SELECTED = 16, DISABLED = 32, FOCUS = 64

export function createReader(project, stage, canvas, activate, guard) {
  const { reader: { entries, bytes } } = project
  const words = HEADER + ENTRY * entries, size = words + Math.ceil(bytes / 4)
  const decoder = new TextDecoder("utf-8", { fatal: true })
  const root = document.createElement("div")
  root.id = "reader"
  root.className = "stage"
  canvas.tabIndex = 0
  canvas.after(root)
  function region(priority) {
    const node = document.createElement("div")
    node.setAttribute("aria-live", priority)
    node.setAttribute("aria-atomic", "true")
    root.after(node)
    return node
  }
  const polite = region("polite"), urgent = region("assertive")
  const controls = new Map()
  let address, list, names, screen, generation = 0
  let across, down
  let pending = false, opened = false, focus = false, due = 0

  // A second press can wait a tick for the first to let go. Check the latest list even between pictures.
  function available(point) {
    for (let i = HEADER + (list[0] - 1) * ENTRY; i >= HEADER; i -= ENTRY) {
      const state = list[i + 1], role = state & 7
      if (role >= POLITE) continue
      const dx = point.x - list[i + 2], dy = point.y - list[i + 3], w = list[i + 4], h = list[i + 5]
      if (dx < 0 || dy < 0 || dx >= w || dy >= h) continue
      // A physical touch on a control belongs to it, even though its DOM node lets events through.
      if (point.id === undefined) return role < HEADING
      // The last entry over this point wins, even if disabled.
      if (list[i] !== point.id || role !== point.role || state & DISABLED || dx !== (w >> 1) || dy !== (h >> 1)) return false
      const box = root.getBoundingClientRect(), { width, height } = stage
      return document.elementFromPoint(box.left + (point.x + .5) * box.width / width,
        box.top + (point.y + .5) * box.height / height) === canvas
    }
    return false
  }
  root.addEventListener("focusin", guard(() => show()))
  root.addEventListener("click", guard(({ target }) => {
    show()
    const control = controls.get(target.id)
    if (!control || control.node !== target || control.role >= HEADING) return
    const { x, y, w, h, id, role } = control
    const point = { x: x + (w >> 1), y: y + (h >> 1), inside: true, id, role }
    if (!available(point)) return
    activate(point)
    due = 0 // what the press changes is heard at once
  }))

  // The browser handles Space and Enter on a real button. Arrows move within a set without selecting.
  function key(event) {
    const { target, code } = event
    if (code === "Tab") return true
    if (!root.contains(target)) return false
    if (code === "Space" || code === "Enter" || code === "NumpadEnter") {
      if (event.repeat) event.preventDefault()
      return true
    }
    if (code === "Escape") {
      event.preventDefault()
      canvas.focus()
      return true
    }
    if (!code.startsWith("Arrow") && code !== "Home" && code !== "End") return false
    event.preventDefault()
    const group = target.parentElement
    if (group === root) return true
    const buttons = [...group.querySelectorAll("button:enabled")]
    const delta = code === "ArrowLeft" || code === "ArrowUp" ? -1 : 1
    const index = code === "Home" ? 0 : code === "End" ? buttons.length - 1 :
      (buttons.indexOf(target) + delta + buttons.length) % buttons.length
    target.tabIndex = -1
    buttons[index].tabIndex = 0
    buttons[index].focus()
    return true
  }

  // Move nodes only when order changes. moveBefore preserves focus even if the focused node itself moves.
  function place(parent, node, before) {
    if (node !== before) {
      if (node.isConnected && parent.moveBefore) parent.moveBefore(node, before)
      else parent.insertBefore(node, before)
    }
    return node.nextElementSibling
  }

  function text(i) {
    const name = decoder.decode(names.subarray(i === HEADER ? 0 : list[i - 1], list[i + 6]))
    if (!name.trim()) throw Error("Give each reader control and announcement a name.")
    return name
  }

  // Every tick can have its own announcements, even when several ticks share a picture.
  function announce() {
    let soft = "", loud = ""
    for (let i = HEADER; i < HEADER + list[0] * ENTRY; i += ENTRY) {
      if (list[i + 1] === POLITE) soft += text(i) + "\n"
      if (list[i + 1] === URGENT) loud += text(i) + "\n"
    }
    if (soft) polite.replaceChildren(soft)
    if (loud) urgent.replaceChildren(loud)
  }

  function move(control, i, resized) {
    const { width, height } = stage
    const x = list[i + 2], y = list[i + 3], w = list[i + 4], h = list[i + 5]
    if (!w || !h || x + w > width || y + h > height) throw Error(`Place ${control.node.id} entirely on the stage.`)
    if (!resized && x === control.x && y === control.y && w === control.w && h === control.h) return
    control.node.style.cssText = `left:${100 * x / width}%;top:${100 * y / height}%;width:${100 * w / width}%;height:${100 * h / height}%`
    control.x = x
    control.y = y
    control.w = w
    control.h = h
  }

  // The focus ring stays on its control in every picture. The others can wait for the next update.
  function follow(node) {
    const control = controls.get(node.id)
    for (let i = HEADER; control && i < HEADER + list[0] * ENTRY; i += ENTRY) if (list[i] === control.id) return move(control, i)
  }

  // Pictures pass their timestamp. A focus change or activation needs the current controls immediately.
  function show(now) {
    const { width, height } = stage
    const resized = width !== across || height !== down
    if (!pending && !resized) return
    const active = document.activeElement, inside = root.contains(active)
    if (now !== undefined) {
      const time = Math.round(now)
      if (!resized && !opened && time < due) {
        if (inside) follow(active)
        return
      }
      due = time + INTERVAL
    }
    across = width
    down = height
    pending = false
    let next = root.firstElementChild, group, child, preferred, label = project.display
    generation++
    for (let i = HEADER; i < HEADER + list[0] * ENTRY; i += ENTRY) {
      const state = list[i + 1], role = state & 7
      if (role >= POLITE) continue
      const id = "control-" + list[i], name = text(i)
      let control = controls.get(id)
      if (!list[i] || control?.generation === generation) throw Error("Give every reader control a different positive id.")
      if (state & PRESSED && role !== TOGGLE || state & SELECTED && role !== TAB && role !== ITEM ||
          state & DISABLED && role >= HEADING) throw Error(`Use a reader state that fits the role of ${id}.`)
      if (control?.role !== role) {
        const node = document.createElement(role === HEADING ? "h2" : role === TEXT ? "span" : "button")
        if (control) {
          if (next === control.node) next = node
          if (child === control.node) child = node
          control.node.replaceWith(node)
        }
        node.id = id
        if (role === TAB || role === ITEM) node.role = role === TAB ? "tab" : "option"
        control = { node, role, id: list[i] }
        controls.set(id, control)
      }
      const { node } = control
      control.generation = generation
      if (control.name !== name) {
        node.textContent = name
        control.name = name
      }
      if (control.state !== state) {
        if (role === TOGGLE) node.setAttribute("aria-pressed", !!(state & PRESSED))
        if (role === TAB || role === ITEM) node.setAttribute("aria-selected", !!(state & SELECTED))
        if (role < HEADING) node.disabled = !!(state & DISABLED)
        control.state = state
      }
      move(control, i, resized)
      if (state & FOCUS) {
        if (preferred || node.disabled || role >= HEADING) throw Error("Choose one enabled reader control for focus.")
        preferred = node
      }
      if (role === TAB || role === ITEM) {
        const kind = role === TAB ? "tablist" : "listbox"
        if (group?.role !== kind) {
          group = next?.role === kind ? next : document.createElement("div")
          if (group.role !== kind) group.role = kind
          if (group.ariaLabel !== label) group.ariaLabel = label
          next = place(root, group, next)
          child = group.firstElementChild
        }
        child = place(group, node, child)
      } else {
        group = null
        if (role === HEADING) label = name
        next = place(root, node, next)
      }
    }
    for (const [id, control] of controls) if (control.generation !== generation) {
      control.node.remove()
      controls.delete(id)
    }
    // One Tab stop per list. Keep a player's place between updates, even before they select it.
    for (const set of root.querySelectorAll("div")) {
      if (!set.firstChild) { set.remove(); continue }
      const wanted = focus && preferred || active
      const choice = set.contains(wanted) && !wanted.disabled ? wanted :
        set.querySelector('[aria-selected="true"]:enabled') ?? set.querySelector(":enabled")
      for (const button of set.children) {
        const tab = button === choice ? 0 : -1
        if (button.tabIndex !== tab) button.tabIndex = tab
      }
    }
    if (focus && preferred) preferred.focus()
    else if (inside && document.activeElement !== active) (active.isConnected && !active.disabled ? active : canvas).focus()
    opened = focus = false
  }

  return {
    size, key, available, show,
    reset(at, buffer) {
      address = at
      new Uint32Array(buffer, at, size).fill(0)
      screen = undefined
    },
    read(game, world, token, live, speak = live) {
      const status = game.rend_read(world, 1, address, 1)
      if (!status && screen === token) return false
      if (status & 4) throw Error("Increase reader.entries in export.json to fit all controls and announcements.")
      if (status & 8) throw Error("Increase reader.bytes in export.json to fit the UTF-8 text.")
      const buffer = game.memory.buffer
      if (list?.buffer !== buffer || list.byteOffset !== address) {
        list = new Uint32Array(buffer, address, words)
        names = new Uint8Array(buffer, address + 4 * words, bytes)
      }
      if (screen !== token) {
        screen = token
        opened = true
        focus = live
      }
      if (speak && status & 2) announce()
      if (opened || status & 1) pending = true
      return pending
    },
  }
}

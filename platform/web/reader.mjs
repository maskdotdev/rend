// The words of rend.Reader. Buttons stay transparent even in high contrast, with a visible keyboard focus ring.
const HEADER = 5, ENTRY = 7
const TOGGLE = 1, TAB = 2, ITEM = 3, HEADING = 4, TEXT = 5, POLITE = 6
const PRESSED = 8, SELECTED = 16, DISABLED = 32, FOCUS = 64

export function createReader(project, canvas, activate) {
  const { width, height, reader: { entries, bytes } } = project
  const words = HEADER + ENTRY * entries, size = words + Math.ceil(bytes / 4)
  const decoder = new TextDecoder("utf-8", { fatal: true })
  const root = document.createElement("div")
  root.id = "reader"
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

  // Only the centre of the current control can be tapped. A later entry covering it wins, even if disabled.
  function available(point) {
    const { node, x, y, w, h, at } = point.control
    if (!root.contains(node) || node.disabled || x + (w >> 1) !== point.x || y + (h >> 1) !== point.y) return false
    for (const other of controls.values()) {
      if (other.at <= at) continue
      const dx = point.x - other.x, dy = point.y - other.y
      if (dx >= 0 && dy >= 0 && dx < other.w && dy < other.h) return false
    }
    const box = canvas.getBoundingClientRect()
    return document.elementFromPoint(box.left + (point.x + .5) * box.width / width,
      box.top + (point.y + .5) * box.height / height) === canvas
  }
  root.addEventListener("click", ({ target }) => {
    const control = controls.get(target.id)
    if (!control || control.node !== target || control.role >= HEADING) return
    const { x, y, w, h } = control
    const point = { x: x + (w >> 1), y: y + (h >> 1), inside: true, control }
    if (available(point)) activate(point)
  })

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

  function update(opened, speak) {
    const active = document.activeElement, inside = root.contains(active)
    let next = root.firstElementChild, group, child, preferred, label = project.display
    let from = 0, soft = "", loud = ""
    generation++
    for (let i = HEADER; i < HEADER + list[0] * ENTRY; i += ENTRY) {
      const id = "control-" + list[i], state = list[i + 1], role = state & 7
      const name = decoder.decode(names.subarray(from, list[i + 6]))
      from = list[i + 6]
      if (!name.trim()) throw Error("Give each reader control and announcement a name.")
      if (role >= POLITE) {
        if (role === POLITE) soft += name + "\n"
        else loud += name + "\n"
        continue
      }
      const x = list[i + 2], y = list[i + 3], w = list[i + 4], h = list[i + 5]
      if (!w || !h || x + w > width || y + h > height) throw Error(`Place ${id} entirely on the stage.`)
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
        control = { node, role }
        controls.set(id, control)
      }
      const { node } = control
      control.generation = generation
      control.at = i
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
      if (x !== control.x || y !== control.y || w !== control.w || h !== control.h) {
        node.style.cssText = `left:${100 * x / width}%;top:${100 * y / height}%;width:${100 * w / width}%;height:${100 * h / height}%`
        control.x = x
        control.y = y
        control.w = w
        control.h = h
      }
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
      const wanted = opened && preferred || active
      const choice = set.contains(wanted) && !wanted.disabled ? wanted :
        set.querySelector('[aria-selected="true"]:enabled') ?? set.querySelector(":enabled")
      for (const button of set.children) {
        const tab = button === choice ? 0 : -1
        if (button.tabIndex !== tab) button.tabIndex = tab
      }
    }
    if (opened && preferred) preferred.focus()
    else if (inside && document.activeElement !== active) (active.isConnected && !active.disabled ? active : canvas).focus()
    if (speak && soft) polite.replaceChildren(soft)
    if (speak && loud) urgent.replaceChildren(loud)
  }

  return {
    size, key, available,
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
      if (status & 16) throw Error("Call Reader.same once at the start of read and return when it says true.")
      const buffer = game.memory.buffer
      if (list?.buffer !== buffer || list.byteOffset !== address) {
        list = new Uint32Array(buffer, address, words)
        names = new Uint8Array(buffer, address + 4 * words, bytes)
      }
      update(screen !== token && live, speak && (status & 2))
      screen = token
      return true
    },
  }
}

// Turns browser devices into the controls in docs/preview-protocol.md.

const STAGE_WIDTH = 960
const STAGE_HEIGHT = 540
const OFFSTAGE = 0xffffffff

// Keeps browser pointer IDs, which may be 0, positive and apart from scripted contacts.
const POINTER_BASE = 0x10000
const POINTER_MASK = 0xffffff

const LEFT = 1
const RIGHT = 2
const START = 4
const ALL_BUTTONS = LEFT | RIGHT | START

const KEYS = new Map([
  ["a", "left"], ["arrowleft", "left"],
  ["d", "right"], ["arrowright", "right"],
  [" ", "pause"], [".", "step"],
  ["h", "help"], ["escape", "help"],
  ["r", "restart"],
])

/// `controls` has left, right, pause, step, help, restart, down, up, cancel, blur and wake.
export function attachInput(canvas, controls) {
  const listeners = new AbortController()
  const contacts = new Set() // browser pointer IDs currently pressed on the canvas
  const pads = [] // last seen button bits by gamepad index
  let connected = false

  const listen = (target, type, handler) =>
    target.addEventListener(type, handler, { signal: listeners.signal })

  // Must agree with the renderer's centred letterbox.
  const contact = (event, act) => {
    const box = canvas.getBoundingClientRect()
    const scale = Math.min(box.width / STAGE_WIDTH, box.height / STAGE_HEIGHT)
    const x = Math.floor((event.clientX - box.left - box.width / 2) / scale + STAGE_WIDTH / 2)
    const y = Math.floor((event.clientY - box.top - box.height / 2) / scale + STAGE_HEIGHT / 2)
    const inside = x >= 0 && x < STAGE_WIDTH && y >= 0 && y < STAGE_HEIGHT
    act(pointerOf(event), inside ? x : OFFSTAGE, inside ? y : OFFSTAGE)
  }

  listen(canvas, "pointerdown", (event) => {
    if (event.button !== 0) return
    event.preventDefault()
    contacts.add(event.pointerId)
    try {
      canvas.setPointerCapture(event.pointerId)
    } catch {
      // The pointer has already gone. Its up or cancel event still arrives.
    }
    contact(event, controls.down)
  })
  listen(canvas, "pointerup", (event) => {
    if (contacts.delete(event.pointerId)) contact(event, controls.up)
  })
  // Capture is also lost after an ordinary release, which has left `contacts` by then.
  const cancel = (event) => {
    if (contacts.delete(event.pointerId)) controls.cancel(pointerOf(event))
  }
  listen(canvas, "pointercancel", cancel)
  listen(canvas, "lostpointercapture", cancel)
  listen(canvas, "contextmenu", (event) => event.preventDefault())

  listen(window, "keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
    const control = KEYS.get(event.key.toLowerCase())
    if (!control) return
    if (control === "pause" && event.target.closest?.("button, a")) return // Space presses it
    event.preventDefault()
    if (!event.repeat) controls[control]()
  })

  listen(window, "blur", () => {
    contacts.clear()
    pads.fill(ALL_BUTTONS) // a button held on return must be released before it counts
    controls.blur()
  })
  listen(window, "focus", controls.wake)
  listen(window, "gamepadconnected", () => {
    connected = true
    controls.wake()
  })

  return {
    /// Gamepads have no button events, so they need a poll per frame, even while paused.
    polling: () => connected && document.hasFocus(),

    poll() {
      const found = navigator.getGamepads()
      connected = false
      for (let i = 0; i < found.length; i++) {
        const pad = found[i]
        const now = pad ? buttonBits(pad.buttons) : 0
        const pressed = now & ~(pads[i] ?? 0)
        pads[i] = now
        if (pad) connected = true
        if (pressed & LEFT) controls.left()
        if (pressed & RIGHT) controls.right()
        if (pressed & START) controls.pause()
      }
    },

    destroy: () => listeners.abort(),
  }
}

const pointerOf = (event) => POINTER_BASE + (event.pointerId & POINTER_MASK)

// Indices from the standard mapping: bottom face, right face, Start.
function buttonBits(buttons) {
  return (buttons[0]?.pressed ? LEFT : 0) | (buttons[1]?.pressed ? RIGHT : 0) |
    (buttons[9]?.pressed ? START : 0)
}

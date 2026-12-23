// Turns browser devices into the controls in docs/preview-protocol.md.

import { stageViewport } from "./renderer.mjs"

const STAGE_WIDTH = 960
const STAGE_HEIGHT = 540
const OFFSTAGE = 0xffffffff
const EDGE_SLACK = 1 / 1024 // framebuffer pixels, absorbs rounding of positions exactly on an edge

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

/// `gl` is the canvas's context, which knows the real framebuffer size.
/// `controls` has left, right, pause, step, help, restart, down, up, cancel, blur and wake.
export function attachInput(canvas, gl, controls) {
  const listeners = new AbortController()
  const contacts = new Set() // browser pointer IDs currently pressed on the canvas
  const pads = [] // last seen button bits by gamepad index
  let connected = false

  const listen = (target, type, handler) =>
    target.addEventListener(type, handler, { signal: listeners.signal })

  /// The stage position under the pointer, or null over the bars.
  const locate = (event) => {
    const box = canvas.getBoundingClientRect()
    const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight
    const stage = stageViewport(width, height)
    // From here in framebuffer pixels, inside the area the renderer fills.
    const x = (event.clientX - box.left) * width / box.width - stage.left + EDGE_SLACK
    const y = (event.clientY - box.top) * height / box.height - stage.top + EDGE_SLACK
    if (!(x >= 0 && x < stage.width && y >= 0 && y < stage.height)) return null
    return { x: Math.floor(x * STAGE_WIDTH / stage.width), y: Math.floor(y * STAGE_HEIGHT / stage.height) }
  }

  listen(canvas, "pointerdown", (event) => {
    if (event.button !== 0) return
    event.preventDefault()
    const spot = locate(event)
    if (!spot) return
    contacts.add(event.pointerId)
    try {
      canvas.setPointerCapture(event.pointerId)
    } catch {
      // The pointer has already gone. Its up or cancel event still arrives.
    }
    controls.down(pointerOf(event), spot.x, spot.y)
  })
  listen(canvas, "pointerup", (event) => {
    if (!contacts.delete(event.pointerId)) return
    const spot = locate(event) // a release over the bars still ends its press
    controls.up(pointerOf(event), spot?.x ?? OFFSTAGE, spot?.y ?? OFFSTAGE)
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

  const forget = () => {
    contacts.clear()
    pads.fill(ALL_BUTTONS) // a button held on return must be released before it counts
  }
  listen(window, "blur", () => {
    forget()
    controls.blur()
  })
  listen(document, "visibilitychange", () => { if (document.hidden) forget() })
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

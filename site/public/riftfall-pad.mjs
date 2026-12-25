// A second set of controls in the letterbox on narrow touch screens. Feed
// the stock web player's keyboard bindings, including press/release edges.
const pad = document.getElementById("pad")
const stick = pad.querySelector(".stick")
const thumb = stick.firstElementChild
const directions = ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"]
let steering
const pressed = new Map()
function bind(contact, codes) {
  const before = new Set([...pressed.values()].flat())
  if (codes.length) pressed.set(contact, codes)
  else pressed.delete(contact)
  const after = new Set([...pressed.values()].flat())
  function send(type, code) {
    window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }))
  }
  for (const key of before) if (!after.has(key)) send("keyup", key)
  for (const key of after) if (!before.has(key)) send("keydown", key)
}
function steer(e) {
  if (steering !== e.pointerId) return
  const rect = stick.getBoundingClientRect()
  const x = e.clientX - rect.left - rect.width / 2,
    y = e.clientY - rect.top - rect.height / 2
  const length = Math.hypot(x, y)
  const scale = Math.min(1, (rect.width * 0.27) / (length || 1))
  thumb.style.transform = "translate(" + scale * x + "px," + scale * y + "px)"
  const codes = []
  if (length > rect.width * 0.08) {
    const direction = (Math.round((Math.atan2(y, x) * 4) / Math.PI) + 12) % 8
    codes.push(directions[direction >> 1])
    if (direction & 1) codes.push(directions[((direction + 1) % 8) >> 1])
  }
  bind(steering, codes)
}
function release(e) {
  if (e.pointerId === steering) {
    steering = undefined
    thumb.style.transform = ""
  }
  bind(e.pointerId, [])
  e.target.classList.remove("held")
}
for (const button of pad.querySelectorAll("button, .stick")) {
  button.onpointerdown = (e) => {
    if (button === stick && steering !== undefined) return
    e.preventDefault()
    button.setPointerCapture(e.pointerId)
    button.classList.add("held")
    if (button === stick) {
      steering = e.pointerId
      steer(e)
    } else bind(e.pointerId, [button.dataset.code])
  }
  if (button === stick) button.onpointermove = steer
  else
    button.onclick = (event) => {
      if (!event.detail) {
        bind("keyboard", [button.dataset.code])
        bind("keyboard", [])
      }
    }
  button.onpointerup = button.onpointercancel = button.onlostpointercapture = release
}
pad.oncontextmenu = (e) => e.preventDefault()
function clear() {
  for (const id of pressed.keys()) bind(id, [])
  steering = undefined
  thumb.style.transform = ""
  for (const button of pad.querySelectorAll(".held")) button.classList.remove("held")
}
window.addEventListener("blur", clear)
window.addEventListener("resize", clear)
document.addEventListener("fullscreenchange", clear)

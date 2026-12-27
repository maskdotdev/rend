// Local to this browser and game. A player can keep these even if the game has no save. With `own` the game draws the
// button, and the panel stays out of sight until someone presses it.
export function createSettings(game, own) {
  const panel = document.createElement("details")
  panel.id = "settings"
  panel.innerHTML = "<summary>Settings</summary>"
  panel.onkeydown = event => {
    if (event.code === "Space" || event.code === "Enter" ||
        event.target.type === "range" && event.code.startsWith("Arrow")) event.stopPropagation()
  }
  document.getElementById("app").append(panel)
  let rows = 0

  function add(name, type, initial, change) {
    const label = document.createElement("label"), input = document.createElement("input")
    const key = `rend:${game}:${name}`
    let value = initial
    try { value = localStorage.getItem(key) ?? initial } catch {}
    input.type = type
    const toggle = type === "checkbox"
    if (toggle) input.checked = value === "true"
    else input.value = value
    const read = () => toggle ? input.checked : input.valueAsNumber / 100
    change(read())
    input.oninput = () => {
      change(read())
      try { localStorage.setItem(key, toggle ? input.checked : input.value) } catch {}
    }
    label.append(name, input)
    panel.append(label)
    rows++
    return {
      flip() { input.click() },
      /** Leaves the row out while this device has no use for it. Without a row there is no panel. */
      offer(useful) {
        if (label.hidden !== useful) return
        label.hidden = !useful
        rows += useful ? 1 : -1
      },
    }
  }

  return {
    slider: (name, change) => add(name, "range", "100", change),
    toggle: (name, on, change) => add(name, "checkbox", String(on), change),
    open() { panel.open = true },
    show(wait) {
      const hide = !rows || !(own ? panel.open : wait)
      if (panel.hidden !== hide) panel.hidden = hide
    },
  }
}

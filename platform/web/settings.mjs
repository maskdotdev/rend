// Local to this browser and game. A player can keep these even if the game has no save.
export function createSettings(game) {
  const panel = document.createElement("details")
  panel.id = "settings"
  panel.innerHTML = "<summary>Settings</summary>"
  panel.onkeydown = event => {
    if (event.code === "Space" || event.code === "Enter" ||
        event.target.type === "range" && event.code.startsWith("Arrow")) event.stopPropagation()
  }
  document.getElementById("app").append(panel)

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
  }

  return {
    slider(name, change) { add(name, "range", "100", change) },
    toggle(name, on, change) { add(name, "checkbox", String(on), change) },
    show(wait) { if (panel.hidden === wait) panel.hidden = !wait },
  }
}

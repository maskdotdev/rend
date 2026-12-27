// One spelling for inputs in live commands, recordings, scripts and forks.
export function number(value, name, min, max) {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw Error(`--${name} must be a whole number from ${min} to ${max}`)
  }
  return Number(value)
}

function readKeys({ keys: max, bindings = {}, controls = {} }, text) {
  if (text === "none") return 0
  if (/^\d+$/.test(text)) {
    const mask = number(text, "keys", 0, max)
    if (mask & ~max) throw Error("--keys contains an unbound bit")
    return mask
  }
  const names = { ...bindings, ...controls }
  return text.split("+").reduce((mask, name) => {
    if (!Object.hasOwn(names, name) || !names[name]) {
      const known = Object.keys(names).filter(key => names[key])
      throw Error(`Unknown key '${name}'. Use none, a mask up to ${max} or ${known.join(", ")}`)
    }
    return mask | names[name]
  }, 0)
}

function readPoint({ width, height, screen }, text) {
  // A recording can be wider than the default stage. Blood checks the point against that tick.
  if (screen) [width, height] = screen.max
  const [x, y, extra] = text.split(",")
  if (y === undefined || extra !== undefined) throw Error("--point needs X,Y in game pixels")
  return [number(x, "point X", 0, width - 1), number(y, "point Y", 0, height - 1)]
}

export function change(project, recorded, { keys, point }) {
  let [mask, x, y] = recorded
  if (keys !== undefined) mask = readKeys(project, keys)
  if (point !== undefined) {
    [x, y] = readPoint(project, point)
    mask |= project.controls?.point ?? 0
  }
  return [mask, x, y]
}

// One spelling for the numbers in commands.
export function number(value, name, min, max) {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw Error(`--${name} must be a whole number from ${min} to ${max}`)
  }
  return Number(value)
}

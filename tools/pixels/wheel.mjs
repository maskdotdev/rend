export const WHEEL = 5

export function wheelMessage({ wheel, width, height }, turn) {
  if (!wheel) throw Error("Add wheel to export.json before using wheel in --inputs.")
  const { x, y, across, down, pinch } = turn ?? {}
  if (![x, y, across, down].every(Number.isInteger) || x < 0 || x >= width || y < 0 || y >= height ||
      Math.abs(across) > 32767 || Math.abs(down) > 32767 || !across && !down || typeof pinch !== "boolean" ||
      Object.keys(turn).some(key => !["x", "y", "across", "down", "pinch"].includes(key))) {
    throw Error("Give wheel a point x, y on the stage, a move across and down in whole pixels from -32767 to 32767 and true or false for pinch.")
  }
  return [WHEEL, 2, x | y << 12 | pinch << 24, (across & 65535) | down << 16]
}

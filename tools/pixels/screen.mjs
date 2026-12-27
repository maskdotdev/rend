// The kind is also written into the game's Blood inbox and the C recording header.
const SCREEN = 1

export function screenSettings(project, game, record, whole, fail) {
  if (project.renderer !== "quads" || !game.typed) fail("needs a typed world and the quads renderer for screen")
  const { min, max, pixel = 1 } = record(project.screen, "screen setting", ["min", "max", "pixel"])
  for (const pair of [min, max]) {
    if (!Array.isArray(pair) || pair.length !== 2) fail("needs screen.min and screen.max as [width, height]")
  }
  for (const [i, size] of [game.width, game.height].entries()) {
    whole(min[i], "screen.min sides", 16, size)
    whole(max[i], "screen.max sides", size, 4096)
  }
  if (!Number.isFinite(pixel) || pixel < 0.25 || pixel > 16) fail("needs screen.pixel from 0.25 to 16 CSS pixels")
  return { min, max, pixel, kind: SCREEN, words: 6 }
}

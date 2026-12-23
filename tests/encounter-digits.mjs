// Reads the Rift Motes count from a screenshot of the open Items drawer. It sees only pixels and the
// font atlas, never game state. Each count from 10 to 99 is drawn as stage.frag would sample it and
// compared with the picture. Positions follow hud_bag, hud_stack and type.blood.
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const { createCanvas, loadImage } = createRequire(new URL('../examples/fractara/package.json', import.meta.url))('@napi-rs/canvas')
const METRICS = new URL('../examples/fractara/src/metrics.blood', import.meta.url)

const TALL = { w: 390, h: 844, sheetX: 16, sheetY: 558 }
const WIDE = { w: 960, h: 540, sheetX: 586, sheetY: 168 }
const TEXT_X = 65 // From the sheet's corner, in logical pixels.
const COUNT = { y: 62, size: 24 }
const NAME = { y: 90, size: 15, text: 'Rift Motes' }
const SLOTS = 3 // One more than expected, so 210 never reads as 21.

const ATLAS = { w: 1024, h: 512, sansY: 256, columns: 32, cellW: 32, cellH: 42, line: 40 }
const BLUE = 2 // The channel where ivory ink stands out most from the pale pickup glow.
const ALPHA = 3

// Correlation, where 1 is perfect. The closest wrong count reaches 0.94, the right one 0.97 in full pickup glow.
const MIN_MATCH = 0.96
const MIN_LEAD = 0.03 // Over the second best count.

const round = units => Math.floor((units + ATLAS.line / 2) / ATLAS.line)

async function pixels(path) {
  const image = await loadImage(path)
  const { width, height } = image
  const context = createCanvas(width, height).getContext('2d')
  context.drawImage(image, 0, 0)
  return { width, height, data: context.getImageData(0, 0, width, height).data }
}

// The centers, in logical pixels, of the screenshot pixels inside an area, with their blue values.
function sample(shot, stage, area) {
  const wide = shot.width * stage.h > shot.height * stage.w
  const w = wide ? Math.floor(shot.height * stage.w / stage.h) : shot.width
  const h = wide ? shot.height : Math.floor(shot.width * stage.h / stage.w)
  const left = Math.floor((shot.width - w) / 2), top = Math.floor((shot.height - h) / 2)
  const points = [], values = []
  for (let py = 0; py < h; py++) {
    const y = (py + 0.5) * stage.h / h - area.y
    if (y < 0 || y >= area.h) continue
    for (let px = 0; px < w; px++) {
      const x = (px + 0.5) * stage.w / w - area.x
      if (x < 0 || x >= area.w) continue
      points.push([x, y])
      values.push(shot.data[((py + top) * shot.width + px + left) * 4 + BLUE])
    }
  }
  return { points, values }
}

// How much ink one character leaves at each point. Bilinear and clamped to its cell, like the shader.
function ink(atlas, points, char, x, size) {
  const code = char.charCodeAt(0) - 32
  const cellX = code % ATLAS.columns * ATLAS.cellW
  const cellY = ATLAS.sansY + Math.floor(code / ATLAS.columns) * ATLAS.cellH
  const w = round(size * ATLAS.cellW), h = round(size * ATLAS.cellH)
  const texel = (u, v) => atlas.data[((cellY + Math.min(Math.max(v, 0), ATLAS.cellH - 1)) * atlas.width
    + cellX + Math.min(Math.max(u, 0), ATLAS.cellW - 1)) * 4 + ALPHA] / 255
  return points.map(([px, py]) => {
    if (px < x || px >= x + w || py >= h) return 0
    const u = (px - x) * ATLAS.cellW / w - 0.5, v = py * ATLAS.cellH / h - 0.5
    const u0 = Math.floor(u), v0 = Math.floor(v), s = u - u0, t = v - v0
    return (texel(u0, v0) * (1 - s) + texel(u0 + 1, v0) * s) * (1 - t)
      + (texel(u0, v0 + 1) * (1 - s) + texel(u0 + 1, v0 + 1) * s) * t
  })
}

const over = layers => layers[0].map((_, i) => 1 - layers.reduce((clear, layer) => clear * (1 - layer[i]), 1))

function correlation(a, b) {
  const mean = list => list.reduce((sum, v) => sum + v, 0) / list.length
  const ma = mean(a), mb = mean(b)
  let ab = 0, aa = 0, bb = 0
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - ma, db = b[i] - mb
    ab += da * db; aa += da * da; bb += db * db
  }
  return ab / Math.sqrt(aa * bb) // NaN for a flat picture, which every check below refuses.
}

export async function readBag(imagePath, atlasPath, tall) {
  const [shot, atlas, metrics] = await Promise.all([pixels(imagePath), pixels(atlasPath), readFile(METRICS, 'utf8')])
  if (atlas.width !== ATLAS.w || atlas.height !== ATLAS.h) throw new Error('Unexpected font atlas size')
  const advances = metrics.match(/SANS_ADVANCE[^=]*= \[([^\]]+)\]/)[1].split(',').map(Number)
  const advance = char => advances[char.charCodeAt(0) - 32]
  const stage = tall ? TALL : WIDE
  // A glyph's cell starts one pixel above and left of its text.
  const area = (row, w) => ({ x: stage.sheetX + TEXT_X - 1, y: stage.sheetY + row.y - 1, w, h: round(row.size * ATLAS.cellH) })

  // The name proves this is the Items drawer and this is the Rift Motes column.
  let pen = 0
  const letters = []
  for (const char of NAME.text) {
    letters.push([char, round(pen)])
    pen += advance(char) * NAME.size
  }
  const name = sample(shot, stage, area(NAME, round(pen) + 2))
  const named = correlation(name.values, over(letters.map(([char, x]) => ink(atlas, name.points, char, x, NAME.size))))
  if (!(named >= MIN_MATCH)) throw new Error(`No Rift Motes in an open Items drawer, match ${named.toFixed(3)}`)

  const slot = i => round(i * advance('0') * COUNT.size)
  const count = sample(shot, stage, area(COUNT, slot(SLOTS - 1) + round(COUNT.size * ATLAS.cellW)))
  const digits = [0, 1].map(i => [...'0123456789'].map(char => ink(atlas, count.points, char, slot(i), COUNT.size)))
  const ranked = Array.from({ length: 90 }, (_, i) => i + 10).map(value => ({
    value, match: correlation(count.values, over([digits[0][Math.floor(value / 10)], digits[1][value % 10]]))
  })).sort((a, b) => b.match - a.match)
  const [best, next] = ranked
  if (!(best.match >= MIN_MATCH && best.match - next.match >= MIN_LEAD)) {
    throw new Error(`No clear count, best ${best.value} at ${best.match.toFixed(3)}, then ${next.value} at ${next.match.toFixed(3)}`)
  }
  return best.value
}

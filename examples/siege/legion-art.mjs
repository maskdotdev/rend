import { spellArt } from "./spell-art.mjs"

// Bake two levels of detail into the usual four rows of 30 cells. The first
// row keeps the original five poses for each champion. The other three hold
// 72 small combat poses, 16 frames of silk and two small pools of light.
export function paintLegions(c, sheet) {
  spellArt(c)
  const cell = (index, paint) => {
    c.save()
    c.translate(index % 30 * 32, 864 + Math.floor(index / 30) * 32)
    paint()
    c.restore()
  }
  const source = sheet(960, 32)
  source.drawImage(c.canvas, 0, 864, 960, 32, 0, 0, 960, 32)
  // Bake a little occlusion under the ranks once, behind the existing
  // team markers. The same pixels travel with each pose at no extra pass.
  for (let i = 0; i < 30; i++) cell(i, () => {
    c.globalCompositeOperation = "destination-over"
    shadow(c, 12, 27, 12, 4)
  })
  c.clearRect(0, 896, 960, 96)
  for (let kind = 0; kind < 6; kind++) {
    const guard = kind < 3
    for (let frame = 0; frame < 3; frame++) {
      const size = [12, 11, 12, 11, 12, 14][kind]
      const pose = [0, 1, 3][frame]
      const tiny = sheet(16, 16)
      tiny.imageSmoothingQuality = "high"
      tiny.drawImage(source.canvas, (kind * 5 + pose) * 32, 0, 32, 32, (16 - size) / 2, (16 - size) / 2, size, size)
      const base = tiny.getImageData(0, 0, 16, 16)
      // Reinforce the rim of the helm and the team colors. Without these
      // highlights a copper pauldron disappears into a field of yellow grass.
      const tints = [[25, 158, 241], [43, 211, 221], [136, 141, 255],
        [202, 62, 122], [243, 100, 33], [207, 48, 26]]
      for (let style = 0; style < 4; style++) {
        const colors = [tints[kind], [255, 245, 201], [70, 221, 255], guard ? [255, 206, 69] : [224, 102, 255]]
        const mix = [0.38, 0.84, 0.71, 0.68][style]
        const out = tiny.createImageData(16, 16)
        for (let n = 0; n < out.data.length; n += 4) {
          const alpha = base.data[n + 3]
          if (alpha < 32) continue
          const rim = n >= 64 && base.data[n - 64 + 3] < 62 && alpha > 142 ? 52 : 0
          for (let k = 0; k < 3; k++) {
            const ink = (base.data[n + k] - 75) * 1.55 + 73
            out.data[n + k] = ink * (1 - mix) + colors[style][k] * mix + rim
          }
          out.data[n + 3] = alpha > 188 ? 255 : alpha
        }
        tiny.putImageData(out, 0, 0)
        cell(30 + style * 18 + kind * 3 + frame, () => {
          shadow(c, 15, 20, 5, 2)
          c.drawImage(tiny.canvas, 8, 8)
        })
      }
    }
  }
  for (let side = 0; side < 2; side++) {
    for (let frame = 0; frame < 8; frame++) {
      cell(102 + side * 8 + frame, () => pennant(c, side, frame))
    }
    cell(118 + side, () => {
      const glow = c.createRadialGradient(16, 16, 0, 16, 16, 16)
      const tint = side ? "#ff540e" : "#10d6fc"
      glow.addColorStop(0, "#fff7cc")
      glow.addColorStop(.12, side ? "#ffcb45fa" : "#a3effffa")
      glow.addColorStop(.27, tint + "a0")
      glow.addColorStop(.62, tint + "25")
      glow.addColorStop(1, tint + "00")
      c.fillStyle = glow
      c.fillRect(0, 0, 32, 32)
    })
  }
}

export function pennant(c, side, frame) {
  c.translate(side ? 6 : 26, 1)
  c.scale(side ? 1 : -1, 1)
  c.fillStyle = "#241827"
  c.fillRect(-2, 2, 4, 28)
  c.fillStyle = "#ffdb78"
  c.fillRect(-1, 1, 1.5, 28)
  const wave = x => Math.sin(x * .37 - frame * Math.PI / 4) * (1 + x / 18)
  // Thread by thread, so the swallowtail and emblem travel with the folds.
  for (let i = 0; i < 21; i++) {
    const top = 4 + wave(i)
    const light = Math.round(37 + wave(i + 3) * 8)
    const ink = side ? `hsl(354,82%,${light}%)` : `hsl(200,94%,${light - 4}%)`
    const bite = i > 12 ? (i - 12) * .64 : 0
    c.fillStyle = "#261929"
    c.fillRect(i, top - 1, 1, 16)
    for (const edge of [0, 1]) {
      const h = 7 - bite
      const y = top + edge * (7 + bite)
      c.fillStyle = "#e1a750"
      c.fillRect(i, y, 1, h)
      c.fillStyle = ink
      c.fillRect(i, y + (edge ? 0 : 1), 1, h - 1)
    }
    const crest = Math.max(0, 4 - Math.abs(7 - i))
    if (crest) {
      c.fillStyle = "#ffe299"
      c.fillRect(i, top + 7 - crest, 1, crest * 2)
      if (crest > 2) {
        c.fillStyle = ink
        c.fillRect(i, top + 9 - crest, 1, crest * 2 - 4)
      }
    }
  }
  c.rotate(Math.PI / 4)
  c.fillStyle = "#ffdc8e"
  c.fillRect(.1, .1, 3.5, 3.5)
}

function shadow(c, x, y, rx, ry) {
  c.save()
  c.translate(x, y)
  c.scale(rx, ry)
  const shade = c.createRadialGradient(0, 0, 0, 0, 0, 1)
  shade.addColorStop(0, "#090714cc")
  shade.addColorStop(.64, "#0c071c66")
  shade.addColorStop(1, "#0c071c00")
  c.fillStyle = shade
  c.fillRect(-1, -1, 2, 2)
  c.restore()
}

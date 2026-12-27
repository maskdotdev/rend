// Two 32 px standing effects in the existing projectile strip. All gradients
// and paths are baked once. Blood reveals a different height on each tick.
export function spellArt(c) {
  // At field scale the three old arrow cells are free. The archers in
  // Legions draw their streaks procedurally, so these can hold variations.
  for (const [cell, draw, sx, sy] of [
    [0, flame, -.61, .53], [1, crystal, -.58, .48], [2, flame, .63, .77],
    [9, flame, 1, 1], [10, crystal, 1, 1],
  ]) {
    c.save()
    c.translate(cell * 32, 992)
    c.clearRect(0, 0, 32, 32)
    c.beginPath()
    c.rect(0, 0, 32, 32)
    c.clip()
    c.lineJoin = c.lineCap = "round"
    c.translate(16, 24)
    c.scale(sx, sy)
    c.translate(-16, -24)
    draw(c)
    c.restore()
  }
}

function ramp(c, x, y, tx, ty, colors) {
  const g = c.createLinearGradient(x, y, tx, ty)
  colors.forEach((ink, i) => g.addColorStop(i / (colors.length - 1), ink))
  return g
}

function glow(c, x, y, sy, tint) {
  c.save()
  c.translate(x, y)
  c.scale(1, sy)
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 15)
  g.addColorStop(0, tint + "d0")
  g.addColorStop(0.4, tint + "74")
  g.addColorStop(1, tint + "00")
  c.fillStyle = g
  c.fillRect(-15, -15, 30, 30)
  c.restore()
}

function polygon(c, points, fill, stroke, width = 1) {
  c.beginPath()
  for (const [x, y] of points) c.lineTo(x, y)
  c.closePath()
  if (stroke) { c.lineWidth = width; c.strokeStyle = stroke; c.stroke() }
  c.fillStyle = fill
  c.fill()
}

function flame(c) {
  function tongue(ink, x, y, ...arcs) {
    c.beginPath()
    c.moveTo(x, y)
    for (const arc of arcs) c.bezierCurveTo(...arc)
    c.fillStyle = ink
    c.fill()
  }
  glow(c, 16, 17, 1, "#ff3c03")
  glow(c, 16, 26, .38, "#ff9312")
  polygon(c, [[5, 28], [10, 25], [21, 25], [27, 28], [20, 30], [11, 30]], "#200e15", "#a83104")
  tongue(ramp(c, 20, 27, 23, 10, ["#fffc88", "#ff7602", "#f12e00"]), 17, 27,
    [18, 22, 24, 19, 22, 10], [27, 16, 26, 23, 21, 28])
  tongue(ramp(c, 14, 28, 16, 1, ["#ffbf30", "#ff6400", "#f03303", "#ffaf12"]), 12, 28,
    [7, 25, 6, 20, 9.5, 16.5], [13, 13, 17, 10.5, 13.6, 1], [20, 4, 22, 9, 19, 13],
    [18, 15, 23, 17, 22, 22], [22, 25, 20, 27, 17, 28])
  tongue("#ffeb47", 13, 27, [5, 20, 18, 15, 17, 8], [17, 17, 28, 21, 18, 27])
  tongue("#fffcd8", 13, 26, [10, 22, 17, 19, 16, 15], [18, 21, 22, 23, 18, 27])
  for (const [x, y] of [[9, 10], [23, 6], [7, 17], [27, 14], [19, 4]]) {
    polygon(c, [[x - .7, y], [x, y - 2], [x + .9, y - 1], [x, y + 1]], "#ffc42c")
  }
}

export function crystal(c) {
  function spike(bx, by, x, y, width, a, b) {
    const dx = x - bx, dy = y - by
    const scale = width / Math.hypot(dx, dy)
    const at = (along, side) => [bx + dx * along - dy * side * scale, by + dy * along + dx * side * scale]
    const base = [bx, by], tip = [x, y], left = at(a, -1), right = at(b, 1)
    const ridge = at(.49, .08), l = at(.06, -.7), r = at(.06, .65)
    polygon(c, [l, left, tip, right, r, base], "#072980", "#05153f", 1.3)
    polygon(c, [left, tip, ridge], "#c4feff", "#efffff", .6)
    polygon(c, [tip, right, ridge], "#369ee9")
    polygon(c, [l, left, ridge, base], ramp(c, bx, by, x, y, ["#1036ae", "#45d8fd", "#e5ffff"]))
    polygon(c, [base, ridge, right, r], ramp(c, bx, by, x, y, ["#091756", "#1258c2", "#3fb4ee"]))
  }
  glow(c, 16, 16, 1, "#07baff")
  glow(c, 16, 26, .38, "#56fbff")
  polygon(c, [[4, 27], [9, 25], [15, 24], [25, 25], [28, 27], [21, 30], [12, 31]], "#0a2470", "#43bfff")
  spike(12, 26, 5, 15, 2, .5, .66)
  spike(21, 26, 27, 16, 2, .62, .48)
  spike(19, 26, 24, 7, 2.5, .66, .5)
  spike(13, 26, 9, 7, 2.5, .52, .68)
  spike(16, 27, 17, 1, 3.8, .6, .72)
  spike(13, 29, 10, 19, 1.7, .45, .6)
  spike(19, 29, 22, 20, 1.7, .6, .42)
  polygon(c, [[14, 30], [15, 27], [17, 29]], "#8feaff")
}

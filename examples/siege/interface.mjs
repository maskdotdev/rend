// Typeset once at build time. At runtime the counters, targeting and interaction live in Blood.
export function paintInterface(c, images, sprite, legion = false) {
  const grand = legion === "grand"
  const ivory = "#fff3d6", gold = "#f0ca87", blue = "#81e8f9", red = "#ffa78d"
  const faces = { title: "cinzel", body: "fira-sans" }
  const place = (x, y, fn) => { c.save(); c.translate(x, y); fn(); c.restore() }
  function colorRamp(y, h, ...colors) {
    const g = c.createLinearGradient(0, y, 0, y + h)
    colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color))
    return g
  }
  function label(text, x, y, px, color = ivory, align = "center", face = "body", spacing = 0) {
    c.save()
    c.font = '700 ' + px + 'px "' + faces[face] + '"'
    c.textAlign = align
    c.textBaseline = "middle"
    c.letterSpacing = spacing + "px"
    // Keep the shadow close to the type. A wide blur breaks a solid
    // background into thousands of short, subtly different color runs.
    c.shadowColor = "#090912b0"
    c.shadowOffsetY = 1.5
    c.shadowBlur = 0.5
    c.fillStyle = color
    c.fillText(text, x, y)
    c.restore()
  }
  function jewel(x, y, r, fill) {
    place(x, y, () => {
      c.rotate(Math.PI / 4)
      c.fillStyle = fill
      c.fillRect(-r / 2, -r / 2, r, r)
    })
  }
  function cut(x, y, w, h, bevel) {
    c.beginPath()
    c.moveTo(x + bevel, y)
    c.lineTo(x + w - bevel, y)
    c.lineTo(x + w, y + bevel)
    c.lineTo(x + w, y + h - bevel)
    c.lineTo(x + w - bevel, y + h)
    c.lineTo(x + bevel, y + h)
    c.lineTo(x, y + h - bevel)
    c.lineTo(x, y + bevel)
    c.closePath()
  }
  function plate(x, y, w, h, tint = "#253441", trim = "#bb945b") {
    c.save()
    cut(x, y, w, h, 12)
    c.fillStyle = colorRamp(y, h, tint, "#171c26", "#10131d")
    c.shadowColor = "#070811bb"
    c.shadowBlur = 2
    c.shadowOffsetY = 3
    c.fill()
    c.shadowColor = "transparent"
    c.lineWidth = 3.5
    c.strokeStyle = "#14121b"
    c.stroke()
    c.lineWidth = 1.8
    c.strokeStyle = colorRamp(y, h, "#ffe4af", trim, "#846045")
    c.stroke()
    cut(x + 4, y + 4, w - 8, h - 8, 10)
    c.lineWidth = 1
    c.strokeStyle = "#ffdc912e"
    c.stroke()
    for (const dx of [x + 6, x + w - 6]) jewel(dx, y + h / 2, 4, gold)
    c.restore()
  }
  function art(name, x, y, size) {
    const icon = sprite(images[name], size, size)
    c.drawImage(icon, x - Math.floor(icon.width / 2), y - Math.floor(icon.height / 2))
  }
  function key(name, x, y, w = 28) {
    cut(x - w / 2, y - 14, w, 28, 4)
    c.fillStyle = "#080c14a8"
    c.fill()
    c.strokeStyle = "#dbc59c7a"
    c.lineWidth = 1
    c.stroke()
    label(name, x, y + 1, name.length > 1 ? 14 : 17, "#f1ddb4")
  }
  function wings(x, y, gap, length) {
    for (let sign of [-1, 1]) {
      const a = x + sign * gap
      const b = a + sign * length
      const g = c.createLinearGradient(a, y, b, y)
      g.addColorStop(0, "#ffd086")
      g.addColorStop(1, "#ffd08600")
      c.fillStyle = g
      c.fillRect(a, y, b - a, 1.5)
      jewel(a, y + 1, 5, gold)
    }
  }
  function title(text, x, y, size) {
    label(text, x, y, size, colorRamp(y - size / 2, size, "#fffbe6", "#ffe2a3", "#d29a4d"), "center", "title")
  }
  function command(x, y, text) {
    place(x, y, () => {
      plate(8, 3, 380, 65, "#19796e", "#ffd584")
      cut(16, 11, 364, 49, 8)
      c.fillStyle = colorRamp(11, 49, "#166462", "#174744", "#092e31")
      c.fill()
      label(text, 163, 37, 28, "#fff4d4", "center", "title")
      key("SPACE", 322, 36, 68)
    })
  }
  function sideButton(x, y, text, hotkey, active = false) {
    place(x, y, () => {
      plate(6, 4, 258, 64, active ? "#177062" : "#232d37")
      key(hotkey, 43, 36)
      label(text, 150, 37, 21, active ? "#8ef9cc" : ivory)
    })
  }
  function zoom(x, y) {
    place(x, y, () => {
      plate(0, 0, 192, 60, "#21304b")
      key("V", 38, 30)
      label("Zoom", 114, 32, 21)
    })
  }
  function edgeShade(height, top) {
    const colors = ["#070d1bea", "#090d186e", "#06071200"]
    c.fillStyle = colorRamp(0, height, ...(top ? colors : colors.reverse()))
    c.fillRect(0, 0, 1536, height)
  }

  // The first rows share an atlas with fighters, projectiles and spells.
  // Clip the entire pass, including the shadows beyond each label or plate.
  c.save()
  c.beginPath()
  c.rect(960, 864, 576, 128)
  c.rect(432, 992, 1104, 32)
  if (!legion) c.rect(912, 1024, 624, 304)
  const start = legion ? 1024 : 1328
  c.rect(0, start, 1536, 1888 - start)
  c.clip()

  // One header and one dock for the briefing, one of each for battle.
  place(0, 1328, () => {
    edgeShade(112, true)
    plate(445, 7, 646, 94, "#273241")
    wings(768, 32, legion ? 194 : 105, legion ? 90 : 148)
    label(grand ? "FRACTARA   ·   100,000 FIGHTERS" : legion ? "FRACTARA   ·   10,000 FIGHTERS" : "FRACTARA", 770, 31, 17, gold, "center", "title", legion ? 2 : 5)
    title(grand ? "Emberfall Grand Siege" : legion ? "Emberfall Legions" : "Siege of Emberfall", 768, 70, 39)
    for (let side = 0; side < 2; side++) {
      place(side ? 1176 : 22, 13, () => {
        plate(0, 0, 338, 83, side ? "#5b2925" : "#15475a")
        art(side ? "beasts" : "guards", side ? 289 : 50, 41, 72)
        const x = side ? 149 : 188
        label(side ? "THE HORDE" : "THE CITADEL", x, 25, 15, side ? red : blue, "center", "body", 2.5)
        const count = grand ? (side ? "60,000 invaders" : "40,000 defenders")
          : legion ? (side ? "6,000 invaders" : "4,000 defenders") : (side ? "600 invaders" : "400 defenders")
        label(count, x, 53, 24)
      })
    }
  })
  place(0, 1440, () => {
    edgeShade(112, true)
    plate(24, 13, 370, 79, "#164658")
    art("tower", 72, 51, 74)
    label("GATE", 125, 39, 19, gold, "left", "body", 2.5)
    c.fillStyle = "#060c10"
    c.fillRect(123, 57, 240, 18)
    if (legion) {
      plate(405, 13, 210, 78, "#1f3444")
      c.fillStyle = "#0b101a"
      c.fillRect(414, 21, 192, 62)
      c.fillStyle = "#efc79044"
      for (const x of [435, 510, 585]) c.fillRect(x, 21, 1, 62)
      c.fillRect(414, 52, 192, 1)
      c.fillStyle = "#fad695ad"
      c.fillRect(426, 41, 4, 17)
      c.fillRect(424, 39, 8, 4)
      c.fillRect(424, 56, 8, 4)
    }
    plate(628, 9, 280, 91)
    label(legion ? "HOLD EMBERFALL" : "HOLD THE GATE", 768, 31, 16, gold, "center", "body", 2)
    if (legion) place(936, 21, () => {
      plate(0, 0, 192, 60, "#21304b")
      key("V", 26, 30, 22)
      label("Zoom", 64, 31, 17)
      key("T", 112, 30, 22)
      label("Track", 152, 31, 17)
    })
    plate(1153, 13, 277, 79, "#492726")
    art("skull", 1197, 51, 53)
    label("SLAIN", 1235, 53, 16, red, "left", "body", 1.3)
  })
  place(1332, 1816, () => {
    plate(4, 2, 64, 68)
    c.fillStyle = ivory
    c.fillRect(25, 22, 7, 28)
    c.fillRect(40, 22, 7, 28)
  })
  place(0, 1552, () => {
    edgeShade(132, false)
    command(570, 30, "Begin siege")
    label("Hold the gate for 60 seconds", 54, 77, 22, ivory, "left")
    if (legion) zoom(1000, 36)
    sideButton(1240, 24, legion ? "Watch demo" : "Watch agent", legion ? "D" : "A")
  })
  place(0, 1684, () => {
    edgeShade(132, false)
    sideButton(26, 24, "Rewind 5s", "Z")
    sideButton(1240, 24, "Agent off", "A")
    const skills = [
      ["banner", "Rally", "Heal & boost", "#204a41", "#9fe7b5"],
      ["fire", "Firestorm", "Burn enemies", "#662e20", "#ffb384"],
      ["ice", "Frost", "Freeze foes", "#183c62", "#99dffe"],
    ]
    skills.forEach(([icon, name, detail, tint, ink], i) => place(384 + i * 260, 10, () => {
      plate(3, 4, 242, 92, tint)
      art(icon, 46, 49, 67)
      label(name, 88, 38, 22, ivory, "left")
      label(detail, 88, 65, 16, ink, "left")
      key(String(i + 1), 217, 32)
    }))
  })
  place(0, 1816, () => {
    command(0, 0, "Resume")
    command(396, 0, "Try again")
    sideButton(792, 0, "Restart", "R")
    sideButton(1062, 0, "Agent on", "A", true)
  })
  // Alternate labels occupy unused strips beside the projectiles. The clipped button backgrounds
  // replace the manual labels exactly, even on the paused screen where the shortcut changes too.
  for (const [x, draw] of [
    [432, () => command(-39, -21, "Play replay")],
    [688, () => sideButton(-11, -20, "Take over", "A")],
  ]) {
    place(x, 992, () => {
      c.beginPath()
      c.rect(0, 0, 248, 32)
      c.clip()
      draw()
    })
  }
  for (const [x, caption] of [[1210, "REPLAY"], [1358, "REPLAY END"]]) {
    place(x, 970, () => {
      plate(8, 6, 130, 39, "#164658")
      label(caption, 73, 26, 16, blue, "center", "body", 1.3)
    })
  }
  // The Legion spell circles are drawn in Blood. Use the vacant corner
  // of their strip for the selected fighter's number.
  if (legion) place(0, 1024, () => {
    plate(0, 0, 192, 60, "#105366")
    key("T", 28, 30, 24)
    label("ID", 60, 31, 17, blue)
  })
  if (legion) place(0, 1090, () => {
    c.beginPath()
    c.rect(0, 0, 248, 32)
    c.clip()
    sideButton(-11, -20, "Replay", "D")
  })
  const outcomes = [
    ["Battle paused", "Space to resume   ·   Period to step one tick", "#273344"],
    ["Emberfall stands", "You held the gate for a full minute", "#13564b"],
    ["The gate has fallen", "Rewind five seconds to change your orders", "#60272b"],
  ]
  outcomes.forEach(([heading, sub, tint], i) => place(918, 1024 + i * 100, () => {
    plate(8, 4, 592, 91, tint)
    title(heading, 304, 39, 32)
    label(sub, 304, 71, 18)
  }))
  for (let i = 0; i < 11; i++) {
    label(i === 10 ? ":" : String(i), 972 + i * 24, 889, 38)
    label(i === 10 ? "%" : String(i), 969 + i * 18, 932, 23)
    label(i === 10 ? "s" : String(i), 969 + i * 18, 968, 23, gold)
  }
  place(1250, 864, () => {
    cut(3, 4, 242, 92, 12)
    c.lineWidth = 3.5
    c.strokeStyle = "#ffdd7d"
    c.stroke()
    for (const x of [7, 241]) jewel(x, 50, 9, "#ffe5a3")
  })
  for (const [i, tint] of [blue, red].entries()) {
    const y = 996 + i * 14
    c.fillStyle = colorRamp(y, 12, ivory, tint, i === 0 ? "#177f9d" : "#c52c20")
    c.fillRect(960, y, 234, 12)
  }
  c.restore()
}

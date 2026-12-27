// ./rend replay GAME FILE --sheet FILE.png. Puts a few labelled moments of one recording into one picture, so that a
// person or an AI can see at a glance how a run went. The recording is played to its end before anything is written.
import { keyNames } from "./fields.mjs"

const WIDE = 1568 // many viewers shrink anything wider
const CELL = 512, GAP = 8, SIZE = 2, LINE = 10 * SIZE, STEP = 6 * SIZE // of the letters
export const MOST = 24 // moments in one sheet
const STORY = 9, TAIL = [120, 60, 30, 0] // ticks before the end
const BACK = [22, 22, 28], INK = [236, 236, 240], DIM = [160, 160, 172]

// The characters from space to ~ on 5 x 7 dots. Each letter here is one row of five, from 0 to v. Some hang lower.
const LOW = new Set("gpqy,;")
const FONT = "0000000" + "4444404" + "aaa0000" + "aavavaa" + "4fke5u4" + "op248j3" + "cik8lid" + "4400000" + "2488842" + "8422248" + "04lel40" +
  "044v440" + "00cc480" + "000v000" + "00000cc" + "01248g0" + "ehjlphe" + "4c4444e" + "eh1248v" + "v2421he" + "26aiv22" + "vgu11he" + "68guhhe" +
  "v124888" + "ehhehhe" + "ehhf12c" + "0cc0cc0" + "c000c48" + "248g842" + "00v0v00" + "8421248" + "eh12404" + "eh1dlle" + "ehhhvhh" + "uhhuhhu" +
  "ehggghe" + "sihhhis" + "vgguggv" + "vgguggg" + "ehgnhhf" + "hhhvhhh" + "e44444e" + "72222ic" + "hikokih" + "ggggggv" + "hrllhhh" + "hhpljhh" +
  "ehhhhhe" + "uhhuggg" + "ehhhlid" + "uhhukih" + "fgge11u" + "v444444" + "hhhhhhe" + "hhhhha4" + "hhhllla" + "hha4ahh" + "hhha444" + "v1248gv" +
  "e88888e" + "0g84210" + "e22222e" + "4ah0000" + "000000v" + "8420000" + "00e1fhf" + "ggmphhu" + "00egghe" + "11djhhf" + "00ehvge" + "698s888" +
  "fhhhf1e" + "ggmphhh" + "40c444e" + "20622ic" + "ggikoki" + "c44444e" + "00qllhh" + "00mphhh" + "00ehhhe" + "uhhhugg" + "fhhhf11" + "00mpggg" +
  "00ege1u" + "88s8896" + "00hhhjd" + "00hhha4" + "00hhlla" + "00ha4ah" + "hhhhf1e" + "00v248v" + "2448442" + "4444444" + "8442448" + "008l200"

/** Moments that tell how a run went: a few over its whole length and then closer ones up to the end. */
export function story(length) {
  if (length < 5 * TAIL[0]) return spread(length, STORY)
  const calm = length - TAIL[0], early = STORY - TAIL.length
  return [...Array.from({ length: early }, (_, i) => Math.round(i * calm / early)), ...TAIL.map(ticks => length - ticks)]
}

/** `count` moments at equal distances, the start and the end among them. */
export function spread(length, count) {
  if (count === 1) return [length]
  return [...new Set(Array.from({ length: count }, (_, i) => Math.round(i * length / (count - 1))))]
}

/** Plays a recording and returns its report with `shots`, each { tick, input, outcome, metrics, pixels }. `see` gives the
 *  picture of the world as it is. */
export function capture(world, tape, moments, see) {
  const wanted = new Set(moments), shots = [], observe = () => ({ outcome: world.outcome(), metrics: world.observe() })
  world.reset(tape.seed, tape.profile, tape.version, tape.first)
  for (let tick = 0; ; tick++) {
    const input = tick < tape.length ? tape.at(tick) : undefined
    if (wanted.has(tick)) shots.push({ tick, ...(input && { input }), ...observe(), pixels: Buffer.from(see()) })
    if (!input) break
    world.tick(...input)
  }
  const hash = world.codec.worldHash(world.s)
  if (hash !== tape.finalHash) throw Error("Replay diverged from the recorded state.")
  return { seed: tape.seed, inputs: tape.length, ...observe(), hash, shots }
}

/** Makes a picture smaller by averaging what falls into each new pixel, or larger by repeating pixels. */
function fit(from, width, height, to, high) {
  const parts = (size, count) => Array.from({ length: count }, (_, i) => {
    const start = i * size / count, end = (i + 1) * size / count, list = []
    for (let at = Math.floor(start); at < Math.min(size, Math.ceil(end - 1e-9)); at++) list.push([at, (Math.min(at + 1, end) - Math.max(at, start)) * count / size])
    return list
  })
  const xs = parts(width, to), ys = parts(height, high), row = new Float64Array(to * 3), out = Buffer.alloc(to * high * 3)
  ys.forEach((list, y) => {
    row.fill(0)
    for (const [line, share] of list) xs.forEach((cells, x) => {
      for (const [at, part] of cells) for (let c = 0; c < 3; c++) row[3 * x + c] += from[4 * (line * width + at) + c] * share * part
    })
    for (let i = 0; i < row.length; i++) out[y * to * 3 + i] = Math.round(row[i])
  })
  return out
}

/** How many letters fit into this many pixels. */
const room = width => Math.floor(width / STEP)
const short = (text, width) => text.length <= room(width) ? text : text.slice(0, room(width) - 2) + ".."
const wrap = (words, width) => words.reduce((lines, word) => {
  const longer = lines.at(-1) && `${lines.at(-1)}  ${word}`
  if (longer && longer.length <= room(width)) lines[lines.length - 1] = longer
  else lines.push(short(word, width))
  return lines
}, [])
const numbers = metrics => Object.entries(metrics).map(([name, value]) => `${name} ${value}`)

/** Lays out the shots of `capture` as { width, height, data, channels } for encodePng. */
export function layout(project, { shots, seed, inputs, outcome, metrics }, note = "") {
  const { width: w, height: h } = project, scale = Math.max(1, Math.floor(CELL / w))
  const columns = Math.min(Math.ceil(Math.sqrt(shots.length)), Math.max(1, Math.floor((WIDE - GAP) / (Math.min(CELL, w * scale) + GAP))))
  const wide = Math.min(w * scale, Math.floor((WIDE - GAP) / columns) - GAP), high = Math.max(1, Math.round(h * wide / w))
  const width = GAP + columns * (wide + GAP), inner = width - 2 * GAP
  const ended = { win: "won", loss: "lost", running: "still running" }[outcome]
  const head = wrap([`${project.name} seed ${seed}`, `${ended} after ${inputs} inputs`, `${(inputs / 60).toFixed(1)} s`, ...numbers(metrics), ...(note ? [note] : [])], inner)
  const facts = shots.map(({ metrics }) => wrap(numbers(metrics), wide)), lines = 1 + Math.max(...facts.map(({ length }) => length))
  const top = GAP + head.length * LINE + GAP, tall = high + lines * LINE + 2 * GAP, height = top + Math.ceil(shots.length / columns) * tall
  const data = Buffer.alloc(width * height * 3)
  for (let i = 0; i < data.length; i++) data[i] = BACK[i % 3]

  const write = (text, x, y, color) => [...text].forEach((letter, n) => {
    const low = LOW.has(letter) ? 2 * SIZE : 0, code = letter.charCodeAt(0), glyph = 7 * ((code < 32 || code > 126 ? 63 : code) - 32)
    for (let row = 0; row < 7 * SIZE; row++) for (let column = 0; column < 5 * SIZE; column++) {
      if (!(parseInt(FONT[glyph + Math.floor(row / SIZE)], 32) >> 4 - Math.floor(column / SIZE) & 1)) continue
      data.set(color, 3 * ((y + low + row) * width + x + n * STEP + column))
    }
  })
  head.forEach((line, i) => write(line, GAP, GAP + i * LINE, INK))
  shots.forEach(({ tick, input, outcome, pixels }, i) => {
    const x = GAP + i % columns * (wide + GAP), y = top + Math.floor(i / columns) * tall, small = fit(pixels, w, h, wide, high)
    for (let row = 0; row < high; row++) small.copy(data, 3 * ((y + row) * width + x), 3 * row * wide, 3 * (row + 1) * wide)
    const state = input ? keyNames(project, input[0]) : outcome === "running" ? "the end" : `the end, ${ended}`
    write(short(`${tick}  ${(tick / 60).toFixed(1)} s  ${state}`, wide), x, y + high + GAP / 2, INK)
    facts[i].forEach((line, n) => write(line, x, y + high + GAP / 2 + (n + 1) * LINE, DIM))
  })
  return { width, height, data, channels: 3 }
}

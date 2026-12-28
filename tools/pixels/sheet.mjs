// ./rend replay GAME FILE --sheet FILE.png. Puts a few labelled moments of one recording into one picture, so that a
// person or an AI can see at a glance how a run went. The recording is played to its end before anything is written.
import { keyNames } from "./fields.mjs"
import { number } from "./input.mjs"

const WIDE = 1568, TALL = 3136 // many viewers shrink anything wider
const CELL = 512, GAP = 8, SIZE = 2, LINE = 10 * SIZE, STEP = 6 * SIZE // of the letters
export const MOST = 24 // moments in one sheet
const STORY = 9, TAIL = [120, 60, 30, 0] // ticks before the end
const NARROW = 8 * STEP // a cell has room for a moment between two ticks, however small its picture is
const SMOOTH = 16 // the first word a session puts out has it when a picture between two ticks makes sense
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
const DOTS = Uint8Array.from(FONT, row => parseInt(row, 32))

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

/** The moments that --at names, such as '480-540/2,600', in order and each once. */
export function moments(text, length) {
  const list = text.split(",").flatMap(part => {
    const range = part.trim().match(/^(\d+)-(\d+)(?:\/(\d+))?$/)
    if (!range) return number(part.trim(), "at", 0, length)
    const [from, to] = range.slice(1, 3).map(text => number(text, "at", 0, length)), step = Number(range[3] ?? 1)
    if (from > to || !step) throw Error(`--at ${part.trim()} names no moments. Write FROM-TO or FROM-TO/STEP`)
    return Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step)
  })
  return [...new Set(list)].sort((a, b) => a - b)
}

/** Plays a recording, gives a shot of each moment and returns the report. `see` gives the picture of the world as it is, or
 *  with a number up to 256 on the way there from the tick before. With `between` above 1 a moment also has that many
 *  pictures on this way, as a fast display would show them. Where the players show nothing between two ticks, there is one
 *  picture that is `whole`, or with `fill` the same one every time. */
export function* shoot(world, tape, moments, see, { between = 1, fill = false } = {}) {
  const wanted = new Set(moments), observe = () => ({ outcome: world.outcome(), metrics: world.observe() })
  world.reset(tape.seed, tape.profile, tape.version, tape.first)
  for (let tick = 0; ; tick++) {
    const input = tick < tape.length ? tape.at(tick) : undefined
    if (wanted.has(tick)) {
      const whole = between > 1 && (tick === 0 || !(world.output[0] & SMOOTH)) && { whole: true }
      for (let i = 1; tick && i < between; i++) { // nothing comes before the start
        const at = tick - 1 + i / between
        if (!whole) yield { tick: at, pixels: Buffer.from(see(Math.round(256 * i / between))) }
        else if (fill) yield { tick: at, ...whole, pixels: Buffer.from(see(256)) }
      }
      yield { tick, ...whole, ...(input && { input }), ...observe(), pixels: Buffer.from(see(256)) }
    }
    if (!input) break
    const [keys, x, y, batch] = input
    world.tick(keys, x, y, batch, false)
  }
  const hash = world.codec.worldHash(world.s)
  if (hash !== tape.finalHash) throw Error("Replay diverged from the recorded state.")
  return { seed: tape.seed, inputs: tape.length, ...observe(), hash }
}

/** Plays a recording and returns its report with `shots`, each { tick, input, outcome, metrics, pixels }. */
export function capture(world, tape, moments, see) {
  const play = shoot(world, tape, moments, see), shots = []
  for (;;) {
    const { value, done } = play.next()
    if (done) return { ...value, shots }
    shots.push(value)
  }
}

/** Makes a picture in RGBA smaller by averaging what falls into each new pixel, or larger by repeating pixels. `take` gets
 *  one row of RGB after the other, not rounded yet and borrowed. */
function fit(from, width, height, to, high, take) {
  const xs = parts(width, to), ys = parts(height, high), row = new Float64Array(to * 3)
  for (let y = 0, n = 0; y < high; y++) {
    row.fill(0)
    for (; n < ys.ends[y]; n++) {
      const line = 4 * ys.from[n] * width, share = ys.share[n]
      for (let x = 0, to = 0, m = 0; x < xs.ends.length; x++, to += 3) {
        let red = row[to], green = row[to + 1], blue = row[to + 2]
        for (; m < xs.ends[x]; m++) {
          const at = line + 4 * xs.from[m], part = xs.share[m]
          red += from[at] * share * part
          green += from[at + 1] * share * part
          blue += from[at + 2] * share * part
        }
        row[to] = red
        row[to + 1] = green
        row[to + 2] = blue
      }
    }
    take(row, y)
  }
}

/** Which of `size` pixels fall into each of `count` new ones, one after the other, with their shares. The entries of new
 *  pixel `i` end at `ends[i]`. */
function parts(size, count) {
  const from = [], share = [], ends = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const start = i * size / count, end = (i + 1) * size / count
    for (let at = Math.floor(start); at < Math.min(size, Math.ceil(end - 1e-9)); at++) {
      from.push(at)
      share.push((Math.min(at + 1, end) - Math.max(at, start)) * count / size)
    }
    ends[i] = from.length
  }
  return { from: Uint32Array.from(from), share: Float64Array.from(share), ends }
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

/** An empty page for encodePng in RGB. `write` puts letters on it and `place` fills a `space` with a picture in RGBA. */
function page(width, height) {
  const data = Buffer.alloc(width * height * 3, Buffer.from(BACK))
  return { width, height, data, channels: 3,
    write(text, x, y, color) {
      [...text].forEach((letter, n) => {
        const low = LOW.has(letter) ? 2 * SIZE : 0, code = letter.charCodeAt(0), glyph = 7 * ((code < 32 || code > 126 ? 63 : code) - 32)
        for (let row = 0; row < 7 * SIZE; row++) for (let column = 0; column < 5 * SIZE; column++) {
          if (!(DOTS[glyph + Math.floor(row / SIZE)] >> 4 - Math.floor(column / SIZE) & 1)) continue
          data.set(color, 3 * ((y + low + row) * width + x + n * STEP + column))
        }
      })
    },
    place(pixels, size, x, y, space) {
      const start = row => 3 * ((y + row) * width + x)
      if (size.width !== space.width || size.height !== space.height) {
        return fit(pixels, size.width, size.height, space.width, space.height, (sums, row) => {
          for (let i = 0, to = start(row); i < sums.length;) data[to++] = Math.round(sums[i++])
        })
      }
      for (let row = 0, from = 0; row < size.height; row++) for (let i = 0, to = start(row); i < size.width; i++, from++) {
        data[to++] = pixels[from++]
        data[to++] = pixels[from++]
        data[to++] = pixels[from++]
      }
    } }
}
const ended = { win: "won", loss: "lost", running: "still running" }
const heading = (project, { seed, inputs, outcome }) => [`${project.name} seed ${seed}`, `${ended[outcome]} after ${inputs} inputs`, `${(inputs / 60).toFixed(1)} s`]

/** The size of `count` pictures of the whole stage beside and below each other. */
export function cells({ width: w, height: h }, count) {
  const scale = Math.max(1, Math.floor(CELL / w))
  const columns = Math.min(Math.ceil(Math.sqrt(count)), Math.max(1, Math.floor((WIDE - GAP) / (Math.min(CELL, w * scale) + GAP))))
  const width = Math.min(w * scale, Math.floor((WIDE - GAP) / columns) - GAP)
  return { columns, width, height: Math.max(1, Math.round(h * width / w)) }
}

/** Lays out the shots of `capture` as { width, height, data, channels } for encodePng. */
export function layout(project, { shots, seed, inputs, outcome, metrics }, note = "") {
  const { columns, width: wide, height: high } = cells(project, shots.length)
  const width = GAP + columns * (wide + GAP), inner = width - 2 * GAP
  const head = wrap([...heading(project, { seed, inputs, outcome }), ...numbers(metrics), ...(note ? [note] : [])], inner)
  const facts = shots.map(({ metrics }) => wrap(numbers(metrics), wide)), lines = 1 + Math.max(...facts.map(({ length }) => length))
  const top = GAP + head.length * LINE + GAP, tall = high + lines * LINE + 2 * GAP, height = top + Math.ceil(shots.length / columns) * tall
  const sheet = page(width, height)
  head.forEach((line, i) => sheet.write(line, GAP, GAP + i * LINE, INK))
  shots.forEach(({ tick, input, outcome, pixels }, i) => {
    const x = GAP + i % columns * (wide + GAP), y = top + Math.floor(i / columns) * tall
    sheet.place(pixels, project, x, y, { width: wide, height: high })
    const state = input ? keyNames(project, input[0]) : outcome === "running" ? "the end" : `the end, ${ended[outcome]}`
    sheet.write(short(`${tick}  ${(tick / 60).toFixed(1)} s  ${state}`, wide), x, y + high + GAP / 2, INK)
    facts[i].forEach((line, n) => sheet.write(line, x, y + high + GAP / 2 + (n + 1) * LINE, DIM))
  })
  return sheet
}

/** How close-ups of this size stand on a sheet. `rows` is 2 when each picture has another one under it, and then every row has
 *  a line above it for the name of its build. `most` is how many moments have room. */
export function grid(count, width, height, rows = 1) {
  const cell = Math.max(width, NARROW), across = Math.floor((WIDE - GAP) / (cell + GAP)), above = rows > 1 ? LINE : 0
  const tall = above + height + 2 * LINE + 2 * GAP, down = Math.floor((TALL - 5 * LINE) / (rows * tall))
  return { cell, above, tall, columns: Math.max(1, Math.min(count, across)), most: across * down }
}

/** One moment: its picture, the tick below and under that the keys pressed next. The picture is a close-up of this size or
 *  the whole stage. */
function moment(sheet, project, { tick, whole, input, pixels }, x, y, { width, height, cell }) {
  const size = { width, height }
  sheet.place(pixels, pixels.length === 4 * width * height ? size : project, x, y, size)
  sheet.write(short(String(Number(tick.toFixed(3))), cell), x, y + height + GAP / 2, INK)
  sheet.write(short(input?.[0] ? keyNames(project, input[0]) : whole ? "whole" : "", cell), x, y + height + GAP / 2 + LINE, DIM)
}

/** Close-ups in reading order. Each entry of `shots` is a list with one picture, or with one for each of the `names`, which then
 *  stand below each other. */
export function strip(project, report, shots, { width, height, names = [], notes = [] }) {
  const rows = Math.max(1, names.length), { cell, above, tall, columns } = grid(shots.length, width, height, rows)
  const wide = Math.max(GAP + columns * (cell + GAP), 40 * STEP), head = wrap([...heading(project, report), ...notes], wide - 2 * GAP)
  const top = GAP + head.length * LINE + GAP, sheet = page(wide, top + Math.ceil(shots.length / columns) * rows * tall)
  head.forEach((line, i) => sheet.write(line, GAP, GAP + i * LINE, INK))
  shots.forEach((versions, i) => versions.forEach((shot, n) => {
    const x = GAP + i % columns * (cell + GAP), y = top + (Math.floor(i / columns) * rows + n) * tall
    if (above && i % columns === 0) sheet.write(short(names[n], wide - 2 * GAP), GAP, y, DIM)
    moment(sheet, project, shot, x, y + above, { width, height, cell })
  }))
  return sheet
}

/** One picture of a video with the same labels, and two builds beside each other. Videos want even sides. */
export function still(project, versions, { width, height, names = [], versions: count = versions.length }) {
  const cell = Math.max(width, NARROW), above = names.length ? LINE : 0, even = n => n + n % 2
  const sheet = page(even(GAP + count * (cell + GAP)), even(2 * GAP + above + height + 2 * LINE))
  versions.forEach((shot, n) => {
    const x = GAP + n * (cell + GAP)
    if (above) sheet.write(short(names[n], cell), x, GAP, DIM)
    moment(sheet, project, shot, x, GAP + above, { width, height, cell })
  })
  return sheet
}

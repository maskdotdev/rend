// Finds the constants of a game that ./rend tune may change, and changes them.
//
// A search needs hundreds of settings and a build takes a second, so the search builds the game once. That build reads
// each knob from a small table in the executable, and another setting is a copy with other bytes in the table. The final
// answers are ordinary edits of the source. tune.mjs plays both and requires the same worlds.
import { sources } from "./sources.mjs"

const limits = { u8: [0, 255], u16: [0, 65535], u32: [0, 0xffffffff], u64: [0, Number.MAX_SAFE_INTEGER],
  i8: [-128, 127], i16: [-32768, 32767], i32: [-0x80000000, 0x7fffffff], i64: [-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER] }
// Three words nobody writes by accident mark a table. The third also numbers the knob.
const MARK = [0x52656e6454756e65n, 0x1f3d5b79a7c5e30bn, 0x6b8b4567327b2300n]
const token = /\/\/[^\n]*|"(?:\\[^]|[^"\\])*"|'(?:\\[^']*|[^'\\\n])'|[A-Za-z_]\w*|\d\w*|\.\.=?|\s+|[^]/gy
const joins = /^(?:[-+*\/%&|^<>=.,]|and|or)$/

/** The code of a file without spaces and comments. Each token has its place in the text. */
function read(text) {
  return [...text.matchAll(token)].filter(([word]) => !/^(?:\s|\/\/)/.test(word)).map(({ 0: word, index }) => ({ word, at: index, end: index + word.length }))
}

/** Every constant that the game's own package declares. */
function constants(project) {
  const found = [], { packages: [{ at }], files } = sources(project)
  for (const [file, text] of files) {
    if (!file.startsWith(at + "/src/")) continue
    const code = read(text)
    for (let i = 0; i < code.length; i++) {
      if (code[i].word !== "const" || code[i + 2]?.word !== ":") continue
      const equals = code.findIndex(({ word }, at) => at > i && word === "=")
      let last = equals + 1, depth = 0
      for (; last < code.length; last++) {
        if ("([{".includes(code[last].word)) depth++
        if (")]}".includes(code[last].word)) depth--
        const next = code[last + 1]
        if (!next || (!depth && text.slice(code[last].end, next.at).includes("\n") && !joins.test(code[last].word) && !joins.test(next.word))) break
      }
      found.push({ name: code[i + 1].word, file, line: text.slice(0, code[i].at).split("\n").length, at: code[i].at,
        type: text.slice(code[i + 2].end, code[equals].at).trim(), from: code[equals + 1].at, to: code[last].end, value: code.slice(equals + 1, last + 1) })
      i = last
    }
  }
  return found
}

/** The number behind a constant made of whole numbers, + - * / % and other such constants. */
function evaluate(constant, all, seen = []) {
  if (seen.includes(constant)) return undefined
  let sum = ""
  for (const { word } of constant.value) {
    const number = word.match(/^(0x[\da-f_]+?|0b[01_]+?|\d[\d_]*)(?:[ui](?:8|16|32|64))?$/i)
    if (number) sum += BigInt(number[1].replaceAll("_", "")) + "n"
    else if (/^[-+*\/%()]$/.test(word)) sum += ` ${word} `
    else {
      const others = all.filter(({ name }) => name === word), value = others.length === 1 ? evaluate(others[0], all, [...seen, constant]) : undefined
      if (value === undefined) return undefined
      sum += `(${value}n)`
    }
  }
  try { return Number(Function(`return ${sum}`)()) } catch { return undefined } // only digits and signs get here
}

const place = ({ file, line }) => `${file}:${line}`

/** Turns "NAME:LOW..HIGH" or "NAME:LOW..HIGH/STEP" into knobs with their current values. */
export function findKnobs(project, texts) {
  const all = constants(project)
  if (!texts.length) throw Error("Name at least one constant that may change, such as --knob SPEED:100..200")
  if (texts.length > 6) throw Error("Use at most six knobs. With more, nobody can say what an answer changed")
  const knobs = texts.map(text => {
    const [, name, low, high, step] = text.match(/^(\w+):(-?\d+)\.\.(-?\d+)(?:\/([1-9]\d*))?$/) ?? []
    if (!name) throw Error(`'${text}' is no knob. Write NAME:LOW..HIGH in whole numbers, such as SPEED:100..200, with /10 for steps of ten`)
    const same = all.filter(constant => constant.name === name)
    if (!same.length) {
      const near = all.filter(({ type }) => limits[type]).map(({ name }) => name).filter(other => other.includes(name.toUpperCase()) || name.toUpperCase().includes(other))
      const known = near.length ? near : all.filter(constant => limits[constant.type] && evaluate(constant, all) !== undefined).map(({ name }) => name)
      throw Error(`${project.home} has no constant '${name}'.${known.length ? ` It has ${known.slice(0, 12).join(", ")}${known.length > 12 ? ` and ${known.length - 12} more` : ""}` : ""}`)
    }
    if (same.length > 1) throw Error(`'${name}' is declared ${same.length === 2 ? "twice" : same.length + " times"}, in ${same.map(place).join(" and ")}. Rename one, so it is clear which may change`)
    const [constant] = same, bounds = limits[constant.type]
    if (!bounds) throw Error(`'${name}' in ${place(constant)} is ${constant.type}. Only whole-number constants can be tuned`)
    const now = evaluate(constant, all)
    if (now === undefined) throw Error(`'${name}' in ${place(constant)} is not a number or simple arithmetic, so its value now is unclear`)
    const [from, to] = [Number(low), Number(high)]
    if (from >= to) throw Error(`The range of ${name} must go up`)
    if (from < bounds[0] || to > bounds[1]) throw Error(`The range of ${name} does not fit ${constant.type}`)
    // About a hundred places in round numbers, unless the author chose the step.
    const rough = (to - from) / 100, ten = 10 ** Math.floor(Math.log10(Math.max(rough, 1)))
    return { ...constant, now, low: from, high: to, step: step ? Number(step) : rough <= 1 ? 1 : [1, 2, 5, 10].find(n => n * ten >= rough) * ten }
  })
  if (new Set(knobs.map(({ name }) => name)).size < knobs.length) throw Error("Name each knob once")
  return knobs
}

/** Replaces parts of the game's files, given as { file, from, to, text }. The result is the same project with edits. */
function edit(project, changes) {
  const { files } = sources(project), edits = new Map(project.edits)
  for (const file of new Set(changes.map(({ file }) => file))) {
    const here = changes.filter(change => change.file === file).sort((a, b) => b.from - a.from)
    edits.set(file, here.reduce((text, { from, to, text: next }) => text.slice(0, from) + next + text.slice(to), files.get(file)))
  }
  return { ...project, edits }
}

/** The game with these values written into its source. A value that stays keeps the author's own spelling. */
export const withValues = (project, knobs, values) =>
  edit(project, knobs.flatMap(({ file, from, to, now }, i) => values[i] === now ? [] : [{ file, from, to, text: String(values[i]) }]))

/** The game with a table behind each knob. A constant made from a knob becomes a function too. */
export function withTables(project, knobs) {
  const all = constants(project), names = new Set(knobs.map(({ name }) => name)), made = new Map()
  for (let more = true; more;) {
    more = false
    for (const constant of all) {
      if (names.has(constant.name) || !constant.value.some(({ word }) => names.has(word))) continue
      const same = all.filter(({ name }) => name === constant.name)
      if (same.length > 1) throw Error(`'${constant.name}' depends on a knob and is declared in ${same.map(place).join(" and ")}. Rename one`)
      names.add(constant.name)
      made.set(constant.name, constant)
      more = true
    }
  }
  const changes = [], { packages: [{ at }], files } = sources(project), own = [...knobs, ...made.values()]
  // Of two texts put in the same place, the later one comes first. So the end of a function goes in before the calls.
  for (const { file, name, type, at, from, to } of made.values()) {
    changes.push({ file, from: at, to: from, text: `fn ${name}() -> ${type} { ` }, { file, from: to, to, text: " }" })
  }
  for (const [file, text] of files) {
    if (!file.startsWith(at + "/src/")) continue
    const code = read(text)
    code.forEach(({ word, end }, i) => {
      if (!names.has(word) || code[i - 1]?.word === "const" || code[i + 1]?.word === ":") return
      // Another package or a value can have a member of this name.
      if (code[i - 1]?.word === "." && code[i - 2]?.word !== project.name) return
      const inside = own.find(constant => constant.file === file && end > constant.from && end <= constant.to)
      if (!inside || made.has(inside.name)) changes.push({ file, from: end, to: end, text: "()" })
    })
  }
  knobs.forEach(({ file, name, type, at, to, now }, i) => {
    const table = [MARK[0], MARK[1], MARK[2] + BigInt(i), now].join(", "), value = `std.i64.black_box(${name}_KNOB[std.u64.black_box(3)])`
    // The compiler may neither know the index nor see the number, or it works out a comparison with every entry of the
    // table and leaves the table out.
    changes.push({ file, from: at, to, text: `fn ${name}() -> ${type} { ${type === "i64" ? value : `${value}.to_${type}()`} }\nconst ${name}_KNOB: [i64; 4] = [${table}]` })
  })
  return edit(project, changes)
}

/** Finds the tables in a built worker. `write` puts other values into those bytes. */
export function tables(bytes, knobs) {
  const spots = knobs.map((_, i) => {
    const mark = Buffer.alloc(24), at = []
    MARK.forEach((word, n) => mark.writeBigInt64LE(word + (n === 2 ? BigInt(i) : 0n), 8 * n))
    for (let next = bytes.indexOf(mark); next >= 0; next = bytes.indexOf(mark, next + 1)) at.push(next + 24)
    return at
  })
  return {
    unused: knobs.filter((_, i) => !spots[i].length).map(({ name }) => name),
    write: values => spots.forEach((at, i) => { for (const spot of at) bytes.writeBigInt64LE(BigInt(values[i]), spot) }),
  }
}

// A patch counts from the repository, and for a game outside it from the game's own folder.
const patched = ({ home, at }) => home === at ? "" : at + "/"

/** A unified diff of edits that keep the number of lines. */
export function writePatch(project) {
  const { packages: [game], files } = sources({ ...project, edits: undefined }), prefix = patched(game)
  let out = ""
  for (const [file, text] of project.edits) {
    const before = files.get(file).split("\n"), after = text.split("\n"), end = before.at(-1) === "" ? before.length - 1 : before.length
    const changed = before.flatMap((line, i) => line === after[i] ? [] : [i])
    if (!changed.length) continue
    const path = file.slice(prefix.length)
    out += `--- a/${path}\n+++ b/${path}\n`
    while (changed.length) {
      let last = 0
      while (changed[last + 1] - changed[last] <= 6) last++
      const here = changed.splice(0, last + 1), from = Math.max(0, here[0] - 3), to = Math.min(end, here.at(-1) + 4)
      const line = (sign, side, i) => sign + side[i] + (i === before.length - 1 ? "\n\\ No newline at end of file" : "") + "\n"
      out += `@@ -${from + 1},${to - from} +${from + 1},${to - from} @@\n`
      for (let i = from; i < to; i++) out += here.includes(i) ? line("-", before, i) + line("+", after, i) : line(" ", before, i)
    }
  }
  return out
}

/** The project as it would be with this patch applied. Nothing is written. */
export function withPatch(project, patch, name = "The patch") {
  const { packages: [game], files } = sources(project), edits = new Map()
  const fail = why => { throw Error(`${name} ${why}`) }
  let file, before, after, at, shift = 0
  for (const line of patch.split("\n")) {
    const old = line.match(/^--- a\/(.+)$/), hunk = line.match(/^@@ -(\d+)/)
    if (old) {
      [file, shift] = [patched(game) + old[1], 0]
      if (!files.has(file)) fail(`changes ${old[1]}, which ${project.name} is not built from`)
      before = files.get(file).split("\n")
      after = [...before]
      edits.set(file, after)
    } else if (hunk && file) at = Number(hunk[1]) - 1
    else if (at !== undefined && /^[-+ ]/.test(line) && !line.startsWith("+++ ")) {
      if (line[0] === "+") { after.splice(at + shift, 0, line.slice(1)); shift++; continue }
      if (before[at] !== line.slice(1)) fail(`does not fit ${file}:${at + 1}. The game changed since it was written`)
      if (line[0] === "-") { after.splice(at + shift, 1); shift-- }
      at++
    }
  }
  if (!edits.size || at === undefined) fail("changes nothing")
  return { ...project, edits: new Map([...edits].map(([file, lines]) => [file, lines.join("\n")])) }
}

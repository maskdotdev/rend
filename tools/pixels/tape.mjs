// The one definition of the input recording format. JavaScript players receive it as
// settings and C players as a generated header. Each project lists its supported rule versions, oldest first.
import { WHEEL } from "./wheel.mjs"
import { FINGERS } from "./fingers.mjs"
import { TOLD } from "./facts.mjs"
import { pixelTape, messageTape } from "../../platform/web/pixel-tape.mjs"

// Header words in file order. Each run after them holds its keys, then x, y and its length - 1.
const header = ["magic", "seed", "profile", "length", "finalHash", "checksum"]
const messageLimit = 2 << 20 // words of messages in one run
const SAVED = 7 // the kind of a save at the start of a recording, as in engine/src/play.blood
const ticks = 60 * 60 * 60 // One hour at 60 ticks per second.

// Round the largest file up to whole MiB. Text travels as base64 in preview and playtest requests.
const MiB = 1 << 20
export function tapeBytes(project) {
  const words = header.length + ticks * 2 + (project.messages ? messageLimit + 1 : 0)
  return Math.ceil(words * 4 / MiB) * MiB
}
export const tapeText = project => 4 * Math.ceil(tapeBytes(project) / 3)

function integer(name, value, low, high) {
  if (!Number.isInteger(value) || value < low || value > high) {
    throw Error(`Recordings need ${name} from ${low} to ${high}`)
  }
  return value
}

// Low bits only, so the largest value also tells the players which bits are reserved.
function mask(name, value, low) {
  integer(name, value, low, 0xffffffff)
  if (value & (value + 1)) throw Error(`Recordings need ${name} to be one less than a power of two`)
  return value
}

export function tapeFormat({ words, width, height, keys, tape, save, messages, screen, fingers, wheel, typing, pictures }) {
  if (!tape || typeof tape !== "object") throw Error("Recordings need tape settings")
  for (const key of Object.keys(tape)) {
    if (!["magic", "profile", "extension", "retired"].includes(key)) throw Error(`Recordings have an unsupported setting '${key}'`)
  }
  const names = tape.magic
  if (!Array.isArray(names) || !names.length || names.length > 32 || new Set(names).size !== names.length ||
      !names.every(name => typeof name === "string" && /^[A-Z][A-Z0-9]{3}$/.test(name))) {
    throw Error("Recordings need a different magic for each rule version, such as ABC1")
  }
  for (const [name, why] of Object.entries(tape.retired ?? {})) {
    if (!/^[A-Z][A-Z0-9]{3}$/.test(name) || names.includes(name) || typeof why !== "string" || !why.trim()) {
      throw Error("Recordings need tape.retired to give a reason for each older magic that is no longer played")
    }
  }
  // Keep the original ten bits per axis for existing recordings. Larger
  // surfaces borrow high bits from the run length, down to eight bits.
  const engine = screen ? { [screen.kind]: screen.words } : {}
  if (save?.words) engine[SAVED] = save.words
  if (fingers) engine[FINGERS] = fingers
  if (wheel) engine[WHEEL] = 4
  if (typing) engine[typing.kind] = typing.words
  if (pictures) engine[pictures.kind] = 2 * pictures.places
  if (messages?.server?.message) engine[TOLD] = messages.server.message
  const engineWords = Object.values(engine).reduce((sum, n) => sum + 2 + n, 0)
  if (screen) [width, height] = screen.max
  integer("width", width, 1, 4096)
  integer("height", height, 1, 4096)
  const yShift = Math.max(10, Math.ceil(Math.log2(width)))
  const runShift = yShift + Math.max(10, Math.ceil(Math.log2(height)))
  return {
    names: names.join(" or "),
    magics: names.map(name => Buffer.from(name).readUInt32LE()),
    ...Object.fromEntries(header.map((name, i) => [name + "Word", i])),
    headerWords: header.length, yShift, runShift, ticks,
    ...messages && { messageWords: messages.words, queue: messages.queue, messageLimit,
      engine, engineWords, first: save?.words ? SAVED : screen?.kind ?? 0 },
    // Until a typed world is built its size is unknown. No world has 0 words, so nothing can be encoded yet.
    words: words === undefined ? 0 : integer("words", words, 1, 1 << 24),
    width, height,
    keys: integer("keys", keys, 1, 0xffffffff),
    profile: mask("tape.profile", tape.profile, 0),
  }
}

// For tools and headless runs.
export function tapeCodec(project) {
  const format = tapeFormat(project), base = pixelTape(format), { retired } = project.tape
  const codec = project.messages ? messageTape(base, format, project.initial) : base
  if (!retired) return codec
  return { ...codec, openTape(bytes) {
    const name = String.fromCharCode(...new Uint8Array(bytes.buffer ?? bytes, bytes.byteOffset).subarray(0, 4))
    if (Object.hasOwn(retired, name)) throw Error(`This is a ${name} recording. ${retired[name]}`)
    return codec.openTape(bytes)
  } }
}

// For a web player. Declares Tape, openTape and worldHash in the page's module.
// Literal settings let the minifier fold them, as if the player had been written for one game.
export function tapeScript(project) {
  const format = tapeFormat(project)
  const inline = fn => String(fn).replace(/\bformat\.(\w+)/g, (_, key) => {
    if (!Object.hasOwn(format, key)) throw Error(`pixel-tape.mjs reads an unknown setting '${key}'`)
    return JSON.stringify(format[key])
  })
  const base = `(${inline(pixelTape)})()`
  const player = project.messages ? `(${inline(messageTape)})(${base})` : base
  return `const { Tape, openTape, worldHash } = ${player};\n`
}

// For a C player. Save it as pixel_tape_format.h on the include path of pixel_tape.h.
export function tapeHeader(project) {
  const format = tapeFormat(project)
  const { magics, yShift, runShift } = format
  const kinds = Object.entries(format.engine ?? {}).map(([kind, n]) => `[${kind}] = ${n}`).join(", ")
  const fields = header.map(name => "TAPE_" + name.replace(/[A-Z]/g, "_$&").toUpperCase())
  const values = {
    TAPE_VERSIONS: magics.length, TAPE_WORLD_WORDS: format.words, TAPE_WIDTH: format.width,
    TAPE_HEIGHT: format.height, TAPE_MAX_KEYS: format.keys, TAPE_MAX_PROFILE: format.profile,
    ...project.messages && { TAPE_MESSAGE_WORDS: format.messageWords, TAPE_QUEUE: format.queue, TAPE_MESSAGE_LIMIT: messageLimit },
    ...project.messages && { TAPE_ENGINE_WORDS: format.engineWords },
    ...project.save?.words && { TAPE_BAG: format.first },
    ...project.screen && { TAPE_SCREEN: format.first },
    ...project.fingers && { TAPE_FINGERS: project.fingers },
    ...project.wheel && { TAPE_WHEEL: WHEEL },
    TAPE_MAX_TICKS: ticks, TAPE_Y_SHIFT: yShift, TAPE_RUN_SHIFT: runShift,
  }
  return ["/* Generated by tools/pixels/tape.mjs */", "#pragma once",
    `enum { ${fields.join(", ")}, TAPE_HEADER_WORDS };`,
    `#define TAPE_MAGICS ${magics.map(word => word + "u").join(", ")}`,
    ...project.messages ? [`#define TAPE_ENGINE ${kinds || "0"}`] : [],
    ...Object.entries(values).map(([name, value]) => `#define ${name} ${value}u`), ""].join("\n")
}

// The settings both direct pixel players compile in. Everything else about a game stays in Blood.
import { crc32 } from "node:zlib"

// KeyboardEvent.code to the macOS virtual key at the same position on the keyboard.
const macKeys = {
  KeyA: 0, KeyS: 1, KeyD: 2, KeyF: 3, KeyH: 4, KeyG: 5, KeyZ: 6, KeyX: 7, KeyC: 8, KeyV: 9,
  IntlBackslash: 10, KeyB: 11, KeyQ: 12, KeyW: 13, KeyE: 14, KeyR: 15, KeyY: 16, KeyT: 17,
  Digit1: 18, Digit2: 19, Digit3: 20, Digit4: 21, Digit6: 22, Digit5: 23, Equal: 24, Digit9: 25,
  Digit7: 26, Minus: 27, Digit8: 28, Digit0: 29, BracketRight: 30, KeyO: 31, KeyU: 32,
  BracketLeft: 33, KeyI: 34, KeyP: 35, Enter: 36, KeyL: 37, KeyJ: 38, Quote: 39, KeyK: 40,
  Semicolon: 41, Backslash: 42, Comma: 43, Slash: 44, KeyN: 45, KeyM: 46, Period: 47, Tab: 48,
  Space: 49, Backquote: 50, Backspace: 51, Escape: 53, NumpadDecimal: 65, NumpadMultiply: 67,
  NumpadAdd: 69, NumLock: 71, NumpadDivide: 75, NumpadEnter: 76, NumpadSubtract: 78,
  NumpadEqual: 81, Numpad0: 82, Numpad1: 83, Numpad2: 84, Numpad3: 85, Numpad4: 86, Numpad5: 87,
  Numpad6: 88, Numpad7: 89, Numpad8: 91, Numpad9: 92, IntlYen: 93, IntlRo: 94, F5: 96, F6: 97,
  F7: 98, F3: 99, F8: 100, F9: 101, F11: 103, F10: 109, F12: 111, Home: 115, PageUp: 116,
  Delete: 117, F4: 118, End: 119, F2: 120, PageDown: 121, F1: 122, ArrowLeft: 123,
  ArrowRight: 124, ArrowDown: 125, ArrowUp: 126,
}
const controls = ["primary", "secondary", "point", "blur", "confirm", "left", "right", "up", "down"]
const options = ["art", "backdrop", "demo", "pad", "touch"]

export function keyCode(code) {
  if (code === "KeyV") throw Error("KeyV is reserved for saving a replay")
  if (!Object.hasOwn(macKeys, code)) throw Error(`${code} is not a key every player can bind`)
  return macKeys[code]
}

/** The length of a world array that a host passes. A struct counts as one element, a world of words as all of them. */
export const worldSpan = ({ typed, words }) => typed ? 1 : words

// Only fields needed by the offline players. Keep developer settings out of the page.
export function client(project) {
  const { name, title, width, height, words, history, keys, bindings, controls, audio, save, tape } = project
  const result = { name, title, width, height, words, span: worldSpan(project), history, keys, bindings, controls, audio,
    tape: { version: tape.magic.length, extension: tape.extension } }
  for (const name of options) if (project[name]) result[name] = true
  if (project.presentation) result.art = true
  if (project.typing) result.typing = project.typing
  if (project.screen) result.screen = project.screen
  if (project.fingers) result.fingers = project.fingers
  if (project.messages) {
    const { words, queue, server } = project.messages
    result.messages = { words, queue }
    if (server) result.messages.server = { asks: server.asks, facts: server.facts, part: server.part }
  }
  if (save) result.save = save.words ? { web: save.web, words: save.words, schema: save.schema, game: project.id } : { web: save.web }
  return result
}

/** What the words, buttons and sounds of a page need besides. `reads` names the fields of World that never-ending
 *  sounds follow. */
export function extras(project, reads = []) {
  const fields = Object.fromEntries(reads.map(field => {
    if (!project.fields?.[field]) throw Error(`${project.sounds.table} reads '${field}', which is no u32, i32 or f32 at the top of a typed World`)
    return [field, project.fields[field]]
  }))
  const { typed, display, description, buttons, reader } = project
  return { display, ...(typed && { description }), ...(reader && { reader }), ...(buttons && { buttons }),
    ...(reads.length && { reads: fields }) }
}

const quote = value => `"${value.replace(/["\\]/g, "\\$&")}"`

const define = (name, text) => `#define ${name} \\\n${text.trimEnd().split("\n").map(line => JSON.stringify(line + "\n")).join(" \\\n")}\n`

/** Generates quads_metal.h for the Mac player. The sum tells whether a block of artwork still has these shaders. `built`
 *  is the compiled library if the program gets one, and its sum tells whether that arrived whole. */
export const shaders = ({ metal, cover, built, vertex, fragment }) => `#define REND_QUADS_SUM ${crc32(fragment, crc32(vertex))}u\n` +
  (built ? `#define REND_QUADS_BUILT ${crc32(built)}u\n` : "") + define("REND_QUADS_SOURCE", metal) + define("REND_COVER_SOURCE", cover)

// Generates project.h for the Mac player.
export function header(project) {
  const game = client(project), frameWords = project.frameWords ?? game.width * game.height
  const { audio } = game
  const keys = Object.entries(game.bindings).filter(([, mask]) => mask)
    .map(([code, mask]) => `[${keyCode(code)}] = ${mask}u`)
  const defines = {
    NAME: quote(game.name), TITLE: quote(game.title), DISPLAY: quote(project.display),
    FRAME_WORDS: frameWords, FRAME_SPAN: project.frameSpan ?? frameWords,
    WIDTH: game.width, HEIGHT: game.height, WORDS: game.words, WORLD_SPAN: game.span, HISTORY: game.history,
    ART: Number(!!game.art), BACKDROP: Number(!!game.backdrop), DEMO: Number(!!game.demo), PAD: Number(!!game.pad),
    CUES: audio?.count ?? 0, CUE_TABLE: audio?.table ?? 0, CUE_RATE: audio?.rate ?? 0,
    KEYS: `{${keys.join(", ") || "0"}}`,
    TAPE_VERSION: game.tape.version, TAPE_EXTENSION: quote(game.tape.extension),
    SAVE: quote(project.save?.mac ?? ""),
    ...project.save?.words && { GAME_ID: quote(project.id), SAVE_SCHEMA: project.save.schema + "u" },
  }
  for (const name of controls) defines[name.toUpperCase()] = game.controls[name] + "u"
  return ["#pragma once", ...Object.entries(defines).map(([name, value]) => `#define REND_${name} ${value}`), ""].join("\n")
}

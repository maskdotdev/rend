// Validates the settings shared by every game and player. Every bound is checked here,
// before a compiler runs or a player allocates from these numbers.
import { existsSync, lstatSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { presentation } from "./presentation.mjs"
import { soundLayout } from "../art/pack.mjs"
import { keyCode } from "./host.mjs"
import { tapeFormat } from "./tape.mjs"

const AREA = 1 << 23, WORDS = 1 << 22
const switches = ["art", "icon", "demo", "pad", "touch", "backdrop", "recordedReplies"]
const actions = ["primary", "secondary", "point", "blur", "confirm", "left", "right", "up", "down"]
const settings = ["title", "id", "renderer", "display", "description", "width", "height", "words", "history", "keys",
  "bindings", "controls", "audio", "save", "policies", "metrics", "tape", "observations", "downloadLimit", "presentation", "server", ...switches]
/** Checks everything beyond the title and id. `config` names the file in errors, `folder` is its absolute home. */
export function gameProject(project, config, folder) {
  const fail = message => { throw Error(`${config} ${message}`) }
  const record = (value, name, allowed) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) fail(`needs an object for ${name}`)
    for (const key of Object.keys(value)) if (allowed && !allowed.includes(key)) fail(`has an unsupported ${name} '${key}'`)
    return value
  }
  const whole = (value, name, min, max) => {
    if (!Number.isInteger(value) || value < min || value > max) fail(`needs ${name} from ${min} to ${max}`)
    return value
  }
  const text = (value, name, max) => {
    if (typeof value !== "string" || !value.trim() || value.length > max || /[\p{C}\u2028\u2029]/u.test(value)) {
      fail(`needs ${name} of 1 to ${max} printable characters`)
    }
    return value
  }
  record(project, "setting", settings)
  const { title, id, history = 0, policies = [], metrics = {} } = project
  const tape = { magic: ["RND1"], extension: "tape", profile: 0, ...record(project.tape ?? {}, "tape") }

  // The display name is also the folder of the Mac app.
  const display = text(project.display, "a display name", 60)
  if (/[/\\:]|^[.\s]|[.\s]$/.test(display)) fail("needs a display name that can also name a folder")
  const description = text(project.description, "a description", 400)
  const width = whole(project.width, "a width", 16, 4096), height = whole(project.height, "a height", 16, 4096)
  if (width * height > AREA) fail(`needs at most ${AREA} pixels`)
  const words = whole(project.words, "words", 1, WORDS)
  whole(history, "history words", 0, WORDS)

  // Hosts combine masks with 32-bit signed operators, so the top bit is never an input.
  const keys = whole(project.keys, "a keys mask", 1, 0x7fffffff)
  const mask = (value, name, min) => {
    if (whole(value, name, min, keys) & ~keys) fail(`has ${name} outside the keys mask`)
    return value
  }
  const bindings = record(project.bindings, "bindings")
  if (Object.keys(bindings).length > 128) fail("needs at most 128 bindings")
  for (const [key, value] of Object.entries(bindings)) {
    keyCode(key)
    mask(value, `a mask for ${key}`, 1)
  }
  const named = record(project.controls ?? {}, "control", actions)
  const controls = Object.fromEntries(actions.map(name => [name, mask(named[name] ?? 0, `a ${name} mask`, 0)]))

  const flags = Object.fromEntries(switches.map(name => {
    const value = project[name] ?? (name === "demo" && Array.isArray(policies) && policies.length > 0)
    if (typeof value !== "boolean") fail(`needs true or false for ${name}`)
    return [name, value]
  }))
  const { save, server } = project
  if (server !== undefined) {
    const adapter = join(folder, "server/preview.mjs")
    if (!existsSync(adapter) || !lstatSync(adapter).isFile() || realpathSync(adapter) !== join(realpathSync(folder), "server/preview.mjs")) {
      fail("needs a local server/preview.mjs without links for its development server")
    }
    const { seats } = record(server, "server setting", ["seats"])
    if (!Array.isArray(seats) || !seats.length || seats.length > 32 || new Set(seats).size !== seats.length ||
        !seats.every(name => typeof name === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(name))) {
      fail("needs 1 to 32 unique server seat names")
    }
  }
  let audio = project.audio
  if (audio !== undefined) {
    record(audio, "audio setting", ["rate"])
    whole(audio.rate, "an audio rate", 8000, 48000)
    if (!flags.art) fail("needs art to hold its audio")
    audio = { rate: audio.rate, ...soundLayout(folder) }
    if (!audio.count) fail("needs a sound list when audio is enabled")
  }
  if (save !== undefined) {
    record(save, "save setting", ["mac", "web"])
    for (const key of ["mac", "web"]) {
      if (!/^[A-Za-z][A-Za-z0-9._-]{0,119}$/.test(save[key] ?? "")) fail(`needs a ${key} save key`)
    }
  }
  if (!Array.isArray(policies) || policies.length > 32 || new Set(policies).size !== policies.length ||
      !policies.every(name => typeof name === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(name))) {
    fail("needs policies as at most 32 different lowercase names")
  }
  for (const [name, reduce] of Object.entries(record(metrics, "metrics"))) {
    if (!/^[a-z][A-Za-z0-9]{0,31}$/.test(name)) fail(`has an invalid metric name '${name}'`)
    if (!["sum", "max", "last"].includes(reduce)) fail(`needs sum, max or last for ${name}`)
  }
  if (Object.keys(metrics).length > 32) fail("needs at most 32 metrics")
  // The tape codec checks its own fields.
  if (!/^[a-z][a-z0-9]{0,7}$/.test(record(tape, "tape").extension ?? "")) fail("needs a tape extension such as tape")
  if (JSON.stringify(tape).length > 2048) fail("has tape settings over 2 KiB")

  const downloadLimit = whole(project.downloadLimit ?? 1_000_000, "download limit in bytes", 1, 32 << 20)
  const observations = whole(project.observations ?? 1, "observation version", 1, 0xffffffff)
  const game = { title, id, display, description, width, height, words, history, keys, bindings, controls, ...flags,
    audio, save, policies, metrics, tape, observations, downloadLimit, server }
  tapeFormat(game)
  return { ...game, ...presentation(project, config) }
}

// Older tools import this name.
export { gameProject as pixelProject }

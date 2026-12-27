// Validates the settings shared by every game and player. Every bound is checked here,
// before a compiler runs or a player allocates from these numbers.
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isFile, presentation, source } from "./presentation.mjs"
import { soundLayout } from "../art/pack.mjs"
import { keyCode } from "./host.mjs"
import { tapeFormat } from "./tape.mjs"
import { screenSettings } from "./screen.mjs"
import { typingSettings } from "./typing.mjs"
import { NOTES } from "./world.mjs"

const AREA = 1 << 23, WORDS = 1 << 22
const switches = ["art", "icon", "demo", "pad", "touch", "backdrop", "recordedReplies"]
const actions = ["primary", "secondary", "point", "blur", "confirm", "left", "right", "up", "down"]
const settings = ["title", "id", "renderer", "display", "description", "width", "height", "words", "history", "keys",
  "bindings", "controls", "audio", "save", "policies", "metrics", "tape", "observations", "downloadLimit", "presentation", "presentations", "server", "sounds", "music", "vibration", "settings", "buttons", "reader", "odds", "waits", "messages", "screen", "fingers", "wheel", "typing", "pictures", ...switches]
const root = fileURLToPath(new URL("../../", import.meta.url))
// Buttons on a touch screen, in the order a thumb finds them, with the labels of a typed game that names none.
const labels = { left: "←", right: "→", up: "↑", down: "↓", secondary: "B", primary: "A" }

/** Checks everything beyond the title and id. `config` names the file in errors, `folder` is its absolute home. */
export function gameProject(project, config, folder, requested = project.renderer) {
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
  // The compiler knows the size of a typed world, so only a world of words says how large it is.
  const typed = project.words === undefined
  for (const name of ["history", "backdrop", "observations"]) if (typed && project[name] !== undefined) fail(`has ${name}, which needs a world of words`)
  const { title, id, history = typed ? NOTES : 0, policies = [], metrics = {} } = project
  const tape = { magic: ["RND1"], extension: "tape", profile: 0, ...record(project.tape ?? {}, "tape") }

  // The display name is also the folder of the Mac app.
  const display = text(project.display, "a display name", 60)
  if (/[/\\:]|^[.\s]|[.\s]$/.test(display)) fail("needs a display name that can also name a folder")
  const description = text(project.description, "a description", 400)
  const width = whole(project.width, "a width", 16, 4096), height = whole(project.height, "a height", 16, 4096)
  if (width * height > AREA) fail(`needs at most ${AREA} pixels`)
  const words = typed ? undefined : whole(project.words, "words", 1, WORDS)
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

  let { buttons } = project
  if (buttons || typed) {
    const shown = record(buttons ?? Object.fromEntries(Object.entries(labels).filter(([name]) => controls[name])), "button", Object.keys(labels))
    for (const [name, label] of Object.entries(shown)) {
      if (!controls[name]) fail(`has a button for ${name}, which has no mask in controls`)
      text(label, `a label for ${name}`, 12)
    }
    buttons = Object.fromEntries(Object.keys(labels).filter(name => shown[name]).map(name => [name, shown[name]]))
  }
  const sounds = project.sounds && listen(project.sounds, { fail, record, folder })

  const { vibration } = project
  if (vibration !== undefined) {
    const patterns = Object.entries(record(vibration, "vibration"))
    if (!patterns.length) fail("needs at least one vibration pattern")
    for (const [id, pattern] of patterns) {
      if (!/^[1-9]\d?$/.test(id) || Number(id) > 31) fail("needs vibration event ids from 1 to 31")
      if (!Array.isArray(pattern) || ![1, 3, 5].includes(pattern.length)) {
        fail(`needs vibration ${id} as one to three pulses in ms with gaps between them, such as [20, 40, 20]`)
      }
      let total = 0
      for (const ms of pattern) total += whole(ms, `whole ms in vibration ${id}`, 1, 120)
      if (total > 300) fail(`needs vibration ${id} to last at most 300 ms including gaps`)
    }
  }

  const flags = Object.fromEntries(switches.map(name => {
    const value = project[name] ?? (name === "demo" ? Array.isArray(policies) && policies.length > 0 : typed && ["pad", "touch"].includes(name))
    if (typeof value !== "boolean") fail(`needs true or false for ${name}`)
    return [name, value]
  }))
  let messages
  if (project.messages !== undefined) {
    if (!typed) fail("needs a typed world for messages")
    const { words, queue, continuous = false, adapter } = record(project.messages, "messages setting", ["words", "queue", "continuous", "adapter"])
    whole(words, "messages.words", 1, 1024)
    whole(queue, "messages.queue", 1, 64)
    if (typeof continuous !== "boolean") fail("needs true or false for messages.continuous")
    if (adapter !== undefined && (!isFile(adapter, "mjs") || adapter.startsWith("@") ||
        !existsSync(join(folder, adapter)) || !lstatSync(join(folder, adapter)).isFile() ||
        realpathSync(join(folder, adapter)) !== join(realpathSync(folder), adapter))) {
      fail("needs messages.adapter to name a local .mjs file without links")
    }
    messages = { words, queue, continuous, adapter: adapter && relative(root, join(folder, adapter)) }
  }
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
  // Any field added to a typed world changes its hash, so old rules cannot live beside new ones in one build.
  if (typed && tape.magic.length !== 1) fail("needs exactly one tape magic. Rename it when an edit should refuse older recordings")

  // What `./rend check` cannot know. Each mask of profile bits that changes the odds, and why a run waits.
  const odds = Object.entries(record(project.odds ?? {}, "odds")).map(([bits, about]) => {
    if (!/^[1-9]\d*$/.test(bits) || Number(bits) & ~tape.profile || Number(bits) > tape.profile) fail(`has odds for '${bits}', which is no mask within tape.profile`)
    return [bits, text(about, `a description of odds ${bits}`, 200)]
  })
  const waits = project.waits === undefined ? undefined : text(project.waits, "a reason why it waits", 200)

  const downloadLimit = whole(project.downloadLimit ?? 1_000_000, "download limit in bytes", 1, 32 << 20)
  const observations = whole(project.observations ?? 1, "observation version", 1, 0xffffffff)
  const game = { typed, title, id, display, description, width, height, words, history, keys, bindings, controls, ...flags,
    audio, save, server, sounds, vibration, buttons, policies, metrics, tape, observations, downloadLimit, odds: Object.fromEntries(odds), waits }
  if (project.music !== undefined) {
    if (!typed) fail("needs a typed world for music. See docs/worlds.md")
    const { tracks, fade = 1 } = record(project.music, "music setting", ["tracks", "fade"])
    if (!Number.isFinite(fade) || fade < 0.01 || fade > 60) fail("needs a music fade from 0.01 to 60 seconds")
    if (!Array.isArray(tracks) || !tracks.length) fail("needs a list of music tracks numbered from 1")
    game.music = { fade, tracks: tracks.map((track, i) => {
      const name = `music track ${i + 1}`
      const { file, volume = 1, loopStart = 0, loopEnd } = record(track, name, ["file", "volume", "loopStart", "loopEnd"])
      if (!isFile(file, "wav", "flac", "mp3")) fail(`needs a .wav, .flac or .mp3 file for ${name} in the game's folder or @examples/NAME`)
      if (!Number.isFinite(volume) || volume < 0 || volume > 1) fail(`needs a volume from 0 to 1 for ${name}`)
      if (!Number.isFinite(loopStart) || loopStart < 0 || loopEnd !== undefined && (!Number.isFinite(loopEnd) || loopEnd <= loopStart)) {
        fail(`needs loopStart at or above zero and loopEnd after it in seconds for ${name}`)
      }
      return { file: source(relative(root, folder), file), volume, loopStart, loopEnd }
    }) }
  }
  if (project.settings !== undefined) {
    if (project.settings !== "game") fail('takes only "game" for settings')
    if (!typed || !game.music && !vibration) fail("needs a typed world with music or vibration for settings")
    game.settings = project.settings
  }
  if (project.reader !== undefined) {
    if (!typed) fail("needs a typed world for reader")
    const { entries, bytes } = record(project.reader, "reader setting", ["entries", "bytes"])
    game.reader = { entries: whole(entries, "reader.entries", 1, 4096), bytes: whole(bytes, "reader.bytes", 1, 1 << 20) }
  }
  if (project.screen !== undefined) {
    game.screen = screenSettings(project, game, record, whole, fail)
    messages ??= { words: 0, queue: 0 }
  }
  if (project.fingers !== undefined) {
    if (!typed) fail("needs a typed world for fingers")
    game.fingers = whole(project.fingers, "fingers", 1, 10)
    messages ??= { words: 0, queue: 0 }
  }
  if (project.wheel !== undefined) {
    if (!typed) fail("needs a typed world for wheel")
    if (typeof project.wheel !== "boolean") fail("needs true or false for wheel")
    if (project.wheel) {
      game.wheel = true
      messages ??= { words: 0, queue: 0 }
    }
  }
  if (project.typing !== undefined) {
    game.typing = typingSettings(project, game, record, whole, fail)
    messages ??= { words: 0, queue: 0 }
  }
  if (project.pictures !== undefined) {
    if (!typed || project.renderer !== "quads") fail("needs a typed world and the quads renderer for pictures")
    const { places, files } = record(project.pictures, "pictures setting", ["places", "files"])
    const atlas = project.presentation?.atlas, first = Array.isArray(atlas) ? atlas.length : 1
    whole(places, "pictures.places", 1, 13)
    if (places + first > 14) fail("needs at most 14 atlas pages and picture places together")
    if (!Array.isArray(files) || !files.length || files.length > 0x3fffffff || !files.every(file => isFile(file, "png", "webp"))) {
      fail("needs pictures.files to list PNG or WebP files numbered from 1")
    }
    game.pictures = { places, first, kind: 4, files: files.map(file => source(relative(root, folder), file)) }
    game.history += places
    messages ??= { words: 0, queue: 0 }
  }
  if (messages) game.messages = messages
  const { engineWords } = tapeFormat(game)
  if (messages) {
    game.history += 2 + messages.words + messages.queue * (2 + messages.words) + engineWords
    if (engineWords) messages.engineWords = engineWords
  }
  // All variants have the same rules, tape, saves and controls. Only the presenter is selected.
  if (project.presentations !== undefined) {
    const choices = record(project.presentations, "presentations")
    if (project.presentation !== undefined) fail("cannot set both presentation and presentations")
    if (!Object.hasOwn(choices, project.renderer)) fail("needs settings for its default renderer in presentations")
    let selected
    for (const [renderer, value] of Object.entries(choices)) {
      const { backdrop, ...settings } = record(value, renderer + " presentation")
      if (backdrop !== undefined && (typed || typeof backdrop !== "boolean")) fail("needs a world of words and a boolean for backdrop")
      const shown = presentation({ renderer, presentation: settings, pictures: project.pictures }, config, folder)
      if (renderer === requested) selected = { ...shown, backdrop: backdrop ?? flags.backdrop }
    }
    if (!selected) fail(`does not declare a '${requested}' presentation`)
    return { ...game, ...selected }
  }
  if (requested !== project.renderer) fail(`does not declare a '${requested}' presentation`)
  return { ...game, ...presentation(project, config, folder) }
}

/** The table of sounds and the recordings it plays. Two games may share a file. */
function listen(sounds, { fail, record, folder }) {
  const { table, recordings = {} } = record(sounds, "sound setting", ["table", "recordings"])
  const file = (path, name, ...kinds) => isFile(path, ...kinds) ? relative(root, resolve(root, source(relative(root, folder), path)))
    : fail(`needs ${name} that ends in .${kinds.join(" or .")}, from the game's folder or from @examples/NAME`)
  const heard = { table: file(table, "a sound table", "json", "mjs"), recordings: Object.fromEntries(
    Object.entries(record(recordings, "recordings")).map(([name, path]) => {
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(name)) fail(`has an invalid recording name '${name}'`)
      return [name, file(path, `a recording for ${name}`, "mp3")]
    })) }
  if (heard.table.endsWith(".json")) checkCues(resolve(root, heard.table), Object.keys(heard.recordings))
  return heard
}

/** Names a mistake in a table of sounds that is data, before anything is built from it. platform/web/sound.mjs plays it. */
function checkCues(file, recordings) {
  const fail = message => { throw Error(`${file} ${message}`) }
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value)
  let table
  try { table = JSON.parse(readFileSync(file, "utf8")) }
  catch (error) { fail(`— ${error.message}`) }
  if (!object(table) || !object(table.cues) || Object.keys(table).length > 1) fail(`needs { "cues": { ... } } and nothing else. Only a .mjs table can have a voice`)
  const above = value => Number.isFinite(value) && value > 0
  const slide = value => Array.isArray(value) && [1, 2].includes(value.length) && value.every(above)
  const hertz = "one or two numbers above 0 in a list, in hertz"
  const rules = {
    sound: [value => [value].flat().length > 0 && [value].flat().every(name => recordings.includes(name)), "the name of a recording in export.json, or a list of them"],
    tone: [slide, hertz], noise: [slide, hertz],
    wave: [value => ["sine", "square", "sawtooth", "triangle"].includes(value), "sine, square, sawtooth or triangle"],
    band: [above, "a number above 0"], gain: [above, "a number above 0"], time: [above, "seconds above 0"],
    after: [value => value === 0 || above(value), "seconds from 0"],
    pitch: [value => Array.isArray(value) && value.length > 0 && value.every(above), "a list of numbers above 0"],
  }
  for (const [id, cue] of Object.entries(table.cues)) {
    if (!/^[1-9]\d?$/.test(id) || Number(id) > 31) fail(`has a cue '${id}'. Events have ids from 1 to 31`)
    const parts = Array.isArray(cue) ? cue : [cue]
    if (!parts.length) fail(`needs at least one part in cue ${id}`)
    for (const part of parts) {
      if (!object(part) || ["sound", "tone", "noise"].filter(name => Object.hasOwn(part, name)).length !== 1) {
        fail(`needs one of sound, tone and noise in each part of cue ${id}`)
      }
      for (const [name, value] of Object.entries(part)) {
        if (!Object.hasOwn(rules, name)) fail(`has an unsupported '${name}' in cue ${id}`)
        const [valid, wanted] = rules[name]
        if (!valid(value)) fail(`needs ${wanted} for ${name} in cue ${id}`)
      }
    }
  }
}

// Compiles a game behind the interface every player shares.
//
// The game stays a set of ordinary Blood functions, or a World that implements rend.play.Game. This copies it and
// its packages into a private workspace and adds the one generated file that joins them, session.blood.in. Both kinds
// of game export the same functions. A function the game does not define is left out of the build, along with
// everything only it would need.
import { spawn } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { streamSources, streamBridge, blockBridge, presenterFiles, presenterBridge } from "./stream.mjs"
import { natives } from "../lib/natives.mjs"
import { tools } from "../lib/tools.mjs"
import { ownSources } from "../export/resolver.mjs"
import { manifest, sources, workspace, writeFiles } from "./sources.mjs"
import { checkPadding, checkWorld, describeWorld } from "./world.mjs"

export { sources }

const root = fileURLToPath(new URL("../../", import.meta.url))
const template = new URL("session.blood.in", import.meta.url)
const linker = join(root, ".rend/llvm/bin/wasm-ld")
const generated = "rend_session.blood"
/** The simple players, which a build with `developer` set to "press" shares with the campaign worker. */
export const players = "tools/pixels/worker/src/press.blood"

// A game defines these to opt in. The compiler reports which ones exist.
const optional = ["search_action", "tick_version", "describe", "events", "pointer", "touch", "pad", "window", "prepare_quads"]

/** `capture` returns what the command prints. With `project`, a failure names the author's own files. */
function run(command, args, { cwd, env, capture = false, project }) {
  return new Promise((done, failed) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", capture || project ? "pipe" : 2, project ? "pipe" : 2] })
    let text = "", notes = ""
    child.stdout?.setEncoding("utf8").on("data", part => { text += part })
    child.stderr?.setEncoding("utf8").on("data", part => { notes += part })
    child.on("error", failed)
    child.on("close", (code, signal) => {
      const own = said => project && said ? ownSources(project, said) : said
      if (code === 0 || capture && code === 2) {
        if (!capture) notes = text + notes
        if (notes) console.error(own(notes))
        return done(text)
      }
      let details = text
      try { details = JSON.parse(text).diagnostics.join("\n") } catch {}
      const ended = `${command} ${args.slice(0, 2).join(" ")} failed with ${signal ?? "status " + code}`
      details = own([details, notes].filter(Boolean).join("\n"))
      failed(Error([project && details ? "Blood build failed" : ended, details].filter(Boolean).join("\n")))
    })
  })
}

function integer(project, key, fallback, max) {
  const value = project[key] ?? fallback
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw Error(`${project.name} needs ${key} from 0 to ${max}, got ${value}`)
  }
  return value
}

// What the project asks for, as the functions it must define.
function required(project) {
  return ["reset", "tick", project.presentation?.quads ? "draw" : "paint",
    ...(project.policies?.length ? ["agent"] : []),
    ...(project.demo && !project.policies?.length ? ["spectator"] : []),
    ...(project.save ? ["profile"] : []),
    ...(project.audio ? ["sound"] : []),
    ...(project.sounds || project.vibration ? ["events"] : []),
    ...(project.art ? ["prepare"] : []),
    ...(project.backdrop ? ["backdrop", "load_backdrop"] : []),
    ...(project.history ? ["open_history", "live", "practice"] : [])]
}

function masks(project) {
  const mask = key => integer(project.controls ?? {}, key, 0, 0xffffffff)
  return `rend.pixels.Controls { ${["primary", "secondary", "confirm", "left", "right", "up", "down"]
    .map(key => `${key}: ${mask(key)}`).join(", ")} }`
}

function hooks(project, defines) {
  const { art, backdrop, history, controls = {} } = project
  // A packet host also needs shaders and textures. Keep those bytes outside the
  // game's view, including while preparing sounds or decoding a backdrop.
  const packed = art && project.presentation
  const prefix = packed ? "let count = rend.checkpoint.resources(art)\n    if count == 0 { return 0 }\n    " : ""
  const gameArt = packed ? "art[..count]" : "art"
  const mask = key => integer(controls, key, 0, 0xffffffff)
  const args = (...list) => list.filter(Boolean).join(", ")
  const words = integer(project, "words", undefined, 1 << 26)
  const width = integer(project, "width", undefined, 16384), height = integer(project, "height", undefined, 16384)
  if (!words || !width || !height) throw Error(`${project.name} needs words, width and height above 0`)
  const defaults = masks(project)
  const quads = project.presentation?.quads, method = quads ? "draw" : "paint"
  const paint = `${method}(${args("s, prev, alpha", art && gameArt, backdrop && "wall", history && "h", "mut pixels")})`
  // A reload can hand paint a reused buffer. Never accept the previous count
  // when a new game returns success without writing its own draw list.
  const draw = project.presentation && !quads
    ? `for i in 0..40 { pixels[i] = 0 }
        if ${paint} != 1 || !rend.checkpoint.packets(pixels) { return 0 }
        pixels[36] = ${width}
        pixels[37] = ${height}
        1`
    : paint
  const lines = [
    `fn words() -> u64 { ${words} }`,
    `fn history() -> u64 { ${integer(project, "history", 0, 1 << 26)} }`,
    `fn width() -> u32 { ${width} }`,
    `fn height() -> u32 { ${height} }`,
    `fn frame_words() -> u64 { ${integer(project, "frameWords", 0, 1 << 24)} }`,
    `fn versions() -> u32 { ${project.tape.magic.length} }`,
    `fn keys() -> u32 { ${integer(project, "keys", undefined, 0xffffffff)} }`,
    `fn policies() -> u32 { ${project.policies?.length ?? 0} }`,
    `fn demos() -> bool { ${Boolean(project.demo)} }`,
    `fn saves() -> bool { ${Boolean(project.save)} }`,
    `fn blurs() -> bool { ${mask("blur") !== 0} }`,
    "fn reset(seed: u32, profile: u32, mut s: [u32]) -> u32 { reset(seed, profile, mut s) }",
    `fn tick(version: u32, keys: u32, x: u32, y: u32, mut s: [u32]) -> u32 { ${defines.has("tick_version")
      ? "tick_version(version, keys, x, y, mut s)" : "tick(keys, x, y, mut s)"} }`,
    `fn ${method}(s: [u32], prev: [u32], alpha: u32, art: [u32], wall: [u32], h: [u32], mut pixels: [${quads ? "rend.Canvas" : "u32"}]) -> u32 { ` +
      `${prefix}${draw} }`,
  ]
  const add = (when, line) => { if (when) lines.push(line) }
  add(project.policies?.length, "fn agent(s: [u32], policy: u32) -> u32 { agent(s, policy) }")
  add(project.demo, defines.has("spectator")
    ? "fn spectator(s: [u32]) -> u32 { spectator(s) }"
    : "fn spectator(s: [u32]) -> u32 { if outcome(s) != 0 { rend.pixels.AGAIN } else { agent(s, 0) } }")
  add(project.save, "fn profile(s: [u32]) -> u32 { profile(s) }")
  add(project.audio, "fn sound(s: [u32]) -> u32 { sound(s) }")
  add(defines.has("events"), "fn events(s: [u32]) -> rend.Events { events(s) }")
  add(defines.has("describe"), "fn describe(s: [u32]) -> Option<rend.pixels.Scene> { .Some(describe(s)) }")
  const prepare = quads && defines.has("prepare_quads") ? "prepare_quads" : "prepare"
  add(art, `fn prepare(mut art: [u32], mut wall: [u32]) -> u32 { ${prefix}${prepare}(${args("mut " + gameArt, backdrop && "mut wall")}) }`)
  add(backdrop, "fn backdrop(s: [u32]) -> Option<u32> { .Some(backdrop(s)) }")
  add(backdrop, "fn load_backdrop(index: u32, art: [u32], mut wall: [u32]) -> u32 { " +
    `${prefix}load_backdrop(${args("index", art && gameArt, "mut wall")}) }`)
  add(history, "fn open_history(version: u32, mut h: [u32]) -> u32 { open_history(version, mut h) }")
  add(history, "fn live(keys: u32, x: u32, y: u32, allow: u32, mut s: [u32], mut h: [u32]) -> u32 { " +
    "live(keys, x, y, allow, mut s, mut h) }")
  add(history, "fn practice(s: [u32], h: [u32]) -> rend.pixels.Practice { practice(s, h) }")
  add(defines.has("pointer"), "fn pointer(screen: u32, x: u32, y: u32) -> u32 { pointer(screen, x, y) }")
  add(project.touch, "fn touch(screen: u32, practice: bool, x: u32, y: u32) -> u32 { " + (defines.has("touch")
    ? `touch(${args("screen", history && "practice", "x, y")})` : `rend.pixels.touch_halves(${defaults}, ${width}, x)`) + " }")
  add(project.pad, "fn pad(screen: u32, button: u32, layout: rend.pixels.Pad) -> u32 { " +
    (defines.has("pad") ? "pad(screen, button, layout)" : `rend.pixels.pad_buttons(${defaults}, button)`) + " }")
  return lines.map(line => "    " + line).join("\n")
}

/** The generated file for either kind of game. The players call the same functions with the same arguments. */
function connect(project, defines, developer, target) {
  const { name, typed, controls, messages } = project
  const rules = typed && [`width: ${project.width}, height: ${project.height}, keys: ${project.keys}, policies: ${project.policies.length}`,
    `blurs: ${controls.blur !== 0}, quiet: ${controls.point | controls.blur}, packets: ${Boolean(project.presentation)}`,
    `art: ${project.art}, demos: ${project.demo}, saves: ${Boolean(project.save)}, controls: ${masks(project)}`].join(", ")
  const call = typed ? "rend.play." : "rend.pixels.", owner = typed ? "World" : "RendSession", world = typed ? "World" : "u32"
  const practice = typed && project.typedPractice ? `
@export("rend_practice_at")
pub fn rend_practice_at(length: u32, at: u32, action: u32) -> u32 { rend.play.practice_at(length, at, action) }

@export("rend_practice")
pub fn rend_practice(mut h: [u32], mut o: [u32]) -> u32 { rend.play.practice(mut h, mut o${messages ? ", REND_INBOX" : ""}) }
` : ""
  const events = project.sounds || project.vibration || typed && developer ? `
@export("rend_events")
pub fn rend_events(r: [${world}], mut e: [u32]) -> u32 { ${call}events<${owner}>(${typed ? "REND_RULES, " : ""}r, mut e) }
` : ""
  const music = project.music ? `
@export("rend_music")
pub fn rend_music(r: [World]) -> u32 { if r.len() == 1 { World.music(r[0]) } else { 0 } }
` : ""
  const reader = project.reader && target === "web" ? `
@export("rend_read")
pub fn rend_read(r: [World], mut page: [rend.Reader]) -> u32 { rend.reading<World>(r[0], mut page[0]) }
` : ""
  const form = project.typing && target === "web" ? `
@export("rend_fields")
pub fn rend_fields(r: [World], mut form: [rend.Form]) -> u32 { rend.fields<World>(r[0], mut form[0]) }
` : ""
  const facts = messages?.server?.facts.length ? `
@export("rend_facts")
pub fn rend_facts(mut r: [World], mut h: [u32]) -> u32 { rend.play.facts<World>(mut r, mut h) }
` : ""
  // Only the Mac player manages its window. A game of words may draw its own buttons over the finished picture.
  const own = defines.has("window")
  const frame = target === "native" ? `
@export("rend_buttons_at")
pub fn rend_buttons_at(flags: u32, x: u32, y: u32, width: u32, height: u32) -> u32 {
    rend.pixels.buttons_at(${own}, flags, x, y, width, height)
}

@export("rend_buttons_draw")
pub fn rend_buttons_draw(lit: u32, held: u32, full: u32, scale: u32, mut pixels: [u32]) -> u32 {
    rend.pixels.buttons_draw(lit, held != 0, full != 0, scale, mut pixels)
}

@export("rend_window_draw")
pub fn rend_window_draw(token: u32, hover: u32, full: u32, mut pixels: [u32]) -> u32 {
    ${own ? `if pixels.len() != ${project.width * project.height} { 0 } else { window(token >> 1, hover, full != 0, mut pixels) }` : "1"}
}
` : ""
  const { min, max } = project.screen ?? {}
  const inbox = messages && [`words: ${messages.words}, queue: ${messages.queue}, continuous: ${!!messages.continuous}`,
    `engine: ${messages.engineWords ?? 0}`,
    ...min ? [`min_w: ${min[0]}, min_h: ${min[1]}, max_w: ${max[0]}, max_h: ${max[1]}`] : []].join(", ")
  const values = {
    MESSAGES: messages ? ", REND_INBOX" : "",
    GAME: name, SESSION: call.slice(0, -1), CALL: call, OWNER: owner, WORLD: world,
    RULES: typed ? "REND_RULES, " : "", ONLY: typed ? "REND_RULES" : "",
    PICTURE: project.presentation?.quads ? "rend.Canvas" : "u32",
    DRAW: project.presentation?.quads && typed && project.pictures?.residencyMiB
      ? `rend.play.present_list<World>(REND_RULES, r, p, alpha, mut pixels, mut o, h, mut wall)`
      : project.presentation?.quads && typed ? `rend.play.list<World>(REND_RULES, r, p, alpha, mut pixels, mut o, h)`
      : `${call}${project.presentation?.quads ? "list" : "draw"}<${owner}>(${typed ? "REND_RULES, " : ""}r, h, p, art, mut wall, alpha, mut pixels, mut o)`,
    HEAD: typed ? `const REND_RULES: rend.play.Rules = rend.play.Rules { ${rules} }` +
      (messages ? `\nconst REND_INBOX: rend.play.Inbox = rend.play.Inbox { ${inbox} }` : "")
      : `pub struct RendSession { unused: u32 = 0 }\n\nimpl rend.pixels.Game for RendSession {\n${hooks(project, defines)}\n}`,
    TAIL: practice + events + music + reader + form + facts + frame + (developer ? inspection(project, defines) : "") + (developer === "press" ? pressing : ""),
  }
  return readFileSync(template, "utf8").replace(/@([A-Z]+)@/g, (_, key) => values[key])
}

/** Writes game.h and game.a for "native", game.h and a library for a device in natives.mjs, or game.wasm for "web" and
 *  "portable", into `dir`. A typed game also gets world.json,
 *  which describes its World, and a module is only built when every byte of that world is its own. The sources are
 *  staged in `room`, which a caller who may have to stop this can remove. `developer` adds what the headless tools ask
 *  for. The site serves such modules, so only "press" also adds the simple players. */
export async function compile(project, dir, target, developer = false, room = join(root, ".rend/pixels")) {
  const device = Object.hasOwn(natives, target) && natives[target], module = ["web", "portable"].includes(target)
  if (target !== "native" && !device && !module) throw Error(`Cannot compile a session for '${target}'`)
  const { name } = project, { packages, files } = sources(project), [{ home, at }] = packages
  if (!packages.some(({ name }) => name === "rend")) throw Error(`${home}/package.blood needs Dep { name: "rend" }`)
  if (files.has(join(at, "src", generated))) throw Error(`${generated} is reserved for the generated session`)
  const main = { ...packages[0] }, homes = packages.map(({ at }) => at)
  const stream = !module && project.pictures
  const adaptive = project.pictures?.residencyMiB
  if (stream || adaptive) {
    const library = { name: "image_stream", deps: [] }, folder = "platform/stream"
    if (packages.some(p => p.name === library.name || p.at === folder)) throw Error("image_stream belongs to the picture loader")
    main.deps = [...main.deps, library]
    homes.push(folder)
    files.set(join(folder, "package.blood"), manifest(library))
    if (stream) for (const [file, text] of streamSources(stream.blocks, stream.bake, adaptive)) files.set(join(folder, file), text)
    if (adaptive) for (const file of presenterFiles(target)) files.set(file, readFileSync(join(root, file), "utf8"))
  }
  if (developer === "press") {
    // Only this one file. The rest of the worker needs threads and a clock.
    if (packages.some(({ name }) => name === "trials")) throw Error("The package name trials belongs to the worker")
    const library = { name: "trials", deps: [] }, folder = "tools/pixels/worker"
    main.deps = [...main.deps, library]
    homes.push(folder)
    files.set(join(folder, "package.blood"), manifest(library))
    files.set(players, readFileSync(join(root, players), "utf8"))
  }
  const out = resolve(dir)
  const env = { ...process.env }
  if (!env.BLOOD_WASM_LD && existsSync(linker)) env.BLOOD_WASM_LD = linker
  if (device) Object.assign(env, device.env())
  tools(module ? "wasm" : "native", env)

  mkdirSync(room, { recursive: true })
  const stage = mkdtempSync(join(resolve(room), "stage-"))
  try {
    // The stage has the launcher but no toolchain, so point it at ours.
    env.BLOOD = (await run(join(root, "rend"), ["blood-path"], { cwd: root, env, capture: true })).trim()
    const entry = name + ".rend_open"
    files.set("workspace.blood", workspace(homes))
    // Admits the generated exports and no others.
    files.set(join(at, "package.blood"), manifest(main, `, entry: "${entry}", ffi: Ffi { symbols: ["rend_*"] }`))
    writeFiles(stage, files)
    mkdirSync(join(stage, "tools"), { recursive: true })
    for (const file of ["rend", "tools/build-wasm"]) copyFileSync(join(root, file), join(stage, file))

    const { typed } = project
    const needed = typed ? ["World"] : required(project)
    if (!typed && developer && project.policies.length) needed.push("start_profile", "outcome")
    if (!typed && developer && Object.keys(project.metrics).length) needed.push("observe")
    const hooksToFind = new Set([...needed, ...typed ? [] : optional])
    if (!typed && project.demo && project.policies.length) {
      hooksToFind.add("spectator")
      hooksToFind.add("outcome")
    }
    const symbols = [...hooksToFind].map(hook => `${name}.${hook}`)
    const reply = await run("./rend", ["blood", "show", "--json", "--sig", ...symbols], { cwd: stage, env, capture: true, project })
    let report
    try { report = JSON.parse(reply) } catch { throw Error(`Blood could not read ${project.home}`) }
    const items = report.items ?? (symbols.length === 1 ? [report].filter(({ name }) => name) : null) // one symbol comes without a list
    if (!Array.isArray(items)) throw Error(`Blood could not read ${project.home}`)
    const defines = new Set(items.map(item => item.name.slice(name.length + 1)))
    if (!typed && project.demo && !defines.has("spectator") && project.policies.length && !developer) needed.push("outcome")
    if (project.presentation?.quads && defines.has("prepare_quads")) defines.add("prepare")
    const missing = needed.filter(hook => !defines.has(hook))
    if (missing.length) throw Error(`${project.home} must define ${missing.join(", ")} in namespace ${name}` +
      (typed ? ". A game that keeps its world in numbered words says how many with words in export.json" : ""))

    writeFileSync(join(stage, at, "src", generated), connect(project, defines, developer, target) +
      (stream ? streamBridge : "") + (stream?.blocks ? blockBridge : "") + (adaptive ? presenterBridge(target) : ""))

    mkdirSync(out, { recursive: true })
    if (module) {
      if (target === "portable") env.BLOOD_CPU = "-mno-simd128"
      const file = join(out, "game.wasm"), header = join(out, "game.h")
      await run("./tools/build-wasm", [entry, file, ...typed ? [header] : []], { cwd: stage, env, project })
      if (typed) {
        const text = readFileSync(header, "utf8")
        await checkWorld(project, readFileSync(file), text)
        writeFileSync(join(out, "world.json"), JSON.stringify(describeWorld(name, text, project.messages?.server)) + "\n")
      }
    } else {
      await run("./rend", ["blood", "build", entry, "--release", "--opt", "3", "--emit", device ? device.emit : "staticlib",
        ...device ? ["--target", device.triple] : process.platform === "darwin" ? ["--lto", "thin"] : [], "--rt-prefix", "game",
        "--emit-header", join(out, "game.h"), "-o", join(out, device ? device.file : "game.a")], { cwd: stage, env, project })
      if (typed || project.presentation?.quads) {
        const header = join(out, "game.h"), text = readFileSync(header, "utf8")
        if (typed) {
          checkPadding(project, text)
          writeFileSync(join(out, "world.json"), JSON.stringify(describeWorld(name, text, project.messages?.server)) + "\n")
        }
        // Players hold every world and picture as words, so they see one interface whatever its type.
        writeFileSync(header, text.replace(/^extern \w+ rend_.*$/gm, line => line.replaceAll(/\w+_(World|Canvas) \*/g, "uint32_t *")))
      }
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

// Writes the keys and the place to press, or returns 0 when the game's own policy decides.
const pressing = `
@export("rend_press")
pub fn rend_press(policy: u32, seed: u32, tick: u32, keys: u32, width: u32, height: u32, mut o: [u32]) -> u32 {
    let .Some(p) = trials.press(policy, seed, tick, keys, width, height) else { return 0 }
    o[0] = p.keys
    o[1] = p.x
    o[2] = p.y
    1
}
`

// Only the headless tool can ask for game observations and search decisions.
function inspection(project, defines) {
  if (project.typed) return `
@export("rend_outcome")
pub fn rend_outcome(r: [World]) -> u32 { World.outcome(r[0]) }

@export("rend_observe")
pub fn rend_observe(r: [World], mut fields: [u32]) -> u32 { World.observe(r[0], mut fields) }
`
  let code = ""
  if (project.policies.length) code += `
@export("rend_start_profile")
pub fn rend_start_profile(policy: u32) -> u32 { start_profile(policy) }

@export("rend_outcome")
pub fn rend_outcome(s: [u32]) -> u32 { outcome(s) }
`
  if (Object.keys(project.metrics).length) code += `
@export("rend_observe")
pub fn rend_observe(s: [u32], mut fields: [u32]) -> u32 {
    observe(${project.observations}, s, mut fields)
}
`
  if (defines.has("search_action")) code += `
@export("rend_action")
pub fn rend_action(index: u32, a: u32, b: u32, c: u32) -> u32 { search_action(index, a, b, c) }
`
  return code
}

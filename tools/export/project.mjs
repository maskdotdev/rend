// The allowlist is shared by every target. Source trees, playtest fixtures and private
// preview files never enter the packaging directory.
import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createGameSync } from "../../platform/web/game.mjs"

const MiB = 1 << 20
const root = fileURLToPath(new URL("../../", import.meta.url))
export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex")

export function readProject(name) {
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(name)) throw Error("Use the name of a game under examples/")
  const home = join("examples", name)
  const config = join(home, "export.json")
  let project
  try {
    project = JSON.parse(readFileSync(join(root, config), "utf8"))
  } catch (error) {
    if (error.code !== "ENOENT") throw Error(`${config} — ${error.message}`)
    throw Error(`No offline export at ${config}. Try sunskip or wispwake.`)
  }
  const { title, id, renderer, controls } = project
  const legacy = typeof controls === "string"
  const fields = ["title", "id", "renderer", "controls"]
  const choices = `${config} needs a renderer (sprites, stage, pixels or draw) and controls (button or pair)`
  if (legacy && !["sprites", "stage"].includes(renderer)) throw Error(choices)
  for (const key of Object.keys(project)) {
    if (legacy && !fields.includes(key)) throw Error(`${config} has an unsupported setting '${key}'`)
  }
  // Titles also become executable names. A bundle id is a permanent save namespace.
  if (typeof title !== "string" || !/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(title)) {
    throw Error(`${config} needs an alphanumeric title beginning with a letter`)
  }
  if (typeof id !== "string" || id.length > 120 || !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(id)) {
    throw Error(`${config} needs a lowercase app id such as org.rend.sunskip`)
  }
  if (!legacy) {
    if (!Object.hasOwn(project, "words") && !controls) throw Error(choices)
    // A compact cartridge can still build in a checkout without session tools.
    const { gameProject } = createRequire(import.meta.url)("../pixels/project.mjs")
    return { name, home, renderer, ...gameProject(project, config, join(root, home)) }
  }
  if (!["button", "pair"].includes(controls)) throw Error(choices)
  return { name, home, title, id, renderer, controls, sprites: renderer === "sprites", arcade: controls === "button" }
}

/** Games with a typed world have only a web player yet. Every command that names a target starts here. */
export function needPlayer({ name, renderer }, target) {
  if (renderer === "draw" && target !== "web") {
    throw Error(`${name} has a typed world, which only the web player shows yet. Use --target web instead of ${target}`)
  }
}

// Older cartridge exporters use their original four-field descriptor and receipt. Keep
// those installations compatible. New projects put everything in export.json.
export function readGame(name) {
  const project = readProject(name)
  if (typeof project.controls !== "string") return project
  const { title, id, renderer, home } = project
  const config = join(home, "session.json")
  let settings
  try { settings = JSON.parse(readFileSync(join(root, config), "utf8")) }
  catch (error) { throw Error(`${config} — ${error.message}`) }
  const { gameProject } = createRequire(import.meta.url)("../pixels/project.mjs")
  return { name, home, renderer, ...gameProject({ ...settings, title, id, renderer }, config, join(root, home)) }
}

function material(home) {
  const file = join(home, "assets/material.json")
  const { water, glow, exposure, hue } = JSON.parse(readFileSync(file, "utf8"))
  const values = [water, glow, exposure, hue]
  if (!values.every(Number.isFinite) || water < 0 || water > 4 || glow < 0 || glow > 4 ||
      exposure < 0.2 || exposure > 2 || Math.abs(hue) > 3.142) throw Error(`Invalid stage material in ${file}`)
  return values
}

function image(path, width, height) {
  const png = readFileSync(path)
  if (png.length < 33 || png.length > 16 * MiB || png.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452") {
    throw Error(`Expected a PNG of at most 16 MiB at ${path}`)
  }
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20)
  if (width ? w !== width || h !== height : !w || !h || w > 4096 || h > 4096) {
    throw Error(`${path} is ${w}×${h}. Expected ${width ? width + "×" + height : "at most 4096×4096"}.`)
  }
  return png
}

// Exercise the actual release module, including restore and the fast simulation path.
export function smoke(bytes, sprites) {
  const game = createGameSync(bytes, { sprites })
  const input = new Uint32Array(40)
  input[0] = 2
  input[6] = 0xffffffff
  try {
    if (!game.canStep) throw Error("Export rend_step to test this game headlessly")
    for (const [ticks, op] of [[0, 0], [1, 1], [0, 2], [8, 0], [0, 6], [0, 7], [0, 0]]) {
      input.set([ticks, op, 345, 290, op === 1 || op === 2 ? 1 : 0], 1)
      const frame = game.frame(input).slice(0, 40)
      if (sprites ? frame[36] !== 960 || frame[37] !== 540 : frame[0] !== 1) {
        throw Error("The game and renderer disagree about the 960×540 stage")
      }
      frame[32] = 0
      const fast = game.step(input)
      if (frame.some((word, i) => word !== fast[i])) throw Error(`rend_step disagrees with rend_frame on operation ${op}`)
      input.set(frame.subarray(0, 32), 8)
    }
  } finally {
    game.destroy()
  }
}

export function buildGame(project, bundle, run) {
  const { name, home, renderer, sprites } = project
  const game = join(bundle, "game")
  mkdirSync(game, { recursive: true })
  const module = join(game, "game.wasm")
  run("./tools/build-wasm", [name + ".frame", module], { env: { BLOOD_CPU: "-mno-simd128" } })
  const wasm = readFileSync(module)
  smoke(wasm, sprites)
  const art = join(home, "assets")
  const files = {
    "game.wasm": wasm,
    "atlas.png": image(join(art, "atlas.png"), sprites ? 512 : 1024, sprites ? 256 : 512),
  }
  for (const ext of ["vert", "frag"]) {
    const path = `engine/shaders/${renderer}.${ext}`
    const shader = readFileSync(path)
    if (!shader.length || shader.length > 256 * 1024) throw Error(`Invalid shader size at ${path}`)
    files["stage." + ext] = shader
  }
  if (!sprites) files["lake.png"] = image(join(art, "lake.png"))
  for (const [key, bytes] of Object.entries(files)) {
    if (key !== "game.wasm") writeFileSync(join(game, key), bytes)
  }
  return finishBundle(project, bundle, files, sprites ? undefined : material(home))
}

export function finishBundle(project, bundle, files, values = [0, 0, 0, 0]) {
  const { title, id, arcade, home } = project
  writeFileSync(join(bundle, "cartridge.h"), [
    `#define REND_TITLE "${title}"`,
    `#define REND_ID "${id}"`,
    `#define REND_ARCADE ${Number(arcade)}`,
    `#define REND_MATERIAL {${values.join(", ")}}`, "",
  ].join("\n"))
  copyFileSync(join(home, "assets/icon.png"), join(bundle, "icon.png"))
  return { ...project, bundle, files, material: values }
}

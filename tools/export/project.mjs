// The allowlist is shared by every target. Source trees, playtest fixtures and private
// preview files never enter the packaging directory.
import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { projects } from "./resolver.mjs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createGameSync } from "../../platform/web/game.mjs"

const MiB = 1 << 20
const root = fileURLToPath(new URL("../../", import.meta.url))
export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex")

// A command takes the name of a game in this repository or the folder of any game. Only a folder has a slash or is all dots.
const isFolder = game => /\/|^\.\.?$/.test(game)

/** Keeps a folder right when a command moves to this repository. A name stays as it is. */
export const gameArgument = game => isFolder(game) ? resolve(game) : game

/** The name of a game and its folder, seen from this repository. A game elsewhere is called like its Blood package. */
export const findGame = game => projects("find", [game])

/** Reads several games and gives each back by its name, as the command named it. */
export function chooseGames(asked) {
  const games = new Map(), homes = new Map()
  for (const game of asked) {
    const { name, home } = readGame(game), other = games.get(name)
    if (other !== undefined && homes.get(name) !== home) throw Error(`${other} and ${game} are both called ${name}. Rename one`)
    homes.set(name, home)
    games.set(name, game)
  }
  return games
}

/** What to type for this game in a command. */
export function called({ name, home }) {
  if (!home || home === join("examples", name) || home === join("benchmarks", name)) return name
  const folder = resolve(root, home)
  return /^[\w./-]+$/.test(folder) ? folder : `'${folder.replaceAll("'", "'\\''")}'`
}

// Compact cartridge exporters need the original descriptor. Players always need a session.
const request = (game, { renderer } = {}) => renderer === undefined ? [game] : [game, renderer]
export const readProject = (game, options) => projects("project", request(game, options))
export const readGame = (game, options) => projects("game", request(game, options))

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

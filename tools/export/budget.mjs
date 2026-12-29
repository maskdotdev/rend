// What a download and a --player light game may cost.
import { readFileSync } from "node:fs"
import { join } from "node:path"

const count = n => n.toLocaleString("en-US")

// What a player may add to a download beside its game, in bytes. An offline page has its own limit, downloadLimit in
// export.json. Raise one of these only together with the measurement in docs/platform-baseline.md that explains it.
const playerLimits = { android: 700_000 }
// A game answers for these parts itself. measure.py names them.
const gameParts = ["game rules", "game machine code", "art", "icon"]

/** Refuses a package whose player outgrew its target's limit, and names what is largest in it. The parts are those of
 *  `measure.py --parts` and cover the whole file, so nothing a download needs can be left out. */
export function playerBudget(target, parts, limitBytes = playerLimits[target]) {
  const player = parts.filter(({ name }) => !gameParts.includes(name)).sort((a, b) => b.bytes - a.bytes)
  const playerBytes = player.reduce((sum, { bytes }) => sum + bytes, 0)
  if (limitBytes !== undefined && playerBytes >= limitBytes) {
    throw Error(`The ${target} player adds ${count(playerBytes)} bytes to the game and must stay under ${count(limitBytes)}. ` +
      `Largest: ${player.slice(0, 5).map(({ name, bytes }) => `${name} ${count(bytes)}`).join(", ")}`)
  }
  return playerBytes
}

// The memory budget of a light game. The profile fixes every buffer, and memory.json beside export.json can only
// tighten its ceilings.
const KiB = 1024
const MAX_MODULE_BYTES = 16 * KiB
const ATLAS_BYTES = 132096
const STACK_BYTES = 64 * KiB // part of the interpreter pool

const caps = {
  namedLimitBytes: 1536 * KiB,       // the sum of the buffers below
  headlessLimitBytes: 1363148,       // whole headless process, 1.30 MiB
  activeLimitBytes: 10 * 1024 * KiB, // Mac app in front. Measurements must stay below this.
  peakLimitBytes: 10 * 1024 * KiB,   // the same, at its highest
  poolLimitBytes: 112 * KiB,         // static arena, including the stack and allocator metadata
}
const fields = Object.keys(caps)

function readLimits(config) {
  let text, limits
  try {
    text = readFileSync(config, "utf8")
    limits = JSON.parse(text)
  } catch (error) {
    if (error.code !== "ENOENT") throw Error(`${config}: ${error.message}`)
    throw Error(`The light player needs a memory budget at ${config}`)
  }
  if (limits === null || typeof limits !== "object" || Array.isArray(limits)) {
    throw Error(`${config} needs an object with ${fields.join(", ")}`)
  }
  for (const key of Object.keys(limits)) {
    if (!fields.includes(key)) throw Error(`${config} has an unsupported setting '${key}'`)
  }
  for (const key of fields) {
    const value = limits[key]
    if (value === undefined) throw Error(`${config} is missing ${key}`)
    if (!Number.isSafeInteger(value) || value < 1) {
      throw Error(`${config} needs ${key} as a positive whole number of bytes`)
    }
    if (value > caps[key]) {
      throw Error(`${config} sets ${key} to ${count(value)}. The light player allows at most ${count(caps[key])} bytes.`)
    }
  }
  // Every value is a number by now, so only names are quoted. JSON.parse keeps the last of two.
  if (text.split('"').length - 1 !== fields.length * 2) throw Error(`${config} repeats a setting`)
  if (limits.activeLimitBytes > limits.peakLimitBytes) {
    throw Error(`${config} allows more active than peak memory. Raise peakLimitBytes or lower activeLimitBytes.`)
  }
  if (limits.poolLimitBytes <= STACK_BYTES) {
    throw Error(`${config} needs poolLimitBytes above the ${count(STACK_BYTES)} byte interpreter stack inside the pool`)
  }
  return limits
}

function moduleBytes(files) {
  const names = files.map(file => file.name).sort()
  if (names.length !== 2 || names[0] !== "atlas.r8" || names[1] !== "game.wasm") {
    throw Error(`The light player holds exactly game.wasm and atlas.r8, found ${names.join(", ") || "no files"}`)
  }
  for (const { name, bytes, sha256 } of files) {
    if (!Number.isSafeInteger(bytes) || bytes < 1) throw Error(`${name} needs a positive whole number of bytes`)
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) throw Error(`${name} needs a SHA-256 hash`)
  }
  const atlas = files.find(file => file.name === "atlas.r8").bytes
  const wasm = files.find(file => file.name === "game.wasm").bytes
  if (atlas !== ATLAS_BYTES) {
    throw Error(`atlas.r8 is ${count(atlas)} bytes. The light player needs exactly ${count(ATLAS_BYTES)}.`)
  }
  if (wasm > MAX_MODULE_BYTES) {
    throw Error(`game.wasm is ${count(wasm)} bytes. The light player allows at most ${count(MAX_MODULE_BYTES)}.`)
  }
  return wasm
}

/** Checks the measured game files against the project's memory.json. Returns plain JSON for the receipt. */
export function lightBudget(project, files) {
  const config = join(project.home, "memory.json")
  const limits = readLimits(config)
  const buffers = {
    module: moduleBytes(files),
    atlas: ATLAS_BYTES,
    guest: 128 * KiB,           // linear memory, initial and maximum, with the guest's own stack
    interpreterPool: limits.poolLimitBytes,
    frames: 2 * 12328 * 4,      // current and candidate frames in 32-bit words
    display: 3 * 245760,        // three BGRA surfaces, rounded up to 16 KiB pages
  }
  const namedBytes = Object.values(buffers).reduce((sum, bytes) => sum + bytes)
  if (namedBytes > limits.namedLimitBytes) {
    const items = Object.entries(buffers).map(([name, bytes]) => `${name} ${count(bytes)}`).join(", ")
    throw Error(`The game needs ${count(namedBytes)} bytes, ${count(namedBytes - limits.namedLimitBytes)} over ` +
      `namedLimitBytes in ${config} (${items})`)
  }
  // Written in a fixed order so equal budgets make identical receipts.
  return { namedBytes, ...Object.fromEntries(fields.map(key => [key, limits[key]])), buffers }
}

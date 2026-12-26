// One directory is one project. Only an imported library may omit a game descriptor.
// In particular, adding a new game to the website or giving it a preview entry point
// does not exempt it from having a session.
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { readGame } from "../export/project.mjs"
import { bloodFiles, sources } from "./sources.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const has = (...parts) => existsSync(join(root, ...parts))

export function catalog() {
  const folders = readdirSync(join(root, "examples")).sort().filter(name =>
    has("examples", name, "package.blood") || has("examples", name, "export.json"))
  const games = folders.filter(name => has("examples", name, "export.json")).map(readGame)
  const libraries = new Set(games.flatMap(game => sources(game).packages.slice(1).map(pkg => pkg.home)))
  for (const name of folders) {
    const home = join("examples", name)
    if (has(home, "export.json")) continue
    const manifest = readFileSync(join(root, home, "package.blood"), "utf8").replace(/\/\/[^\n]*/g, "")
    if (!libraries.has(home) || has(home, "session.blood") || has(home, "session.json") ||
        /\bentry\s*:/.test(manifest) || [...bloodFiles(home).values()].some(text => /^pub fn paint\(/m.test(text))) {
      throw Error(`${home} needs export.json and a game session. See docs/games.md.`)
    }
  }
  return games
}

export function describe(game) {
  const { name, display, renderer, policies, tape, save, demo, server, recordedReplies } = game
  return { name, display, renderer, policies, recording: tape.extension, demo, saves: !!save,
    recordedReplies, seats: server?.seats ?? [] }
}

export function list(args) {
  if (args.length === 1 && ["-h", "--help"].includes(args[0])) return console.log("Usage: ./rend games [--json]")
  if (args.length && (args.length !== 1 || args[0] !== "--json")) throw Error("Usage: ./rend games [--json]")
  const games = catalog().map(describe)
  if (args.length) return console.log(JSON.stringify(games))
  console.log("Game            Renderer   Recording  Agents")
  for (const game of games) {
    const { name, renderer, policies, recording, recordedReplies, seats } = game
    console.log(name.padEnd(16) + renderer.padEnd(11) + ("." + recording).padEnd(11) +
      (policies.join(", ") || "scripted input") + (recordedReplies ? "  (recorded replies)" : "") +
      (seats.length ? "  (server seats: " + seats.join(", ") + ")" : ""))
  }
}

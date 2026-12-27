// One directory is one project. Only an imported library may omit a game descriptor.
// In particular, adding a new game to the website or giving it a preview entry point
// does not exempt it from having a session.
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { called, readGame } from "../export/project.mjs"
import { bloodFiles, sources } from "./sources.mjs"
import { tapeBytes, tapeFormat } from "./tape.mjs"
import { deliveries } from "./targets.mjs"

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

/** Everything the tools know about one game before a build. `project` is what validation returned, so a new setting
 *  appears here by itself and one that the game leaves out is absent. */
export function resolved(asked) {
  const project = readGame(asked), { home, ...settings } = project, folder = resolve(root, home)
  const { renderer, presentations = { [renderer]: {} } } = JSON.parse(readFileSync(join(folder, "export.json"), "utf8"))
  const renderers = Object.keys(presentations).map(name => {
    const { presentation, frameWords, backdrop } = readGame(asked, { renderer: name })
    return { name, default: name === renderer, backdrop, frameWords, presentation }
  })
  return { game: called(project), folder, project: settings, renderers,
    recording: { ticks: tapeFormat(project).ticks, bytes: tapeBytes(project) }, targets: deliveries(project) }
}

export function list(args) {
  const usage = "Usage: ./rend games [--json]\n       ./rend games GAME --json"
  if (args.length === 1 && ["-h", "--help"].includes(args[0])) return console.log(usage)
  const game = args.find(arg => !arg.startsWith("-"))
  if (args.length > (game === undefined ? 1 : 2) || (game !== undefined || args.length) && !args.includes("--json")) throw Error(usage)
  if (game !== undefined) return console.log(JSON.stringify(resolved(game)))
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

// The game with a hundred thousand birds, for every test of the quads renderer. It is no example, so ./rend games
// does not list it.
import { readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { gameProject } from "../../tools/pixels/project.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), home = fileURLToPath(new URL(".", import.meta.url).href.slice(0, -1))

export function swarm(settings = {}) {
  const project = { ...JSON.parse(readFileSync(join(home, "export.json"), "utf8")), ...settings }
  return { name: "swarm", home: relative(root, home), renderer: project.renderer, ...gameProject(project, "benchmarks/swarm/export.json", home) }
}

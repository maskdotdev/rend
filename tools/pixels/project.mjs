// In-memory projects use the same validator as a project read from disk.
import { resolve } from "node:path"
import { projects } from "../export/resolver.mjs"

export function gameProject(project, config, folder, requested = project.renderer) {
  return projects("settings", [config, resolve(folder), requested ?? ""], project)
}

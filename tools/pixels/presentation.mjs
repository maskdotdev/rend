import { join, resolve } from "node:path"
import { projects } from "../export/resolver.mjs"

export const renderers = ["pixels", "quads", "sprites", "stage"]
// The list of rend.Canvas, a header and then the quads. A game that draws a crowd asks for more of them.
export const clipSlots = 255

/** A path in export.json starts at the game's folder, or with @ at the repository. Returns it from the repository. */
export const source = (home, file) => file.startsWith("@") ? file.slice(1) : join(home, file)

export function presentation(project, config, folder) {
  return projects("presentation", [config, resolve(folder), project.renderer ?? ""], project)
}

/** What a page said about a broken shader, with the name of the file instead of its number. */
export const nameShader = (message, { presentation } = {}) => message.replace(/of material file (\d+)/g, (said, n) => {
  const file = [presentation?.fragment ?? []].flat()[n - 1]
  return file ? "of " + file : said
})

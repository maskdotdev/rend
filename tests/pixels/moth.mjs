// The game that docs/worlds.md teaches, built from the text of that page. Tests may change its rules.
import { randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { gameProject } from "../../tools/pixels/project.mjs"

// Two containers can give their processes the same number, so a name needs more than that.
export const unique = prefix => `${prefix}_${randomBytes(5).toString("hex")}`
const root = fileURLToPath(new URL("../../", import.meta.url)), made = []
const page = readFileSync(join(root, "docs/worlds.md"), "utf8")
export const block = file => page.split(`\n\`${file}\`\n`)[1].match(/^\n```\w+\n([^]*?)\n```\n/)[1] + "\n"

/** Removes this folder when the test ends. */
export const forget = (...folders) => made.push(...folders)
export const tidy = () => { for (const folder of made) rmSync(folder, { recursive: true, force: true }) }

/** The game under its own name, after `edit` changed its rules. `settings` add to its export.json. */
export function moth(edit = text => text, settings = {}) {
  mkdirSync(join(root, ".rend/qa"), { recursive: true })
  const home = mkdtempSync(join(root, ".rend/qa/world-")), name = unique("moth")
  forget(home, join(root, ".rend/workers", name), join(root, ".rend/pixels", name))
  mkdirSync(join(home, "src"))
  writeFileSync(join(home, "package.blood"), block("package.blood").replace("moth", name))
  writeFileSync(join(home, "src/moth.blood"), edit(block("src/moth.blood")).replace("namespace moth", "namespace " + name))
  const project = { ...JSON.parse(block("export.json")), ...settings }
  return { name, home: relative(root, home), renderer: project.renderer, ...gameProject(project, "export.json", home) }
}

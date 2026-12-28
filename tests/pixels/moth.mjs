// The game that docs/worlds.md teaches, built from the text of that page. Tests may change its rules.
import { randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { encodePng } from "../../tools/lib/png.mjs"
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
  forget(home, join(root, ".rend/recorders", name), join(root, ".rend/workers", name), join(root, ".rend/pixels", name))
  mkdirSync(join(home, "src"))
  writeFileSync(join(home, "package.blood"), block("package.blood").replace("moth", name))
  writeFileSync(join(home, "src/moth.blood"), edit(block("src/moth.blood")).replace("namespace moth", "namespace " + name))
  const project = { ...JSON.parse(block("export.json")), ...settings }
  writeFileSync(join(home, "export.json"), JSON.stringify(project))
  return { name, home: relative(root, home), renderer: project.renderer, ...gameProject(project, "export.json", home) }
}

/** Two tiles on different pages. Tick 1 deliberately asks for the page after the last. */
export function tiles() {
  const game = moth(text => text.replace("        // Between two ticks", `        let tile = rend.Rect { x: 0, y: 0, w: 8, h: 8 }
        c.sprite(rend.area(0, 0, 80, 80), tile, 0xffffffff)
        c.page(if w.tick == 1 && w.seed == 1 { 2 } else { 1 })
        c.put(tile, rend.Put { x: 120, y: 40, scale: 2560 })
        // Between two ticks`), { presentation: { atlas: ["a.png", "b.png"] } })
  const put = (file, width, rgb) => writeFileSync(join(game.home, file), encodePng({ width, height: 8, data: Buffer.alloc(width * 32, Buffer.from([...rgb, 255])) }))
  put("a.png", 8, [255, 0, 0])
  const repaint = (rgb, width = 16) => put("b.png", width, rgb)
  repaint([0, 255, 0])
  return { game, repaint }
}

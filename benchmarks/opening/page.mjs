// node benchmarks/opening/page.mjs CHECKOUT OUT.html [--crop | --fine]
// Writes one adaptive Walk page with the tools of that checkout and without
// any measurement inside, so one stopwatch can compare several revisions.
// The left half shows all of a generated 2048 x 2048 picture, the right one
// a picture of 8 x 8 that arrives on its own. --crop shows 8 x 8 of the first.
// Walk draws both like pixel art, from the finest level it has. --fine filters
// them between texels and levels, as another engine does by default.
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

/** The generated picture. Color, detail and alpha differ in every corner. */
export function pixels(side = 2048) {
  const data = Buffer.alloc(side * side * 4)
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    data.set([x >>> 3, y >>> 3, (x ^ y) & 255, (x + y) & 255], 4 * (y * side + x))
  }
  return data
}

async function main() {
  const crop = process.argv.includes("--crop"), fine = process.argv.includes("--fine")
  const [from, to] = process.argv.slice(2).filter(x => !x.startsWith("--"))
  if (!to || (crop && fine)) throw Error("node benchmarks/opening/page.mjs CHECKOUT OUT.html [--crop | --fine]")
  const root = resolve(from), out = resolve(to), at = path => import(pathToFileURL(join(root, path)))
  process.chdir(root)
  const [{ encodePng }, { readGame }, { web }] = await Promise.all(
    ["tools/lib/png.mjs", "tools/export/project.mjs", "tools/pixels/build.mjs"].map(at))
  mkdirSync(".rend/qa", { recursive: true })
  const dir = mkdtempSync(join(root, ".rend/qa/walk-")), home = join(dir, "walk")
  try {
    cpSync("tests/games/walk", home, { recursive: true })
    if (!crop) {
      const file = join(home, "src/walk.blood")
      const plain = readFileSync(file, "utf8"), draw = "c.sprite(area, rend.Rect { x: 0, y: 0, w: 8, h: 8 }, 0xffffffff)"
      const full = fine ? plain.replace(draw, `let side = if i == 0 { 2048 } else { 8 }
            c.put(rend.Rect { x: 0, y: 0, w: side, h: side }, rend.Put { x: area.x + area.w / 2, y: area.y + area.h / 2, scale: 64 * 256 / side })`) : plain
        .replace("c.sprite(area,", "let side = if i == 0 { 2048 } else { 8 }\n            c.sprite(area,")
        .replace("w: 8, h: 8", "w: side, h: side")
      if (full === plain || !full.includes("w: side, h: side")) throw Error("Walk draws in another way now")
      writeFileSync(file, full)
    }
    const config = join(home, "export.json"), game = JSON.parse(readFileSync(config))
    Object.assign(game.pictures, { blocks: true, bake: "smaller", mipFirst: true, prefetch: [1, 2], residencyMiB: 4 })
    writeFileSync(join(home, "one.png"), encodePng({ width: 2048, height: 2048, data: pixels() }))
    writeFileSync(config, JSON.stringify(game))
    copyFileSync(await web(readGame(home)), out)
    console.log(out, readFileSync(out).length, "bytes")
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()

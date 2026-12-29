// Run from the root with the reference dependencies installed. Compare complete
// recipe calls, including process and data transfer costs, on identical input.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { pack } from "../tools/art/pack.mjs"
import { readPictureCells } from "../tools/export/resolver.mjs"
import { canvasCells, packCanvas } from "./canvas-art.mjs"

const [home, method] = process.argv.slice(2)
const methods = { pack, packCanvas, readPictureCells, canvasCells }
const run = (home, method) => methods[method]({ home, width: 960, height: 540 })
if (home) {
  await run(home, method)
} else {
  const assets = "examples/riftfall/assets"
  const { sprites, fonts } = JSON.parse(readFileSync(join(assets, "classic.json")))
  const cell = { file: "cell.png", width: 128, height: 128, smooth: true }
  const median = a => a.sort((x, y) => x - y)[Math.floor(a.length / 2)].toFixed(2)
  const normalize = tile => {
    const rgba = Buffer.from(tile.rgba)
    for (let i = 0; i < rgba.length; i += 4) if (!rgba[i+3]) rgba.writeUInt32LE(0, i)
    return { ...tile, rgba }
  }
  execFileSync("./rend", ["projects-path"])
  const dir = mkdtempSync(resolve(".rend/bench-art-"))
  try {
    mkdirSync(join(dir, "assets"))
    copyFileSync("examples/sunskip/assets/favicon.png", join(dir, "assets/cell.png"))
    copyFileSync(join(assets, "chambers/1.webp"), join(dir, "assets/room.webp"))
    for (const { file } of sprites) copyFileSync(join(assets, file), join(dir, "assets", file))
    console.log("Median ms | fresh canvas / Blood | warm canvas / Blood")
    for (const [name, recipe, quad] of [
      ["PNG 1:1 ties", { sprites: [cell] }],
      ["PNG resized", { sprites: [{ ...cell, scaled: [161, 158] }] }],
      ["WebP sprites", { sprites }],
      ["Lossy WebP", { sprites: [{ file: "room.webp", width: 480, height: 270, scaled: [120, 68] }] }],
      ["Fonts", { fonts }],
      ["Quad cells", { sprites, fonts }, true],
    ]) {
      writeFileSync(join(dir, "assets/pack.json"), JSON.stringify(recipe))
      const pair = quad ? ["canvasCells", "readPictureCells"] : ["packCanvas", "pack"]
      const [ref, got] = await Promise.all(pair.map(m => run(dir, m)))
      if (quad) {
        assert.deepEqual(got.type, ref.type)
        assert.deepEqual(got.tiles.map(normalize), ref.tiles.map(normalize))
      } else assert.deepEqual(got, ref)
      const results = []
      for (const fresh of [true, false]) {
        const times = [[], []]
        for (let i = 0; i < (fresh ? 7 : 15); i++) for (const j of i % 2 ? [0, 1] : [1, 0]) {
          const start = performance.now()
          if (fresh) execFileSync(process.execPath, [process.argv[1], dir, pair[j]])
          else await run(dir, pair[j])
          times[j].push(performance.now() - start)
        }
        results.push(times.map(median).join(" / "))
      }
      console.log([name, ...results].join(" | "))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

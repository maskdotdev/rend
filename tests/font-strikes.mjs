// Regenerate the two bitmap fonts only when deliberately updating the
// reference rasterizer. Normal builds read these data files directly in Blood.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { readPictureCells } from "../tools/export/resolver.mjs"
import { canvasCells } from "./canvas-art.mjs"

const write = process.argv.includes("--write")
mkdirSync(".rend", { recursive: true })
const home = mkdtempSync(join(process.cwd(), ".rend/strike-"))
try {
  mkdirSync(join(home, "assets"))
  for (const family of ["fira-sans", "cinzel"]) {
    const offsets = Buffer.alloc(4 + 126 * 4)
    offsets.write("RFS1")
    const chunks = [offsets]
    let offset = offsets.length
    for (let size = 4; size <= 128; size++) {
      writeFileSync(join(home, "assets/pack.json"), JSON.stringify({ fonts: [{ family, size }] }))
      const project = { home, width: 960, height: 540 }
      const { type } = await canvasCells(project)
      assert.equal(type.length, 95)
      if (!write) {
        assert.deepEqual(readPictureCells(project).type, type)
        continue
      }
      const raw = Buffer.concat(type.flatMap(({ width, height, advance, mask }) => {
        assert.equal(width, advance + 4)
        assert.equal(height, Math.ceil(1.45 * size))
        return [Buffer.of(advance), mask]
      }))
      offsets.writeUInt32LE(offset, 4 + 4 * (size - 4))
      const data = deflateSync(raw, { level: 9 })
      chunks.push(data)
      offset += data.length
    }
    if (!write) {
      console.log(family, "matched canvas for all 125 sizes")
      continue
    }
    offsets.writeUInt32LE(offset, offsets.length - 4)
    const file = join("tools/art/strikes", family + ".rfs")
    const font = Buffer.concat(chunks)
    writeFileSync(file, font)
    console.log(file, font.length)
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}

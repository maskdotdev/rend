// Compare the unpacked mural words and RGB with the previous Canvas tool.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { inflateSync } from "node:zlib"
import { iconRgb } from "../tools/export/resolver.mjs"
import { encodePng } from "../tools/lib/png.mjs"

const digest = bytes => createHash("sha256").update(bytes).digest("hex")
test("icon defaults and translucent nearest-neighbor scaling preserve portable RGB", () => {
  const data = Buffer.alloc(64 * 64 * 4)
  for (let i = 0; i < data.length; i++) data[i] = Math.floor(i / 127) + i * 23
  const png = encodePng({ width: 64, height: 64, data })
  assert.equal(digest(iconRgb(png)), "bd9c1e100ae7435dc87006dab1ba165e94124571c7df2df135e13ece2386773a")
  assert.equal(digest(iconRgb(Buffer.alloc(0))), "9bd9792480e71c449ea2e3b617e3f4c8accf36b2af1e2dc77bc37d91b1191d26")
  assert.throws(() => iconRgb(png.subarray(0, 30)), /PNG/)
  assert.throws(() => iconRgb(encodePng({ width: 2, height: 1, data: Buffer.alloc(8) })), /square/)
})

test("PNG and WebP paintings keep their mural words at full and reduced sizes", () => {
  const dir = mkdtempSync(".rend/paint-")
  try {
    for (const [file, size, expected] of [
      ["examples/foxfire/assets/bough.png", "172x90", "dda6ec918bb185fbc409ccb44fe680018c7c137171fc0df2585bff099d5d7895"],
      ["examples/riftfall/assets/chambers/1.webp", "480x270", "079b81a7fd7a154da4366ca3af98c036a02e387fef772946eb62203b5e8d1773"],
      ["tests/fixtures/sprites/favicon.png", "128x128", "d257aabd055a8b53113bb29066f6d1bc0cd4a127935a73c3709374ba5f5051f0"],
      ["examples/foxfire/assets/bough.png", "320x180", "aaede6b224d7df376110c8bdec90194a1a7c44ba5c641c4dd5908fda6604e58d"],
    ]) {
      const out = join(dir, "scene.mrl")
      execFileSync(process.execPath, ["tools/art/plate.mjs", file, out, "--size", size])
      assert.equal(digest(inflateSync(readFileSync(out))), expected)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

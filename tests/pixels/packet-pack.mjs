// Cross the native packer boundary with the previous packer's unpacked RPA1 blocks.
// The zlib streams may differ. Shader lines, PNG bytes, material floats and padding may not.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { basename, join, relative } from "node:path"
import test from "node:test"
import { inflateSync } from "node:zlib"
import { artwork, root } from "../../tools/pixels/build.mjs"
import { opened, packPackets, quadShader } from "../../tools/pixels/packet-art.mjs"

const fixture = renderer => ({ home: "templates/lantern", renderer, width: 640, height: 360,
  presentation: renderer === "quads" ? { quads: 2048 } : { material: [0, 1, 1, 0] } })

test("the three packet formats match the independent packer's uncompressed packages", t => {
  const dir = mkdtempSync(join(root, ".rend/pack-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [renderer, expected] of Object.entries({
    // Packer 07a98ef with quads.frag from 111ba18, omitting the new
    // @FONTS@ directive for this single page without a font atlas.
    quads: "068d4b3bd7ac501300764b36c9eb14dcabb90d990dc4af65c88ae08c416a2c13",
    sprites: "a97b767c0f5c417a17d98f3bb59ceeb7a876920a6cc0f5d7fc4701719a54a821",
    stage: "c0fa4411a4a2e93012d53ab7cea3f743bd535aecc7717b96c70a403f58fd5470",
  })) {
    const block = packPackets(fixture(renderer), undefined, undefined, dir)
    const raw = inflateSync(block.subarray(4))
    assert.equal(raw.length, block.readUInt32LE())
    if (renderer === "quads") {
      const source = readFileSync(join(root, "engine/shaders/quads.frag"), "utf8")
      const fragment = quadShader(source, 1).replace(/[ \t]*\/\/.*$/gm, "")
      assert.equal(opened(block).fragment.toString(), fragment)
    }
    assert.equal(createHash("sha256").update(raw).digest("hex"), expected, renderer)
  }
})

test("the artwork cache follows edits to the game's own shader", async t => {
  const dir = mkdtempSync(join(root, ".rend/paint-"))
  const project = { ...fixture("stage"), name: basename(dir), home: relative(root, dir) }
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(join(root, ".rend/pixels", project.name), { recursive: true, force: true })
  })
  project.presentation.fragment = ["paint.frag"]
  const write = n => writeFileSync(join(dir, "paint.frag"), `out vec4 c; void main() { c = vec4(${n}.0); }\n`)
  write(0)
  const first = await artwork(project)
  assert.equal(await artwork(project), first)
  write(1)
  const second = await artwork(project)
  assert.notEqual(first, second)
  assert.ok(inflateSync(readFileSync(second).subarray(4)).includes("vec4(1.0)"))
  write(0)
  assert.equal(await artwork(project), first)
})

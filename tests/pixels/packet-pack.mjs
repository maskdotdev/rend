// Cross the native packer boundary with the previous packer's unpacked RPA1 blocks.
// The zlib streams may differ. Shader lines, PNG bytes, material floats and padding may not.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { basename, join, relative } from "node:path"
import test from "node:test"
import { inflateSync } from "node:zlib"
import { artwork, root } from "../../tools/pixels/build.mjs"
import { packPackets } from "../../tools/export/resolver.mjs"
import { opened, quadShader } from "../../tools/pixels/packet-art.mjs"

const fixture = renderer => ({ home: "templates/lantern", renderer, width: 640, height: 360,
  presentation: renderer === "quads" ? { quads: 2048 } : { material: [0, 1, 1, 0] } })

test("the three packet formats match the independent packer's uncompressed packages", t => {
  const dir = mkdtempSync(join(root, ".rend/pack-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [renderer, expected] of Object.entries({
    // Independent JS packer at 4a30864 with the merged shaders. This fixture
    // omits the @FONTS@ line because it has just one page and no font atlas.
    quads: "a600d65f6408d0b480eb9aa44497560d31e2061b6b480c6228428a11e3ed6e35",
    sprites: "a97b767c0f5c417a17d98f3bb59ceeb7a876920a6cc0f5d7fc4701719a54a821",
    stage: "c0fa4411a4a2e93012d53ab7cea3f743bd535aecc7717b96c70a403f58fd5470",
  })) {
    const block = packPackets(fixture(renderer))
    const raw = inflateSync(block.subarray(4))
    assert.equal(raw.length, block.readUInt32LE())
    if (renderer === "quads") {
      const shaders = opened(block)
      for (const [part, extension] of [["vertex", "vert"], ["fragment", "frag"]]) {
        const source = readFileSync(join(root, "engine/shaders/quads." + extension), "utf8")
        const expected = quadShader(source, 1).replace(/[ \t]*\/\/.*$/gm, "")
        assert.equal(shaders[part].toString(), expected)
      }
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

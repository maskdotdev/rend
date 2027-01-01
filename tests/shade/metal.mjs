// node --test tests/shade/metal.mjs
// Translates every shader of this repository and the small programs of scenes.mjs to Metal and compiles the result.
// Whether the pictures are the same is up to tests/pixels/metal.mjs.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { quadShader, shaderParts } from "../../tools/pixels/packet-art.mjs"
import { clipBlock, metal, metalShaders, pairs, programs, QUADS, water } from "./scenes.mjs"

const read = file => readFileSync(fileURLToPath(new URL("../../" + file, import.meta.url)), "utf8")
const dir = mkdtempSync(join(tmpdir(), "rend-shade-"))
after(() => rmSync(dir, { recursive: true, force: true }))

const PACKETS = { attributes: { aRect: "uvec4", aSource: "uvec4", aStyle: "uvec4" }, uniforms: { uTime: "float", uMaterial: "vec4", uStage: "vec2" }, samplers: ["uLake", "uAtlas"], height: true }
const names = ["engine/shaders/quads.frag", "water.frag"]
const parts = files => [files].flat().map(file => ({ file: file.slice(1), text: read(file.slice(1)) })), stage = parts("@engine/shaders/stage.vert")
const sprites = { vertex: "@engine/shaders/sprites.vert", fragment: ["@engine/shaders/sprites.frag"] }
/** The shaders for quads with a game's own file behind them, joined like packet-art.mjs joins them. */
const quads = own => metalShaders({ ...QUADS, vertex: shaderParts(read("engine/shaders/quads.vert"), ["engine/shaders/quads.vert"]),
  fragment: shaderParts(own ? `#define REND_MATERIAL 1\n#line 4\n${read(names[0])}\n#line 4\n${own}` : read(names[0]), names) })

test("the WebGL subpixel correction leaves Metal's rasterizer in charge of coverage", async () => {
  assert.match(read("engine/shaders/quads.vert"), /#ifdef REND_SUBPIXEL_4/)
  assert.match(read("engine/shaders/quads.frag"), /#ifdef REND_SUBPIXEL_4/)
  for (const material of [undefined, water]) assert.doesNotMatch(await quads(material), /vMargin|REND_SUBPIXEL_4/)
})

function compile(metal) {
  const file = join(dir, "shader.metal")
  writeFileSync(file, metal)
  execFileSync("xcrun", ["-sdk", "macosx", "metal", "-fno-fast-math", "-c", file, "-o", join(dir, "shader.air")], { stdio: ["ignore", "pipe", "pipe"] })
}

test("every shader compiles for Metal", { skip: process.platform !== "darwin" && "it needs a Mac with Xcode" }, async t => {
  await t.test("quads", async () => compile(await quads()))
  await t.test("quads with a material", async () => compile(await quads(water)))
  for (const [name, { vertex = "@engine/shaders/stage.vert", fragment }] of Object.entries({ ...pairs, sprites })) await t.test(name, async () => compile(await metalShaders({ ...PACKETS, vertex: parts(vertex), fragment: parts(fragment) })))
  for (const [name, fragment] of Object.entries(programs)) await t.test(name, async () => compile(await metalShaders({ ...PACKETS, vertex: stage, fragment })))
})

test("fourteen atlas pages leave room for the background in Metal", async () => {
  const vertex = "engine/shaders/quads.vert"
  const text = await metal({ atlas: Array(14).fill(null), vertex: quadShader(read(vertex), 14, false, true, 0, true), fragment: quadShader(read(names[0]), 14, false, true, 0, true) },
    { vertex, fragment: names })
  assert.match(text, /texture14, sampler14/)
  assert.match(text, /texture1, sampler1/)
  assert.doesNotMatch(text, /sampler15\b/)
  if (process.platform === "darwin") compile(text)
})

test("a clip table stays in its vertex buffer, including the last of 255 boxes", async () => {
  const vertex = "engine/shaders/quads.vert", files = { vertex, fragment: names }
  const pair = { vertex: quadShader(read(vertex), 1, true, true, 0, true), fragment: quadShader(read(names[0]), 1, true, true, 0, true) }
  assert.ok(pair.vertex.includes(clipBlock))
  const text = await metal(pair, files)
  assert.match(text, /device const uint4 \*records \[\[buffer\(2\)\]\]/)
  assert.match(text, /uBoxes_\d+ = records;/)
  assert.match(text, /uBoxes_\d+\[clamp\(.*0, 254\)\]/)
  assert.match(text, /discard_fragment\(\)/)
  await assert.rejects(metal({ ...pair, vertex: pair.vertex.replace("[255]", "[256]") }, files), /quads.vert:\d+: uBoxes needs 255 entries/)
  if (process.platform === "darwin") compile(text)
})

test("what cannot be translated is refused with its file and line", async () => {
  const wrong = (body, message) => assert.rejects(quads(`vec4 material(int which, vec2 uv, uint data, vec2 effects) {\n${body}\nreturn vec4(1.0);\n}`), message)
  await wrong("vec4 a = textureGrad(uBack, uv, uv, uv);", /^Error: water\.frag:2: Rend cannot draw textureGrad/)
  await wrong("mat2 a = mat2(vec3(1.0), 1.0);", /^Error: water\.frag:2: Metal needs whole columns for mat2/)
  await wrong("mat2 a = mat2(1.0); a = a / a; a = 1.0 / a;", /^Error: water\.frag:2: '\/' does not take float and mat2/)
  await wrong("vec2 a = uv; a.yx[which] = 1.0;", /^Error: water\.frag:2: Metal cannot change one part of a swizzle chosen by an index/)
  await wrong("oColor = vec4(1.0);", /^Error: water\.frag:1: material changes something outside itself, so it cannot be announced/)
  await assert.rejects(quads("float a() { return 1.0; }"), /^Error: engine\/shaders\/quads\.frag:\d+: material is announced and never written/)
  await assert.rejects(quads("float b();\nfloat a() { return b(); }\nfloat b() {\nreturn a(); }\nvec4 material(int which, vec2 uv, uint data, vec2 effects) { return vec4(a()); }"),
    /^Error: water\.frag:\d: [ab] calls itself/)
  await assert.rejects(quads("vec4 material(int which, vec2 uv, uint data, vec2 effects) { return vec4(uSpeed); }"), /^Error: water\.frag:1: nothing here is called uSpeed/)
})

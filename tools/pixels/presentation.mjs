// This is the only project setting that selects how the output of paint or draw is presented.
// The session, campaign worker and recording format never select a renderer.
import { existsSync } from "node:fs"
import { join } from "node:path"

export const packetWords = 40 + 1024 * 12
// What a stage without a background is shaded with.
const plain = ["@engine/shaders/draw.frag", "@engine/shaders/plain.frag"]
export const renderers = ["pixels", "quads", "sprites", "stage"]
// The list of rend.Canvas, a header and then the quads. A game that draws a crowd asks for more of them.
export const clipSlots = 255
export const listWords = (quads, clips) => 40 + 8 * (quads + (clips ? clipSlots : 0))
const usualQuads = 1024, mostQuads = 1 << 20

/** A path in export.json starts at the game's folder, or with @ at the repository. Returns it from the repository. */
export const source = (home, file) => file.startsWith("@") ? file.slice(1) : join(home, file)

const shared = String.raw`(?:@(?:examples\/[a-z0-9_]+|engine\/shaders|site\/public)\/)?(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.`
/** Whether this is such a path to a file of one of these kinds. */
export const isFile = (file, ...kinds) => typeof file === "string" && new RegExp(`^${shared}(?:${kinds.join("|")})$`).test(file)

export function presentation({ renderer, presentation = {}, pictures }, config, folder) {
  const fail = message => { throw Error(`${config} ${message}`) }
  if (!renderers.includes(renderer)) fail("needs a renderer (quads, pixels, sprites or stage)")
  if (!presentation || typeof presentation !== "object" || Array.isArray(presentation)) fail("needs presentation settings")
  const packets = renderer !== "pixels", stage = renderer === "stage", quads = renderer === "quads"
  const allowed = quads ? ["atlas", "background", "fragment", "quads", "clips", "outlines", "squares", "sharp"]
    : stage ? ["atlas", "background", "vertex", "fragment", "material", "largeAtlas"] : packets ? ["atlas"] : []
  for (const name of Object.keys(presentation)) {
    if (!allowed.includes(name)) fail(`has an unsupported presentation setting '${name}'`)
  }
  if (!packets) return {}
  const { quads: most = usualQuads, clips = false, outlines = true, squares = false, sharp = false } = presentation
  if (typeof squares !== "boolean") fail("needs true or false for presentation.squares")
  if (squares && !pictures) fail("needs pictures for presentation.squares")
  if (typeof clips !== "boolean") fail("needs true or false for clips")
  if (typeof outlines !== "boolean") fail("needs true or false for outlines")
  if (typeof sharp !== "boolean") fail("needs true or false for sharp")
  if (sharp && presentation.fragment) fail("cannot use a custom shader with a sharp atlas")
  if (!Number.isInteger(most) || most < 16 || most > mostQuads) fail(`needs quads from 16 to ${mostQuads}, the most that one picture may hold`)
  // A game without pictures draws with shapes alone.
  const usual = file => existsSync(join(folder, file)) ? file : undefined
  const { atlas = usual("assets/atlas.png"), background = usual("assets/lake.png"), vertex, largeAtlas = false } = presentation
  const { fragment = background || quads ? undefined : plain, material = background ? undefined : [0, 1, 1, 0] } = presentation
  if (typeof largeAtlas !== "boolean") fail("needs true or false for largeAtlas")
  if (material !== undefined && (!Array.isArray(material) || material.length !== 4 ||
      !material.every(value => typeof value === "number" && Number.isFinite(Math.fround(value))))) {
    fail("needs four finite material values")
  }
  if (fragment !== undefined && (!Array.isArray(fragment) || fragment.length < 1 || fragment.length > 8)) fail("needs a list of fragment shader files")
  const files = (fragment ?? []).map(path => ["fragment", path])
  if (Array.isArray(background)) {
    if (!quads || !background.length || background.length > 64) fail("needs 1 to 64 background files for quads")
    for (const path of background) files.push(["background", path])
  } else if (background !== undefined) files.push(["background", background])
  if (vertex !== undefined) files.push(["vertex", vertex])
  if (typeof atlas === "string") files.push(["atlas", atlas])
  else if (quads && Array.isArray(atlas)) {
    if (!atlas.length || atlas.length > 14) fail("needs 1 to 14 PNG files for the atlas")
    for (const page of atlas) files.push(["atlas", page])
  } else if (atlas !== undefined && (!atlas || typeof atlas !== "object" || Object.keys(atlas).length !== 2 ||
           !/^[a-z][a-z0-9_]{0,47}$/.test(atlas.from ?? "") || !/^[A-Za-z0-9_-]+\.png$/.test(atlas.art ?? ""))) {
    fail("needs an atlas file or a prepared atlas with from and art")
  }
  for (const [name, file] of files) {
    if (!isFile(file, ...(name === "fragment" ? ["frag"] : name === "vertex" ? ["vert"] : name === "atlas" ? ["png"] : ["png", "webp"]))) {
      fail(`needs a project-relative ${name} file`)
    }
  }
  if (quads) return {
    frameWords: listWords(most, clips), frameSpan: 1,
    presentation: {
      atlas: Array.isArray(atlas) && atlas.length === 1 ? atlas[0] : atlas, background, fragment,
      quads: most, ...(sharp && { sharp }), ...(clips && { clips }), ...(!outlines && { outlines }), ...(squares && { squares }),
    },
  }
  return { frameWords: packetWords, presentation: { atlas, ...(stage && { background, vertex, fragment, material, largeAtlas }) } }
}

// This is the only project setting that selects how the output of paint is presented.
// The session, campaign worker and recording format never select a renderer.
export const packetWords = 40 + 1024 * 12
export const renderers = ["pixels", "sprites", "stage"]

export function presentation({ renderer, presentation = {} }, config) {
  const fail = message => { throw Error(`${config} ${message}`) }
  if (!renderers.includes(renderer)) fail("needs a renderer (pixels, sprites or stage)")
  if (!presentation || typeof presentation !== "object" || Array.isArray(presentation)) fail("needs presentation settings")
  const packets = renderer !== "pixels", stage = renderer === "stage"
  const allowed = stage ? ["atlas", "background", "vertex", "fragment", "material", "largeAtlas"] : packets ? ["atlas"] : []
  for (const name of Object.keys(presentation)) {
    if (!allowed.includes(name)) fail(`has an unsupported presentation setting '${name}'`)
  }
  if (!packets) return {}
  const { atlas = "assets/atlas.png", background = "assets/lake.png", vertex, fragment, material, largeAtlas = false } = presentation
  if (typeof largeAtlas !== "boolean") fail("needs true or false for largeAtlas")
  if (material !== undefined && (!Array.isArray(material) || material.length !== 4 ||
      !material.every(value => typeof value === "number" && Number.isFinite(Math.fround(value))))) {
    fail("needs four finite material values")
  }
  if (fragment !== undefined && (!Array.isArray(fragment) || fragment.length < 1 || fragment.length > 8)) fail("needs a list of fragment shader files")
  const files = [["background", background], ...(fragment ?? []).map(path => ["fragment", path])]
  if (vertex !== undefined) files.push(["vertex", vertex])
  if (typeof atlas === "string") files.push(["atlas", atlas])
  else if (!atlas || typeof atlas !== "object" || Object.keys(atlas).length !== 2 ||
           !/^[a-z][a-z0-9_]{0,47}$/.test(atlas.from ?? "") || !/^[A-Za-z0-9_-]+\.png$/.test(atlas.art ?? "")) {
    fail("needs an atlas file or a prepared atlas with from and art")
  }
  for (const [name, file] of files) {
    if (typeof file !== "string" || !/^(?:@(?:examples\/[a-z0-9_]+|site\/public)\/)?(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:png|webp|frag|vert)$/.test(file) ||
        !(name === "fragment" ? file.endsWith(".frag") : name === "vertex" ? file.endsWith(".vert") : /\.(png|webp)$/.test(file))) {
      fail(`needs a project-relative ${name} file`)
    }
  }
  return { frameWords: packetWords, presentation: { atlas, ...(stage && { background, vertex, fragment, material, largeAtlas }) } }
}

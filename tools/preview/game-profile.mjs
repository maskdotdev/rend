// Where each demo keeps the files a preview is built from. Paths are relative to
// the project root unless noted.
const profile = (name, { shaders, art, store, lake = `${art}/lake.png` }) => {
  const home = `examples/${name}`
  return Object.freeze({
    name,
    entry: `${name}.frame`,
    // The compiler sees only the engine and this game.
    workspace: `Workspace { members: ["engine", "${home}"] }\n`,
    // Holds this game's compiler workspaces, relative to the object directory.
    store,
    vert: `${shaders}/stage.vert`,
    frag: `${shaders}/stage.frag`,
    lake,
    atlas: `${art}/atlas.png`,
    material: `${home}/assets/material.json`,
    packages: Object.freeze(["workspace.blood", "package.lock", "engine/package.blood", `${home}/package.blood`]),
    trees: Object.freeze(["engine/src", `${home}/src`]),
  })
}

const PROFILES = {
  wispwake: profile("wispwake", { shaders: "engine/shaders", art: "examples/wispwake/assets", store: "." }),
  // Fractara's art is private. It is generated into the ignored .rend directory
  // before launch and must never be committed.
  fractara: profile("fractara", {
    shaders: "examples/fractara/shaders",
    art: ".rend/fractara/assets",
    lake: "examples/fractara/assets/scrub.png",
    store: ".fractara",
  }),
}

export function gameProfile(name = "wispwake") {
  if (!Object.hasOwn(PROFILES, name)) {
    throw new Error(`Unknown game ${JSON.stringify(name)}. Expected ${Object.keys(PROFILES).join(" or ")}.`)
  }
  return PROFILES[name]
}

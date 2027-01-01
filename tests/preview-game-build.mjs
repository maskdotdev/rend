// node --test tests/preview-game-build.mjs
// Both games go through one builder. The compiler is a stub that records its
// workspace, so these checks need neither Blood nor the private Fractara art.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { createBuilder, PREVIEW_WORKSPACE } from "../tools/preview/build.mjs"

const GAMES = ["wispwake", "fractara"]
const LIBRARY = process.platform === "darwin" ? ".dylib" : ".so"
const PORTABLE = ["--dev", "--opt", "1", "--target", "wasm32-unknown-unknown"]
const NATIVE = ["--dev", "--opt", "1"]
const ATLAS_SIZE = [1024, 512]
const PATHS = {
  wispwake: {
    vert: "engine/shaders/stage.vert",
    frag: "engine/shaders/stage.frag",
    lake: "examples/wispwake/assets/lake.png",
    atlas: "examples/wispwake/assets/atlas.png",
    material: "examples/wispwake/assets/material.json",
  },
  fractara: {
    vert: "examples/fractara/shaders/stage.vert",
    frag: "examples/fractara/shaders/stage.frag",
    lake: ".rend/fractara/assets/lake.png",
    atlas: ".rend/fractara/assets/atlas.png",
    material: "examples/fractara/assets/material.json",
  },
}

const fakeRend = `#!/bin/sh
echo "$(dirname "$0")/compiler"
`
// Logs the kind, entry, workspace members and every source visible to the compiler.
const fakeCompiler = `#!/bin/sh
set -eu
root=$(dirname "$0")
if [ "$1" = --version ]; then echo 'blood fake'; exit; fi
for output; do :; done
case "$2 $3" in "--db .blood/"[0-9]*) ;; *) false ;; esac || { echo 'The cache must stay in the stage' >&2; exit 1; }
kind=\${PWD##*/.}
{
  printf '%s|%s|%s|' "$kind" "$4" "$(cat workspace.blood)"
  find . -type f | LC_ALL=C sort | tr '\\n' ' '
  echo
} >"$root/log.$kind"
if [ -f "$root/hook" ]; then . "$root/hook"; fi
if [ "$kind" = native ]; then printf native >"$output"
else printf '\\0asm\\1\\0\\0\\0' >"$output"; fi
`

function png(width, height, tag = 0) {
  const data = Buffer.alloc(49)
  data.write("89504e470d0a1a0a0000000d49484452", "hex")
  data.writeUInt32BE(width, 16)
  data.writeUInt32BE(height, 20)
  data[24] = tag
  data.write("0000000049454e44ae426082", 37, "hex")
  return data
}

async function project(t) {
  const base = await mkdtemp(join(tmpdir(), "rend games "))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, "project")
  const dir = join(base, "objects")
  const put = async (path, data, mode) => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), data, { mode })
  }
  await put("rend", fakeRend, 0o755)
  await put("compiler", fakeCompiler, 0o755)
  for (const path of ["workspace.blood", "package.lock", "engine/package.blood"]) await put(path, path)
  await put("engine/src/hit.blood", "hit")
  for (const [i, game] of GAMES.entries()) {
    await put(`examples/${game}/package.blood`, "package")
    await put(`examples/${game}/src/frame.blood`, "frame")
    await put(PATHS[game].vert, `${game} vert`)
    await put(PATHS[game].frag, `${game} frag`)
    await put(PATHS[game].lake, png(1672, 941, i))
    await put(PATHS[game].atlas, png(...ATLAS_SIZE, i))
    await put(PATHS[game].material, JSON.stringify({ water: i, glow: 1, exposure: 1, hue: 0 }))
  }
  return {
    root,
    dir,
    put,
    builder: (options) => createBuilder({ root, dir, native: true, ...options }),
    // Returns what each compiler run saw since the last call, keyed by target.
    runs: async () => {
      const seen = {}
      for (const name of (await readdir(root)).filter((name) => name.startsWith("log."))) {
        const [kind, entry, workspace, files] = (await readFile(join(root, name), "utf8")).split("|")
        seen[kind] = { entry, workspace, files: files.trim().split(" ") }
        await rm(join(root, name))
      }
      return seen
    },
  }
}

const visible = (game) =>
  [
    "./engine/package.blood",
    "./engine/src/hit.blood",
    `./examples/${game}/package.blood`,
    `./examples/${game}/src/frame.blood`,
    "./package.lock",
    "./workspace.blood",
  ].sort()

test("Wispwake keeps its workspace and hash identity", async (t) => {
  const p = await project(t)
  assert.equal(PREVIEW_WORKSPACE, 'Workspace { members: ["engine", "examples/wispwake"] }\n')
  const hash = createHash("sha256")
  const parts = ["game", "blood fake\n", `${process.platform}-${process.arch} wasm32-unknown-unknown`, PREVIEW_WORKSPACE]
  parts.push(...NATIVE, ...PORTABLE)
  if (process.env.BLOOD_CPU) parts.push(process.env.BLOOD_CPU)
  const packages = ["workspace.blood", "package.lock", "engine/package.blood"]
  for (const path of packages) parts.push(path, path)
  parts.push("examples/wispwake/package.blood", "package", "engine/src/hit.blood", "hit")
  parts.push("examples/wispwake/src/frame.blood", "frame")
  for (const part of parts) hash.update(`${Buffer.byteLength(part)}:`).update(part)

  const built = await p.builder()()
  assert.equal(built.game, hash.digest("hex").slice(0, 16))
  const { native, wasm } = await p.runs()
  for (const run of [native, wasm]) {
    assert.deepEqual(run, { entry: "wispwake.frame", workspace: PREVIEW_WORKSPACE.trim(), files: visible("wispwake") })
  }
  // The compiler stores stay where existing previews already have them.
  for (const store of [".native", ".wasm"]) {
    assert.equal(await readFile(join(p.dir, store, "workspace.blood"), "utf8"), PREVIEW_WORKSPACE)
  }
})

test("Fractara publishes its own code, shaders, material and private art", async (t) => {
  const p = await project(t)
  await rm(join(p.root, "examples/wispwake"), { recursive: true })
  await rm(join(p.root, "engine/shaders"), { recursive: true })
  const built = await p.builder({ game: "fractara" })()
  assert.deepEqual(Object.keys(built), ["revision", "game", "vert", "frag", "lake", "atlas", "material"])
  assert.deepEqual(built.material, [1, 1, 1, 0])
  const objects = { vert: ".vert", frag: ".frag", lake: ".png", atlas: ".png" }
  for (const [key, extension] of Object.entries(objects)) {
    const source = await readFile(join(p.root, PATHS.fractara[key]))
    assert.deepEqual(await readFile(join(p.dir, built[key] + extension)), source, key)
  }
  for (const extension of [LIBRARY, ".wasm"]) await readFile(join(p.dir, built.game + extension))
  const { native, wasm } = await p.runs()
  for (const run of [native, wasm]) {
    assert.deepEqual(run, {
      entry: "fractara.frame",
      workspace: 'Workspace { members: ["engine", "examples/fractara"] }',
      files: visible("fractara"),
    })
  }
})

test("switching games never mixes sources or identities", async (t) => {
  const p = await project(t)
  // Identical art and shaders may share objects. Code and revisions may not.
  for (const key of ["vert", "frag", "lake", "atlas", "material"]) {
    await p.put(PATHS.fractara[key], await readFile(join(p.root, PATHS.wispwake[key])))
  }
  const builders = GAMES.map((game) => p.builder({ game }))
  const first = await Promise.all(builders.map((build) => build()))
  assert.notEqual(first[0].game, first[1].game)
  assert.notEqual(first[0].revision, first[1].revision)
  assert.deepEqual({ ...first[0], game: 0, revision: 0 }, { ...first[1], game: 0, revision: 0 })
  await p.runs()

  // Drop a module from each game, then build them in turn from one directory.
  for (const game of GAMES) await p.put(`examples/${game}/src/old.blood`, "old")
  for (const build of builders) await build()
  for (const game of GAMES) {
    await rm(join(p.root, `examples/${game}/src/old.blood`))
    await p.put(`examples/${game}/src/frame.blood`, "frame 2")
  }
  await p.runs()
  for (const [i, game] of GAMES.entries()) {
    const next = await builders[i]()
    assert.notEqual(next.game, first[i].game)
    const { native, wasm } = await p.runs()
    for (const run of [native, wasm]) assert.deepEqual(run.files, visible(game), game)
  }
})

test("each game rebuilds only for its own edits", async (t) => {
  const p = await project(t)
  const [wispwake, fractara] = GAMES.map((game) => p.builder({ game }))
  const before = { wispwake: await wispwake(), fractara: await fractara() }
  await p.runs()
  await p.put("examples/fractara/src/frame.blood", "edited")
  await p.put(PATHS.fractara.frag, "edited")
  await p.put(PATHS.fractara.lake, png(800, 600))
  assert.deepEqual(await wispwake(), before.wispwake)
  assert.deepEqual(await p.runs(), {})
  const after = await fractara()
  for (const key of ["revision", "game", "frag", "lake"]) assert.notEqual(after[key], before.fractara[key], key)
  for (const key of ["vert", "atlas", "material"]) assert.deepEqual(after[key], before.fractara[key], key)
  assert.deepEqual(Object.keys(await p.runs()).sort(), ["native", "wasm"])
})

test("Fractara refuses edits made during a build", async (t) => {
  const p = await project(t)
  const build = p.builder({ game: "fractara" })
  const inputs = [...Object.values(PATHS.fractara), "examples/fractara/package.blood", "examples/fractara/src/frame.blood"]
  for (const path of inputs) {
    const good = await readFile(join(p.root, path))
    await p.put("hook", `[ $kind = native ] || echo more >>"$root/${path}"`)
    await assert.rejects(build(), { code: "STALE_BUILD" }, path)
    await p.put(path, good)
  }
  // Wispwake's files are not inputs, so another engineer's edit there is harmless.
  await p.put("hook", `echo more >>"$root/examples/wispwake/src/frame.blood"`)
  await build()
})

test("Fractara art and material meet the same limits", async (t) => {
  const p = await project(t)
  const build = p.builder({ game: "fractara" })
  const { atlas, lake, material, frag } = PATHS.fractara
  const cases = [
    [atlas, png(1024, 1024), /\.rend\/fractara\/assets\/atlas\.png is 1024x1024, expected 1024x512/],
    [atlas, png(...ATLAS_SIZE).subarray(0, 46), /atlas\.png is not a complete PNG/],
    [lake, png(4097, 10), /\.rend\/fractara\/assets\/lake\.png is 4097x10/],
    [frag, "", /examples\/fractara\/shaders\/stage\.frag is 0 bytes/],
    [material, "[]", /examples\/fractara\/assets\/material\.json must be an object/],
    [material, '{ "water": 9, "glow": 1, "exposure": 1, "hue": 0 }', /fractara\/assets\/material\.json: water must be/],
  ]
  for (const [path, data, expected] of cases) {
    const good = await readFile(join(p.root, path))
    await p.put(path, data)
    await assert.rejects(build(), expected)
    await p.put(path, good)
  }
  await rm(join(p.root, atlas))
  await assert.rejects(build(), { code: "ENOENT", message: /\.rend\/fractara\/assets\/atlas\.png/ })
  assert.deepEqual(await p.runs(), {})
})

test("refuses an unknown game before touching the disk", async () => {
  for (const game of ["targets", "constructor", "", null]) {
    assert.throws(() => createBuilder({ root: "/none", dir: "/none", native: false, game }), /Unknown game/)
  }
})

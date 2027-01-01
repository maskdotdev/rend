// node --test tests/preview-build.mjs
// check-preview supplies a private build tree with public stage fixtures.
import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { test } from "node:test"
import { bloodCache } from "../tools/lib/tools.mjs"
import { buildDesktop, createBuilder } from "../tools/preview/build.mjs"

const library = process.platform === "darwin" ? ".dylib" : ".so"
const source = "examples/wispwake/src/frame.blood"
const shader = "engine/shaders/stage.frag"
const materialPath = "examples/wispwake/assets/material.json"
const NATIVE = `build --db ${bloodCache} wispwake.frame --dev --opt 1 --emit cdylib -o`
const WASM = `build --db ${bloodCache} wispwake.frame --dev --opt 1 --target wasm32-unknown-unknown --emit cdylib -o`

const fakeRend = `#!/bin/sh
set -eu
if [ "$1" = tools ]; then exit; fi
[ "$1" = blood-path ]
echo "$(dirname "$0")/compiler"
`
const fakeCompiler = `#!/bin/sh
set -eu
root=$(dirname "$0")
if [ "$1" = --version ]; then echo 'blood fake'; exit; fi
case "$PWD" in
  */.native) kind=native ;;
  */.wasm) kind=wasm ;;
  *) echo 'not an isolated compiler workspace' >&2; exit 1 ;;
esac
for output; do :; done
args="$*"
printf '%s\\n' "\${args% "$output"}" >>"$root/log"
if [ -f "$root/hook" ]; then . "$root/hook"; fi
if [ "$kind" = native ]; then printf native >"$output"
else printf '\\0asm\\1\\0\\0\\0' >"$output"; fi
`

function png(width, height) {
  const data = Buffer.alloc(45)
  data.write("89504e470d0a1a0a0000000d49484452", "hex")
  data.writeUInt32BE(width, 16)
  data.writeUInt32BE(height, 20)
  data.write("0000000049454e44ae426082", 33, "hex")
  return data
}

async function project(t) {
  const base = await mkdtemp(join(tmpdir(), "rend build "))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, "my project")
  const dir = join(base, "run files")
  const put = async (path, data, mode) => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), data, { mode })
  }
  await put("rend", fakeRend, 0o755)
  await put("compiler", fakeCompiler, 0o755)
  for (const path of ["workspace.blood", "package.lock", "engine/package.blood", "examples/wispwake/package.blood"]) {
    await put(path, path)
  }
  await put("engine/src/deep/hit.blood", "hit")
  await put("engine/src/hit_tests.blood", "tests")
  await put(source, "frame")
  await put("engine/shaders/stage.vert", "vert")
  await put(shader, "frag")
  await put("examples/wispwake/assets/lake.png", png(1672, 941))
  await put("examples/wispwake/assets/atlas.png", png(1024, 512))
  await put(materialPath, '{ "water": 1, "glow": 1, "exposure": 1, "hue": 0 }')
  return {
    base,
    root,
    dir,
    put,
    build: createBuilder({ root, dir, native: true, web: true }),
    files: async () => (await readdir(dir)).filter(f => !f.startsWith(".")).sort(),
    // Returns the tool runs since the last call.
    runs: async () => {
      const log = await readFile(join(root, "log"), "utf8").catch(() => "")
      await rm(join(root, "log"), { force: true })
      return log.split("\n").filter(Boolean).sort()
    },
  }
}

test("publishes a complete revision and reuses it", async (t) => {
  const p = await project(t)
  const first = await p.build()
  assert.deepEqual(Object.keys(first), ["revision", "game", "vert", "frag", "lake", "atlas", "material"])
  for (const key of ["revision", "game", "vert", "frag", "lake", "atlas"]) assert.match(first[key], /^[0-9a-f]{16}$/)
  assert.deepEqual(first.material, [1, 1, 1, 0])
  assert.deepEqual(
    await p.files(),
    [
      first.game + library,
      `${first.game}.wasm`,
      `${first.vert}.vert`,
      `${first.frag}.frag`,
      `${first.lake}.png`,
      `${first.atlas}.png`,
    ].sort(),
  )
  assert.equal(await readFile(join(p.dir, `${first.frag}.frag`), "utf8"), "frag")
  assert.deepEqual(await p.runs(), [NATIVE, WASM])
  assert.deepEqual(await p.build(), first)
  assert.deepEqual(await p.runs(), [])
})

test("a web builder skips native code and shares its names", async (t) => {
  const p = await project(t)
  const web = await createBuilder({ root: p.root, dir: p.dir, native: false, web: true })()
  assert.deepEqual(await p.runs(), [WASM])
  assert.deepEqual(await p.build(), web)
  assert.deepEqual(await p.runs(), [NATIVE])
})

test("rebuilds only what changed", async (t) => {
  const p = await project(t)
  const first = await p.build()
  await p.runs()

  await p.put(shader, "frag 2")
  const second = await p.build()
  assert.notEqual(second.frag, first.frag)
  assert.notEqual(second.revision, first.revision)
  assert.deepEqual({ ...second, revision: 0, frag: 0 }, { ...first, revision: 0, frag: 0 })

  await p.put(materialPath, '{ "hue": -1, "water": 0, "glow": 4, "exposure": 0.2 }')
  const third = await p.build()
  assert.deepEqual(third.material, [0, 4, 0.2, -1])
  assert.notEqual(third.revision, second.revision)

  await p.put("engine/src/hit_tests.blood", "other tests")
  await p.put("engine/src/.#hit.blood", "editor lock")
  assert.deepEqual(await p.build(), third)
  assert.deepEqual(await p.runs(), [])

  await p.put("engine/src/deep/hit.blood", "hit 2")
  const fourth = await p.build()
  assert.notEqual(fourth.game, third.game)
  assert.deepEqual(await p.runs(), [NATIVE, WASM])

  await p.put("engine/src/deep/hit.blood", "hit")
  assert.equal((await p.build()).game, third.game)
  assert.deepEqual(await p.runs(), [])
})

test("a failed compile keeps its diagnostics and publishes nothing", async (t) => {
  const p = await project(t)
  await p.build()
  const before = await p.files()
  await p.runs()
  await p.put(source, "broken")
  await p.put(shader, "new shader")
  await p.put("hook", `[ $kind = native ] || { echo 'frame.blood:3: bad type' >&2; exit 1; }`)
  await assert.rejects(p.build(), /compiler build --db \.blood\/[\d.]+ wispwake\.frame .* failed \(exit 1\)\nframe\.blood:3: bad type/)
  assert.deepEqual(await p.files(), before)

  // The native half succeeded, but the retry must not trust it.
  await rm(join(p.root, "hook"))
  await p.runs()
  await p.build()
  assert.deepEqual(await p.runs(), [NATIVE, WASM])
})

test("rejects edits during a build, even undone ones", async (t) => {
  const p = await project(t)
  const edits = {
    source: `echo more >>"$root/${source}"`,
    undone: `printf other >"$root/${source}"; printf frame >"$root/${source}"`,
    shader: `echo more >>"$root/${shader}"`,
    added: `echo new >"$root/engine/src/new.blood"`,
    failing: `echo more >>"$root/${source}"; exit 1`,
  }
  for (const [name, edit] of Object.entries(edits)) {
    await p.put(source, "frame")
    await p.put("hook", edit)
    await assert.rejects(p.build(), { code: "STALE_BUILD" }, name)
    assert.deepEqual(await p.files(), [], name)
  }
  await rm(join(p.root, "hook"))
  await p.build()
})

test("rejects bad modules", async (t) => {
  const p = await project(t)
  const cases = [
    [`if [ $kind = native ]; then exit 0; fi`, /did not write/],
    [`[ $kind = native ] || { printf nope >"$output"; exit 0; }`, /not a WebAssembly module/],
    [`[ $kind = native ] || { head -c 8388609 /dev/zero >"$output"; exit 0; }`, /8388609 bytes/],
  ]
  for (const [hook, expected] of cases) {
    await p.put("hook", hook)
    await assert.rejects(p.build(), expected)
    assert.deepEqual(await p.files(), [])
  }
})

test("rejects bad assets before compiling", async (t) => {
  const p = await project(t)
  const atlas = "examples/wispwake/assets/atlas.png"
  const lake = "examples/wispwake/assets/lake.png"
  const cases = [
    [atlas, png(1024, 1024), /atlas\.png is 1024x1024, expected 1024x512/],
    [atlas, png(1024, 512).subarray(0, 40), /not a complete PNG/],
    [lake, png(0, 10), /lake\.png is 0x10/],
    [lake, png(4097, 10), /lake\.png is 4097x10/],
    [shader, "", /stage\.frag is 0 bytes/],
    [shader, "x".repeat(128 * 1024 + 1), /stage\.frag is 131073 bytes/],
    [materialPath, "{", /material\.json: /],
    [materialPath, "[1, 1, 1, 0]", /must be an object/],
    [materialPath, '{ "water": 1, "glow": 1, "exposure": 1 }', /hue must be/],
    [materialPath, '{ "water": 1, "glow": 1, "exposure": 1, "hue": 0, "fog": 1 }', /unknown key "fog"/],
    [materialPath, '{ "water": 1e999, "glow": 1, "exposure": 1, "hue": 0 }', /water must be/],
    [materialPath, '{ "water": 1, "glow": "1", "exposure": 1, "hue": 0 }', /glow must be/],
    [materialPath, '{ "water": 1, "glow": 1, "exposure": 0.1, "hue": 0 }', /exposure must be/],
  ]
  for (const [path, data, expected] of cases) {
    const good = await readFile(join(p.root, path))
    await p.put(path, data)
    await assert.rejects(p.build(), expected)
    await p.put(path, good)
  }
  assert.deepEqual(await p.runs(), [])
  await p.build()
})

// Puts a fake cc and pkg-config on PATH. libpng is absent until a test writes its files.
async function desktop(t) {
  const p = await project(t)
  const tools = join(p.base, "bin")
  const cc = `#!/bin/sh
if [ "$1" = --version ]; then echo 'cc fake'; exit; fi
printf '%s\\n' "$@" >"${p.base}/args"
echo cc >>"${p.root}/log"
while [ "$1" != -o ]; do shift; done
echo host >"$2"
`
  const pkgConfig = `#!/bin/sh
for package; do :; done
case "$1 $package" in
  '--modversion sdl3') cat "${p.base}/sdl" ;;
  '--cflags sdl3') echo '-I/sdl\\ 3/include -lSDL3' ;;
  '--modversion libpng16') cat "${p.base}/png" ;;
  '--cflags libpng16') cat "${p.base}/png-flags" ;;
  *) exit 1 ;;
esac
`
  await mkdir(tools)
  await writeFile(join(tools, "cc"), cc, { mode: 0o755 })
  await writeFile(join(tools, "pkg-config"), pkgConfig, { mode: 0o755 })
  await writeFile(join(p.base, "sdl"), "3.4.0")
  await p.put("platform/desktop/main.c", "main")
  await p.put("platform/desktop/stage.h", "stage")
  const path = process.env.PATH
  t.after(() => (process.env.PATH = path))
  process.env.PATH = tools + delimiter + path
  return { ...p, args: async () => (await readFile(join(p.base, "args"), "utf8")).split("\n") }
}

test("compiles and caches the desktop host", async (t) => {
  const p = await desktop(t)
  const first = await buildDesktop(p)
  assert.equal(dirname(first), p.dir)
  assert.equal(await readFile(first, "utf8"), "host\n")
  const args = await p.args()
  assert.ok(args.includes("-I/sdl 3/include"))
  assert.ok(args.includes(join(p.root, "platform/desktop/main.c")))
  assert.equal(await buildDesktop(p), first)
  assert.deepEqual(await p.runs(), ["cc"])

  await p.put("platform/desktop/stage.h", "stage 2")
  const second = await buildDesktop(p)
  assert.notEqual(second, first)
  await writeFile(join(p.base, "sdl"), "3.4.1")
  assert.notEqual(await buildDesktop(p), second)
  assert.deepEqual(await p.runs(), ["cc", "cc"])
})

test("uses libpng only when pkg-config has its version and flags", async (t) => {
  const p = await desktop(t)
  const version = join(p.base, "png")
  const flags = join(p.base, "png-flags")
  const plain = await buildDesktop(p)
  const plainArgs = await p.args()
  assert.ok(!plainArgs.includes("-DREND_LIBPNG"))
  await writeFile(version, "1.6.58")
  assert.equal(await buildDesktop(p), plain, "no flags")
  assert.deepEqual(await p.runs(), ["cc"])

  await writeFile(flags, "-I/png\\ 16/include -L/png\\ 16/lib -lpng16\n")
  const fast = await buildDesktop(p)
  assert.notEqual(fast, plain)
  const added = (await p.args()).filter((arg) => !plainArgs.includes(arg) && !arg.startsWith(p.dir))
  assert.deepEqual(added, ["-DREND_LIBPNG", "-I/png 16/include", "-L/png 16/lib", "-lpng16"])
  assert.equal(await buildDesktop(p), fast)
  assert.deepEqual(await p.runs(), ["cc"])

  await writeFile(version, "1.6.59")
  const updated = await buildDesktop(p)
  assert.notEqual(updated, fast)
  await writeFile(flags, "-I/other/include -lpng16\n")
  assert.notEqual(await buildDesktop(p), updated)
  assert.deepEqual(await p.runs(), ["cc", "cc"])

  await rm(version)
  assert.equal(await buildDesktop(p), plain, "removed")
  assert.deepEqual(await p.runs(), [])
})

test("builds this checkout with Blood", { skip: !process.env.REND_PREVIEW_TREE }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "rend real "))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = process.env.REND_PREVIEW_TREE
  const timed = async (name, work) => {
    const start = performance.now()
    const result = await work()
    t.diagnostic(`${name}: ${(performance.now() - start).toFixed(1)} ms`)
    return result
  }
  const build = createBuilder({ root, dir, native: true, web: true, game: "fractara" })
  const first = await timed("game build", build)
  assert.deepEqual(await timed("unchanged", build), first)
  const wasm = new WebAssembly.Module(await readFile(join(dir, `${first.game}.wasm`)))
  assert.deepEqual(WebAssembly.Module.imports(wasm), [])
  await timed("desktop build", () => buildDesktop({ root, dir }))
})

// Exports Sunskip with --player light in a scratch copy of this checkout, then breaks the results.
// Uses the real light build and budget with a stand-in for Xcode. Usage: node --test tests/export-light.mjs
import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

const source = fileURLToPath(new URL("..", import.meta.url))
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "rend light ")))
const root = join(scratch, "rend")
const out = join(scratch, "out")
const release = join(out, "sunskip/v1")
const manifest = join(root, "examples/sunskip/export.json")
const silicon = process.platform === "darwin" && process.arch === "arm64"
const options = { skip: !silicon && "needs an Apple silicon Mac" }
const json = path => JSON.parse(readFileSync(path, "utf8"))

// Use the compiler and linker this checkout already has. The scratch copy must not download its own.
const local = path => existsSync(join(source, path)) ? join(source, path) : undefined
const env = {
  ...process.env, BLOOD: process.env.BLOOD || local(".rend/toolchain/blood"),
  BLOOD_WASM_LD: process.env.BLOOD_WASM_LD || local(".rend/llvm/bin/wasm-ld"), LOG: join(scratch, "log"),
}
const noCompiler = { ...env, BLOOD: "/no/compiler" }
const rend = (args, using) => spawnSync(join(root, "rend"), ["export", ...args, "--out", out], {
  cwd: scratch, env: using, encoding: "utf8", timeout: 300_000,
})
function passes(args, using = env) {
  const { status, stdout, stderr } = rend([...args, "--json"], using)
  assert.equal(status, 0, stderr)
  return JSON.parse(stdout)
}
function fails(args, message, using = noCompiler) {
  const { status, stdout, stderr } = rend(args, using)
  const said = `${args.join(" ")}\n${stderr}`
  assert.equal(status, 1, said)
  assert.match(stderr, message)
  if (!args.includes("--json")) return assert.equal(stdout, "", said)
  const { ok, feature, error, next } = JSON.parse(stdout)
  assert.deepEqual([ok, feature], [false, "export"])
  assert.match(error, message)
  assert.ok(next, said)
}
/** Changes one scratch file while `body` runs. */
function edited(file, change, body) {
  const original = readFileSync(file)
  writeFileSync(file, change(original))
  try { body() } finally { writeFileSync(file, original) }
}
const set = fields => bytes => JSON.stringify({ ...JSON.parse(bytes), ...fields })
const check = ["check", "sunskip", "--json"]
const refuses = message => () => fails(check, message)

// Stands in for tools/export/native, which needs Xcode. It packs the staged folder as a tiny app.
const packager = `#!/bin/sh
set -eu
echo "$REND_PLAYER_KIND $REND_TARGET-$REND_ARCH $(basename "$REND_BUILD") $REND_BUNDLE" >> "$LOG"
contents=$REND_OUT/$REND_TITLE.app/Contents
mkdir -p "$contents/MacOS" "$contents/Resources"
cp -R "$REND_BUNDLE/game" "$contents/Resources/game"
[ -z "\${EXTRA:-}" ] || echo extra > "$contents/Resources/game/$EXTRA"
[ -z "\${DAMAGE:-}" ] || printf XYZ | dd of="$contents/Resources/game/$DAMAGE" bs=1 seek=2000 conv=notrunc 2>/dev/null
printf '\\317\\372\\355\\376\\014\\000\\000\\001\\000\\000\\000\\000\\002\\000\\000\\000%064d' 0 > "$contents/MacOS/$REND_TITLE"
chmod +x "$contents/MacOS/$REND_TITLE"
label=
[ "$REND_PLAYER_KIND" = sdl ] || label="<key>RendPlayer</key><string>$REND_PLAYER_KIND</string>"
cat > "$contents/Info.plist" <<END
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>$REND_TITLE</string>
<key>CFBundleSupportedPlatforms</key><array><string>MacOSX</string></array>$label</dict></plist>
END
`

let light, page, budget, project
before(async () => {
  if (!silicon) return
  for (const name of ["rend", "workspace.blood", "package.lock", "engine", "examples", "platform", "tools", "benchmarks", "tests/commands"]) {
    cpSync(join(source, name), join(root, name), {
      recursive: true, filter: path => !["node_modules", ".blood", ".rend"].includes(basename(path)),
    })
  }
  writeFileSync(join(root, "tools/export/native"), packager)
  // This process starts the launcher of the scratch copy as well.
  if (env.BLOOD) process.env.BLOOD = env.BLOOD
  const module = name => import(pathToFileURL(join(root, "tools/export", name)))
  const { projects } = await module("resolver.mjs")
  budget = files => projects("light-budget", ["examples/sunskip"], files)
  process.chdir(root)
  project = (await module("project.mjs")).readProject("sunskip")
  const mixed = passes(["sunskip", "--targets", "macos,web", "--player", "light"]).exports
  ;[light, page] = mixed
})
after(() => {
  process.chdir(source)
  rmSync(scratch, { recursive: true, force: true })
})

/** Rewrites a download and gives it an honest receipt, so only the comparison with the project can fail. */
function forged(item, change, body) {
  edited(item.artifact, change, () => {
    const player = item.player ? [item.arch, project.title, item.player] : undefined
    const { status, stdout } = spawnSync("python3", ["tools/export/measure.py", "--batch"], {
      cwd: root, encoding: "utf8", input: JSON.stringify([{ target: item.target, artifact: item.artifact, player }]),
    })
    assert.equal(status, 0)
    const { page, ...sizes } = JSON.parse(stdout)
    assert.equal(sizes.error, undefined)
    const memory = item.player === "light" ? budget(sizes.files) : undefined
    // Python's gzip differs from the one in Blood, so this receipt names no compressor, like those from before it.
    edited(item.receipt, set({ ...sizes, memory, compressor: undefined }), body)
  })
}
/** Replaces one file in the light app's game folder. */
const swap = (name, change) => bytes => {
  const dir = mkdtempSync(join(scratch, "swap-"))
  const run = (command, ...args) => {
    const { status, stderr } = spawnSync(command, args, { cwd: dir, encoding: "utf8" })
    assert.equal(status, 0, stderr)
  }
  writeFileSync(join(dir, "app.zip"), bytes)
  const file = join("Sunskip.app/Contents/Resources/game", name)
  run("unzip", "-q", "app.zip", file)
  writeFileSync(join(dir, file), change(readFileSync(join(dir, file))))
  run("zip", "-q", "-X", "app.zip", file)
  return readFileSync(join(dir, "app.zip"))
}
const flipped = bytes => {
  const copy = Buffer.from(bytes)
  copy[2000] ^= 1
  return copy
}

test("--player light is refused where it cannot run, before a build", options, () => {
  for (const [line, message] of [
    ["sunskip --player light", /--player light needs the macos target/],
    ["sunskip --targets web,windows,ios --player light", /--player light needs the macos target/],
    ["sunskip --target macos --arch x64 --player light", /--player light needs --arch arm64 on an Apple silicon Mac/],
    ["sunskip --target macos --player lite", /--player accepts sdl, blood or both, or light/],
    ["check sunskip --player light", /reads every target and player/],
    ["wispwake --target macos --player light", /light player needs a one-button sprite game, and Wispwake is not one/],
  ]) fails(line.split(" "), message)
  for (const fields of [{ renderer: "stage" }, { controls: "pair" }]) {
    edited(manifest, set(fields), () =>
      fails(["sunskip", "--target", "macos", "--player", "light"], /light player needs a one-button sprite game/))
  }
})

test("light gets a folder, two game files and a memory budget of its own", options, () => {
  assert.deepEqual([light.receipt, page.receipt], ["macos-arm64-light", "web"].map(key => join(release, key, "receipt.json")))
  assert.partialDeepStrictEqual(light, { target: "macos", arch: "arm64", player: "light", file: "Sunskip.zip" })
  assert.deepEqual(light.files.map(f => f.name), ["game.wasm", "atlas.r8"])
  assert.equal(light.files[1].bytes, 132_096)
  assert.deepEqual(json(light.receipt).memory, budget(light.files))
  assert.equal("memory" in json(page.receipt), false)
  assert.deepEqual(page.files.map(f => f.name), ["game.wasm", "atlas.png", "stage.vert", "stage.frag"])
  const [kind, target, build, ...bundle] = readFileSync(env.LOG, "utf8").trimEnd().split(" ")
  assert.deepEqual([kind, target, build], ["light", "macos-arm64", "macos-arm64-light"])
  assert.equal(existsSync(bundle.join(" ")), false)
  assert.deepEqual(readdirSync(join(root, ".rend/export")), ["build"])
})

test("every player in one release passes the same play, and light changes none of the others", options, () => {
  const others = passes(["sunskip", "--targets", "macos,web", "--player", "both"]).exports
  assert.deepEqual(others.map(e => e.player), [undefined, "blood", undefined])
  assert.ok(others.every(e => !("memory" in e)))
  for (const item of others) assert.deepEqual(item.files, page.files)
  assert.equal(others[2].sha256, page.sha256)
  const report = passes([...check, "--runs", "2"], noCompiler)
  assert.deepEqual(report.results.map(r => r.target), ["macos-arm64", "macos-arm64-blood", "macos-arm64-light", "web"])
  assert.partialDeepStrictEqual(report.play, { runs: 2, score: 2, best: 2 })
})

test("check refuses a receipt with another player or memory budget", options, () => {
  const { memory } = json(light.receipt)
  for (const player of [undefined, "blood", "both", null]) {
    edited(light.receipt, set({ player }), refuses(/Unexpected receipt/))
  }
  edited(page.receipt, set({ player: "light" }), refuses(/Unexpected receipt/))
  for (const changed of [undefined, null, {}, { ...memory, extra: 1 }]) {
    edited(light.receipt, set({ memory: changed }), refuses(/macos-arm64-light memory differs from the receipt/))
  }
  edited(page.receipt, set({ memory }), refuses(/web memory differs from the receipt/))
})

test("both forms of the atlas must come from the same source image", options, () => {
  forged(light, swap("atlas.r8", flipped), refuses(/macos-arm64-light atlas\.r8 differs from the source atlas/))
  const repaint = html => String(html).replace(/("atlas\.png":")([^"]+)/, (_, name, data) =>
    name + flipped(Buffer.from(data, "base64")).toString("base64"))
  // Set the other native players aside, so the page has only light to disagree with.
  for (const key of ["macos-arm64", "macos-arm64-blood"]) rmSync(join(release, key), { recursive: true, force: true })
  forged(page, repaint, () => {
    fails(check, /web atlas\.png differs from the source atlas/)
    const alone = join(scratch, "alone")
    mkdirSync(join(alone, "sunskip/v1"), { recursive: true })
    cpSync(join(release, "web"), join(alone, "sunskip/v1/web"), { recursive: true })
    const { status, stderr } = spawnSync(join(root, "rend"), ["export", ...check, "--out", alone], { env: noCompiler, encoding: "utf8" })
    assert.equal(status, 0, stderr) // Without light, check works from the downloads alone, as before.
  })
})

test("check refuses the ordinary module inside a light app", options, () => {
  const cartridge = String(readFileSync(page.artifact)).match(/"game\.wasm":"([^"]+)"/)[1]
  const { files } = light
  forged(light, swap("game.wasm", () => Buffer.from(cartridge, "base64")), () => {
    assert.notDeepEqual(json(light.receipt).files, files)
    const { status, stderr } = rend(check, noCompiler)
    assert.equal(status, 1)
    assert.doesNotMatch(stderr, /receipt|Download changed|atlas|diverged/)
  })
})

test("a packager cannot add to or change the light files, and the last good export stays", options, () => {
  const kept = [light.artifact, light.receipt].map(path => readFileSync(path))
  const again = ["sunskip", "--target", "macos", "--player", "light"]
  fails(again, /unexpected .*game\/atlas\.png/, { ...env, EXTRA: "atlas.png" })
  fails(again, /macos-arm64-light changed the game files during packaging/, { ...env, DAMAGE: "atlas.r8" })
  assert.deepEqual([light.artifact, light.receipt].map(path => readFileSync(path)), kept)
  assert.ok(readdirSync(release).every(name => !name.startsWith(".")))
})

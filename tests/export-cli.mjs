// Exports the real Sunskip with ./rend in a scratch copy of this checkout, then breaks the results.
// Needs only what a web export needs. Usage: node --test tests/export-cli.mjs
import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"

const source = fileURLToPath(new URL("..", import.meta.url))
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "rend export ")))
const root = join(scratch, "rend")
const cwd = join(scratch, "elsewhere") // relative --out folders belong to the caller
const home = join(root, ".rend/exports")
const web = "sunskip/v1/web"
const game = join(root, "examples/sunskip")
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex")
const json = path => JSON.parse(readFileSync(path, "utf8"))
const files = dir => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(({ parentPath, name }) => join(parentPath, name)).sort()
  .map(path => [path, sha256(readFileSync(path))]))

// Use the compiler and linker this checkout already has. The scratch copy must not download its own.
const local = path => existsSync(join(source, path)) ? join(source, path) : undefined
const env = {
  ...process.env, BLOOD: process.env.BLOOD || local(".rend/toolchain/blood"),
  BLOOD_WASM_LD: process.env.BLOOD_WASM_LD || local(".rend/llvm/bin/wasm-ld"),
}
const noCompiler = { ...env, BLOOD: "/no/compiler" }
const rend = (args, env) => spawnSync(join(root, "rend"), args, { cwd, env, encoding: "utf8", timeout: 300_000 })
function passes(args, using = env) {
  const { status, stdout, stderr } = rend(args, using)
  assert.equal(status, 0, stderr)
  return stdout
}
function fails(args, message, using = env) {
  const { status, stdout, stderr } = rend(args, using)
  const said = `${args.join(" ")}\n${stdout}\n${stderr}`
  assert.equal(status, 1, said)
  assert.match(stderr, message)
  if (!args.includes("--json")) return assert.equal(stdout, "", said)
  // A script reads the same failure as one object, and nothing beside it.
  const { ok, feature, error, cause, next } = JSON.parse(stdout)
  assert.deepEqual([ok, feature], [false, "export"], said)
  assert.ok(stderr.startsWith(`rend export: ${error}`) && cause && next, said)
}
/** Changes one scratch file while `body` runs. */
function edited(file, change, body) {
  const original = readFileSync(file)
  const next = Buffer.from(change(original))
  assert.ok(!next.equals(original), `the edit to ${file} changes nothing`)
  writeFileSync(file, next)
  try { body() } finally { writeFileSync(file, original) }
}
const set = fields => bytes => JSON.stringify({ ...JSON.parse(bytes), ...fields })
const rule = (from, to) => text => String(text).replace(from, to)

let shipped
before(() => {
  mkdirSync(cwd)
  for (const name of ["rend", "workspace.blood", "package.lock", "engine", "examples", "platform", "tools", "benchmarks", "tests/commands"]) {
    cpSync(join(source, name), join(root, name), {
      recursive: true, filter: path => !["node_modules", ".blood", ".rend"].includes(basename(path)),
    })
  }
  shipped = JSON.parse(passes(["export", "sunskip", "--player", "cartridge", "--json"]))
})
after(() => rmSync(scratch, { recursive: true, force: true }))

test("help and refused options need no compiler and write nothing", () => {
  for (const args of [["export", "--help"], ["help", "export"], ["export", "check", "-h"]]) {
    assert.match(passes(args, noCompiler), /^Usage  \.\/rend export GAME[^]+--targets LIST[^]+--runs N/)
  }
  const [foreign, reason] = process.platform === "linux" ? ["macos", /on macOS with Xcode/] : ["linux", /on a Linux host/]
  for (const [line, message] of [
    ["", /Choose one game/], ["sunskip wispwake", /Choose one game/], ["../sunskip", /name of a game/],
    ["absent", /No offline export at examples\/absent/], ["sunskip --upload", /Unknown option '--upload'/],
    ["sunskip --target toString", /Unknown target 'toString'/], [`sunskip --target ${foreign}`, reason],
    ["sunskip --target web --targets web", /once/], ["sunskip --targets web,web", /repeated target/],
    ["sunskip --target android --arch x64", /Cannot build android for x64/], ["sunskip --version 0", /--version must be/],
    ["sunskip --runs 2", /only available with export check/], ["check sunskip --runs 1e3", /--runs must be/],
    ["check sunskip --target web", /--target\b.*reads every target/], ["check sunskip --player blood", /--player\b.*reads every target and player/],
    ["check quiver --targets macos,web", /--targets\b.*reads every target/],
    ["sunskip --player metal", /--player accepts sdl, blood or both/], ["sunskip --player toString", /--player accepts/],
    ["sunskip --player sdl", /--player sdl needs a native target/], ["sunskip --player blood", /--player blood needs the macos target/],
    ["sunskip --targets web,windows --player both", /--player both needs the macos target/],
    ...(process.platform !== "darwin" ? [] : [
      ["sunskip --target macos --arch x64 --player blood", /--player blood needs --arch arm64 on an Apple silicon Mac/],
      ["sunskip --targets macos,web --arch x64 --player both", /--player both needs --arch arm64/],
      ["sunskip --targets macos,macos --player both", /repeated target/],
    ]),
  ]) fails(["export", ...line.split(" ").filter(Boolean), "--out", "refused"], message, noCompiler)
  assert.equal(existsSync(join(cwd, "refused")), false)
})

test("mistakes in the project manifest are explained before a build", () => {
  for (const [fields, message] of [
    [{ network: true }, /export\.json has an unsupported setting 'network'/], [{ title: "Sun skip" }, /alphanumeric title/],
    [{ id: "Sunskip" }, /lowercase app id/], [{ renderer: "gl" }, /needs a renderer/], [{ controls: undefined }, /controls/],
  ]) edited(join(game, "export.json"), set(fields), () => fails(["export", "sunskip"], message, noCompiler))
})

test("an export is one page with the game's identity, its own files and a matching receipt", () => {
  const { artifact, receipt, ...result } = shipped.exports[0]
  assert.deepEqual([artifact, receipt], [join(home, web, "index.html"), join(home, web, "receipt.json")])
  assert.deepEqual(json(receipt), result)
  assert.deepEqual(Object.keys(files(home)), [artifact, receipt])
  assert.deepEqual(readdirSync(join(root, ".rend/export")), []) // no private bundle stays behind

  const { title, ...identity } = json(join(game, "export.json"))
  const page = readFileSync(artifact, "utf8")
  assert.partialDeepStrictEqual(result, { version: 1, target: "web", arch: "wasm32", sha256: sha256(page), ...identity })
  assert.ok(page.includes(`<title>${title}</title>`) && !page.includes(scratch))
  const data = id => JSON.parse(page.split(`<script id="${id}" type="application/json">`)[1].split("</script>")[0])
  assert.partialDeepStrictEqual(data("game"), { id: identity.id, version: 1, arcade: true, sprites: true })
  const { "game.wasm": wasm, ...art } = data("cartridge")
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(Buffer.from(wasm, "base64"))), [])
  const packed = { "atlas.png": join(game, "assets/atlas.png") }
  for (const ext of ["vert", "frag"]) packed["stage." + ext] = join(root, "engine/shaders/sprites." + ext)
  assert.deepEqual(art, Object.fromEntries(Object.entries(packed).map(([name, path]) => [name, readFileSync(path, "base64")])))
  assert.ok(result.shellBytes < 1 << 20 && result.contentBytes < 8 << 20)
})

test("the complete game fits a hundred Blood lines and a small player API", () => {
  // arcade.blood beside it is the loop that every one-button game shares.
  assert.deepEqual(readdirSync(join(game, "src")).filter(name => !name.endsWith("_tests.blood")).sort(), ["arcade.blood", "sunskip.blood"])
  const code = readFileSync(join(game, "src/sunskip.blood"), "utf8").trimEnd()
  assert.ok(code.split("\n").length <= 100, "count the comments and the blank lines too")
  const names = new Set(code.match(/\b(?:Arcade|Game|Phase|Screen|arcade_\w+)\b|\brend\.\w+|\.\w+(?=\()/g))
  names.delete(".to_i32") // integer conversion in Blood
  names.delete(".min") // std.num.min
  names.delete(".Some") // Option.Some
  assert.deepEqual([...names].sort(), [
    ".finish", ".sprite", "Arcade", "Game", "Phase", "Screen", "arcade_frame", "arcade_step",
  ])
})

test("Sunskip needs neither networking, maps, stage effects nor another game in its workspace", () => {
  const slim = join(scratch, "minimal")
  for (const name of [
    "rend", "package.lock", "engine/package.blood", "engine/src", "engine/shaders/sprites.vert", "engine/shaders/sprites.frag",
    "examples/sunskip", "tools/build-wasm", "tools/export", "tools/bundle", "platform/export", "platform/web",
  ]) cpSync(join(root, name), join(slim, name), { recursive: true })
  writeFileSync(join(slim, "workspace.blood"), 'Workspace { members: ["engine", "examples/sunskip"] }\n')
  function run(...args) {
    const result = spawnSync("./rend", ["export", ...args, "--json"], {
      cwd: slim, env, encoding: "utf8", timeout: 300_000,
    })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  // Blood can emit different immediates when workspace membership changes. Require the exact same shell
  // and assets, measure the two modules, and compare their entire play results including the frame hash.
  const standalone = run("sunskip", "--player", "cartridge").exports[0]
  const whole = shipped.exports[0]
  const withoutCode = item => readFileSync(item.artifact, "utf8").replace(/"game\.wasm":"[^"]+"/, '"game.wasm":""')
  const codeBytes = item => item.files.find(file => file.name === "game.wasm").bytes
  assert.equal(withoutCode(standalone), withoutCode(whole))
  assert.ok(Math.abs(codeBytes(standalone) - codeBytes(whole)) <= 128, "check for newly linked features")
  assert.ok(Math.max(codeBytes(standalone), codeBytes(whole)) <= 12 * 1024, "the one-button game should fit in 12 KiB")
  assert.deepEqual(run("check", "sunskip").play, JSON.parse(passes(["export", "check", "sunskip", "--json"])).play)
})

test("a new project gets its own cartridge and smoke test without registering it in the exporter", () => {
  const project = join(root, "examples/cove")
  cpSync(join(game, "assets"), join(project, "assets"), { recursive: true })
  mkdirSync(join(project, "src"))
  writeFileSync(join(project, "package.blood"), readFileSync(join(game, "package.blood"), "utf8").replaceAll("sunskip", "cove"))
  writeFileSync(join(project, "src/arcade.blood"), readFileSync(join(game, "src/arcade.blood"), "utf8").replace("namespace sunskip", "namespace cove"))
  writeFileSync(join(project, "src/cove.blood"), readFileSync(join(game, "src/sunskip.blood"), "utf8")
    .replace("namespace sunskip", "namespace cove").replace("a.score += 1", "a.score += 7"))
  writeFileSync(join(project, "export.json"), JSON.stringify({
    title: "Cove", id: "org.example.cove", renderer: "sprites", controls: "button",
  }))
  edited(join(root, "workspace.blood"), rule('"examples/sunskip"', '"examples/sunskip", "examples/cove"'), () => {
    const build = JSON.parse(passes(["export", "cove", "--json"])).exports[0]
    assert.equal(build.id, "org.example.cove")
    assert.match(readFileSync(build.artifact, "utf8"), /<title>Cove<\/title>/)
    const wasm = item => item.files.find(file => file.name === "game.wasm").sha256
    assert.notEqual(wasm(build), wasm(shipped.exports[0]))
    const result = JSON.parse(passes(["export", "check", "cove", "--json"], noCompiler))
    assert.equal(result.results[0].sha256, build.sha256)
    assert.equal(result.play, null)
    fails(["export", "check", "cove", "--runs", "2"], /No repeatable corpus registered for cove/, noCompiler)
  })
})

test("fresh releases default to sessions on both cartridge renderers and never mix formats", () => {
  const out = join(cwd, "sessions")
  for (const name of ["sunskip", "wispwake"]) {
    const { exports: [entry] } = JSON.parse(passes(["export", name, "--out", out, "--json"]))
    assert.equal(typeof entry.controls, "object")
    assert.deepEqual(entry.files.map(file => file.name), ["game.wasm", "game.rpk"])
    const report = JSON.parse(passes(["export", "check", name, "--out", out, "--json"], noCompiler))
    assert.ok(report.play.ticks > 0)
    const before = files(out)
    fails(["export", name, "--player", "cartridge", "--out", out], /separate versions or output directories/)
    assert.deepEqual(files(out), before)
  }
  fails(["export", "sunskip", "--player", "session"], /separate versions or output directories/)
})

test("check replays the delivered page without a compiler", () => {
  const report = JSON.parse(passes(["export", "check", "sunskip", "--runs", "3", "--json"], noCompiler))
  assert.partialDeepStrictEqual(report, { game: "sunskip", version: 1, play: { runs: 3, score: 2, best: 2 } })
  assert.deepEqual(report.results.map(r => [r.target, r.sha256]), [["web", shipped.exports[0].sha256]])
  const { downloadBytes, compressedBytes } = shipped.exports[0]
  assert.partialDeepStrictEqual(report.results[0], { downloadBytes, compressedBytes })
  assert.ok(downloadBytes > compressedBytes)
  fails(["export", "check", "sunskip", "--version", "9"], /No exports in .+v9/)
})

test("check refuses a changed page and a receipt for anything else", () => {
  const { artifact, receipt } = shipped.exports[0]
  const refuses = message => () => fails(["export", "check", "sunskip", "--json"], message)
  edited(artifact, bytes => bytes + "\n", refuses(/Download changed after export at .+index\.html/))
  edited(join(game, "export.json"), set({ id: "org.rend.other" }), refuses(/Unexpected receipt/))
  for (const [fields, message] of [
    [{ id: "org.rend.wispwake" }, /Unexpected receipt/], [{ version: 2 }, /Unexpected receipt/],
    [{ target: "linux" }, /Unexpected receipt/], [{ arch: "x64" }, /Unexpected receipt/],
    [{ shellBytes: 1 }, /web shellBytes differs/], [{ files: [] }, /web files differs/],
  ]) edited(receipt, set(fields), refuses(message))
  // Even when an incorrect download is hashed again, its embedded identity must agree.
  edited(artifact, rule("org.rend.sunskip", "org.rend.someone"), () =>
    edited(receipt, set({ sha256: sha256(readFileSync(artifact)) }), refuses(/the page does not match the project or version/)))
  edited(artifact, bytes => String(bytes).replace(/<script id="game" .*?<\/script>/s, "$&$&"), () =>
    edited(receipt, set({ sha256: sha256(readFileSync(artifact)) }), refuses(/one .*game|duplicate .*game|web player .* does not match/i)))
})

// Stands in for tools/export/native, which needs Xcode and SDL. It packs the staged game as a tiny app,
// notes what it was asked for, and labels the app LABEL if that is set.
const packager = `#!/bin/sh
set -eu
echo "$REND_PLAYER_KIND $REND_TARGET-$REND_ARCH $REND_ID $REND_TITLE $REND_VERSION $REND_BUNDLE" >> "$PACKED"
contents=$REND_OUT/$REND_TITLE.app/Contents
mkdir -p "$contents/MacOS" "$contents/Resources"
cp -R "$REND_BUNDLE/game" "$contents/Resources/game"
printf '\\317\\372\\355\\376\\014\\000\\000\\001\\000\\000\\000\\000\\002\\000\\000\\000%064d' 0 > "$contents/MacOS/$REND_TITLE"
chmod +x "$contents/MacOS/$REND_TITLE"
label=
[ "\${LABEL:-$REND_PLAYER_KIND}" = sdl ] || label="<key>RendPlayer</key><string>\${LABEL:-$REND_PLAYER_KIND}</string>"
cat > "$contents/Info.plist" <<END
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>$REND_TITLE</string>
<key>CFBundleSupportedPlatforms</key><array><string>MacOSX</string></array>$label</dict></plist>
END
`
const silicon = process.platform === "darwin" && process.arch === "arm64"

test("--player packages the same game for SDL, Blood or both, and check tells them apart", { skip: !silicon }, () => {
  const packed = join(scratch, "packed.log")
  const fake = { ...env, PACKED: packed }
  const out = join(cwd, "players")
  fails(["export", "wispwake", "--target", "macos", "--player", "both"],
    /needs a one-button sprite game, and Wispwake is not one/, noCompiler)
  for (const fields of [{ renderer: "stage" }, { controls: "pair" }]) {
    edited(join(game, "export.json"), set(fields), () =>
      fails(["export", "sunskip", "--target", "macos", "--player", "blood"], /needs a one-button sprite game/, noCompiler))
  }
  edited(join(game, "assets/atlas.png"), bytes => {
    const png = Buffer.from(bytes)
    png[25] = 2 // RGB, unsupported by the direct RGBA decoder
    return png
  }, () => fails(["export", "sunskip", "--target", "macos", "--player", "blood"], /8-bit RGBA/))
  edited(join(root, "tools/export/native"), () => packager, () => {
    const { exports } = JSON.parse(passes(["export", "sunskip", "--targets", "macos,web", "--player", "both", "--out", out, "--json"], fake))
    const [sdl, blood, page] = exports
    assert.deepEqual(exports.map(e => [e.target, e.arch, e.player]),
      [["macos", "arm64", undefined], ["macos", "arm64", "blood"], ["web", "wasm32", undefined]])
    assert.deepEqual(exports.map(e => e.receipt), ["macos-arm64", "macos-arm64-blood", "web"]
      .map(key => join(out, "sunskip/v1", key, "receipt.json")))
    assert.equal("player" in json(sdl.receipt), false) // receipts from before --player stay valid
    assert.equal(json(blood.receipt).player, "blood")
    assert.deepEqual([blood.files, page.files], [sdl.files, sdl.files])
    // Both players get one staged game, title, save namespace and version.
    const requests = readFileSync(packed, "utf8").trimEnd().split("\n").map(line => line.split(" "))
    assert.deepEqual(requests.map(([kind]) => kind), ["sdl", "blood"])
    assert.deepEqual(requests[0].slice(1), requests[1].slice(1))
    assert.deepEqual(requests[0].slice(1, 5), ["macos-arm64", "org.rend.sunskip", "Sunskip", "1"])

    const check = ["export", "check", "sunskip", "--out", out, "--json"]
    const report = JSON.parse(passes(check, noCompiler))
    assert.deepEqual(report.results.map(r => r.target), ["macos-arm64", "macos-arm64-blood", "web"])
    const refuses = message => () => fails(check, message, noCompiler)
    for (const [receipt, player] of [
      [sdl.receipt, "sdl"], [sdl.receipt, "blood"], [sdl.receipt, null], [sdl.receipt, ""], [page.receipt, "blood"],
      [blood.receipt, undefined], [blood.receipt, "sdl"], [blood.receipt, "both"],
    ]) edited(receipt, set({ player }), refuses(/Unexpected receipt/))
    // Matching hashes cannot pass one player off as the other.
    for (const [to, from, player, message] of [
      [blood, sdl, "blood", /has RendPlayer null, expected "blood"/], [sdl, blood, undefined, /has RendPlayer "blood", expected null/],
    ]) edited(to.artifact, () => readFileSync(from.artifact), () =>
      edited(to.receipt, () => set({ player })(readFileSync(from.receipt)), refuses(message)))

    // A packager that ignores the requested player cannot replace a good export.
    const kept = files(out)
    fails(["export", "sunskip", "--target", "macos", "--player", "blood", "--out", out],
      /has RendPlayer null, expected "blood"/, { ...fake, LABEL: "sdl" })
    assert.deepEqual(files(out), kept)

    const single = player => JSON.parse(passes(
      ["export", "sunskip", "--target", "macos", "--player", player, "--out", out, "--version", "2", "--json"], fake)).exports
    assert.deepEqual(single("blood").map(e => e.player), ["blood"])
    fails(["export", "sunskip", "--target", "macos", "--out", out, "--version", "2"],
      /has RendPlayer "blood"/, { ...fake, LABEL: "blood" })
    assert.deepEqual(readdirSync(join(out, "sunskip/v2")), ["macos-arm64-blood"])
    assert.deepEqual(single("sdl").map(e => e.player), [undefined])
    assert.deepEqual(readdirSync(join(out, "sunskip/v2")).sort(), ["macos-arm64", "macos-arm64-blood"])
  })
})

test("an export replaces only its own untouched output", () => {
  for (const [out, name, change] of [["edited", "index.html", () => "my notes"], ["other", "receipt.json", set({ id: "org.rend.other" })]]) {
    cpSync(home, join(cwd, out), { recursive: true })
    edited(join(cwd, out, web, name), change, () => {
      const kept = files(join(cwd, out))
      fails(["export", "sunskip", "--out", out], /Refusing to overwrite unrelated files in .+Pick another --out or --version/)
      assert.deepEqual(files(join(cwd, out)), kept)
    })
  }
  const kept = files(home)
  assert.equal(passes(["export", "sunskip"]).split("\n")[0], shipped.exports[0].artifact)
  assert.deepEqual(files(home), kept) // the same sources give the same bytes
})

test("a failed export says why and keeps the last good one", () => {
  const kept = files(home)
  const noise = randomBytes(9 << 20)
  edited(join(game, "assets/atlas.png"), png => Buffer.concat([png, noise]),
    () => fails(["export", "sunskip"], /web content exceeds its 8 MiB budget/))
  edited(join(game, "src/sunskip.blood"), rule("a.score += 1", "a.score += nothing"),
    () => fails(["export", "sunskip"], /^rend export: \.\/tools\/build-wasm failed with \d+: [^]*sunskip\.blood[^]*nothing/))
  assert.deepEqual(files(home), kept)
})

test("a broken rule in a well-formed export fails the check and names the action", () => {
  edited(join(game, "src/sunskip.blood"), rule("a.score += 1", "a.score += 2"),
    () => passes(["export", "sunskip", "--player", "cartridge", "--version", "2"]))
  fails(["export", "check", "sunskip", "--version", "2", "--json"],
    /^rend export: sunskip corpus, action \d+ \(render at tick 157\): score is 2, expected 1\n$/)
  passes(["export", "check", "sunskip"]) // version 1 still has the right rule
})

// node --test tests/games/describe.mjs
// Reads games through ./rend games GAME --json and compares the answers with their files and with ./rend export.
// Nothing is built.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test, { after } from "node:test"
import { fileURLToPath } from "node:url"
import { cachedResolver } from "../../tools/export/resolver.mjs"
import { readGame } from "../../tools/export/project.mjs"
import { catalog, resolved } from "../../tools/pixels/catalog.mjs"
import { block, unique } from "../pixels/moth.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url)), launcher = join(root, "rend")
const outside = realpathSync(mkdtempSync(join(tmpdir(), "rend-describe-")))
after(() => rmSync(outside, { recursive: true, force: true }))

const platforms = {
  web: ["wasm32"], online: ["wasm32"], macos: ["arm64", "x64"], linux: ["arm64", "x64"], windows: ["x64", "arm64"],
  android: ["arm64"], "ios-simulator": ["arm64"], ios: ["arm64"],
}
const rend = (args, cwd = root, env) => spawnSync(launcher, args, { cwd, env, encoding: "utf8" })
function describe(game, cwd) {
  const { status, stdout, stderr } = rend(["games", game, "--json"], cwd)
  assert.equal(status, 0, stderr)
  return JSON.parse(stdout)
}
function refuses(args, message, env) {
  const { status, stderr } = rend(args, root, env)
  assert.notEqual(status, 0, args.join(" "))
  assert.match(stderr, message)
}
const at = (game, target, arch) => game.targets.find(entry => entry.target === target && (!arch || entry.arch === arch))

/** The Moth in a folder of its own, with more settings. */
function moth(settings) {
  const name = unique("moth"), home = join(outside, name)
  mkdirSync(join(home, "src"), { recursive: true })
  writeFileSync(join(home, "package.blood"), block("package.blood").replace("moth", name))
  writeFileSync(join(home, "src/moth.blood"), block("src/moth.blood").replace("namespace moth", "namespace " + name))
  writeFileSync(join(home, "export.json"), JSON.stringify({ ...JSON.parse(block("export.json")), ...settings }))
  return { name, home }
}

test("the host reuses the executable selected by the launcher", () => {
  const { status, stdout, stderr } = rend(["projects-path"])
  assert.equal(status, 0, stderr)
  assert.equal(cachedResolver(), stdout.trimEnd())
})

test("a game with two renderers", () => {
  const manifest = JSON.parse(readFileSync(join(root, "examples/riftfall/export.json"), "utf8")), game = describe("riftfall")
  assert.deepEqual([game.game, game.folder], ["riftfall", join(root, "examples/riftfall")])
  for (const key of ["id", "keys", "bindings", "controls", "save", "policies", "metrics", "words"]) {
    assert.deepEqual(game.project[key], manifest[key], key)
  }
  assert.deepEqual(game.renderers.map(({ name }) => name).sort(), ["pixels", "quads"])
  assert.deepEqual(game.renderers.filter(entry => entry.default).map(({ name }) => name), [manifest.renderer])
  assert.ok(game.renderers.find(({ name }) => name === "quads").frameWords > 40)
  assert.equal(game.recording.ticks, 216000)
  assert.ok(game.recording.bytes >= game.recording.ticks * 8)
  assert.match(at(game, "online").refused, /typed world/)
  assert.equal(at(game, "web").player, "session")
  assert.equal(at(game, "macos", "arm64").player, "session")
  assert.equal(at(game, "macos", "x64").player, "portable")
  assert.equal(at(game, "windows", "x64").player, "portable")
})

test("every game of the catalog", () => {
  for (const { name, renderer } of catalog()) {
    const { game, renderers, targets } = resolved(name)
    assert.equal(game, name)
    assert.deepEqual(renderers.filter(entry => entry.default).map(({ name }) => name), [renderer], name)
    assert.ok(targets.every(({ player, refused }) => !player !== !refused), name)
    assert.deepEqual(targets.map(t => [t.target, t.arch]), Object.entries(platforms).flatMap(([os, archs]) => archs.map(arch => [os, arch])))
    assert.equal(at({ targets }, "web").player, "session", name)
  }
})

test("a game elsewhere, with its defaults", () => {
  const { name, home } = moth(), game = describe(".", home)
  assert.deepEqual(game, describe(home))
  assert.deepEqual([game.game, game.folder, game.project.name], [home, home, name])
  assert.deepEqual([game.project.typed, game.project.pad, game.project.downloadLimit], [true, true, 1_000_000])
  assert.ok(!Object.hasOwn(game.project, "words"))
  assert.ok(game.targets.every(({ refused }) => !refused))
})

test("the host and native command read fresh settings, including same-size edits", () => {
  const { home } = moth({ width: 320 })
  const file = join(home, "export.json"), text = readFileSync(file, "utf8")
  const read = () => readGame(home).width
  assert.equal(read(), 320)
  writeFileSync(file, text.replace('"width":320', '"width":640'))
  assert.equal(read(), 640)
  assert.equal(describe(".", home).project.width, 640)
  writeFileSync(file, '{\n  "width": }')
  assert.throws(read, /export\.json — .*line 2 column \d+/)
  refuses(["games", home, "--json"], /export\.json — .*line 2 column \d+/)
  writeFileSync(file, text)
  assert.equal(read(), 320)
})

test("a compact cartridge is described by its session", () => {
  const { project, renderers } = describe("sunskip")
  assert.equal(typeof project.controls, "object")
  assert.deepEqual(renderers.map(({ name }) => name), ["sprites"])
})

test("an export refuses what the description refuses, before a build", () => {
  const typing = moth({ typing: { fields: 1, bytes: 32 } }), fields = describe(typing.home)
  assert.deepEqual(fields.targets.filter(({ refused }) => !refused).map(({ target }) => target), ["web", "online"])
  const { arch, refused } = at(fields, "windows"), out = join(outside, "exports")
  refuses(["export", typing.home, "--target", "windows", "--arch", arch, "--out", out], RegExp(refused))
  assert.ok(!existsSync(out) && !existsSync(join(root, ".rend/pixels", typing.name)))

  // Without a compiler, an export that is not refused gets as far as its build.
  const own = moth({ messages: { words: 1, queue: 2 } }), messages = describe(own.home)
  const asks = (home, target, arch, ...more) => rend(
    ["export", home, "--target", target, ...arch === "wasm32" ? [] : ["--arch", arch], "--out", out, ...more], root,
    { ...process.env, BLOOD: "/no/compiler" }).stderr
  assert.match(at(messages, "macos", "arm64").refused, /--player portable/)
  assert.equal(at(messages, "macos", "x64").player, "portable")
  const foreign = { darwin: ["linux"], linux: ["macos", "ios", "ios-simulator"] }[process.platform] ?? []
  for (const [home, game] of [[typing.home, fields], [own.home, messages]]) for (const { target, arch, refused } of game.targets) {
    if (foreign.includes(target)) continue
    if (refused) asks(home, target, arch, RegExp(`^rend export: ${RegExp.escape(refused)}\n$`))
    else asks(home, target, arch, /\/no\/compiler/)
  }
  if (process.platform === "darwin" && process.arch === "arm64") {
    assert.match(asks(own.home, "macos", "arm64", "--player", "portable"), /\/no\/compiler/)
  }
})

test("the targets are those of ./rend export", () => {
  const { stdout } = rend(["export", "--help"])
  assert.deepEqual(stdout.match(/--target NAME +(.+)/)[1].split(/, | or /).sort(), Object.keys(platforms).sort())
})

test("invalid settings and arguments", () => {
  refuses(["games", moth({ sparkle: true }).home, "--json"], /unsupported setting 'sparkle'/)
  refuses(["games", "nothing_here", "--json"], /No offline export/)
  refuses(["games", outside, "--json"], /There is no game at/)
  const twin = join(outside, "twin")
  cpSync(join(root, "examples/quiver"), twin, { recursive: true })
  refuses(["games", twin, "--json"], /has the name of examples\/quiver/)
  for (const args of [["quiver"], ["--json", "--json"], ["quiver", "clash", "--json"], ["quiver", "clash"], ["--all"]]) {
    refuses(["games", ...args], /Usage: \.\/rend games/)
  }
})

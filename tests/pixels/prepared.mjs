// node --test tests/pixels/prepared.mjs
// Makes art with a small module in a private copy of the tools. Checks what reaches the game, which
// changes run the module again, and what a recipe cannot name. Needs no canvas or network.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { delimiter, dirname, join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { deflateSync } from "node:zlib"

const root = fileURLToPath(new URL("../../", import.meta.url))
mkdirSync(join(root, ".rend"), { recursive: true })
const dir = mkdtempSync(join(root, ".rend/prepared-test-"))
after(() => rmSync(dir, { recursive: true, force: true }))
for (const path of ["rend", "tools/art"]) {
  cpSync(join(root, path), join(dir, path), { recursive: true, filter: file => !file.includes("node_modules") })
}

// Keep the generated art private while reusing the real sources.
mkdirSync(join(dir, "tools/export"))
for (const item of ["resolver.mjs", "projects"]) {
  symlinkSync(join(root, "tools/export", item), join(dir, "tools/export", item))
}

const put = (file, data) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true })
  writeFileSync(join(dir, file), data)
}
const runs = () => existsSync(join(dir, "runs")) ? readFileSync(join(dir, "runs"), "utf8").length : 0
const stream = text => deflateSync(Buffer.from(text), { level: 1 })
const block = (length, data, tail = "") => {
  const size = Buffer.alloc(4)
  size.writeUInt32LE(length)
  return Buffer.concat([size, data, Buffer.from(tail)])
}
const icon = block(0, Buffer.from("icon"))

// The module copies its one input, which lies outside the game like real source art.
const source = `import { appendFileSync, copyFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { name } from "./name.mjs"
import { artGenerator } from "../../tools/export/resolver.mjs"
export async function packArt(out) {
  const input = join(process.env.PAINTS || ${JSON.stringify(join(dir, "paints"))}, "field")
  appendFileSync(${JSON.stringify(join(dir, "runs"))}, ".")
  copyFileSync(input, join(out, name))
  writeFileSync(join(out, "Game.icns"), ${JSON.stringify(icon.toString("latin1"))}, "latin1")
  return [input]
}
`
const recipe = { prepared: { from: "easel", art: "field.rpk", icon: "Game.icns" } }
put("examples/easel/art.mjs", source)
put("examples/easel/name.mjs", `export const name = "field.rpk"\n`)
put("paints/field", block(2, stream("8 bytes.")))

let games = 0
const game = (text = recipe) => {
  const name = "game" + ++games, home = "examples/" + name
  put(home + "/assets/pack.json", JSON.stringify(text))
  return { name, title: name, home, width: 32, height: 18, art: true }
}
// A new process each time, like separate commands.
const projects = execFileSync("./rend", ["projects-path"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", 2] }).trim()
async function ask(command, project, env = {}) {
  const work = promisify(execFile)(projects, [dir, dir, command], { cwd: dir, env: { ...process.env, PAINTS: "", ...env } })
  work.child.stdin.end(JSON.stringify(project))
  return (await work).stdout.trimEnd()
}
const artwork = async (project, env) => readFileSync(await ask("art-build", project, env))

test("the game gets the original stream with its length in bytes", async () => {
  const packed = stream("8 bytes.")
  for (const length of [2, 8]) {
    put("paints/field", block(length, packed))
    assert.deepEqual(await artwork(game()), block(8, packed))
  }
})

test("two games share the art, and only a real change makes it again", async () => {
  const one = game(), two = game()
  await artwork(one)
  const before = runs()
  await artwork(one)
  await artwork(two)
  await artwork(two, { PATH: dir + delimiter + process.env.PATH })
  assert.equal(runs(), before, "the player launcher path is not a recipe input")

  put("paints/field", block(2, stream("new text")))
  assert.deepEqual(await artwork(one), block(8, stream("new text")), "an input changed")
  assert.equal(runs(), before + 1)
  put("examples/easel/name.mjs", `// edited\nexport const name = "field.rpk"\n`)
  await artwork(one)
  assert.equal(runs(), before + 2, "a file the module imports changed")

  put("other/field", block(2, stream("elsewhere".slice(0, 8))))
  const elsewhere = { PAINTS: join(dir, "other") }
  assert.deepEqual(await artwork(one, elsewhere), block(8, stream("elsewher")), "the environment chose other sources")
  await artwork(one, elsewhere)
  await artwork(one)
  assert.equal(runs(), before + 3, "both choices stay cached")
})

test("simultaneous builds agree and leave no partial folder", async () => {
  put("paints/field", block(2, stream("together")))
  const project = game()
  for (const bytes of await Promise.all(Array.from({ length: 4 }, () => artwork(project)))) {
    assert.deepEqual(bytes, block(8, stream("together")))
  }
  const left = readdirSync(join(dir, ".rend/art"), { recursive: true }).filter(name => name.includes(".build-"))
  assert.deepEqual(left, [])
})

test("the icon comes from the same run", async () => {
  const count = runs()
  assert.deepEqual(readFileSync(await ask("art-icon", game())), icon)
  for (const recipe of [{ prepared: { from: "easel", art: "field.rpk" } }, {}]) {
    const plain = game(recipe)
    assert.equal(await ask("art-icon", plain), join(dir, plain.home, "assets/icon.icns"))
  }
  assert.equal(await ask("art-build", { ...game(), art: false }), "")
  assert.ok(runs() <= count + 1)
})

test("damaged art and failed modules are refused, and the next good run works", async () => {
  const good = block(2, stream("8 bytes."))
  for (const [bytes, message] of [
    [block(3, stream("8 bytes.")), /length is wrong/],
    [block(1, stream("7 bytes")), /length is wrong/],
    [block(0, stream("")), /length is wrong/],
    [block(2, stream("8 bytes."), "more"), /data after the art/],
    [good.subarray(0, 9), /Cannot read .*field\.rpk/],
    [Buffer.from("no"), /Cannot read .*field\.rpk/],
  ]) {
    put("paints/field", bytes)
    await assert.rejects(artwork(game()), message)
  }
  rmSync(join(dir, "paints/field"))
  await assert.rejects(artwork(game()), /examples\/easel\/art\.mjs could not make the art for game\d+\. It reads PAINTS from/)
  put("paints/field", good)
  await assert.rejects(artwork(game({ prepared: { from: "easel", art: "other.rpk" } })), /made no other\.rpk/)
  put("examples/easel/art.mjs", source.replace("return [input]", "writeFileSync(input, 'edited')\n  return [input]"))
  await assert.rejects(artwork(game()), /changed while it was read/)
  put("examples/easel/art.mjs", source)
  put("paints/field", good)
  assert.deepEqual(await artwork(game()), block(8, stream("8 bytes.")))
})

test("a recipe names an art folder, never a path, a command or other assets", async () => {
  const count = runs(), prepared = recipe.prepared
  mkdirSync(join(dir, "examples/linked"))
  symlinkSync("../easel/art.mjs", join(dir, "examples/linked/art.mjs"))
  symlinkSync("easel", join(dir, "examples/alias"))
  for (const from of ["../easel", "easel/../easel", "/tmp/easel", "easel; true", "$(true)", "Easel", "", 7, ["easel"], null]) {
    await assert.rejects(artwork(game({ prepared: { ...prepared, from } })), /prepared\.from must be the name of a folder/, String(from))
  }
  for (const from of ["missing", "linked", "alias"]) {
    await assert.rejects(artwork(game({ prepared: { ...prepared, from } })), /in this repository and without links/, from)
  }
  for (const [text, message] of [
    [{ prepared: { ...prepared, art: "../field.rpk" } }, /art must be a plain \.rpk file name/],
    [{ prepared: { ...prepared, art: "field.png" } }, /art must be a plain \.rpk file name/],
    [{ prepared: { ...prepared, icon: "a/Game.icns" } }, /icon must be a plain \.icns file name/],
    [{ prepared: { ...prepared, cues: 13 } }, /cues must be a whole number/],
    [{ prepared: { ...prepared, command: "true" } }, /unknown field "command"/],
    [{ prepared: { from: "easel" } }, /needs "art"/],
    [{ prepared: null }, /must be an object/],
    [{ ...recipe, sounds: [] }, /unknown field "sounds"/],
  ]) await assert.rejects(artwork(game(text)), message, JSON.stringify(text))
  assert.equal(runs(), count)
})

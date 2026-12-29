// node tests/wasm/games.mjs [GAME...]
// The check of an export plays every policy of a game without a browser. V8 plays the same packages here, and every line
// has to be the same: the version, and the world, the profile and the picture after every 240 ticks. SEEDS=N plays more.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inflateSync } from "node:zlib"
import { artwork, root, wasm } from "../../tools/pixels/build.mjs"
import { projects } from "../../tools/export/resolver.mjs"
import { playModule } from "./play.mjs"

const dir = mkdtempSync(join(tmpdir(), "rend-games-")), seeds = Number(process.env.SEEDS ?? 2)
const run = (file, args, input) => new Promise(done => {
  const child = execFile(file, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, timeout: 120000 }, (error, out, wrong) => done(error ? wrong.trim() || error.message : out))
  child.stdin.on("error", () => {})
  child.stdin.end(input)
})
// Words, structs, quads, packets and pixels. The guestbook, market and harbor wait for a server, and walk for pictures.
const small = ["arena", "bell", "compass", "guestbook", "harbor", "market", "relay", "satchel", "walk"]
const names = process.argv.length > 2 ? process.argv.slice(2) : ["quiver", "clash", "sunskip", "targets", "wispwake", "driftline", "foxfire", "riftfall", ...small]
try {
  projects("catalog")
  const own = (await run(join(root, "rend"), ["projects-path"])).trim(), waiting = []
  for (const name of names) {
    let place = name
    // The compiler keeps what a package below a folder with the name tests exports to itself.
    if (small.includes(name)) cpSync(join(root, "tests/games", name), place = join(dir, name), { recursive: true })
    for (const portable of name === "quiver" || name === "riftfall" ? [false, true] : [false]) waiting.push({ name, place, portable })
  }
  let played = 0, refused = 0
  await Promise.all([1, 2, 3].map(async () => {
    for (let next; next = waiting.shift();) {
      // Selection takes only arguments. A fast resolver can close before a stray write to stdin.
      const { name, place, portable } = next, project = projects("select", [place])[0]
      const module = readFileSync(await wasm(project, false, portable)), packed = (project.art || project.presentation) && await artwork(project)
      const art = packed ? inflateSync(readFileSync(packed).subarray(4)) : Buffer.alloc(0), settings = Buffer.from(JSON.stringify(project))
      const size = part => { const words = Buffer.alloc(4); words.writeUInt32LE(part.length); return words }
      const mine = await run(own, [root, root, "module-play", seeds, 2], Buffer.concat([size(settings), settings, size(module), module, art]))
      try {
        const lines = playModule(project, module, packed ? art : undefined, seeds)
        assert.equal(lines.length, 1 + 5 * seeds * (project.policies.length + 1), `${name} leaves too few lines`)
        assert.deepEqual(mine.split("\n"), lines, `${name}${portable ? " without vectors" : ""} plays differently`)
        played += lines.length
      } catch (error) {
        if (error instanceof assert.AssertionError) throw error
        assert.equal(mine, error.message)
        refused++
      }
    }
  }))
  // Random keys make harbor ask for more in one tick than it has room for.
  if (process.argv.length < 3) assert.equal(refused, 1)
  console.log(`${names.length} games play like in V8, ${played} lines${refused ? `, and ${refused} stops with the same words` : ""}`)
} finally { rmSync(dir, { recursive: true, force: true }) }
